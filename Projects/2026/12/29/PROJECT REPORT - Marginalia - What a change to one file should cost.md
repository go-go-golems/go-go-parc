---
title: "Marginalia - What a change to one file should cost"
aliases: ["Index only our own code", "Results kept per file in Marginalia", "source.only and source.without"]
tags: [project, marginalia, go, performance, caching, code-navigation]
type: project
status: active
created: 2026-12-29
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-29T23:12-05:00
commit: e12aede
code: https://github.com/go-go-golems/marginalia/tree/e12aede
branch: task/index-only-our-code
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# What a change to one file should cost

Somebody reads the diary of a project in the browser, while an LLM works in the same folder and saves a C file every few seconds. The reader opens the next entry. The page appears after 26 seconds. They open another one, the LLM has saved again, and it takes 26 seconds again.

The page comes from [Marginalia](https://github.com/go-go-golems/marginalia), a program that shows a repository with its texts, its source code, and comments beside both. In all of them, names are links: one presses `map()` and gets a card with its comment, its definition and the functions that call it. For this, Marginalia has to know every name in the repository. It learned them again from all files whenever one file had changed.

Now the same page needs about half a second after such a change. This report explains what was computed again and why, which part of it can be kept safely, and how we know that the quick program gives the same answers as the slow one. It is also about four measurements that looked right and measured something else.

> [!summary]
> - Most of the code in the large repository was not the project's own. A setting now says which code has cards.
> - Half of the time after a change went into the texts, not into the code. Only a profile showed that.
> - What depends on one file alone is kept until this file changes. What depends on all files is computed again each time, but quicker.
> - The complete knowledge of the program, 76 MB as a file, is the same as before, byte for byte.

## Two repositories of different size

Marginalia grew up beside [Glimmung OS](https://github.com/go-go-golems/glimmung-os), a small operating system with some 600 files. There, nobody had noticed a wait. The slow case was the project before it, F12 OS. When we asked what it would take to read that one with Marginalia, I tried it on a copy:

| | Glimmung OS | F12 OS |
|---|---|---|
| files | about 600 | 14,457 |
| of them code | about 370 | 7,408 |
| texts (Markdown) | not counted | 1,758 |

Only 2,067 of the 14,457 files are the operating system itself. The others are a book with an older kernel for each chapter, four other textbooks, copies of parts of Linux and other systems for looking things up, and measurements. Of the system's own folder, 481 files are libraries that other people wrote. Of the remaining 1,586, some 260 are HTML, style sheets and
other files for which Marginalia has no patterns.

Nobody who reads the diary asks what a name in a copy of Linux means. So the first change is a setting:

```yaml
source:
  only: [book/kern/devloop]     # names come only from here
  without: ["**/vendor"]        # and never from here
```

All other files are still in the list, open and take comments. Their words are just no links, so there is nothing to press. After this, 1,323 files are left whose names are known.

This alone brought the first page from 23 to about 4 seconds, and a page after a change from 26 to about 6. That is still too long for somebody who reads while files change. The rest of this report is about these 6 seconds.

## What is computed from what

For one page, Marginalia needs two things from the repository. Take three small files:

```text
a.c        int twice(int n) { return add(n, n); }
b.c        int add(int a, int b) { return a + b; }
notes.md   `add()` is in `b.c`.
```

The first is the **index of names**. It says that `add` is defined in `b.c`, and that the word `add` in `a.c` is a call of it. Marginalia can ask a program that knows the language for this, such as the compiler clang. It runs in the background, and only if the user has allowed it. Without such a program, Marginalia searches the text with patterns. All times in this report are for the search with patterns.

The second are the **mentions**: the text `notes.md` talks about `add` and about the file `b.c`. The card of `add` shows both.

Each is made in two steps, and these steps differ in one respect that decides everything else:

```mermaid
flowchart LR
  A[a.c] --> DA[definitions in a.c]
  B[b.c] --> DB[definitions in b.c]
  N[notes.md] --> SN[words and file names in notes.md]
  DA --> J[join: which definition<br/>does each word mean?]
  DB --> J
  A --> J
  B --> J
  SN --> M[join: which text<br/>mentions which name?]
```

What stands on the left of a join depends on **one file**. If `a.c` changes, the definitions in `b.c` are what they were. What comes out of a join depends on **all files**. If somebody adds a file `c.c` with another function `add`, the word in `a.c` may mean that one, although `a.c` has not changed.

A change of code makes both joins necessary: the text may now fit another file. A change of a text needs only the one for mentions.

Until now, one change threw everything away, on both sides.

## Where the six seconds went

I expected the index of names to be the problem, because it is the complicated part. A profile of one request after a change of code, 6.6 seconds, said something else:

| Part | Seconds |
|---|---|
| searching the texts for what they mention | 3.5 |
| the index of names | 2.9 |
| - finding definitions | 0.8 |
| - joining the words | 1.8 |
| - the rest of it | 0.3 |
| everything else | 0.2 |

More than half of the time went into 1,758 texts of which none had changed. If I had started with the index, as planned, the page would still have needed more than three seconds.

Finding definitions and searching texts are both regular expressions over each line of a file. Both are on the left side of the picture. So their results can be kept.

## Keeping what depends on one file

The new part is small. It lives in the memory of the running program, so after a restart everything is read once. For each path it keeps the result together with a *stamp*, the file's size and the time of its last change:

```go
func (k *PerFile[V]) All(r *Repo, paths []string, find func(path, text string) V) []V
```

A caller gives the complete list of files and a function that reads one of them. `All` calls this function only for files whose stamp is another one than the last time, and gives back the results for all. Files that are no longer in the list are forgotten.

Three details are easy to get wrong:

- **The stamp is taken before the file is read.** Suppose the file changes just between the two. Then the new content is kept with the old stamp. The next request sees a different stamp and reads the file once more, which is unnecessary but right. In the other order, the old content would be kept with the new stamp, and nobody would ever read the file again.
- **A file that could not be read is not kept.** Otherwise a short failure would make an empty file out of it, until its next change.
- **A text keeps all words that could be a name**, not only those that are one today. If `notes.md` mentions `newFunction()` and somebody writes this function tomorrow, the text does not change. The mention has to appear all the same.

One weakness is new. If a file changes but keeps its size and its time to the nanosecond, the old result stays. Before, any other change would have repaired that. The tool `make` has a similar weakness. We accept it.

## Not keeping the links

The joining of words was the other large part, 1.8 seconds. One could keep its results, too: the links of each file. But then a rule has to say which files are affected by a change. A new macro `SIZE` in a header can turn a word into a link in any C file. If the rule forgets such a case, the reader sees a wrong link, and after a restart it is gone. Such mistakes are hard to notice and hard to find.

So the joining still runs over all files after each change of code. It became quicker in ways that cannot change its result:

- In one file, the same word stands in many places. Its meaning is looked up once for each file.
- What is joined for one file does not touch another one. So four files are done at the same time. More would be possible, but this runs on a computer where somebody works.
- Each word got its own piece of memory, and comparing two paths took both apart into their folders. Both were not necessary.

## A file without cards that still matters

The setting brought a mistake of the kind that I wanted to avoid. Programs such as Go's type checker get only the files that have cards. I also used this shorter list to decide when such a program has to run again. But a Go file that is left out can define a type, and this type can decide which method a file with cards calls. If somebody changed the type, nothing ran again, and the link stayed on the old method.

"Whose names are shown" and "what does the result depend on" are two questions, and I had answered both with one condition. For clang I had thought of it, because its headers are an obvious case. Another LLM, Codex, found the case for Go when it read the pull request. There is a test for it now, which failed before the repair.

## Is it still the same?

The answer must not depend on the way it was computed. I compared it in three ways.

**The large repository.** I made a copy and deleted all files that the setting leaves out. The old program wrote down everything that it knew about this copy: each link in each file, and each name with its comments, callers and uses. The new program did the same for the complete copy, with the setting. Both files have 76 MB, and they are the same. This tests the setting and the quicker joining. It says nothing about keeping results, because both programs had only just started.

**After changes.** This is the test for keeping. A small test repository is changed step by step: a definition moves down, a macro appears in a new header, a function moves to another file, a file disappears. After each step, the program that has kept its results is compared with one that has just started. A similar test for the mentions compares them with what I expect.

**Glimmung OS.** Here the compiler clang tells most of the names, 10,156 of them. The index is the same as before, and so are the answers for all its 614 files.

## The result

The same script measured both programs on a desk computer with eight processors, one request at a time. Numbers in seconds:

| A page of the diary | Before, everything | Before, only the same code | Now |
|---|---|---|---|
| first one after the start | 23.1 | 4.2 | 1.4 |
| again, nothing changed | 1.5 | 0.02 to 0.06 | 0.01 to 0.06 |
| after another text changed | not measured | 3.7 | 0.17 |
| after a C file changed | 26.4 | 5.7 | 0.46 |

The step from the first to the second column is the setting. The step from the second to the third is keeping results and joining quicker. The first page also became quicker, because several files are read at the same time. Memory fell from about 1.5 GB to 0.37 GB, only because of the setting.

A new comment is not a change in this sense. Comments are in a database, and no file is touched. A page after a comment took 0.09 seconds even with the program before.

## Four measurements of something else

Each of these gave a number that looked possible.

1. **A comment that was refused.** To measure a page after a comment, a script sent one. The page took 0.09 seconds. But the server had refused the comment, because the request did not contain the commented line. I saw it only because the script also printed the answer's code, 409. For the second try, the script sent the line, got 200, and found the comment in the page. This page took 0.09 seconds as well. The first number had been right by accident.
2. **A file that was never written.** To measure a change of code, a script wrote a new file into a folder that does not exist. The page took 1.6 seconds. With all files indexed, as here, that is the time of a page without a change (1.5 in the table). A real change took 26.
3. **A first time instead of a change.** The page with all tickets seemed to need 0.63 seconds after a change, no better than before. In that run, it had never been requested before the change. So this was its first time. Requested before, it took 0.19 seconds.
4. **A limit on the processor.** Long tests run here with 2.5 processors at most and with the lowest priority. Under this limit, a change of code took about 1.0 seconds. Without it, 0.46. Both numbers are true, but only the second one says what a reader sees.

The scripts now print the state of each answer and do each thing once before they measure it.

## What is not proven

- One large repository was measured, on one computer. In a repository whose own code is three times as large, joining the words will take longer, probably about in proportion.
- All sources that know a language exactly, such as clang, were off in the large repository. They run in the background, so nobody waits for them. But after each change they read again what they need, and that has a cost that I did not measure.
- On the large repository, only the times after a change were measured. That the answers after a change are right was tested on small repositories.
- Marginalia is still not used for F12 OS. That project has a reader of its own, which also shows its textbook, a diary with one file for each entry, and the logs of test runs on the laptop. Marginalia has no pages for these.
- The code is in [pull request 4](https://github.com/go-go-golems/marginalia/pull/4) and was not merged when this was written.

## What is worth keeping

- **Ask for each result: does it depend on one file or on all?** The first kind can be kept without thinking about what a change affects. For the second kind, look first for ways to compute it quicker.
- **Ask separately what is shown and what it depends on.** Leaving a file out of the first list does not take it out of the second.
- **Take the profile before the plan.** The larger half was in a part that I had not suspected.
- **Leave out before you make faster.** One setting took away 20 of the 26 seconds after a change, and three quarters of the memory.
- **Write down everything that the old program knows and compare.** It took a few seconds each time, and I ran it after each step.
- **Let a measurement prove that it happened:** the comment is on the page, the file is changed, the answer is a good one.

## Trying it

```bash
git clone -b task/index-only-our-code https://github.com/go-go-golems/marginalia && cd marginalia
make build     # needs Go, and Docker for the page; with BUILD_WEB_LOCAL=1 Node and pnpm instead
cd /a/copy/of/a/repository
/path/to/marginalia/dist/marginalia config
```

The row `indexed code` is the number of files whose names have cards. Then start `marginalia serve`, and in another terminal in the same folder measure one page, change a file and measure again. `README.md` and `src/main.c` stand for two files of that repository:

```bash
t() { curl -s -o /dev/null -w '%{http_code} %{time_total} s\n' 'http://127.0.0.1:8767/api/file?path=README.md'; }
t; t
echo '/* x */' >> src/main.c; sleep 1.2; t
```

The first number is the first page, the second one a page without a change, the third one a page after a change. The third should be well below the first in a repository with thousands of files. In a small one, all three are too short to see a difference. The pause is there because the program looks at the list of files at most once in a second. It does not show how quickly an open page notices a change by itself.

Design, its review, diary and the script for the measurements are in the repository, in `ttmp/2026/12/29/MARG-INDEX-SCOPE…/`.
