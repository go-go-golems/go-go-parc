---
title: "What counts as progress in a distributed compiler test run?"
aliases:
  - CTK-GATE project report
  - Gate progress and submitted verdicts
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-GATE-TRACE-001, CTK-GATE-CORE-001, CTK-GATE-FEEDBACK-001]
tags: [project, compiler-toolkit, testing, scheduling, sqlite, typescript]
status: complete
---

# What counts as progress in a distributed compiler test run?

Thirteen minutes into a check of Compiler Toolkit, the terminal still showed zero outcomes for 2,210 items. The service had recorded the first item just 31 seconds after submission. By the time the jobs stopped, the two machines had used 2,039 seconds of processor time. One of them had reported 39 items. The final accounting for the cancelled request showed zero items run, zero shared and zero reused.

The figures agree once we identify what each one measures. The processor counters belong to processes. The 39 reports belong to one attempt to execute a job. The outcome counter belongs to a particular request. That request stopped waiting before the scheduler assigned it the results. We can explain each measurement precisely and still find that the terminal gave the engineer too little information to decide what to do next.

This report examines **Gate**, the test system in Compiler Toolkit. This repository contains several compilers that share code. A developer or coding agent asks Gate to check a change against the programs and targets it affects. The client determines which tests apply and sends the work to a shared scheduler, the process that decides which jobs may run on each machine. The scheduler can distribute execution, reuse previous results and let several requests share a running test. When the work ends, the client applies the expectations that accompanied the request. The engineering problem is to show useful intermediate facts without changing what constitutes a successful test.

> [!summary] Three questions to ask of a running check
> - **What is executing?** Count the jobs that still owe this request work, including jobs started for somebody else.
> - **What has arrived?** Count the reports for the exact items this request still awaits. A job can report an item before Gate has checked how it ran.
> - **What can I act on?** Evaluate a complete set of results against the submitted suite rules. A failed item can be an expected limitation of a compiler.

The investigation used five Claude Code and Codex sessions, a snapshot of the running service's SQLite database and saved test output. It led to two changes in `tools/gate`. The first makes the identity of the code and the evidence for a result explicit. The second uses that evidence to display activity, report a settled failure early and preserve the final decision for later analysis. The final sections follow the changes through their own checks on x86-64 and AArch64. The original implementation passed those checks. The shared service was still running its earlier code during the experiment.

## 1. Follow two tests through one request

A **suite** is a named test definition. It specifies a command, where to run it, how to interpret its output and what counts as success. A **request** asks Gate to apply a test policy to a particular version of the files. The planner turns that policy into **demands**. Each demand identifies one family of work, its particular variant, a processor architecture and the items to cover. A suite run on two architectures therefore produces two demands even if the test files have the same names.

An **item** is the smallest unit to which this scheduler assigns an outcome. For Gate's own test suite an item can be one test file in one checks mode. Several assertions can run inside it. A command that reports only a suite-wide result can instead occupy one item. A **job** is a physical attempt to execute some items on a particular host. This distinction explains why a run can have 60 items, hundreds of passing checks and just four jobs.

Consider a small example based on the shared-job test in `tools/gate/test/db.test.ts`. A compiler accepts one input in a corpus and rejects another. The suite records how many it accepts. The submitted definition explicitly allows failures in this corpus and requires at least one pass. Ada asks to check both inputs, called `bad` and `ok`. Bob asks to check just `ok` while Ada's job is running. Both requests describe the same computation for `ok`.

The scheduler constructs one job. It stores the relation between each outstanding item and the job that owes the answer. Here are the relevant entries immediately after Bob joins. The identifiers in this example are abbreviated.

```text
Job J is running on one host
    items       bad, ok

Ada's demand                       Bob's demand
    awaiting    bad -> J               awaiting    ok -> J
                ok  -> J
    results     empty                  results     empty
```

The host reports `bad` first. The driver can now tell Ada that one of her requested items has produced a report. It must still tell Bob zero. Looking up the number of reports written by J would give both people the same number. Counting only jobs created for Bob would show him no activity at all, even after J reported `ok`.

| Observation | Ada's provisional reports | Bob's provisional reports | Ada's assigned outcomes | Bob's assigned outcomes |
|---|---:|---:|---:|---:|
| Bob joins J | 0 | 0 | 0 | 0 |
| J reports `bad` failed | 1 | 0 | 0 | 0 |
| J repeats that report | 1 | 0 | 0 | 0 |
| J reports `ok` passed | 2 | 1 | 0 | 0 |
| J ends and Gate accepts its evidence | 0 | 0 | 2 | 1 |

The last row describes the underlying counts. A completed request no longer has a live progress field. The provisional numbers fall because neither request is waiting for those items anymore. Ada has one pass and one failure. Bob has one pass. The corpus satisfies the stated minimum in both cases. If Ada's suite required two passes, her identical execution evidence would fail that expectation.

Two properties of the design follow from this example. A progress count requires a membership test for the requesting consumer. A verdict requires the rules that give the observations their meaning. Both properties become important when the job is large enough that the reader is deciding whether to wait, edit or cancel.

## 2. Where each fact comes from

Compiler Toolkit contains several compilers and shared packages. Editing a shared lowering pass can affect programs built by multiple frontends. Editing a tool's documentation can leave all generated programs unchanged. Gate uses repository policy to decide the scope of a check. That policy distinguishes the quick check during development, the broader check at a milestone and the evidence needed for integration.

A contributor normally begins with the commit from which the branch started. The first command below prints the plan. The second submits a quick check. The third submits a milestone check and returns an identifier so that the caller can continue working. `BASE` denotes the branch's starting commit throughout the example.

```sh
npm run -s gate -- plan checkpoint --base BASE
npm run -s gate -- test --base BASE
npm run -s gate -- checkpoint --base BASE --detach
```

The executable is the Gate client. The numbered TypeScript files in `.gate.d/` are the repository's configuration. They define hosts, input declarations, suites and event policy. The service named `gated` runs on `uu`. The host executors on `uu` and `bling` run x86-64 and AArch64 work respectively. A host executor can start a job, follow its output and report its end. Only the scheduler decides which consumers are still waiting for it.

```mermaid
flowchart TD
    C["Client with event, base and checkout"] --> P["Planner with repository configuration"]
    P --> T["Publish captured tree to required hosts"]
    T --> R["Remote driver on uu"]
    R --> S["Scheduler with requests, jobs and item evidence"]
    S -->|start or stop| R
    R --> U["Host executor on uu"]
    R --> B["Host executor on bling"]
    U -->|item lines and job ends| R
    B -->|item lines and job ends| R
    R -->|accepted outcomes| S
    R -->|observations and decisions| D["SQLite history"]
    R -->|status and demand records| V["Client applies submitted expectations"]
```

Follow the two directions through the driver. Outbound, it translates scheduler actions into host operations. Inbound, it stores observations, checks job-end evidence and gives the scheduler outcomes it can distribute. SQLite preserves history for questions that arise later. The live scheduler makes its decisions from its own state. A failure in the optional recorder should not make a compiler test fail.

The number of items can change between a plan and a submission. A suite with a listing command starts as a single coarse item. The host runs the lister against the submitted tree to obtain the actual work. For the checks in this report the plan showed four demands and four items before listing. After listing, each architecture had 29 test-file items and one typecheck. Thus `2 × (29 + 1) = 60`. The runner subsequently counted 285 passed checks and five skips on each architecture. Treating 285 as the denominator for an architecture's progress counter would mix two different units.

### How an event determines coverage

The planner reads `.gate.d/90-events.ts` and the declarations in the preceding files. A change reaches a suite when the suite depends on the affected inputs under the configured policy. A **required** demand contributes to the obligation the request must cover. **Recommended** work can be deferred by a budget, while a failure in work that actually ran still matters. **Diagnostic** work supplies information without changing the request verdict.

A request can also carry an explicit selection. Asking for a particular architecture or list of suites changes what a passing result establishes. The refactor records an explicit `--changed` list as well. A developer examining `status --head` needs to know whether a previous request tested the event's entire plan or the subset described by that invocation. Even a correct result on every selected item cannot answer a question the request excluded.

One inconsistency appeared at the boundary between planning and execution. The configuration described a Csmith campaign with seeds but no command to run them. Previously a plan could list required work that the submission path dropped. In the revised planner a campaign without a runner is a diagnostic preview with an explanation. `executableRequests` rejects required work without a runner and rejects an explicit campaign request if none of the selected campaigns can run. A campaign with a configured command remains executable. The distinction makes a plan review useful before anyone reserves a host.

## 3. How to measure progress from a transcript

The first task in the investigation was to identify the events for which a timestamp was available. An agent can start a background shell, submit a request, review another file, read a failure and submit a correction. The timestamps attached to these actions answer different questions. A tool record can be stamped when its result becomes available, and a shell that starts a background command can return before the server receives anything.

The study used `go-minitrace discover` to find recent sessions whose working directory contained `compiler-toolkit`. Two Claude parent sessions and eleven Codex files were converted. Eight Codex conversions had no normalized tool calls. The action analysis used the remaining three Codex sessions and the two Claude parents. Absence of calls in a conversion gives no basis for estimating how much work the agent did.

The transcript query selected the emitting turn, tool call identifier, raw timestamp, command, result and duration from `tool_calls`. For Codex, an outer orchestration call could contain a concrete shell invocation. Counting both as launches would duplicate a single attempt. The analysis followed the inner command and its result, then matched a request identifier to a server row. The worktree, task, tree or commit and the surrounding sequence helped confirm the match. The database contains no reliable field identifying the agent that issued a request.

One repeat measurement makes the timestamp problem concrete. The outer call appeared at 00:47:09 UTC, the server accepted the work at 00:47:20, the request finished around 00:47:34 and the inner execution record carried 00:47:35. Treating that last timestamp as the launch would put the start after the finish. The study therefore uses server time for job intervals and transcript records for evidence of what the agent inspected or changed.

| Quantity | Difference to compute | What the interval includes |
|---|---|---|
| Request wall time | `finished_at − submitted_at` | Time in the scheduler after acceptance |
| Job queue time | `started_at − queued_at` | Dependencies, resource constraints and scheduling |
| Job execution time | `ended_at − started_at` | Elapsed execution of one physical attempt |
| Time to first report | `min(items.at) − started_at` | Work before the service recorded the first item |
| Potential warning lead | Request finish minus the first reliable failure indication | The interval in which an earlier warning could have helped |
| Repair cycle | Corrected request finish minus initial request submission | Both runs and everything that happened between them |

### The population behind the cases

A consistent SQLite snapshot held 425 requests across two server instances. The study selected requests submitted between December 11 at 05:00 UTC and December 13 at 22:08:22.887 UTC, the final host sample. That left 172 requests from all requesters. The table uses only the 130 with state `done`. Times are rounded to seconds and written as minutes and seconds.

| Event | Completed | Median | Shortest | Longest |
|---|---:|---:|---:|---:|
| Development test | 12 | 1:03 | 0:03 | 51:50 |
| Checkpoint | 33 | 22:19 | 0:58 | 88:02 |
| Integration | 3 | 88:48 | 72:16 | 107:26 |
| Timing | 82 | 17:13 | 0:01 | 107:11 |

The other 42 requests consisted of 30 cancellations, eight supersessions and four active requests. Assigning them zero elapsed time would bias the medians downwards. Excluding them still leaves the possibility that unusually slow work was cancelled or unfinished. Eleven of the twelve completed tests and 31 of the 33 checkpoints carried selection metadata, which can also record additions. These distributions describe a particular workload. They cannot predict the duration of a new unrestricted run.

The median time from submission to the first job start was only five milliseconds for a completed checkpoint. Its median completion time exceeded 22 minutes. A request with independent jobs can start almost immediately and still wait a long time for the one test that determines the developer's next edit. The next three cases identify that test and separate the delays on either side of it.

## 4. Separating diagnosis, queue time and parallel work

Elapsed time changes meaning with the action that is possible during it. A developer can be waiting for a diagnostic, repairing a type error or working on a separate change that will invalidate the earlier check. The transcripts make these alternatives observable in ways that the scheduler alone cannot.

### A type error that took less than three seconds to find

On December 13 a Codex session working on the compiler architecture experiments submitted two focused items. The experiment itself could run, but its TypeScript check reported TS2345 and TS2339. One diagnostic concerned a missing `named_load` property. The agent inspected the builder types, edited the experiment and ran the same two suites again. The following observations are rounded to whole seconds, in UTC.

| Time | Recorded action |
|---|---|
| 15:57:19 | The server accepted r4874. |
| 15:57:22 | Job j4876 failed the typecheck. |
| 15:57:33 | Codex retrieved the diagnostics. |
| 15:57:47 | The transcript recorded an edit to the types. |
| 15:58:04 | The server accepted r4877. |
| 15:58:07 | The corrected request passed. |

The first request took 2.772 seconds. The interval from its end to the next submission took 42.495 seconds. The second request took 3.132 seconds. Adding those disjoint intervals gives 48.399 seconds for the repair cycle. Even removing both executions entirely would leave most of that interval. The intervening work included reading diagnostics, understanding an API, editing code and submitting the new version. It would be wrong to call all 42.495 seconds avoidable overhead.

A broader checkpoint then found a different error. `tools/gate/test/plans.test.ts` compared computed plans with a recorded fixture. The agent inspected the generator, regenerated the plans and examined the diff. The second checkpoint reused 28 of 58 items. The request duration fell from 89.175 seconds to 73.749 seconds. Reusing about 48% of the items coincided with a reduction of only about 17% in elapsed time. The Gate package tests still occupied almost the entire second run. Item counts alone say little about the duration of the work that remains.

The related [[PROJECT REPORT - CTK-ARCH-001 - What a compiler can reuse after an optimization changes|architecture experiment]] describes the compiler question behind these checks. Here the relevant distinction is between changing the compiler and changing the policy that selects its tests. A regenerated fixture can faithfully record an incorrect selection. The reviewer still has to explain each changed obligation.

### A nine-second failure inside a forty-minute checkpoint

A Claude session working on the compiler workbench first ran 60 focused items in 94.041 seconds. The larger checkpoint, r4943, reused all 60 and asked for 2,248 items in total. The additional coverage included an image test in the Game Boy workspace. A change to the RISC-V backend gave the engineer a concrete reason to investigate an image comparison failure.

The following timeline uses server times for the run and transcript times for the recorded inspections. The job was j4949 on x86-64. It returned twelve passes where the suite required at least thirteen.

```text
18:31:35   checkpoint accepted
18:43:56   Claude inspects source locations
18:47:57   image test job starts
18:48:02   failed item arrives
18:48:06   image test job ends
18:55:53   Claude compares backend changes
19:07:35   Claude works on the assembly view
19:12:28   final JavaScript job and checkpoint end
19:12:59   Claude inspects the saved checkpoint output
19:13:20   Claude requests the detailed log
```

There were two substantial delays. Before execution the job waited 982.247 seconds. Recorded blocking intervals explain 600.664 seconds waiting for cores and 375.862 seconds waiting for memory. This leaves 5.721 seconds outside the recorded intervals. Execution took 9.114 seconds. Even an instantaneous image test would have left more than sixteen minutes of queueing.

After the job ended, other work continued for 1,462.074 seconds. That is 24 minutes 22 seconds during which the completed image demand could have been examined. The first explicit inspection of the final output that the study located came 31 seconds after the whole request ended. The transcript establishes when the agent read that output. It cannot establish the earliest moment the agent knew of the failure.

The same session also illustrates why early notification should leave the rest of the request running. Claude continued to work on the assembly view, compared upstream changes and later investigated shared output filenames in the image tests. The agent reported reproducing a collision after offsetting two runs. The study verified the shared names but did not independently reproduce the collision. A possible explanation of a failure does not change the evidence on which the original request was judged. Further edits also created a new tree that the old checkpoint could never cover.

### A cancelled request with 34 minutes of CPU time

The opening example, r5040, came from a Codex session working on static single assignment. The engineer was checking whether a traversal through a loop could incorrectly classify a reachable value as unreachable. At 21:02:55 the server accepted a broad checkpoint. While it ran, the agent investigated a heap assertion, prepared a focused loop test, inspected a type failure and asked the scheduler why the larger check was waiting. At 21:16:51 the agent cancelled the now obsolete request.

Of the 51 jobs created for the request, 49 never started. The two that started produced the following measurements, including shutdown.

| Job | Host | Reports | Processor seconds |
|---|---|---:|---:|
| j5081, benchmark suite | bling | 39 | 837.47 |
| j5087, real-world zstd suite | uu | 0 | 1,201.87 |
| Total | Both hosts | 39 | 2,039.34 |

The request existed for 835.999 seconds. Accumulated processor time can exceed wall time because several threads run concurrently. It can also include work after the last consumer detaches. In this case the second job stopped about five seconds after cancellation. Dividing 2,039.34 by 60 gives about 34 processor-minutes. That is a measure of resource consumption. It cannot tell us how long the agent was idle.

The first report reached the service 31.472 seconds after submission. Ten of the 39 reports indicated failures. The job stopped when its results were no longer needed. Counting these ten lines as ten compiler regressions would discard information about how the job ended. Counting zero assigned outcomes as zero execution would discard the observations from both hosts.

Meanwhile, a focused test reproduced the loop problem in six seconds. A subsequent attempt exposed a nullable predecessor type error and missing test data. The final local run passed 43 items in 94 seconds. The focused test supplied evidence for the next edit even while broader coverage remained unresolved. The [[PROJECT REPORT - CTK-STD-001 - Sealed block construction and liveness for JavaScript and Mid|report on sealed block construction]] explains the underlying algorithm.

## 5. What a successful request actually establishes

A request that finishes with a passing verdict can answer one question and leave another unresolved. Two other sessions demonstrate why a technical report needs the submitted rules, the output and the purpose of the run.

### The integration with 19,971 failed items

On December 12 a Codex session working on the Acorn branch encountered an SSH forwarding failure while attempting a checkpoint and a measurement. Neither attempt returned a request identifier. The agent recorded the blocker in commit `7d31a77` at 04:20:46 UTC. A coordinating Claude session subsequently submitted the clean commit as r4518 at 04:26:11. The commit, worktree, request output and recorded source agree. The handoff took about five minutes and 25 seconds from the documenting commit to acceptance.

A query of the scheduler's queue cannot account for an attempt that failed before acceptance. It also cannot establish which agent continued another agent's work. The combined evidence lets us treat the two sessions as one validation effort. The coordinator eventually cancelled outstanding branch checks and tested the combined tree.

Request r4567 completed in 4,336.224 seconds. Its archived client ledger and the database gave different answers to a seemingly simple question.

| Observation | Value | Interpretation |
|---|---:|---|
| Required items in the final ledger | 85,243 | Obligations of the submitted plan |
| Passed items | 65,272 | Passed directly |
| Known failures allowed by the suites | 19,971 | Failed items in suites whose expectations were met |
| Reports from jobs created for this run | 85,268 | Physical reports, including more rows than required items |
| Scheduler's item verdict | `fail` | At least one relevant item failed |
| Archived client verdict | `PASS` | Submitted expectations were satisfied |

The arithmetic of the ledger is exact. `65,272 + 19,971 = 85,243`. The physical reports exceed that number by 25. A later attempt can report an item that an earlier attempt also reported. Counting report rows cannot establish which attempt supplied the accepted answer for each obligation.

The scheduler knows that an item failed. It can represent the failure, make scheduling decisions and include it in the ledger. The suite judge additionally knows that a particular corpus permits failures **and** requires a minimum number of successful cases. A missed minimum, a missing required result or an input enforcement violation still matters. Retaining the item verdict is useful for investigating compiler limitations. Retaining the submitted judgment is essential for answering whether the request passed.

### The measurement whose output passed

A separate Codex session was establishing a React server-rendering baseline. A timing request had to build the binaries before running them under controlled processor conditions. The build and measurement were queued together, with a dependency between them. Their recorded queue intervals therefore overlap.

The useful decomposition of the first request, r4774, follows the order of its prerequisites.

```text
 85.297 s   before the build started
276.348 s   building binaries
401.882 s   between build completion and measurement start
 17.839 s   executing the measurement
---------
781.366 s   submitted request to completion
```

The measurement job's own queue time was 763.527 seconds. It includes the build. Adding it to the build's queue and execution times would count the build interval twice. The recorded block spans attribute about 396.7 seconds after the build to waiting for quiet capacity. To reduce latency, one first has to know which of these intervals is long.

The request passed its output checks. The elapsed-time spreads for the three configurations were 38.36%, 46.46% and 20.29%. The benchmark ticket's protocol flagged spreads over 10%, so the measurements could not serve as a baseline. The agent retained the binaries and requested a new sample. The repeat, r4779, took 14.744 seconds and its spreads fell below the existing flag. The work between attempts took 275.030 seconds. The complete cycle was 1,071.140 seconds, or about 17 minutes 51 seconds.

That experiment separates three claims. The outputs were correct for the workload. The first samples were too variable for the comparison. The retained build made a repeat possible without another full build. The load also changed, so these two observations alone cannot measure the causal effect of build reuse.

## 6. Which failure should interrupt the reader?

The most immediate proposal for r4943 is to print a warning as soon as the driver sees a failed item. We can evaluate that proposal against a few recorded cases before changing the client. For each request, subtract the timestamp of the candidate warning from the request's completion time. A large positive result means the warning could have arrived much earlier. It says nothing about whether the advice would have been correct.

The investigation compared the first failed line with the end of the failing job, using the archived verdicts and manual classification to distinguish strict failures from the permitted integration failures. This is a retrospective comparison of four selected examples. The final implementation waits for a complete demand, which can involve several jobs.

| Request | Lead from the first failed line | Lead from a relevant strict job end |
|---|---:|---:|
| r4874, TypeScript | 0.019 s | 0.019 s |
| r4880, planner fixture | 15.053 s | 12.039 s |
| r4943, image comparison | 1,466.549 s | 1,462.074 s |
| r4567, integration | 4,291.973 s | No warning warranted |

The last row is the strongest reason to reject the simple proposal. It would have announced a failure almost 72 minutes before a passing result. In the image case, waiting for the end of the job instead of the first failed line cost only 4.475 seconds of potential lead. In the typecheck case neither strategy could give the engineer a meaningful head start. A minute-based polling client can miss the entire interval in the first two rows.

A second proposal is to judge the suite every time a line arrives. Suppose the suite requires 13 passes and only 12 results have arrived. If a thirteenth item is still running, a comparison of `12 < 13` says nothing about the final result. If the suite has 12 passes and no outstanding items, the same comparison can establish a failure. The extra fact the evaluator needs is **settlement**. For a demand, settlement means that there are no outstanding items left in its waiting map. The evaluator then accounts for completed work, allowed deferrals and missing outcomes.

The adopted rule is consequently conservative. Count live reports as activity. When a relevant demand settles, use the same judge that will evaluate it at completion. Show the first failing reason with a log command. Keep the other demands running under their existing scheduling policy. This design still needs a precise answer to a more basic question. Which code and which reports belong to that demand?

## 7. Establishing the identity of a computation

Gate has to answer two related questions about identity. Which files did the developer submit? Which parts of those files and of the execution environment determine whether two computations are equivalent? The first question concerns the entire submitted tree. The second concerns one family of work. Using a single identifier for both would either prevent useful reuse or permit an invalid substitution.

### Capture the tree before transferring files

Two dirty worktrees can report the same Git commit and contain different programs. In the architecture experiment, two requests reported HEAD `39f7e27` while testing different trees. A commit identifier is good provenance, but it omits unstaged edits and new files. Gate needs the tree that Git would record if the current tracked and non-ignored untracked files were staged together.

`treeInfo` in `tools/gate/cache.ts` constructs that tree using a temporary index. It preserves the real index's timestamp conservatively when copying it. Git uses stat information to avoid rereading unchanged files. Giving the copy an artificially late timestamp can hide a same-size edit made during the timestamp interval in which the entry was recorded. The regression test deliberately creates this situation and compares the result with an independently populated fresh index.

Capturing a hash is only the first step. Suppose the client records the hash, enumerates live files and starts copying them. The developer edits a test while the transfer is in progress. A host can receive the later contents under the earlier identifier. Hashing the checkout again after the transfer would miss an edit that was reverted before the second hash. Two hosts could even receive different versions.

The revised submission passes the captured tree into `planTree` and `upload`. It exports the corresponding Git objects into a private directory with `git read-tree` and `git checkout-index`. The following pseudocode leaves out option parsing and error messages.

```text
snapshot = treeInfo(checkout)
base = mergeBase(branchBase, snapshot.head)
paths = explicitChanges or changedFiles(base, snapshot.hash)
plan = planTree(config, snapshot, paths, hostToolchains)

for each required host, concurrently:
    if completed directory for snapshot exists:
        use it
    otherwise:
        export snapshot once locally if needed
        transfer from that export to a private staging directory
        mark staging complete
        rename staging to the destination in the same parent
        if another publisher won, verify the completed destination
        remove only this publisher's leftover staging directory

wait for all transfers, including any still active after a failure
release the local export
submit the plan when publication succeeded
```

The host sees the published directory through a rename after the copy completes. Staging and destination share a parent so publication does not require another cross-filesystem copy. The client waits for every transfer to settle before deleting the shared local export. Otherwise a failed transfer to one host could remove the source from a second host still reading it.

The Git operations use the full tree hash. The service continues to use its existing shortened tree name. The design assumes the repository's ordinary Git checkout and host layout. The configuration loader, workspace discovery and the examination of untracked paths affected by ignore rules still consult the worktree. Keep those stable during planning. Local `--here` execution also reads the checkout directly. The captured export solves the remote transfer race within this scope.

### A move changes the obligations of two workspaces

Suppose `before/x.ts` moves to `after/x.ts` without a change in contents. A changed-file list that represents the rename only by its destination can select tests for the receiving workspace and omit tests for the workspace that lost the file. For test selection the removal and addition are both significant.

`changedFiles` asks Git for `--no-renames --name-only -z`. Disabling rename detection gives the planner both paths. The NUL separator keeps filenames distinct even when a name contains whitespace or a newline. `rootReach` reads the submitted versions of package manifests and the lockfile from the captured tree. It handles worktree ignore changes separately because untracked paths can become invisible to the new tree.

One regression test captures a valid root package document and then changes its name in the live checkout. The captured version still has the original name. Reading the live version would incorrectly expand the scope. The first attempt at the test wrote invalid JSON, which also broke an independent workspace reader. Using a valid rename makes the test distinguish the two inputs without relying on a parse failure elsewhere.

### Reuse depends on the inputs the job can read

The most conservative cache would key every item by the entire tree. It would invalidate a compiler test whenever an unrelated diary entry changed. Gate can reuse work across trees because a suite declares its inputs and the executor can check that the job respected the declaration.

`treeIndex` records the path and Git tree entry, including the file mode. A script can change from executable to non-executable without changing the blob containing its bytes. `fingerprint` incorporates the selected files, execution definition, relevant harness files, declared tools and data versions. The planner also supplies the host environment description and any worktree-local configuration hash. A missing tool version or unpinned data dependency makes the digest partial. Gate marks such a digest with a trailing `?`.

The scheduler needs the same equality rule when searching previous results and when attaching to outstanding work. The revised `workKey` places the rule in `src/policy.ts`. The following is its essential TypeScript, with descriptive variable names.

```ts
const scope = keyBy === 'tree' || demand.inputs.endsWith('?')
  ? tree
  : null

const key = JSON.stringify([
  demand.family,
  demand.variant,
  demand.arch,
  demand.inputs,
  scope,
  Object.entries(demand.params ?? {}).sort()
])
```

A partial digest contains useful information. Replacing that digest with the tree name would forget every known dependency as soon as one tool version became unknown. Keeping the digest and adding tree scope preserves both constraints. The item name then selects a result within the work key.

| Inputs for otherwise identical work | Can the keys match? | Reason |
|---|---|---|
| The same complete digest on different trees under input-based reuse | Yes | Only unrelated files may have changed. |
| The same partial digest on different trees | No | The tree is part of the key. |
| Different partial digests on one tree | No | The known inputs still differ. |
| The same files on x64 and ARM64 | No | Architecture remains explicit. |
| The same command family with different parameter values | No | The parameters describe different work. |

Equal keys make reuse possible. The scheduler still checks item membership, age, audit policy and whether evidence was eligible for reuse. Under the service's reuse policy, evidence expires after seven days and the PR audit samples 5% of eligible required items proven on another tree. Those values describe the configured policy in this revision. This investigation did not tune them.

### Local execution has a different ownership rule

A persistent service must recover running jobs when its host connection returns. Its executor scans job directories and reports jobs that have not yet been collected. The driver reconciles those identifiers against its scheduler state. If an executor reports work that the service no longer owns, the service can ask it to stop that work.

Two independent local invocations each start a scheduler with their own state. If both use the same recovery directory, the second can discover the first invocation's jobs and decide that none belongs to it. During development three test files exhausted their attempts. The job directories contained stop records, including a SIGTERM. Those records showed interruption but did not identify the sender. Source inspection exposed the ownership error independently of that attribution.

The first correction disabled takeover for a fresh executor. This protects other jobs from the new process but still leaves its own jobs visible to a recovering executor. The final design places local jobs in `gated/local-jobs` and service jobs in `gated/jobs`. A fresh local executor neither claims the service owner file nor announces another invocation's jobs. Both log display and evidence assembly receive the selected location. The test for a fresh executor creates a job belonging to another invocation explicitly and examines the initial list it announces.

## 8. Turning host reports into evidence

A host can tell the service that a test passed before the system knows whether the job read an undeclared input. Consider a suite that claims to use only package A but reads a generated file from package B. If Gate reused the pass after B changed, the new program could be judged using evidence from the old one. The validity of cross-tree reuse depends on the check performed at job end.

`Remote.event` handles a stream of item messages. It parses the runner record and keeps the first line for each item in a job. A reconnecting executor can send earlier lines again. The service retains a per-job map for membership checks, appends the accepted observation to the job's line file and offers the raw observation to the recorder. None of these operations alone assigns a result to the requesting consumer.

At job end `Remote.vet` checks the conditions under which the lines were obtained. For a job subject to input enforcement, a traced run that respected the declaration can supply results. A read outside the declaration causes the driver to record failures explaining the offending paths. When the requisite enforcement evidence is missing, the driver can discard the lines and the scheduler can arrange another attempt. A suite with an explicit reason it cannot be enforced follows the wider input policy for that case.

```mermaid
sequenceDiagram
    participant H as Host executor
    participant R as Remote driver
    participant S as Scheduler
    participant C as Waiting client
    H->>R: Report one item
    R->>R: Keep first line for this job and item
    C->>R: Request status
    R->>S: Read outstanding item assignments
    R-->>C: Return activity and provisional counts
    H->>R: Report job end and enforcement facts
    R->>R: Vet the evidence
    R->>S: Deliver job end and accepted outcomes
    S->>S: Update consumers and outstanding items
    C->>R: Request status while other work continues
    R->>R: Judge newly settled demands
    R-->>C: Return actionable findings
```

A stopped job and a failed test are also different facts. The scheduler can retain valid completed items from a stopped attempt, retry outstanding work or remove a consumer that cancelled. Sharing makes the consumer relation essential. A job may still be needed by a second request after the first detaches. In the opening example, a request cancelled before delivery had no credited outcomes even though the service had already received lines.

### Assemble only the evidence a demand received

`DemandState` holds the demand specification, the outstanding `awaiting` map, the `results` map and the deferred items. A result can refer to a job that ran for this request, one it shared or an older job that proved the item. Iterating over jobs created for this request would miss the latter two categories.

The extracted `demandRecords` function in `src/evidence.ts` starts with the consumer's accepted results. The driver supplies lookups for a job's item line, end record and log directory. This lets the same assembly code work with local and remote job locations.

```text
for each (item, result) in demand.results:
    locate the job identified by result.job
    retain that job once
    count unreported items against their contributing job
    if its accepted line for this item exists:
        append the line

return the submitted suite and strength,
       original item count and deferred count,
       selected lines and contributing job ends
```

The original item count is crucial. If a runner was supposed to report thirteen items but wrote only twelve lines, a record assembler that used the observed length as the expected count would erase the failure. `judgeDemand` computes missing work from the original count, observed lines and permitted deferrals. It also examines job exits and the distinction between a listed suite and a single item carrying a whole suite's records.

This extraction makes three responsibilities independently reviewable. The driver knows how to retrieve facts. The scheduler knows which result each consumer received. The judge knows what those results imply under the suite definition. An analyst can change the representation of a log location without changing the pass criterion.

## 9. Computing a live view without changing scheduling

The driver has the reported lines. The scheduler has the current associations between outstanding items and jobs. The live view is a query over these two data structures. A second stream of progress events would have to reproduce the effects of attachment, retry, detachment and cancellation. Reading the existing state avoids maintaining a second account of those transitions.

For a request, let `A` be the set of distinct pairs `(job, item)` still present in its demands' waiting maps. Let `L` contain pairs for which the driver has received a line. Let `R` be the set of running job identifiers. Then the provisional count is the number of pairs in `A` that belong to `L` and whose job belongs to `R`. A queued job contributes to the queued count but cannot contribute a provisional report.

The implementation in `progressOf` uses sets to keep a job or pair from contributing twice. This sketch omits the fields used to label allowed failures in the existing status display.

```text
for each demand in the request:
    for each (item, job) in demand.awaiting:
        if job is queued:
            add job to queued
        if job is running:
            add job to running
            if a line exists for exactly (job, item):
                add (job, item) to observed

    if demand is settled and relevant and its rules are available:
        judge its assembled records once
        keep the first failing reason, if any

return sizes of running, queued and observed, plus findings
```

The count can decrease. A job that ends can convert provisional reports into assigned outcomes. A job whose enforcement check invalidates its lines can lose all of them. Detachment can remove a whole group of pairs at once. Adding the provisional count to the outcome count would imply a guarantee the driver cannot yet give.

The original client calculates the displayed number of outcomes as `items.total − items.pending`. For the required-only examples in this report the arithmetic is straightforward. For a budgeted request, deferred items also leave the waiting map. Inspect `items.deferred` and the ledger before treating that subtraction as a count of executed tests.

Here is an actual line from the local run on tree `386acc93aa60081f`, broken across lines for readability. The typecheck had a result and a large test job was still running.

```text
[1:00] r1: 1 of 30 items have an outcome;
1 job running, 0 queued, 27 provisional item reports in running jobs;
under a minute more (configured times: no run of these suites measured yet;
some of its jobs have run past their estimates)
```

The older display conveyed the one assigned outcome. The new display also identifies a running job with 27 reports. The final request passed in 76 seconds. This observation demonstrates an improvement in what the user can see. It gives no evidence of a reduction in execution time.

### From a settled demand to one warning

`Remote.status` first asks the scheduler for its ordinary request view. It adds progress only while the request is active. `progressOf` skips demands with outstanding items, diagnostics and named suites whose original definition is missing. It calls `judgeDemand` on a settled demand and retains the first failing reason. A weak map keyed by the demand object retains the evaluation for repeated status calls without making it permanent scheduler state.

A waiting client checks on attachment and then on its existing minute interval. A set keyed by request identifier and demand position suppresses duplicate warnings for that waiter. An explicit `status` command has a fresh set, so a developer joining later can still see the reason. The example below illustrates the message shape using abbreviated names. It is not a historical message emitted for r4943.

```text
r42 still active. test/example@x64 failed by submitted rules. 12 passed, expected at least 13
npm run gate -- log r42 test/example@x64
```

The calling path matters for cost. The incremental work for the activity counts is a traversal of outstanding associations with job and line-map lookups. Evaluating a newly settled demand can require reading its accepted records. Subsequent polls reuse its result. The existing scheduler view still traverses results and can carry a list of failures. The change avoids downloading the full demand records on each active status request when the progress field is present. It does not make the entire operation constant time.

Polling limits the benefit. An early warning can arrive on the next successful poll after settlement, or the entire request can finish first. There is no guaranteed one-minute upper bound because a slow server or connection can delay a reply. The warning changes neither exit status nor cancellation policy. A future push mechanism would need a separate decision about delivery and resumption. The current implementation answers the immediate question with the status API the client already uses.

## 10. Preserving the answer after the jobs disappear

A database that records every item can still omit the answer to the user's question. In r4567, querying `requests.verdict` produced `fail`. The archived client output said `PASS`. An analyst trying to reconstruct the explanation months later needs to know the expectations submitted with the run and the set of results assigned to each demand. Neither a count of failed rows nor today's suite definition is a reliable substitute.

The previous schema already recorded the scheduler's decision. That decision is useful. `Scheduler.failed` scans non-diagnostic demands for failure, timeout or a flaky result. `Scheduler.settle` can also classify a request as incomplete when an item has an error or did not run. The request state records whether work completed, was cancelled or was superseded. These facts describe how the scheduler concluded its work.

The function `judgeRequest` answers a different question. It evaluates each demand, using the submitted suite definition by default. All relevant demands must satisfy their expectations. For the dashboard and recorder, `submittedVerdict` checks first that every named suite has its submitted definition. If one is absent, the historical answer remains unknown. Running `wait --as-configured` later asks whether the old evidence would meet today's configuration. That is a legitimate new query that must leave the original decision unchanged.

### A small schema change with two independent meanings

Schema 5 adds a table named `judgments` with a composite primary key. The server identifier is necessary because a fresh state directory can issue request identifiers starting at r1 again. The historical snapshot actually contained two r1 requests under different server instances. A query that joined by request number alone could silently return a verdict from a different run.

```sql
CREATE TABLE IF NOT EXISTS judgments (
  server TEXT NOT NULL,
  request TEXT NOT NULL,
  verdict TEXT NOT NULL,
  PRIMARY KEY (server, request)
);
```

When a non-interim report reaches state `done`, the driver asks the optional recorder to store the submitted decision. The recorder invokes the evaluation inside its guarded write path. The dashboard calls the same submitted-only function. A second implementation of suite rules in SQL would have to reproduce minimum counts, allowed failures, process outcomes, deferred items and input enforcement. It would also have to change whenever the client judge changed.

The following query preserves requests for which there is no submitted decision. An inner join would hide those requests and give a misleading impression of completeness.

```sql
SELECT r.server, r.id, r.state, r.config_hash,
       r.verdict AS item_verdict,
       j.verdict AS submitted_verdict
FROM requests AS r
LEFT JOIN judgments AS j
  ON j.server = r.server AND j.request = r.id
ORDER BY r.submitted_at DESC;
```

A null value in the last column means the recording contains no submitted decision. Consult the state and recording history. A cancelled or superseded request has no ordinary final decision. An older imported row can lack the original rules. A recorder can fail independently. The schema upgrade creates the new relation without inventing rows for historical runs. In particular, the account of r4567 here rests on the saved ledger. Opening an old database with the new writer cannot recreate that ledger by itself.

The regression test constructs a request with a permitted corpus failure, a failing diagnostic and a final required item. It checks that the two earlier demands produce no premature request failure warning, then verifies the pair `('fail', 'pass')` in the joined rows. A separate test opens a schema 4 fixture and verifies that the existing item verdict survives while the new field remains null. The in-process `--here` driver has no SQLite recorder. These database tests use an isolated driver and temporary files.

## 11. Measuring the implementation with Gate itself

The implementation provided a second set of observations after the original database snapshot. This time the question was whether two requests for the same Gate inputs really did share work, and how to explain the very different durations that appeared on the terminal.

The shared configuration normally runs Gate's workspace tests and typecheck on x64. A ticket-local definition used `g.suite.replace` to exercise both suites on ARM64 as well. The temporary link was removed after verification. The shared defaults did not change. The planned scope contained four demands, all of which the selected checkpoint covered.

The initial remote checkpoint, r5275, exposed the invalid JSON in the new manifest test. A replacement, r5281, superseded it after the fixture was corrected. A later test, r5444, validated the corrected code through the development event. Only ticket files differed between the latter two submissions. Their whole-tree identifiers differed, but the relevant inputs were the same.

| Request | Event | Tree | Wall time | Run | Shared | Already proven |
|---|---|---|---:|---:|---:|---:|
| r5281 | checkpoint | `94eacaab398633f5` | 18:53 | 60 | 0 | 0 |
| r5444 | test | `5bb2a5dd3721fd15` | 2:17 | 0 | 30 | 30 |

Both passed on both architectures. Read the counts from the perspective of each request. The checkpoint was the original consumer of the x64 work. The later test attached to those jobs. The ARM64 results were already available. No new physical job was needed for the later test.

### Reconstruct the intervals before interpreting the estimate

The table below uses physical jobs as rows. Queue time starts when the job enters the scheduler. Time to first report and execution time both start when the job starts. The first-report interval is part of execution and must not be added to it.

| Job | Work | Queue, seconds | First report after start, seconds | Execution, seconds |
|---|---|---:|---:|---:|
| j5283 | ARM64 tests | 0.008 | 41.121 | 91.189 |
| j5285 | ARM64 typecheck | 91.199 | 10.518 | 10.518 |
| j5282 | x64 tests | 1,021.267 | 52.589 | 105.868 |
| j5284 | x64 typecheck | 1,127.138 | 6.326 | 6.326 |

Start with the x64 tests. Their queue time consumed about 90.1% of the checkpoint's 1,133.464 seconds. The job then ran for 105.868 seconds. Its first report appeared about halfway through execution. The x64 typecheck finished last. Adding its own queue and execution intervals gives `1,127.138 + 6.326 = 1,133.464` seconds, exactly the measured request duration to the precision recorded. Adding all four queue times would account for some of the same time several times.

Both requests finished at the same recorded millisecond. Their submission times differ by 996.197 seconds. The following reconstruction places both requests on the checkpoint's clock. Durations are in seconds relative to the start of r5281. It shows why a request can finish in less time than one of its jobs spent waiting.

```text
    0.000   r5281 accepted
    0.008   j5283 ARM64 tests start
   91.197   j5283 ends
   91.199   j5285 ARM64 typecheck starts
  101.717   j5285 ends

  996.197   r5444 joins, reusing the completed ARM64 items
1,021.267   j5282 x64 tests start for both requests
1,073.856   j5282 first item recorded
1,127.135   j5282 ends
1,127.138   j5284 x64 typecheck starts
1,133.464   j5284 ends and both requests finish
```

The later request existed for 137.267 seconds. It experienced only `1,021.267 − 996.197 = 25.070` seconds of the x64 test job's queue. The earlier request experienced the entire interval. A dashboard that copies the job's full queue time onto each consumer would assign the second request almost seventeen minutes of waiting before it existed.

More generally, let a consumer wait for one job over the interval from attachment to detachment. The queue delay experienced by that consumer is the duration of the intersection of its waiting interval with the job's queue interval. If both intervals have known endpoints, the computation is short.

```text
start = max(attached_at, queued_at)
stop  = min(detached_at, started_at)
experienced_queue_time = max(0, stop - start)
```

Here we know when the second consumer joined from the request history and the submission that shared the work. The `job_requests` table records associations, without a general timestamp for each attachment and detachment. Applying that formula to arbitrary retries or later attachments requires more evidence. The calculation is exact for the reconstructed interval above. It is not a general estimator from the association table alone.

### Why the forecast changed

At elapsed 16:06 the checkpoint client estimated about two hours and 45 minutes remaining. After the development request joined, the checkpoint's 17:08 update estimated about two minutes. The test client also estimated about two minutes on submission. The estimates were made at different moments. The new request had a different event class, and both requests now depended on the same pending jobs.

Gate schedules jobs using priority, age, requester share, resource requirements and available host capacity. A development test and a checkpoint enter at different ranks. A host can have spare processor capacity yet be unable to admit a job because of planned memory use. An urgent request can also change the priority of work it shares. The forecast depends on the scheduler's model of these conditions and on the workload at the instant of the query.

These observations do not establish how long the checkpoint would have taken without the later request. There is no execution of that alternative under identical load. The defensible conclusions are narrower. The two requests shared the same physical work. The later request observed a shorter portion of its lifetime. The revised forecast was much closer to the finish. The comparison supplies no reason to submit duplicate requests to influence the queue.

### Reproduce the job accounting

The second query in the feedback ticket reconstructs job timings on the installed schema. This version restricts the result to the two successful requests. The host recorded its own job identifier under a server instance. Keep that server key in every join.

```sql
SELECT r.server, r.id AS request, j.id AS job, j.suite, j.arch,
       j.started_at - j.queued_at AS wait_ms,
       min(i.at) - j.started_at AS first_report_ms,
       count(i.item) AS reports,
       j.ended_at - j.started_at AS run_ms,
       r.finished_at - r.submitted_at AS request_ms
FROM requests AS r
JOIN job_requests AS x
  ON x.server = r.server AND x.request = r.id
JOIN jobs AS j
  ON j.server = x.server AND j.id = x.job
LEFT JOIN items AS i
  ON i.server = j.server AND i.job = j.id
WHERE r.server = '0cfb9f' AND r.id IN ('r5281', 'r5444')
GROUP BY r.server, r.id, j.id
ORDER BY r.id, j.arch, j.suite;
```

Expect six association rows for four physical jobs. The two x64 jobs appear under both requests. Deduplicate by `(server, job)` before summing physical execution or processor time. Keep the associations if the question is which requests benefited from a job. Reused ARM64 proofs do not create new ARM64 jobs for r5444. This is also why a report count from this SQL query cannot replace the per-item membership check in the live driver.

## 12. Investigating the next slow check

Begin with the decision that depends on the result. If the question concerns one suspected regression, identify its suite and architecture. If the question concerns whether a branch is ready, identify the tree, configuration and coverage the branch needs. These questions can refer to the same request and require different evidence.

For an accepted request the commands below read the current view, the reasons outstanding jobs are waiting, the relevant logs and the final decision. Replace `ID` and the suite selector with those of the actual request. Use a single waiter for completion. Consult the other commands when a specific observation needs an explanation.

```sh
npm run -s gate -- status ID
npm run -s gate -- explain ID
npm run -s gate -- log ID test/tools/gate@x64
npm run -s gate -- wait ID
```

A missing request identifier changes the investigation. Check the client's connection and submission output first. An empty list of failed outcomes can also be correct while a job is running. The log command is scoped to work associated with the request's results. The status display and the explanation of outstanding work answer the earlier question of whether the job has started.

| Observation | Check next | What remains unknown |
|---|---|---|
| Jobs queued, none running | Read resource and dependency reasons in `explain`. | How long the current occupants will actually run. |
| Running job, no reports | Identify whether the job reports per item or once at the end. | Whether an individual test has made internal progress. |
| Provisional reports, few outcomes | Look for the end of the contributing job and its enforcement evidence. | Which lines will be accepted and delivered. |
| A settled failure warning | Read the named suite log and compare the submitted tree with the current checkout. | Whether a later edit already fixed the cause. |
| A PASS with failed item rows | Check submitted minima, allowed failures and the ledger. | Whether a different configuration would accept the same records. |
| A cancelled or superseded request | Find the replacement tree and who still depended on the work. | Whether the replacement covers the same obligations. |

### What the project changed and what remains to measure

The refactoring order followed the dependencies of the evidence. First establish an identifiable tree and an explicit equality rule for sharing. Then extract how a demand obtains its records. With these in place, the status view can ask what the consumer is waiting for and the recorder can call the existing judge. The scheduler remains responsible for transitions. The changes did not require a second scheduler, a separate progress service or a SQL implementation of the verdict rules.

During the original implementation the two-architecture checkpoint and test passed with 285 checks and five skips per architecture, plus the typecheck. The local run demonstrated the new progress text. The database tests demonstrated the new relation and the distinction between a raw failure and a submitted pass. The remote runs used the installed service and the submitted test tree. They demonstrated host publication, execution and sharing. They did not exercise an upgraded production recorder.

Three measurements would be useful after deployment.

- Record the first settled, actionable finding and the first client display of that finding. Their difference measures notification delay. The interval from display to the next corrective action is a separate observation.
- Measure the cost of active status calls on requests with tens of thousands of items. Separate time spent traversing pending associations, constructing the existing failures list and evaluating newly settled demands.
- Compare forecast changes with actual admission and completion times. Record a new consumer joining a job, the job's blocking reason and its priority at each observation. This would help distinguish a changed workload from an error in a duration estimate.

The opening request can now be described without ambiguity. Two physical jobs executed. One reported 39 items. The requesting consumer detached before delivery. There was no final submitted verdict. A useful display preserves each of those statements, because each supports a different engineering decision.

## Sources and reading order

The project lives at `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. The source links below pin [Gate PR #103](https://github.com/go-go-golems/compiler-toolkit/pull/103) at `5c5aa81`, after the upstream workspace coverage changes were integrated. The original implementation worktree was `compiler-toolkit-wt/gate-core`. Its two implementation tickets preserve the development history. The PR worktree is `compiler-toolkit-wt/gate-evidence`. The Gate driver and scheduler code agree between those worktrees. The recorded plans and planner tests in the PR also incorporate the newer workspace definitions.

### Implementation

Read these files in the order a request encounters them. Paths in the left column are relative to `tools/gate` except for the repository policy.

| Source | Question to take to the code |
|---|---|
| [`.gate.d/90-events.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/.gate.d/90-events.ts) and [`src/plan.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/plan.ts) | Which demands does this event create, and which are mandatory? |
| [`cache.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/cache.ts), [`select.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/select.ts) and [`roots.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/roots.ts) | Which Git objects and paths describe the submitted change? |
| [`src/deploy.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/deploy.ts) | At what point can a host see the completed tree? |
| [`inputs.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/inputs.ts), [`src/inputs.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/inputs.ts) and [`src/policy.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/policy.ts) | What is known about the inputs, and what restricts reuse? |
| [`src/scheduler.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/scheduler.ts) | Which demand is awaiting each item, and when does a request settle? |
| [`src/hostd.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/hostd.ts) and [`src/remote.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/remote.ts) | Who owns a job, and how does its end affect its reports? |
| [`src/evidence.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/evidence.ts) | How do `demandRecords` and `progressOf` select different subsets of the same work? |
| [`verdict.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/verdict.ts) and [`src/verdict.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/verdict.ts) | Which rules judge a runner, a demand and a request? |
| [`src/cli.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/cli.ts) and [`src/server.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/server.ts) | What does a waiting client receive and when does it print? |
| [`src/db.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/src/db.ts) and [`docs/db.md`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/docs/db.md) | Which facts survive after live state is pruned? |
| [`test/db.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/test/db.test.ts), [`test/remote.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/test/remote.test.ts) and [`test/cli.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/tools/gate/test/cli.test.ts) | Which cases exercise shared subsets, duplicate lines, permitted failures and late readers? |

### Recorded evidence

The [original session study](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-GATE-TRACE-001--how-claude-and-codex-use-gate/analysis/01-gate-feedback-and-progress-in-claude-and-codex-sessions.md) is local to the original checkout. Its sibling `sources/` directory contains `anchors.csv`, `window.csv`, `jobs.csv`, `blocks.csv` and `summary.txt`. The ticket's `scripts/` directory holds the go-minitrace extraction and the database queries. The study used `a4ece2a` as a source-reading baseline. Historical requests had their own submitted trees.

The [core design](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-CORE-001--gate-core-and-evidence/design-doc/01-intern-design-and-implementation-guide.md) and [core diary](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-CORE-001--gate-core-and-evidence/log/01-implementation-diary.md) document the capture, transfer and local recovery changes. The [feedback design](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-FEEDBACK-001--gate-progress-and-judgment/design-doc/01-intern-design-and-implementation-guide.md) and [feedback diary](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-FEEDBACK-001--gate-progress-and-judgment/log/01-implementation-diary.md) document the warning comparison, test results and deployment boundary.

Three queries support different investigations. [Compare submitted judgments](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-FEEDBACK-001--gate-progress-and-judgment/scripts/01-compare-judgments.sql) requires schema 5. [Reconstruct the checkpoint](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-FEEDBACK-001--gate-progress-and-judgment/scripts/02-checkpoint.sql) includes the superseded request and the two successful runs. [Measure queue overlap](https://github.com/go-go-golems/compiler-toolkit/blob/5c5aa815175b3094370bffdfbde337ac4d46a4a7/ttmp/2026/12/13/CTK-GATE-FEEDBACK-001--gate-progress-and-judgment/scripts/03-consumer-times.sql) gives the original timestamps used in section 11. The last two queries refer to the recorded server instance.

### Related project reports

The [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive|original planner and scheduler study]] explains how the repository came to share work across requests. The [[PROJECT REPORT - compiler-toolkit - gated's Job Database - Every Job's CPU and Memory in SQLite, and Jobs That Use a Third of the Threads They Are Given - A Technical Deep Dive|job database report]] develops the resource measurements. The [[PROJECT REPORT - CTK-044 Gate Throughput - Arch Narrowing, Lent Test Cores, Elastic Growth and CPU Pressure on the Gate's CPUs - A Technical Deep Dive|throughput study]] describes how the service allocates cores under competing demand. Read those accounts alongside the consumer timings here to distinguish a change in host utilization from a change in the time a particular developer experiences.
