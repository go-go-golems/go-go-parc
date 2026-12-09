---
title: "Playback Vault: From Tickets to Textbook Reports — A Technical Deep Dive"
aliases:
  - playback-vault deep dive
  - Playback engineering vault
  - playback-vault report
tags:
  - project
  - playback
  - documentation
  - knowledge-management
  - obsidian
  - coding-agents
status: active
type: project
created: 2026-12-09
repo: /Users/manuel.odendahl/code/tulip/playback-vault
---

# Playback Vault: From Tickets to Textbook Reports — A Technical Deep Dive

The playback-vault is a private Obsidian vault, stored as a plain Git repository, that holds the engineering knowledge produced by the Playback team. It was initialized on 10 September 2026 by importing existing notes, and by 9 December 2026 it contained 1,059 Markdown files, 374 commits, and four top-level sections with distinct jobs. This report analyzes the vault as a system: why it exists, how its parts fit together, and what design decisions make it work. The source repository is private, so this report describes the vault's structure, conventions, and measured properties rather than quoting its confidential content.

> [!summary]
> - The vault converts the byproducts of coding-agent research sessions — ticket workspaces, diaries, source snapshots, review dossiers — into durable, evidence-backed documentation that a newcomer can read without access to the original work.
> - Its core unit is a docmgr ticket workspace, imported append-only into `Tickets/`, with SHA-256 manifests, pinned source revisions, and a canonical snapshot of reconciled upstream documents.
> - Its reader-facing unit is the textbook-style project report in `Projects/`, a dated deep dive that teaches rather than logs, and a republished, link-rewritten edition of ticket research in `Documentation/`.

## Why this vault exists

Playback is an on-premises manufacturing-vision platform: it records camera video, turns live observations into durable analysis jobs, ingests factory telemetry, and serves a React application through one authenticated API boundary. A large fraction of the engineering work on it — component reviews, media-pipeline consolidation, agent-guidance experiments, dashboard redesigns — is executed by coding agents working in docmgr ticket workspaces inside the source repositories.

That workflow produces a specific failure mode. The knowledge exists, in abundance, at the moment the work happens: diaries record what was tried and why, design documents record the evidence, source registers record what was read. But it exists inside working repositories, spread across ticket directories, and it ages badly there. A ticket workspace is a good place to *do* the work and a bad place to *find* the work six months later, and a new engineer has no reason to believe that anything in a repository's `ttmp/` tree is worth reading. The vault inverts this: instead of leaving the knowledge where it was produced, it moves a complete, verifiable copy into a dedicated repository organized for reading, and adds a written artifact on top whose only job is to teach what the research found.

The vault also serves a second purpose. The same tools that make coding agents productive make review hard: sessions generate long transcripts and large diffs, and a maintainer who reviews only the result has little evidence about the cases the agent did not consider. The vault's reports are the mechanism that turns session evidence into reader-facing claims. Each report states its evidence and its limits, which is what makes it trustworthy in a way a changelog is not.

## Vault shape and scale

The vault has four top-level directories, and every file belongs to exactly one of them. The split is by role, not by topic: the same research project can appear in all four sections, in different forms.

| Section | Files | Role |
|---|---|---|
| `Projects/YYYY/MM/DD/` | 288 | Dated reports and project notes, one folder per working day |
| `Tickets/YYYY/MM/DD/` | 526 | Append-only imports of complete docmgr ticket workspaces |
| `Documentation/<Area>/` | 162 | Published editions of ticket research, link-rewritten for vault readers |
| `Research/YYYY/MM/DD/` + garden | 83 | Courses, studies, and the Software Architecture Garden |

The largest single import accounts for roughly a third of all files: ticket `PB-SYSTEMS-001`, a staged component-review programme, contributes 335 files (265 of them Markdown) to `Tickets/2026/09/12/`, including a `_canonical/` snapshot of 116 upstream documents. This is not accidental hoarding. The import exists so that a claim in a report can be checked against the exact bytes it was written from, even after the source repository changes.

There is deliberately no top-level `README.md`. The vault's entry points are the reports and the ticket indexes, not a landing page; the audience is the team that produced the work, and the table of contents that matters is the one inside each ticket's `index.md`.

## The four sections

### Projects: dated reports

`Projects/` is organized by working date, `Projects/YYYY/MM/DD/`, with one folder per day of substantial work. The file names follow four genres, chosen by what the reader needs:

| Genre | File pattern | When it is used |
|---|---|---|
| Project report | `PROJECT REPORT - <Project> - <Subtitle>.md` | A deep-dive technical analysis of one body of work, written to stand alone |
| Project note | `PROJ - <Project> - <Subtitle>.md` | Current shape, direction, and status of one repo or programme |
| Article | `ARTICLE - <Topic> - <Subtitle>.md` | Durable, reusable knowledge that should outlive its triggering project |
| Reference | `REFERENCE - <Topic> - <Subtitle>.md` | An evidence ledger or index that supports reports and articles |

Generated figures live in an `_assets/` directory colocated with the report that uses them, embedded with relative links, so a report folder is self-contained for both Obsidian and plain Git rendering.

The reports cover the full range of the team's work: media consolidation from thirty-nine ffmpeg call sites into one media package, the recording service's bug taxonomy from sixty pull requests, the agent trust boundary review with its thirty-seven review comments reduced to six root causes, a guidance experiment that ran six agent configurations against two historical assignments, HLS Kit built in phases from one design doc to fourteen reconciled tickets, camera-capacity measurements on the DGX Spark, and the dashboard DSL work in the playback UI experiments.

### Tickets: append-only imports

`Tickets/` holds complete, verifiable imports of docmgr ticket workspaces, taken at a pinned revision of the source repository. The import is append-only: existing vault notes are never modified by an import, and the imported workspace is not edited after import. The next section describes the anatomy in detail.

### Documentation: published editions

`Documentation/<Area>/` contains the reader-facing edition of completed research. For the `PB-SYSTEMS-001` component review, the Documentation edition is the same workspace — design documents, reference documents, playbook, scripts — with two differences. First, links that pointed into the source repository are rewritten to point at the vault's `_canonical/` snapshot or at verified pinned revisions, so the published edition is self-contained. Second, the `_canonical/` snapshot itself and the import manifest stay behind in `Tickets/`: a reader of the published edition follows working links, and a verifier follows the manifest into the append-only import.

The section also holds standalone handbooks, such as the agent-facing JavaScript API handbook that defines the grammar of the `pb` JavaScript API, persona-run procedures, and the layer model for judging and improving agent output.

### Research: courses and the Software Architecture Garden

`Research/` holds dated study material — structured course notes on overhead person detection and on person tracking with spaghetti diagrams — and the **Software Architecture Garden**, a long-lived study of the dashboard stack of the playback UI experiments repository.

The garden follows the structure and conventions of the go-go-parc Software Architecture Garden: each studied system receives one directory, every entry is evidence-backed with concrete files, and every pattern carries a maturity label from a shared vocabulary — **Established**, **Emerging**, **Candidate ecosystem pattern**, **Architecture debt**, **Retired**, **Open correctness obligation**. Each entry answers seven questions in a stable order: what problem is being solved, what the concrete shape is, how it is woven into the application, why it works, what goes wrong, when another project should reuse it, and what should become ecosystem guidance. The garden adds a Motivation section aimed at a reader who is new both to the pattern and to the codebase.

The garden is organized by subsystem rather than by repository, because the dashboard stack is one system with cooperating layers, and each layer receives its own folder. This decision matters: a repository-shaped garden would force every reader to know which repo a pattern lives in before they can find it, which is exactly the knowledge the garden is supposed to build.

## Anatomy of a ticket workspace

A docmgr ticket workspace has a fixed structure. The imported copy of `PB-SYSTEMS-001` shows the full layout:

| Path | Role |
|---|---|
| `index.md` | Ticket overview with docmgr frontmatter: title, ticket id, status, topics, doc type, intent, summary |
| `README.md` | Workspace map and the docmgr command sequence for working in it |
| `tasks.md` | Task list with per-task anchors, the working checklist of the ticket |
| `changelog.md` | What changed and why, with file relations |
| `design-doc/` | Design documents and architecture notes, numbered by investigation order |
| `reference/` | Reference documentation and API contracts |
| `playbook/` | Operational procedures |
| `scripts/` | Utility scripts, numerically prefixed to preserve execution order |
| `sources/` | Imported source documents: diaries, source registers, reconciliation records |
| `_canonical/` | Dated snapshot of upstream living documents at the pinned revision |
| `IMPORT-MANIFEST.{json,md}` | Machine-readable and human-readable import manifests |

Two properties of this structure carry most of its value.

First, the workspace is self-describing. The `index.md` frontmatter — `Title`, `Ticket`, `Status`, `Topics`, `DocType`, `Intent`, `Summary`, `LastUpdated` — makes every document findable by search and gives a reader the ticket's state before they open anything. The numbered files in `scripts/` (`01-boundary-experiments.mts`, `02-unit-study.config.mts`, ...) preserve the order of an investigation, which is the part of a research process that is most easily lost and most expensive to reconstruct.

Second, the import is verifiable. The import manifest records, for the `PB-SYSTEMS-001` import: 333 imported source, report, and snapshot records with SHA-256 hashes; 967 link rewrites; zero retained unresolved historical or template links. The original ticket contained 214 tracked files, including 149 Markdown documents, and the primary-reference files are preserved byte-for-byte. A reader who doubts a claim in the report can compare the evidence file's hash against the manifest, and the manifest's links against the pinned revision.

The `_canonical/` snapshot exists for a reason that is easy to miss. The component review reconciled 116 assigned living documents in the upstream repository: 57 were corrected and 59 were reviewed without changes. The vault's copy of the source repository does not exist, and the source repository keeps moving. Without a snapshot, every statement of the form "this document was wrong and was fixed" would be unverifiable within weeks. With the snapshot, the reconciliation coverage record, the per-area claim ledgers, and the corrected documents stay mutually consistent at the pinned revision. The published Documentation edition then links into this snapshot, which is what allows it to omit the snapshot itself.

## The pipeline from work to knowledge

The vault's sections are stages of one pipeline. A body of work enters at the source repositories, passes through a docmgr ticket workspace, and ends as readable documentation:

```mermaid
flowchart TD
    Repos[Source repositories: Playback, UI experiments, vision stack]
    Agents[Coding agents in docmgr ticket workspaces]
    Import[Append-only import: manifest, SHA-256, pinned revision]
    TicketEd[Tickets/YYYY/MM/DD/TICKET-ID--slug]
    Canonical[_canonical/ snapshot of reconciled upstream docs]
    Report[Projects/YYYY/MM/DD/ PROJECT REPORT]
    DocEd[Documentation/Area/ published edition]
    Garden[Research/ Software Architecture Garden]

    Repos --> Agents
    Agents --> TicketEd
    TicketEd --> Import
    Import --> Canonical
    TicketEd --> Report
    Report --> DocEd
    Canonical --> DocEd
    Garden -. studies the same systems .-> Repos
```

Each arrow is a one-way conversion with a defined purpose:

- **Work to import** captures evidence completely, at a known revision, with hash verification.
- **Import to report** interprets the evidence for a reader: it selects, explains, and states limits.
- **Import to published edition** rewrites links so the reader never hits a dead or private path.
- **Report and edition to garden** extracts the patterns that should generalize beyond one system.

The report stage is the only stage that adds judgment, which is why its genre is constrained. The next section describes that genre.

## The report genre: textbook deep dives

The vault's reports are written as textbook chapters, not as changelogs or postmortems. The conventions are visible in the most recent report at the time of writing, the agent-guidance experiment for ticket `PB-GUIDANCE-001`:

- **Foundations before implementation.** The report opens with a concrete failure — an agent that spent fifteen minutes running the wrong tests for a site-search fix — and only then introduces the experiment. The reader understands the question before the method.
- **Concrete evidence everywhere.** Assignments are specified as starting revision and historical fix of real merged pull requests, so the evaluation harness has two executable controls: the agent's submission and the known-good fix, both run against the same independent checks. A table gives the exact task matrix — two tasks crossed with six model-and-effort settings — plus a four-session calibration cohort and the reason it is excluded.
- **Mechanism, not narrative.** The instruction-routing analysis walks one real path through the router and shows why an unrelated runtime guide matched every file under the API directory: a bullet placed a whole directory in backticks, and the router correctly interpreted that as a path claim. The fix is rephrasing the bullet, not changing the router.
- **Honest limits.** The report separates the sixteen-session result set into twelve primary results and four calibration sessions, states which findings are properties of the repository inventory versus of any individual model's context, and defines what the next experiment must show before an instruction is removed.

This genre is what makes the vault's reports reusable as onboarding material. A report answers the questions an intern would ask: what is this system, why is it built this way, what breaks, how do you check it.

## History and cadence

The vault's commit history is itself evidence of how the team works:

| Month | Commits | Character of the month |
|---|---|---|
| September 2026 | 247 | Vault initialized from existing notes on 10 September; the component-review import and the first report series land; heavy docmgr activity |
| October 2026 | 100 | HLS Kit phases, Asset Studio, Factory Shots capacity studies, assistant eval |
| November 2026 | 27 | Consolidation: agent trust boundary and review-by-cause reports, recording-service synthesis, the guidance experiment |

The cadence declines while the depth per artifact increases. September's activity is dominated by imports and ticket bookkeeping; November's commits are almost entirely finished reports. This is consistent with the vault's design: the noisy, high-volume phase of research lives in the source repositories and arrives in the vault as one verified import, so vault history tracks publication, not work in progress.

## Working rules

The conventions the vault enforces, derived from its own files:

- **Append-only.** Imports never modify existing notes; historical notes are never rewritten. A dated note that supersedes an earlier one is a new note.
- **Verify at import.** Every import is pinned to a source revision, hashed, and manifest-tracked; links into the source repository are rewritten or dropped, never left dangling.
- **One report per body of work, written to stand alone.** Reports assume no access to the source repository and no familiarity with the ticket.
- **Colocated assets.** Figures for a report live in that report's `_assets/` folder.
- **Machines last.** The `.gitignore` excludes `.obsidian/workspace*.json` and cache directories; the vault is a Git repository first and an Obsidian vault second, so plain-Git rendering stays correct.
- **Confidentiality labels.** Import manifests carry a confidentiality field, and the import explicitly grants no redistribution right beyond the private archive.

## Open questions

Three questions are visible from the vault's own structure and are not yet settled in it:

- Documentation currently exists for one area (`Documentation/Playback/`). Whether the per-area edition model scales to the other ticket families — UI experiments, vision, VirtualHome — or whether the Reports themselves become the single publication surface is still open.
- The `_canonical/` snapshots are complete but static. When an upstream document changes again, the reconciliation record describes the first pass only; the vault does not yet have a convention for a second-pass reconciliation against a newer revision.
- The garden's maturity labels are applied per entry, but there is no cross-entry view of the vocabulary's distribution — how many patterns are Established versus Architecture debt — which is the summary a new reader would want first.

## Related notes

- [[Software Architecture Garden]] — the go-go-parc garden whose structure and maturity vocabulary the playback-vault garden follows.
- The vault's own exemplars are inside the private repository; the report genre described here matches the public-facing notes in this vault's `Projects/` section.
