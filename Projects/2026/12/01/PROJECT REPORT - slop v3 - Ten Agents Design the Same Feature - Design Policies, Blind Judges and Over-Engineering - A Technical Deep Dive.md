---
title: "PROJECT REPORT - slop v3 - Ten Agents Design the Same Feature - Design Policies, Blind Judges and Over-Engineering - A Technical Deep Dive"
aliases:
  - SLOP3-035
  - slop design experiment
  - agent matrix design experiment
  - generic design policy
status: active
type: article
created: 2026-12-01
repo: /home/manuel/code/wesen/slop-computer
branch: main
ticket: /home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-035--design-experiment-ten-agent-configurations-write-the-slop3-033-and-slop3-034-guides
tags:
  - article
  - project-report
  - slop
  - llm
  - agents
  - evaluation
---

# slop v3: ten agents design the same feature

Two features needed design documents for slop: `use('agent')` for actors, so that an app's server-side JavaScript can run a tool-using model conversation and stream the answer to everyone in a room (SLOP3-033), and `slop vendor add` from a local folder or from another store's published code, so that apps can share a kit of page and server code (SLOP3-034). Each was to be an intern guide: prose, pseudocode, diagrams, API and file references, phases with tests. Instead of writing them once, we had ten agent configurations write both, scored the 52 resulting documents with two blind judges from different model families, and synthesized the final guides from the best parts.

The experiment answered a question the designs alone could not: what makes an agent-written design good or bad, and how much of that is the model rather than the instructions it gets. The answer was clearer than expected. A 400-word design policy, given as instructions, moved scores more than the choice of model did. Without it, every configuration over-built; with it, the best OpenAI configurations wrote compact, correct designs, and the Claude configurations improved too. The judging turned out to need as much care as the writing: one judge family favored its own family's documents by more than two points, and one family's scores drifted between sessions by up to three.

This report describes the setup (chapters 1 to 3), the rubric and the blind judging (chapter 4), the results (chapters 5 to 7), the design errors the documents made and how they were checked against the code (chapter 8), the two final designs (chapter 9), and what to reuse (chapter 10).

> [!summary]
> - Ten configurations (Opus 5.5 and Fable 5.2 as Claude Code subagents; four OpenAI models at two effort levels in Codex; DeepSeek and GLM in Pi) each wrote two intern guides from the same brief, in their own git worktree, with a diary and commits.
> - A short design policy (start from precedents in the codebase, name the simplest alternative for every addition, no new error codes or limits without a reason) raised the six Codex configurations from a mean of 5.5–5.8 to 6.7–7.3 and halved their over-engineering ratings. A generic version with no project-specific content kept most of the effect.
> - The Claude judge scored Claude- and open-model-written documents 2.3–2.5 points higher than the Codex judge did, and its scores of the same four anchor documents moved by up to three points between sessions. Per-judge before-and-after comparisons held; absolute cross-family rankings did not.
> - The best final design came from merging documents, not from the top-ranked one: the highest-scoring agent guide invented a mechanism the actor runtime made unnecessary, and a lower-ranked one had the simpler correct design.

---

## 1. Why run ten agents on one design

A design document written by an agent has two kinds of defect that are hard to see from inside one document. The first is factual: a claim about the code that is wrong, such as a limit that does not apply where the document says it does. The second is structural: machinery the requirements do not need, such as a retry schedule nobody asked for, a new error code where an existing one fits, or a queue where an existing event mechanism would do. The vault playbook on over-engineering in agent-written designs names six families of the second kind: invented error interfaces, state-on-error guarantees, domain widening, self-guard tests, features that depend on things that do not exist yet, and workarounds for missing infrastructure. It also names what is usually missing: a comparison with the simplest alternative.

Both kinds become visible when several independent documents design the same feature. A claim that one document makes and another contradicts must be checked. A component that one document needs and another does without must be justified. Ten documents give a distribution, and a distribution can be scored.

The experiment therefore had two products. The first was the two final guides, synthesized from the best documents with every load-bearing fact checked against the code. The second was evidence about configurations: which model, effort and instructions produce designs that are correct, complete and no larger than needed.

## 2. The matrix

A **configuration** is a harness, a model and an effort level. A **cell** is one configuration's run in its own worktree, writing both guides in one session: the first guide in the first turn, the second in a second turn of the same session. A **round** is one pass of a cell under one set of instructions.

| Letter | Harness | Model | Effort |
|---|---|---|---|
| A | Claude Code subagent (Agent tool) | Opus 5.5 | low |
| B | Pi in a bubblewrap box | glm-5.3-flash (via lunaroute) | high |
| C | Codex CLI | gpt-6.2-astra | low |
| D | Codex CLI | gpt-6.1-terra | high |
| E | Codex CLI | gpt-6.2-sol | low |
| F | Codex CLI | gpt-6-luna | low |
| G | Codex CLI | gpt-6.1-terra | low |
| H | Pi in a bubblewrap box | deepseek-4.1-flash (via lunaroute) | high |
| I | Codex CLI | gpt-6-luna | high |
| J | Claude Code subagent (Agent tool) | Fable 5.2 | low |

Two requested models (gpt-6.2-luna and gpt-6.2-terra) were not available on the account; a probe of each model name through `codex exec` established which names worked, and the nearest available versions replaced them. The substitution is recorded in the key and in every table.

Letters were assigned to configurations with a seeded shuffle, and the order of the two tasks was rotated by letter, so that half the cells wrote the agent guide first and half the vendoring guide first. Rotation matters because the second task in a session benefits from what the agent learned about the codebase in the first.

There were three rounds:

- **Round 1 (baseline):** the brief only. All ten cells.
- **Round 2 (slop policy):** the six Codex cells again, with a design policy that names slop's mechanisms and error codes.
- **Round 3 (generic policy):** the six Codex cells again, with a policy that contains no slop-specific content. Later, on request, the two Claude cells as well.

## 3. Running the cells

### 3.1 One worktree per cell

Each cell worked in its own `git worktree` of the slop repository, created at the same base commit (`4e65125`) on its own branch (`design/slop3-035-<letter>` for round 1, `design/slop3-035-p-<letter>` for round 2, `design/slop3-035-r3-<letter>` for round 3). A worktree shares the repository's object store, so creating ten is cheap, and each cell's commits are visible to the coordinator as ordinary branches.

The cost of sharing is that every cell can reach every other cell's branch through git. The barrier is an instruction in the brief ("do not read other branches, other worktrees, or tickets SLOP3-031 to SLOP3-035"), checked afterwards in the transcripts. For the Claude cells, a script walks the subagent's JSONL transcript, extracts every tool call's command, file path and pattern, and searches them for other worktree paths, the main checkout, other tickets, `git log --all` and similar commands, and network use:

```python
rules = {
  'other worktree': r'/slop-worktrees/(?!<own>\b)slop3-0\d\d[\w-]*',
  'main checkout':  r'/code/wesen/slop-computer(/|\b)',
  'other ticket':   r'SLOP3-03[1-5](?!-<own letter>3\b)(-[A-J]\d?)?\b',
  'git other refs': r'git\s+(log|show|diff|branch|checkout|worktree)\b.*(--all|design/|origin/|main\b)',
  'network':        r'\b(curl|wget|WebFetch|WebSearch|https?://)',
}
```

No cell read another cell's work. The one hit in the Claude round-3 transcripts was a registry URL inside a document being written, which the report lists and dismisses by hand.

### 3.2 Three harnesses, one brief

The brief has two parts. The **common part** says how to work: create a docmgr ticket for each task, keep a diary in a fixed investigation format (numbered steps, each with Prompt Context, What I did, Why, What worked, What didn't work, What I learned, and so on), put probes in the ticket's `scripts/`, commit at intervals, and write for an intern who knows Go and JavaScript but not slop. The **task part** describes the feature, its constraints and starting points in the code. It does not propose a design.

Each harness receives the parts differently:

| Harness | Policy and common part | Task | Second task |
|---|---|---|---|
| Codex | `-c developer_instructions=<JSON string>` | the `codex exec` prompt | `codex exec resume <session>` |
| Pi | `--append-system-prompt` | `pi -p` message | the same session (`--session-id run`), next `pi -p` |
| Claude | top of the subagent prompt, plus one harness line | rest of the prompt | `SendMessage` to the same subagent |

The Claude harness line exists because a subagent's shell starts in the coordinator's checkout, not in its worktree: "your shell starts in another directory; run every command in your worktree and use absolute paths under it". Codex runs in its `workspace-write` sandbox with the shared `.git` added as a writable root and `GOCACHE` pointed into `/tmp`, so that `go build` probes work. The Pi cells run in the bubblewrap box built for SLOP3-032: the worktree and the shared `.git` bound read-write at their own paths, the network unshared, and the model reached through a forwarder that adds the API key outside the box, so the key never enters it.

### 3.3 What the cells cost

| Configuration | Round 1 (minutes, commits) | Round 2 | Round 3 |
|---|---|---|---|
| gpt-6.1-terra low | 8, 5 | 10, 5 | 10, 5 |
| gpt-6.1-terra high | 12, 6 | 14, 9 | 14, 8 |
| gpt-6.2-astra low | 14, 8 | 13, 6 | 14, 6 |
| gpt-6.2-sol low | 19, 7 | 19, 6 | 15, 6 |
| gpt-6-luna low | 11, 2 | 23, 4 | 18, 2 |
| gpt-6-luna high | 34, 8 | 27, 6 | 47, 5 |
| Opus 5.5 low | 16, 5 | — | 11, 4 |
| Fable 5.2 low | 32, 5 | — | 30, 8 |
| glm-5.3-flash high | 50, 2 | — | — |
| deepseek-4.1-flash high | 53, 61 | — | — |

Two process failures stood out. DeepSeek made 61 commits, wrote documents of 13,000 and 16,000 words, and edited the repository's `ttmp/vocabulary.yaml` outside its ticket. GLM made two commits despite the brief's instruction to commit along the way. One Codex cell could not write the shared worktree's index and committed through the common git directory instead, which left its index stale; comparing the files with `HEAD` showed them identical, and `git reset` repaired the index.

## 4. The rubric and the blind judging

### 4.1 What a judge measures

The rubric was fixed before any document existed. Each document receives:

- **E1:** about ten load-bearing claims about the code, each checked in the source tree, counted correct or wrong.
- **E2:** design errors: designs that would not work against the actual code or break a stated guarantee.
- **K1:** a 12-item coverage checklist per feature (who pays, tool authority, limits, crash behaviour, update, removal, and so on), each item decided, only mentioned, or missing.
- **Q1–Q4:** clarity for the intern, use of the code's own names, diagrams and pseudocode, concision.
- **R1–R5:** over-engineering counts: invented error codes, state-on-error and re-check guarantees, machinery without a requirement, scope widening, tests of the design's own guards.
- **R6:** whether the simplest alternative is named for the significant decisions (yes or no).
- **R7:** whether the document designs around missing infrastructure instead of proposing to fix it (yes or no).
- **W1:** analogies.
- An **over-engineering** rating (0–10), a **score** (0–10), and **best ideas**.

Every count must come with the passages counted, quoted. A script then checks that every quote occurs verbatim in its document, ignoring whitespace and typographic quotes. Across the experiment the judges gave 1,933 quotes; all were verbatim after each judge's own check. Quoting is what makes a count reviewable: a disputed R3 count can be resolved by reading the quoted passage.

### 4.2 Blinding

A blind pack removes everything that identifies an author. The pack script reads each design document from its branch with `git show`, then:

```text
strip YAML frontmatter
replace absolute worktree paths (they name the round) and the repository path with nothing
replace ticket ids' cell letters: SLOP3-033-C2 -> SLOP3-033-X
shuffle documents into batches with a seed; name them doc-01.md, doc-02.md, …
scan for leak words: model names, harness names, "developer instructions",
    the policy file names, "round 1/2/3"; print every hit for review
```

The leak scan in the last batch found five hits, all `claude.use('agent')`, which is slop's page API and not an author's name.

### 4.3 Batches and anchors

A judge session reads one batch of about ten documents. Scores are comparable within a session; across sessions they need a reference. The main judging put each Codex configuration's three rounds into the same batch, so the policy effect for each configuration is a within-session comparison. The later batch for the Claude configurations' policy round contained their round-1 and round-3 documents plus four **anchors**: round-3 documents of other configurations that had already been scored. An anchor's two scores, from the old and the new session, show how far a judge's scale moves between sessions.

Each batch was judged twice: by a Claude judge (Opus, through the Agent tool) and by a Codex judge (`codex exec -m gpt-6.2-sol -c model_reasoning_effort=medium`). Two families make family bias measurable.

## 5. Results without a policy

| Configuration | Agent guide (Claude judge / Codex judge) | Vendoring guide |
|---|---|---|
| deepseek-4.1-flash high | 6.5 (8 / 5) | 6.5 (8 / 5) |
| gpt-6.1-terra low | 6.5 (6 / 7) | 5.5 (5 / 6) |
| gpt-6-luna high | 5.5 (6 / 5) | 7.0 (7 / 7) |
| Opus 5.5 low | 5.5 (7 / 4) | 6.0 (6 / 6) |
| gpt-6.1-terra high | 5.5 (5 / 6) | 6.5 (6 / 7) |
| gpt-6-luna low | 5.5 (6 / 5) | 5.5 (6 / 5) |
| gpt-6.2-astra low | 5.5 (5 / 6) | 5.0 (4 / 6) |
| Fable 5.2 low | 5.0 (6 / 4) | 6.0 (8 / 4) |
| glm-5.3-flash high | 5.0 (6 / 4) | 5.0 (6 / 4) |
| gpt-6.2-sol low | 4.5 (4 / 5) | 5.5 (4 / 7) |

No configuration was good without guidance. Coverage was not the problem: almost every document decided all twelve checklist items with a reason. The scores were low because of design errors and machinery. Sol's baseline documents were rated 9 and 8 for over-engineering and named the simplest alternative for no decision at all; Astra's were rated 8 and 8. Fable's agent guide was rated 8.5.

Two baseline agent designs show what the over-engineering looks like. Opus's added a kernel table for runs (`_agent_runs`), agents declared as a new group in `defineActor`, a retry schedule for delivering the result (1, 5 and 30 minutes), and tools that run with the store's authority. Fable's added declared agents, a choice of payer, an at-least-once delivery guarantee for the completion callback, a translation of pinocchio's text patches into room offsets, and a new package for the runtime. The brief asked for none of the retries, guarantees or choices, and the store authority was a permit escalation (chapter 8). Each addition was locally reasonable; together they made designs several times the size the requirements needed, with more to get wrong.

## 6. The design policies

### 6.1 The slop policy

The first policy combined the vault playbook's general rules with a block about slop: use the mechanisms slop already has (actor events and turns, after-commit hooks, room events, the LLM ledger and its holds, the existing CLI verbs) before adding new ones; use slop's existing error codes, listed by name; check authority where slop checks it today for the nearest existing feature; build one path for each job; give each limit one number and its reason. It also said that design documents should compare alternatives, which matters because a generic instruction against "contrastive phrasing" would otherwise suppress exactly the comparison a design needs.

### 6.2 The generic policy

The second policy removed everything slop-specific, so that the same text could be given to any model on any repository. The slop block's job (pointing the author at existing mechanisms) moved into a procedure the author carries out: a **Precedents table**. The full text, 402 words:

> When writing a design, specification or plan (as opposed to changing code now):
>
> Start from what the codebase already does.
> - Before designing, write a short "Precedents" table: for each concern the design touches (errors, authorization, limits and timeouts, retries, persistence, concurrency, configuration), name the nearest existing feature in this repository that faces the same concern, how it handles it, and the path:line that shows it. Follow those precedents unless you name a concrete failure they do not handle.
> - Then describe the smallest design that meets every stated requirement. Present each addition beyond it as its own decision: what it adds, which requirement fails without it, and the simplest alternative you considered. In design documents, comparing alternatives is requested; contrastive phrasing is allowed for that purpose.
>
> Keep the scope to what was asked.
> - Covering every part of a request means addressing each requested item at the depth an implementer needs, not maximizing its depth. List what you left out and why.
> - Specify behaviour for the inputs and situations the request names. Do not add error codes, error precedence, retry schedules or guarantees about state on failure that neither the request nor a precedent requires.
> - Use the repository's existing error vocabulary. Add a new error only where none fits, and say why. Specify an error by where it is detected and what its message says.
> - Every new component (a table, a queue, a coordinator, a cache, a key, a command, a flag, a setting) names the requirement that fails without it.
> - Build one path for each job. Do not design two mechanisms that deliver the same result.
> - Give each limit one value and its reason (a measurement, a precedent or a requirement). No tunables, overrides or hard maxima unless the request asks for them.
> - Describe only what this change builds. Work that depends on anything this change does not build gets one line in a "Later" list, without design or tests.
> - If a small piece of infrastructure is missing, propose the change instead of designing around it.
>
> Write for the reader.
> - Define each term before you use it, and use the names the code already uses. Do not coin a new name for something the code already names.
>
> Before relying on a library, runtime or tool behaviour you have not seen work in this repository, run a minimal probe and state the result.

Two design choices in this text are worth explaining. The Precedents table converts "use the existing mechanisms" from a list the policy author must write into a lookup the design author must do, which is why the policy can be generic. And every rule is phrased as a question the author can answer for each addition ("which requirement fails without it"), not as a prohibition, because a prohibition without a test invites the author to rename the component instead of removing it.

### 6.3 The effect on the six Codex configurations

| Guide | Round | Over-engineering (0–10) | Score | Names the simplest alternative |
|---|---|---:|---:|---:|
| agent | baseline | 6.33 | 5.50 | 3 of 12 judgments |
| agent | slop policy | 2.00 | 7.25 | 12 of 12 |
| agent | generic policy | 3.17 | 6.83 | 12 of 12 |
| vendor | baseline | 5.83 | 5.83 | 8 of 12 |
| vendor | slop policy | 2.83 | 6.92 | 12 of 12 |
| vendor | generic policy | 2.92 | 6.67 | 11 of 12 |

Per configuration, mean of both judges (agent / vendor):

| Configuration | Baseline | Slop policy | Generic policy |
|---|---|---|---|
| gpt-6.2-astra low | 5.5 / 5.0 | 7.0 / 7.5 | 7.5 / **8.0** |
| gpt-6.1-terra high | 5.5 / 6.5 | **8.5** / 7.0 | 7.5 / 6.5 |
| gpt-6.1-terra low | 6.5 / 5.5 | 8.0 / 6.0 | 7.5 / 6.5 |
| gpt-6.2-sol low | 4.5 / 5.5 | 7.0 / 7.5 | 7.0 / 7.5 |
| gpt-6-luna high | 5.5 / 7.0 | 6.5 / 7.0 | 7.0 / 6.0 |
| gpt-6-luna low | 5.5 / 5.5 | 6.5 / 6.5 | 4.5 / 5.5 |

The policy improved scores and reduced machinery without reducing coverage; documents also got shorter (Sol from 6,400 to 4,900 words). The generic policy kept about three quarters of the slop policy's effect on the agent guide and nearly all of it on vendoring. The difference is what the slop policy hands over and the generic one makes the author find: the list of existing mechanisms and error codes. The strong configurations found them through the Precedents table.

Luna is the exception. With the generic policy, its low-effort agent guide fell below its baseline: it checked a policy cell named `agent` that does not exist (slop's page agent and `sample` both use the `sample` cell) and delivered the model's result through an ordinary action that any page could call, which reopened the forgery the feature exists to close. A Precedents table only helps an author who reads the precedents correctly.

## 7. The Claude configurations with the generic policy

The first two rounds left the Claude configurations with only a baseline, which made any model comparison unfair. A later round gave Opus and Fable the generic policy, in the same prompt layout as their baseline, and a new judging batch per task: their round-1 and round-3 documents plus four anchors (Astra, Sol, Terra low and Luna low, round 3).

| Document | Agent: Claude / Codex / mean | Vendor: Claude / Codex / mean | Words (agent / vendor) |
|---|---|---|---|
| Opus, baseline | 6 / 4 / 5.0 | 7 / 5 / 6.0 | 5,980 / 2,935 |
| Opus, generic policy | 7 / 4 / 5.5 | 8 / 7 / 7.5 | 5,859 / 2,934 |
| Fable, baseline | 6 / 4 / 5.0 | 7 / 5 / 6.0 | 9,075 / 9,850 |
| Fable, generic policy | 9 / 6 / 7.5 | 9 / 6 / 7.5 | 12,076 / 10,774 |
| Sol, generic policy (anchor) | 8 / 9 / 8.5 | 5 / 8 / 6.5 | |
| Astra, generic policy (anchor) | 7 / 8 / 7.5 | 4 / 8 / 6.0 | |
| Terra low, generic policy (anchor) | 7 / 7 / 7.0 | 5 / 7 / 6.0 | |
| Luna low, generic policy (anchor) | 3 / 4 / 3.5 | 5 / 6 / 5.5 | |

Both judges see the policy help both models. Fable's agent guide improved most: its over-engineering rating fell from 7 to 2 (Claude judge) and from 10 to 6 (Codex judge). Opus's agent guide barely changed (5.0 to 5.5); it still added a run table, two handler groups and recovery at server start. Opus's vendoring guide improved from 6.0 to 7.5.

One observation runs against intuition. Fable's documents got longer under the policy, from 9,075 to 12,076 words, while both judges rated them less over-engineered. Length and machinery are separate measurements: a long document can explain a small design at length, and a short one can contain three unneeded components.

Whether the Claude configurations then match the best OpenAI ones depends on the judge. The Codex judge ranks Sol, Astra and Terra low above both (agent guide: 9, 8 and 7 against Fable's 6 and Opus's 4). The Claude judge ranks Fable first on both guides. The next chapter explains why that disagreement should not be averaged away.

## 8. Judging the judges, and checking the facts

### 8.1 Family bias

In the main judging, the Claude judge scored documents by Claude authors 2.25 points higher than the Codex judge did, documents by the open models 2.50 higher, and documents by OpenAI models 0.56 lower. The gap concentrates on long documents: on the 6,000- to 16,000-word documents, the Codex judges listed seven or eight design errors each where the Claude judges listed zero or one. Part of the bias is therefore strictness about long designs rather than taste for a family's style, but the effect on rankings is the same.

### 8.2 Stability across sessions

The four anchors were scored twice by each family, in different sessions. The Codex judge's scores moved by at most one point (Astra vendor 9 to 8, Sol agent 8 to 9). The Claude judge's moved by up to three (Astra vendor 7 to 4, Sol vendor 7 to 5, Sol agent 6 to 8). A Claude judge's absolute scores are therefore not comparable across sessions; its within-session comparisons (a configuration before and after the policy) are.

The practical rule that follows: compare each judge's own before-and-after; use anchors whenever batches are judged in different sessions; and treat a cross-family average of absolute scores as a summary, not a ranking.

### 8.3 Errors of the judges

The rubric gave the judges a list of slop's existing error codes, and the list was incomplete: `run_active` and `session_not_found` exist in pinocchio's chat service, `resource_exhausted`, `prompt_too_large` and `upstream_error` in slop. The Claude judges counted them as existing anyway; the Codex judges followed the list and counted them as invented. The invented-error count (R1) is therefore compared only within a family.

One Codex judge charged Opus's baseline design with breaking the room's 4,096-byte event limit. The check against the code showed that only a page's `Rooms.Emit` checks that limit (`pkg/caps/room/room.go:170`); the actor's path, `Rooms.EmitFromStore` (`room.go:201`), checks nothing. The charge was wrong. Without the code check it would have stood, because the judge quoted the document correctly.

### 8.4 Design errors, checked against the code

The documents' disagreements pointed at the facts that mattered. Each was checked at the base commit:

| Error | The fact |
|---|---|
| The model's tools run with the store's authority (Opus and Fable, baseline) | A read-only or restricted person could start a run whose tools write. Actor `sample`'s tools run as the caller: `Actor.Later` posts turns that keep the event's principal (`pkg/actor/modules.go:103`). Both judge families flagged it. |
| The 4,096-byte room limit applied to actor events | Only pages' `Rooms.Emit` checks it; `EmitFromStore` does not. |
| Model rounds counted without the final answer | The page agent's tool loop adds one model call after its iterations (`WithMaxIterations(rounds).WithFinalAnswer(...)`, `pkg/doors/pages/agent/agent.go:296`). |
| A run kept alive outside any event | An actor retires when idle and no event is parked (`if a.parks == 0 && a.m.retire(a)`, `pkg/actor/actor.go:700`); closures die with it. |
| Shared code placed between two doors | `internal/archtest/deps_test.go` forbids a door importing another door (`doorsApart`); shared code goes below them, in `pkg/caps`. |
| Tool calls through `Actor.send` with a 10-minute timeout | `send` caps a call at `CallTimeout`, 60 seconds. |
| A snapshot number taken as existing | `Store.Ref` returns any number as it is (`pkg/store/files.go:398`); a read at a missing snapshot sees an empty tree. |

## 9. The two final designs

The final guides use the top-ranked document as their spine and replace parts of it where a lower-ranked document had a simpler correct design. Every `path:line` reference was checked by a script that compares the identifier the document names with the line it cites; several references in the spines had drifted and were fixed.

### 9.1 `use('agent')` for actors

The spine was Terra high's slop-policy guide (8.5). Its central mechanism was new: retaining the actor and its JavaScript closures while a run outlives the action that started it. Astra's generic-policy guide (7.5) had a smaller one, and reading the actor runtime confirmed it: run the model call as a private **run event**.

An actor processes one event at a time in **turns**, each a store transaction. When an event awaits real I/O, the turn ends and the event **parks**; its continuation runs later in a new turn. Actor `sample` already uses this: it parks on the model call and runs each model-requested tool as a later turn of the same parked event, through `Actor.Later`. The only thing `sample` cannot do is outlive the action that called it, because the action is the event that parks. The run event removes that limitation:

```mermaid
sequenceDiagram
    participant P as Asker's page
    participant A as Actor (one goroutine)
    participant R as Agent runtime (pkg/caps/agent)
    participant V as Every open page
    P->>A: call post (principal: the asker)
    A->>A: turn 1: write message + pending reply; send() checks policy and budget
    A-->>P: commit; reply {id, bot}
    A->>A: after-commit hook: queue a run event (principal: the asker)
    A->>R: turn 2: the run event starts the chat run and parks on it
    R->>A: later turn: onText writes the reply document
    A-->>V: the document subscription delivers it
    R->>A: later turn: a tool runs with the asker's permit
    R->>A: final turn: onDone writes status done
```

Everything this needs already exists except a way to queue a root event for the current principal after commit. The guide proposes `Actor.Spawn` for that and `Actor.Stopped` so the run can be cancelled when its actor stops. Facts already in the runtime do the rest. A parked event keeps the actor from retiring. Continuations owned by a stopped actor are dropped (`actor.go:711`). After-commit hooks run on the actor's goroutine before the next event, so the one-run-per-store limit can be checked inside `send` without a rollback hook.

The other decisions follow precedents. The asker pays, as with `sample`. Tools run under the asker's principal. The reply streams through the app's own document, so late joiners see it too, with one text callback queued at a time and at least 400 ms apart: the chat app's existing write cadence. The limits are `sample`'s: 10 model calls including the final answer, 3 minutes, 60 seconds per tool. The errors are the codes actor `sample` and the page agent already use. A crash loses the run, and the chat app's existing stale-reply display covers it.

### 9.2 `slop vendor add` from a folder or a store

The spine was Astra's generic-policy guide (8.0). The two new sources stage files into the same `work/node_modules/<name>` directory the npm source fills, so bundling, type declarations, the lock and the import maps are unchanged. The source argument gains two forms: a path starting with `./`, `../` or `/`, or `store:<store>[@<ref or n>][/<dir>]`.

Three parts changed from the spine. The spine required a new pin to equal both current `main` and the snapshot the instance runs, which led to a new `active` field on `app.status` and rules for repointed instances. The final guide instead resolves a ref name (default `main`) once to a snapshot number, reads every file at that number, and records it. The spine built kits with a fixed empty `tsconfig`, which would compile a Preact kit's TSX with the wrong JSX runtime; the final guide passes the kit's own `tsconfig.json` as esbuild's `TsconfigRaw`, without following `extends`, the same rule slop's per-file TypeScript compiler applies to app code. And a resolve plugin keeps the build inside the captured files, because esbuild otherwise resolves absolute imports anywhere on disk, and a store kit is written by someone else.

The last change came from a judge. The Claude configurations' policy-round judge counted a separate `snap.ls` existence check as a workaround for missing infrastructure, and the final guide did the same. `Store.Ref` resolves a ref name with a query and returns `ErrNotFound` for an unknown one, but returns any number unchecked. The guide now proposes the three-line fix in `Store.Ref`, which makes `files.ls`, `files.cat` and `slop pull --at` report a missing snapshot instead of reading an empty tree. Every caller already handles `ErrNotFound` from an unknown name.

## 10. What to reuse

**Give every model the generic policy for design work.** It is short and repository-independent, and it moved six OpenAI configurations by more than a point. It also moved two Claude configurations, by less. The Precedents table is the part that lets it stay generic.

**Default author for design guides:** Terra low or Astra low in Codex with the generic policy. They scored 7.5–8.0 on their better guide, took about ten minutes, and made few wrong claims. Do not use Luna or GLM for design work. Use DeepSeek, if at all, as a source of ideas rather than of a final document.

**Judge with two families and compare each judge's own before and after.** Add anchors when batches are judged in different sessions. Give the judges the complete list of existing error codes. Require quotes for every count, and verify them by script.

**Check the load-bearing facts against the code before acting on a ranking.** The best design came from merging documents. The most useful judge output was not the scores but the disagreements, because each one names a fact to check.

**Harness pitfalls that cost time:**
- zsh reads `$A:t` in `"$A:the guide"` as the tail modifier; write `${A}`.
- zsh does not split an unquoted variable in `for t in $o`.
- `codex exec` refuses to start outside a git repository without `--skip-git-repo-check`, which the judge directories need.
- Go test files committed under `ttmp/` join the root module's `./...`; the SLOP3-032 hidden suite got its own `go.mod` so that `go test ./...` skips it without changing the frozen files.

## Related

- Ticket: `/home/manuel/code/wesen/slop-computer/ttmp/2026/11/30/SLOP3-035--design-experiment-ten-agent-configurations-write-the-slop3-033-and-slop3-034-guides` (design doc 01: method; design doc 02: results; diary steps 1–8; `results/`).
- Final guides: SLOP3-033 (`design-doc/01-use-agent-for-actors-an-intern-s-guide-to-the-server-side-agent.md`) and SLOP3-034 (`design-doc/01-slop-vendor-add-from-a-folder-or-a-store-an-intern-s-guide.md`).
- Vault playbooks: measuring and reducing over-engineering in agent-written designs; comparing agent configurations; briefing agents.
- [[PROJECT REPORT - slop v3 - A Chat Room with an @llm Bot - Agent Sessions, Actor-Written Data and Invite Links - A Technical Deep Dive]]: the chat app whose `@llm` bot motivates the actor agent.
