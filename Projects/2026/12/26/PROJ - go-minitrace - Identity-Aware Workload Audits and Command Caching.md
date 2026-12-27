---
title: "go-minitrace: Identity-Aware Workload Audits and Command Caching"
aliases:
  - Minitrace workload audit implementation report
tags: [project, go, sqlite, transcript-analysis, performance]
status: implemented-pr-open
type: project
created: 2026-12-26
repo: https://github.com/go-go-golems/go-minitrace
---

# Identity-aware workload audits and command caching

A transcript analysis tool can give a precise-looking answer to the wrong question. It can count repeated usage records as independent model responses, interpret a process-status check as another test execution, or sum concurrent waits as if they were sequential working time. This project extended go-minitrace to make these distinctions visible and to avoid rebuilding its analysis database for every JavaScript command.

The implementation is in [PR #37](https://github.com/go-go-golems/go-minitrace/pull/37), with source commit `33a1592` and documentation commit `f31ca44`. It was validated against synthetic fixtures and a frozen development-session corpus. This report explains the implemented mechanisms, the observed results, and the boundaries of the conclusions. It contains no native transcripts or private command-result dumps.

> [!summary]
> - Provider response identity, not transcript-row count, determines response usage.
> - Command runtimes now select persistent caching without changing standalone library defaults.
> - Workload reports distinguish response counts, purpose classifications, summed elapsed time and interval unions.
> - Evidence can identify an inadequate test or incomplete integration without establishing intent or a causal effect of model settings.

## 1. Start with the records being counted

A session is one recorded conversation. A turn is a normalized conversation record. A provider response is one model response identified by the provider. These are not interchangeable units: one response can appear in several transcript records as content and usage information accumulate.

Suppose response A first reports 40 output tokens and later reports 80. Response B reports 80. Summing records gives 200. Grouping identical usage tuples also fails: A and B happen to have the same final output count, but are independent responses. The correct total is 160, obtained by grouping by response identity and taking the largest cumulative value within each group.

```text
response A: output 40, then output 80
response B: output 80

response usage = max(40, 80) + max(80) = 160
```

This implementation applies that rule independently to input, output, cache-read and cache-creation tokens. It assumes the provider's repeated fields represent cumulative accounting for the same response. It does not claim that component-wise maxima reconstruct a single original record: the maximum of each field can come from a different record.

The Claude adapter preserves the original turn usage and adds response-level deduplication to aggregate accounting. Keeping both matters. A reader investigating a conversion error still needs the original values; a workload report needs the response total. Correcting the aggregate must not erase the evidence used to compute it.

The relevant code is `pkg/adapters/claudecode/convert.go`, particularly `claudeTurnMetadata` and the response-usage aggregation. `usage_identity_test.go` supplies focused examples. The metadata includes native message, record and request identity, both raw effort fields, and the resolved historical effort value. The per-turn field takes precedence when present; effort is not inferred from response length.

## 2. How the analysis reaches SQLite

An adapter converts a provider-specific source into a normalized `.minitrace.json` archive. The database layer imports archives into tables such as `sessions`, `turns` and `tool_calls`. Query commands select the relevant columns and aggregate the results in SQL or JavaScript.

```mermaid
flowchart TD
    A[Provider transcript records] --> B[Claude adapter]
    B --> C[Normalized archive with native metadata]
    C --> D[Source fingerprint and cache lookup]
    D -->|miss| E[SQLite materialization]
    D -->|hit| F[Existing SQLite database]
    E --> G[Read-only query runner]
    F --> G
    G --> H[JavaScript workload aggregation]
    H --> I[Usage, intervals and review candidates]
```

The SQLite schema makes common fields available directly while retaining framework-specific metadata. The workload command extracts `message_id` and `reasoning_effort` from each turn's stored JSON. It executes four evidence queries: session descriptions, assistant usage, tool calls, and user instructions. A query must finish without error or row truncation before its results are accepted. A partial evidence table must not silently become a complete-looking report.

The embedded command lives in `pkg/minitracecmd/core/workaudit/workload.js`. Its command declaration integrates with the existing structured-command catalog. The CLI exposes options through the command runtime, rather than requiring each analysis script to build its own argument parser.

## 3. Why the JavaScript path repeatedly imported data

The initial investigation used examples that called `mt.db()` without an explicit cache policy. This is a sensible standalone-library default: a host embedding the runtime should not unexpectedly write persistent analysis databases. It was a poor default for repeated CLI commands over the same large archive set.

The SQL command path already used caching. The JavaScript command path constructed a fresh in-memory database. Identical input files therefore led to repeated conversion or import work even when the SQL itself was unchanged.

The fix separates host policy from builder policy. `RuntimeSettings` now carries command cache settings. `NewDBBuilderWithRuntime` applies them when supplied, while a standalone builder retains its original non-persistent behavior. A script can still select a different policy explicitly.

```javascript
const mt = require('minitrace');
const db = mt.db()
  .sources(mt.sources().runtimeArchives().build())
  .import({autoConvert: true, strict: true})
  .limits({maxRows: 200000, maxCellBytes: 20000})
  .build();
try {
  // Execute evidence queries and build the report.
} finally {
  db.close();
}
```

The same script consequently behaves according to its host's explicit policy. A CLI can default to automatic persistence; a different embedding can choose memory or no persistence. The policy is visible through runtime settings and `cacheInfo()`, not hidden in a global environment-dependent decision.

The implementation crosses four boundaries:

- `cmd/go-minitrace/cmds/query/runtime_section.go` defines CLI fields.
- `command_runtime.go` and `js_runtime.go` translate those fields into execution settings.
- `pkg/minitracejs/module.go` constructs builders for the current runtime.
- `pkg/minitracejs/db_builder.go` performs fingerprinting, cache selection and materialization.

## 4. A cache hit must still mean the same input

A persistent analysis cache is only useful if its identity reflects the data and conversion semantics. This change retains content fingerprinting. It does not replace it with modification-time checks or assume that a file path denotes immutable bytes.

Changing native conversion semantics also changes what the cached database should contain. The automatic-converter version was therefore bumped in `pkg/minitracedb/cache.go`. Otherwise the new binary could reuse a database produced by the old converter, which did not preserve the new identity and effort metadata.

There is a separate boundary for already-normalized archives. A version bump cannot invent metadata absent from an archive. Users with old converted files must reconvert from native sources to obtain exact response identities. The workload command retains an explicitly disclosed adjacent-usage heuristic for those archives; exact and heuristic row counts are reported separately.

This distinction generalizes to any derived-data cache. Invalidation can ensure that a computation runs again. It cannot recover information discarded before the computation's input was written.

## 5. Measure the work that caching removes

A single command duration does not explain whether a cache change helped. The implementation adds per-handle diagnostics for fingerprinting, import/materialization, total construction, query count and query execution time. The relational execution path contributes to query timings as well as direct query methods.

Construction time contains fingerprinting and import time. These are nested measurements, not independent values to add. Diagnostics are emitted on stderr when requested so that JSON output remains machine-readable.

One controlled cold/warm pair over the frozen corpus produced:

| Measurement | Cold command | Warm command |
|---|---:|---:|
| Total wall time | 83.39 seconds | 14.17 seconds |
| Database construction | 71.04 seconds | 1.85 seconds |
| Import/materialization, included above | 69.24 seconds | 0 seconds |
| Fingerprinting, included above | 1.81 seconds | 1.85 seconds |
| Four SQL queries | 5.43 seconds | 5.40 seconds |
| Peak resident memory | about 3.18 GiB | about 1.48 GiB |

The end-to-end ratio is about 5.9. The explanation is narrower and more useful than the ratio: warm execution eliminated materialization, while input hashing and query execution remained. A later run of the rebuilt binary reproduced all non-timing audit data; its query timing differed. This was one measured pair, not a claim about all future workloads or machines.

## 6. Give a response a well-defined date

A day-bounded report needs a membership rule. Filtering transcript rows by timestamp and then deduplicating is not equivalent to grouping full responses first and selecting those whose first record lies within the day.

The final command uses the latter rule:

```text
for each response identity:
    timestamp = earliest observed response record
    usage = component-wise maximum across all response records

include response if since <= timestamp < until
```

The observed corpus initially yielded 18,861 responses under record-window membership. Two had started just before midnight and continued into the day. Under first-response membership, the final count is 18,859. The difference accounts for 2,191 output tokens. The preliminary number was not silently replaced: the report retains the boundary explanation and independent reconciliation.

The final component totals were 39,810 uncached-input tokens, 26,364,579 output tokens, 4,727,081,390 cache-read tokens and 147,510,488 cache-creation tokens. Native identities covered all final assistant rows used in the exact accounting. Naive repeated-record output accounting had been inflated by about 2.65 times.

These are usage quantities, not an invoice. The report's optional weighted index uses explicitly stated coefficients and is labeled as an input-equivalent sensitivity measure. It is not presented as monetary cost.

## 7. Tool duration is not process lifetime

A tool call begins when the harness invokes a tool and ends when it records a result. Its elapsed duration can contain permission handling, resource waits, execution and sleeping. If the tool detaches a process and returns early, later process execution may not belong to that first tool interval at all.

The workload command reports both the sum of measured tool durations and the union of their timestamped intervals. Two workers that each wait for ten overlapping minutes contribute twenty worker-minutes but at most ten elapsed minutes to the union.

```text
sort intervals by start
extend the current interval while the next start <= current end
otherwise add the finished interval length and begin a new one
```

Blocked calls do not contribute execution intervals. Missing or invalid durations remain unknown instead of becoming zero. Tool emission must occur inside the selected window; its duration is clipped at the window's exclusive end. That rule is stated separately from response membership.

A project-specific parser independently examined committed laptop run logs. Seventy complete timestamp pairs established 6.8603 hours of recorded validation occupancy. This is a lower bound that includes setup. It is not added to the tool union: the two measurements overlap and describe different observations.

## 8. Classification needs explicit uncertainty

A command mentioning a test is not necessarily executing it. An early classifier treated a process-status query containing a test-runner name as a new test. The corrected implementation removes simple inspection segments before runner matching and checks script-authoring patterns before test patterns.

The remaining classifier is still heuristic. Compound shell commands, remote wrappers and generated scripts are difficult to classify perfectly without executing or fully parsing them. The command therefore accepts project-specific ticket, validation and build patterns, exposes its configuration, and retains examples for review.

The full report associated roughly 24% of its weighted usage index with waiting and monitoring. That result identifies episodes worth investigating. It does not establish that the same fraction was wasted: a status read can interpret new evidence or protect a shared resource.

Similarly, a small share associated directly with validation-launch responses does not imply that testing consumed little effort. Test authoring appears under authoring, result interpretation under inspection, and waiting under monitoring. Categories describe observable operations, not an objective decomposition of intellectual work.

## 9. Completion claims require evidence, not sentiment scoring

The second embedded command, `claim-candidates.js`, identifies public completion statements and operator-feedback candidates. It excludes child-session assignments from the operator-feedback category by resolving child IDs separately. This also avoided a query that repeatedly joined large session JSON and exceeded its deadline.

A candidate is not a verdict. In the reviewed project, a permissive database substitute had accepted a request shape that the real service rejected. The tests passed without proving the integration worked. Another graphics test completed commands without rendering correct pixels. Both are concrete failures of readiness evidence.

Other records documented genuinely working runtime services and application windows. Some public statements explicitly retracted a passing result or said a feature was off. These observations do not establish deliberate deception. They show why future completion reports should link a capability to its source revision, acceptance evidence, deployed version and enabled state.

The initial implementation deliberately stops at candidate extraction. It does not turn a phrase such as “done” into a factual judgment about deployment.

## 10. Validation and what went wrong during implementation

The full Go test suite and vet passed remotely. Focused fixtures cover native identity, aggregate usage, cache behavior, interval clipping, blocked calls, polling classification and child-session claim provenance. Both the standard linter and the repository's pinned Glazed analyzer passed after one correction.

The first commit hook caught a named-return lint violation in the instrumented builder. The correction separated construction for a cache key from the explicit assignment of timing information. The hook had also repeated checks on the desk machine unnecessarily. Subsequent equivalent gates ran remotely; the final commit suppressed duplicate hooks without changing repository hook configuration.

Another operational error was copying a lint executable into a read-only copied toolchain directory. A separate writable executable directory resolved it without changing the toolchain. These were workflow errors, not reasons to repeat the complete native-data import.

The strongest accounting validation was independent reconciliation against the native source ledger. Passing synthetic tests establishes intended behavior for the tested cases. Agreement with independently computed real-corpus totals supplies a different kind of evidence. Neither replaces the other.

## 11. What a second round should add

The first round makes workload accounting cheaper and more defensible. It does not yet provide a full evidence model for accepted capabilities or detached-process lifetimes. Four follow-ups are useful:

1. Link claims to specific archive records and explicitly reviewed external evidence, preserving unresolved references.
2. Model process start, polling, waits and completion as distinct observations, scoped by session and process identity.
3. Make reusable classification profiles versioned and testable, with a real unknown category.
4. Compare matched runs only when task, acceptance criterion and measurement boundaries are compatible; preserve component usage and missing outcomes.

These should remain explicit data transformations. Inferring a deployment from a passing host test, a process exit from the last poll, or a causal model advantage from different tasks would reintroduce the same false precision this project removed.

## Source map and further reading

- [PR #37](https://github.com/go-go-golems/go-minitrace/pull/37) contains the implementation and tests.
- `pkg/adapters/claudecode/convert.go`: native metadata and aggregate usage.
- `pkg/minitracejs/db_builder.go`: cache construction and diagnostics.
- `pkg/minitracejs/relational.go`: timing on relational execution.
- `pkg/minitracecmd/core/workaudit/`: embedded analysis commands.
- `pkg/doc/work-audits.md`: CLI usage and interpretation rules.
- `cmd/go-minitrace/cmds/query/workaudit_test.go` and `workaudit_claims_test.go`: command-level fixtures.
- Ticket `MINITRACE-WORK-AUDIT`: design, detailed implementation diary and compact validation receipts.
- [[PROJ - go-minitrace - The Normalized SQLite Query Engine]] explains the database foundation.
- [[PROJ - go-minitrace Query Commands - From External Skill Repository to Embedded Binary Catalog]] explains command delivery.

The durable result is not merely a faster query. It is a clearer separation between source records, accounting identities, execution observations, classifications and claims. Each can now be questioned without discarding the others.
