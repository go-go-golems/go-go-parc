---
title: "Marginalia - What a program must say to somebody who cannot see it"
aliases: ["Setting up Marginalia from the help alone", "Two DeepSeek trials of Marginalia", "Testing a command line with an agent"]
tags: [project, marginalia, go, cli, documentation, agents, testing]
type: project
status: active
created: 2026-12-30
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-30T13:24-05:00
commit: c51fe02
code: https://github.com/go-go-golems/marginalia/tree/c51fe02
branch: task/first-use
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# What a program must say to somebody who cannot see it

An LLM is asked to set up a program for a large repository and to serve the result as a web page. It works on the command line. It has no browser, so it never sees the page that it is responsible for. How does it find out whether the page is good?

In our case it downloaded the page's JavaScript and read it. It took the minified code apart to learn one fact: a group of texts gets a page of its own and an entry in the navigation bar only if its settings contain a line `about:`. Without that line, its texts can be opened only from the long list of all files. The program knew this. It had no command that said so.

The program is [Marginalia](https://github.com/go-go-golems/marginalia). It shows a git repository in the browser: its texts on one side, its source code on the other, and comments beside both. A repository describes itself in a file `.marginalia.yaml`. Its main part are *collections*: named groups of texts, each with a pattern for its files. People read and ask on the page. A coding agent answers on the command line, with `marginalia comments wait` and `marginalia comments reply`. Its help is compiled in, and `marginalia help guidebook` is written for such an agent.

I wanted to give the program to somebody who works on another repository, and was asked whether its help was enough. Reading it again would not have answered that, because I know what it leaves out. So another model, DeepSeek 4.1 Flash, had to do the whole job with nothing but the help. This report is about what went wrong, what the causes had in common, and what a second trial says about the repairs.

> [!summary]
> - Most obstacles were not missing explanations. The program had an answer and showed it only in the browser, or not at all.
> - A command that looked like a question changed something: `names allow` gave a permission to an agent that wanted to see a list.
> - One slow step changed how the agent worked. It stopped using exact names because each lookup took about two minutes.
> - After the repairs, a second trial from the same start took 9 minutes instead of more than 30. That is one run each, so the number is an indication and not a measurement.

## The arrangement of the trial

The repository was a copy of F12 OS, an operating system for one laptop, with some 14,800 files. They include a diary of 301 entries, 156 tickets, a book in HTML, and large folders with code of other people.

The task had four parts: set Marginalia up so that a person finds the texts in a sensible order and the names in the source work, serve it, notice a comment that a reader will leave, and answer it. Then the agent had to write a report about every place where the program was unclear, wrong, missing, surprising or slow, with the command and its output. It was told not to look for the source code of the program and not to search the web.

```mermaid
flowchart LR
  subgraph box[sandbox]
    A[DeepSeek] -->|commands| M[marginalia]
    M --> C[copy of the repository]
    M -->|serves| P[page on port 8768]
  end
  R[script: one comment<br/>as a reader] --> P
  A --> T[transcript and report]
  T --> J[reading both,<br/>changing program and help]
```

The sandbox was made with `bwrap`. Inside, the home folder contained only the copy, so the agent could not find Marginalia's source or the settings of another repository. Memory and processor time were limited. A small script played the reader. It posted a comment on a line of a C file that uses a constant. The comment asked where this constant is defined and how large it is, and which function waits for something to happen before the next step.

The question needs the index of names for its first half and reading for its second, so it shows whether the setup was of any use.

Two records came out: the report of the agent, and the transcript of every command with its result. They differ in what they are good for. The report says what the agent noticed. The transcript also shows what it did without noticing, such as calling `grep` where a command of the program would have been better.

## A question that was a permission

In the source code on the page, each function, type or constant is a link to its definition and its uses. Such words are called *names* here, and a program that finds them is a *source of names*. Marginalia can find names by searching the text with patterns, or exactly, by running a program that knows the language, such as the compiler clang. A repository can name such a program in its settings. Opening a foreign repository must not run foreign programs, so somebody has to allow it first. The command was:

```text
$ marginalia names allow
/home/ann/sample: these may run now
  clang  **/*.c    clang, with the options from compile_commands.json
  go     **/*.go   the go command, without downloads
```

The guidebook said that this is for the person to decide. The help text about sources of names listed the same command under "Try it", with the comment `# says what may run now`. The agent read the second text, wanted to see the list, and called the command. The list appeared, and the permission was written into the user's configuration.

The comment in the help was wrong, and correcting it would have been the smallest repair. But the output has the same defect: "these may run now" is what one would expect from a command that only reports. And an agent that wants to ask a person first needs to show that person something. There was no way to get the list without granting it.

So the command now shows, and a flag grants:

```text
$ marginalia names allow
/home/ann/sample: these may not yet run
  clang  **/*.c   795 files   clang, with the options from ...
Nothing has changed. If the user agrees: marginalia names allow --yes
```

The general rule: if a command needs a decision by somebody else, the call without flags has to be the one that prepares the decision. The second trial shows a limit of it. This time the agent looked at the list first. Then it called `--yes` without asking, because it read "so that the names in the source work" in its task as the agreement. The report says so openly. A better command line makes asking possible. It cannot make an agent ask.

## A count that was true and useless

The book of this repository is 23 HTML files. The agent made a collection of them:

```yaml
collections:
  - name: Book
    files: book/ch*.html
```

Then it checked with `marginalia config`, which the guidebook recommends for this purpose:

```text
| setting         | value         | files |
| collection Book | book/ch*.html | 23    |
```

23 files, so the pattern is right. On the page, the collection was empty. Marginalia shows only Markdown as texts, and nothing in the program or its help said so. The help even said the opposite in effect: "A collection with 0 files has a wrong pattern", so one with 23 files should be fine.

The count answered the question "which files fit the pattern?". The person asks "which texts will a reader see?". Both numbers come from the same settings, and for Markdown they are equal, which is why nobody had noticed. The column `files` now counts texts, and a new column says the rest:

```text
| setting         | value         | files | note                             |
| collection Book | book/ch*.html | 0     | only in the list of files,       |
|                 |               |       | because it has no `about`; 23    |
|                 |               |       | other files fit, but only .md is |
|                 |               |       | shown as a text                  |
```

These are two separate facts. The collection is empty because its files are not Markdown. And even with texts it would have no page of its own, because `about` is missing. The second is the fact for which the agent had read the JavaScript.

The agent found a way around the missing chapters that I had not expected. It wrote a converter from HTML to Markdown and committed 24 generated files to its copy, 23 chapters and an appendix. That is far more than its task, and a person would have had to decide about it. It was a reasonable reaction to a program that silently shows nothing. In the second trial, the guidebook said that only Markdown is a text and that texts should not be converted unless the person wants it. The agent converted nothing, and named the missing book as the main gap. That gap is real, and it is the next thing to be built.

## The page as a table

Two of the repairs so far are single lines. The cause behind them is wider: everything that a reader sees was decided in the page, and only the page could tell. An agent, a script and a person in a terminal had no view of the result.

`marginalia texts` is that view. It prints the titles in the order in which a reader finds them:

```text
$ marginalia texts
| collection | title                  | path                           |
| Overview   | Sample OS              | README.md                      |
| Work log   | The first picture      | diary/2026-12-24-....md        |
| Tickets    | SAMPLE-1: Port the dock | ttmp/2026/12/24/SAMPLE-1.../index.md |
```

It is little code, because the server computes the same lists for the page. Both call `Project.Work()`, so the table cannot say something else than the page. A second implementation for the terminal would have been a new source of wrong answers.

For addresses this was not yet true. The page derived the address of a collection from its name: "Work log" becomes `/work-log`. If the program had repeated this rule in Go to print it, there would have been two rules. So the rule moved into the program, and the page receives the finished address with the settings. The review of the pull request found one place where this was forgotten. A collection can belong to git tags: with the setting `milestone: lab-`, the text `02-memory.md` shows the source as it was at the tag `lab-02`, and its address is `/lab/02-memory`. The page makes `lab` from `lab-` by cutting what is no letter or digit from the end. The program has to refuse a setting whose address is taken, and it cut only some of these characters. A prefix `api!` passed the check and led into the program's own `/api/`. There, no text can be opened. Now both cut in the same way.

With `texts`, the order of a collection became visible, and with it the next defect. The agent had written `{README,HANDOFF,AGENTS}.md` and got AGENTS, HANDOFF, README. The order was that of the alphabet, and nothing could change it. Now `files:` can be a list, and the texts have the order of the list. The agent of the first trial had tried exactly this before anything else and got an error.

## What a slow command teaches

`marginalia names check` runs the sources and says what each has found. In the first trial it worked for 173 seconds, then for 102 with fewer files, and printed nothing before the end. A silent command for three minutes cannot be told from one that hangs. It now prints a line every few seconds, on standard error, so that the table on standard output stays clean for programs.

The larger problem did not appear in the report at all. It is in the transcript. After the setup, the agent called `marginalia names show` for a name, and this took about two minutes. Later it used `grep`. The result of clang had been kept in the memory of the server. A command is a program of its own, which starts, runs clang over all files, answers and ends. So the exact answer had the price of a complete run each time, and the agent did what anybody would do.

The results are now kept on disk, one file for each source of names. The question is when such a file may be used. It is valid if everything on which the result depends is unchanged:

```text
key = hash of
        path and stamp of every file that the source reads
        path and stamp of files that change the meaning of others, e.g. headers
        path and stamp of the program itself (clang, go, a script)
        the settings, and the stamp of marginalia

read:   if the key in the file is this key, take its facts
write:  only after a run without an error, to a new file that
        then replaces the old one in one step
```

A stamp is the size of a file and the time of its last change. A file that changes and keeps both would be missed. Hashing the content would exclude that, but every lookup would have to read all files first. For a copy of the operating system with 361 C files, `names check` took 66 seconds, and a lookup after it 4. Most of these 4 seconds goes into deciding for each word in the code which definition it means. This is still done again each time.

Two parts of this key are easy to forget. Marginalia itself belongs to it, because a new version may read the output of clang in another way. And a program without a folder in its name, such as `scip-typescript`, has to be looked up in the PATH first. My first version asked for the stamp of a file called `scip-typescript` in the current folder. There is none, so the stamp was always "gone", and a new version of the program would have changed nothing. The review found that, not a test.

`names check` never uses the kept result. Somebody who checks wants to know whether the program works now.

## What the second trial says, and what it does not

The second trial had the new version, a fresh copy, the same task and the same comment.

| | First | Second |
|---|---|---|
| time | more than 30 minutes, in two sessions | 527 seconds |
| looked into the page's code | yes | no |
| converted texts | 24 files | none |
| looked at the list before allowing | no, it allowed by looking | yes, then allowed without asking |
| answered the comment | yes; its first answer had two wrong line numbers, which it corrected itself | yes |

The first agent ran into my time limit after it had set up the page. It was started again in the same session to answer the comment and to write its report.

One run each is no measurement. The same model takes different ways on different days, and part of the difference is the converter, which the first agent wrote on its own idea. What I take from the table are the rows without numbers: the detour through the page's code and the accidental permission had causes that are gone.

The second trial also found new defects, which the first could not reach. The Go source failed, because the repository asks for a newer version of Go. This had happened in the first trial, too, so by now the help had the exact message and a remedy, and the agent followed it. What was new came after that. To see whether it had worked, it called `names check` again, and clang ran for two minutes as well. So `names check go` runs one source alone, in about 4 seconds. And a warning about Go appeared at each lookup of a C name. Commands about one name are silent about other sources now, and the table of `names check` has the reason.

Not tested was everything that needs eyes. Neither agent saw the page, and both said so. Whether the collections make sense to a person, only a person can say. The tests in a real browser cover the behaviour of the page, 21 of them, but not the taste of its arrangement.

## What I would do again, and what I would change

I would do the trial again, and earlier. It took less than an hour of waiting and found thirteen points, by my count, in a program with a guidebook that the agent praised as unusually good. Both are true at once: the help was well written, and it described a program that did not say enough.

Three things made it useful:

- The task was a whole job with a result, and not "review the documentation". Defects like the slow lookup only appear if somebody needs the answer.
- The agent could not get at the source code. With it, it would have found the rule about `about:` in a minute and never mentioned it.
- The transcript was read, not only the report. The most expensive defect, the slow lookup, is only there.

I would change one thing: write down before the trial what I expect to go wrong. I had expected gaps in the text of the guidebook, and I believe that most findings were about the program, but I have no note from before that proves it.

The rule that may outlast this program: **every fact that a program decides and shows in one place needs a command that says it**. For a program with a page, go through what a reader sees, item by item, and ask with which command one gets it without the page. What has no answer is where an agent will start to take the page apart.

You can check it here in a few minutes, in any git repository with a README:

```bash
marginalia config            # what is set, and where it appears
marginalia texts             # what a reader finds, in order
marginalia names allow       # what would run; nothing changes
```

Then run `marginalia serve` and compare the page with the first two tables. A difference would be a defect, since the page and `texts` get their lists from the same function, `Project.Work()` in `pkg/project/project.go`. What this does not show is whether somebody else understands the tables. For that, give the job to someone who has never seen them.

## Files

| File | Content |
|---|---|
| `cmd/marginalia/cmds/config.go`, `texts.go` | what is set, and what a reader finds |
| `cmd/marginalia/cmds/names/sources.go` | `names allow` and `names check` |
| `pkg/names/keep.go`, `run.go` | results on disk, and when a source runs |
| `pkg/config/config.go` | patterns as a list, addresses |
| `pkg/doc/guidebook.md` | "Setting up a repository" in five steps |
| `web/e2e/` | the tests in a browser |

The changes are in [pull request 5](https://github.com/go-go-golems/marginalia/pull/5), which is open while this is written. Earlier reports: [[PROJECT REPORT - Marginalia - What a change to one file should cost]], [[PROJECT REPORT - Marginalia - Exact links for languages that it does not know]], [[PROJECT REPORT - Marginalia - A port that two programs had to agree on]].
