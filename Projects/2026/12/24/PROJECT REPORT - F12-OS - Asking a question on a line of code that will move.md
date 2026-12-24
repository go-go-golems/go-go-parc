---
title: "F12-OS: Asking a question on a line of code that will move"
aliases:
  - The F12-OS source reader
  - Source reader and diary for a coding agent
tags:
  - project
  - developer-tools
  - coding-agents
  - code-review
  - python
  - documentation
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Asking a question on a line of code that will move

A coding agent changes source files faster than a person can read them. The person can ask about a change in the agent's conversation, but then has to describe the place in words, and the answer is stored far away from the code. This report describes a small local web service that puts both next to the code. It shows a repository, accepts comments on lines, delivers them to the running agent, and displays the agent's answers under the same lines. It also serves the textbook that the code belongs to, links the two in both directions, and publishes a diary whose paragraphs accept comments in the same way.

The service is about 3,000 lines of Python, JavaScript and CSS without external dependencies. Most of it is ordinary. Three problems were not, and they are the main content of this report: starting an agent that is not running when a question arrives, keeping a comment on its lines while those lines move, and deciding whether "section 4.3" in a comment means the book or another document.

> [!summary]
> - All state is one append-only file of JSON events. The web server and the agent's command-line tool both read and write it, so either works while the other is stopped.
> - The agent is started again by a process that ends. A command waits until a question is unanswered and then exits; the exit makes the agent's session continue. This took 0.63 s at the median.
> - A comment stores the text of its lines and of three lines on each side. After ten random edits to a file, this finds 99.6% of the surviving lines. The old line number finds 15.5%.
> - The first version of that rule had a fault. When a common line such as `}` was deleted, the comment usually moved to another `}` without a warning. A measurement written for this report found it, and the rule was changed.
> - A section number becomes a link only if the surrounding text belongs to that chapter. Among 68 different linked mentions, none was wrong.

**Status.** Everything described here runs. The code is in a private repository. Sections 1 to 8 describe the first version, which was not yet committed when they were written; section 9 lists what changed later the same day. It has had one day of use, by one reader and one agent. The numbers come from the scripts named at the end and from one desktop computer.

![](_assets/source-reader-code-thread.png)
*A question under the two lines it is about, with the answer. The green bars mark lines changed since the last commit. The question was written for this picture; it is the example used throughout this report.*

## 1. What the service has to connect

The repository holds an interactive textbook about writing an operating-system kernel for one particular laptop. Each chapter comes with a *kit*: a folder with a complete kernel, its loader, and the scripts that build and check it. There are 19 chapter kits and one for the development loop. The book explains the code, and comments in the code refer to the book.

Four things therefore need to be connected:

| From | To | Question it answers |
|---|---|---|
| A line of code | The agent | Why is this written this way? |
| A name in the code | Its definition, and the book | What is this, and where is it explained? |
| A name in the book | The code | What does the real thing look like? |
| A finished piece of work | The reader | What happened, and what went wrong? |

The first connection decides the architecture, because its two ends are different kinds of program. The browser page runs as long as the reader keeps it open. The agent does not run continuously: it works in turns, and between turns no part of it is executing. A design that needs both ends at the same moment would lose questions.

### 1.1 Two programs and one file

The solution is to let neither program talk to the other. Both use a file.

```mermaid
flowchart LR
    P[Browser page<br/>app.js] -- "HTTP on 127.0.0.1" --> S[server.py]
    S -- append --> F[("notes/comments.jsonl")]
    F -- read --> S
    F -- read --> C[comments.py]
    C -- append --> F
    A[Agent session] -- "runs wait, reply" --> C
    C -- "exit continues<br/>the session" --> A
    S -- read --> G[Git and the<br/>source files]
    S -- read --> B[The textbook<br/>and the diary]
```

`server.py` answers the browser. `comments.py` is a command-line tool for the agent. Both import `store.py`, 158 lines that define what the file contains and how a comment finds its lines. If the server is stopped, the agent can still read and answer questions. If no agent is running, the page still accepts questions, and they wait in the file.

## 2. One question, from the click to the answer

The example in the picture concerns this function, which hands one 16-byte record, a TRB, to a USB controller:

```c
static u64 ring_push(struct ring *r, u32 d0, u32 d1, u32 d2, u32 d3) {
    struct trb *t = &r->t[r->idx];
    u64 at = r->dma + 16ULL * r->idx;
    t->d[0] = d0;
    t->d[1] = d1;
    t->d[2] = d2;
    wmb();
    t->d[3] = (d3 & ~1u) | r->cycle;
```

The reader drags over the numbers of the last two lines, types "Why must d[3] be written last, and what does wmb() add?", and presses Ctrl+Enter. The server appends one line to the file. It is shown here on several lines:

```json
{"ts": 1798140278.62, "type": "thread", "id": "e23034", "author": "reader",
 "text": "Why must d[3] be written last, and what does wmb() add?",
 "path": "book/kern/devloop/kernel/xhci18.c", "commit": "a02cd16",
 "line": 132, "end": 133,
 "quote":  ["    wmb();", "    t->d[3] = (d3 & ~1u) | r->cycle;"],
 "before": ["    t->d[0] = d0;", "    t->d[1] = d1;", "    t->d[2] = d2;"],
 "after":  ["    r->pushed++;", "    /* the next is the Link TRB: hand it over and wrap */",
            "    if (++r->idx == r->n - 1) {"]}
```

The line numbers are only a hint. `quote`, `before` and `after` are what identify the place later, as section 3 explains.

One check happens before the append. The page sends the text of the selected lines, and the server compares it with the file on disk. The agent may have changed the file while the reader was typing. In that case the server answers with status 409 and stores nothing, and the page keeps the reader's text.

### 2.1 Events instead of records

The file is never rewritten. There are three kinds of event: `thread` starts a conversation, `message` adds to one, and `resolve` closes or reopens it. The current state is computed by reading all events in order.

This choice removes a class of errors. If each program loaded a list of threads, changed it and saved it, two programs doing so at the same time could overwrite each other's change. An append does not depend on what was read before. Each append takes an exclusive file lock, so two events cannot be written into each other:

```python
with open(FILE, "a", encoding="utf-8") as f:
    fcntl.flock(f, fcntl.LOCK_EX)
    f.write(json.dumps(event, ensure_ascii=False) + "\n")
```

The most important derived value is `waiting`: a thread is waiting if it is not resolved and its last message came from the reader. No event says "this question is unanswered". The value follows from the conversation itself, so it cannot disagree with it.

The cost is that every read processes the whole file. For a conversation between one person and one agent this is a few hundred short lines, and the simplicity is worth it.

### 2.2 Starting an agent that is not running

An agent session continues when something happens in it: the person writes a message, a tool call returns, or a background command ends. The last case is the one that a local program can cause. `comments.py wait` is a command whose only purpose is to end at the right moment:

```python
waiting = lambda: [t for t in store.threads() if t["waiting"]]
...
while cmd == "wait" and not waiting():
    open(store.BEAT, "w").close()
    time.sleep(1)
```

The agent starts it in the background and finishes its turn. When a question arrives, the loop ends, the command prints every waiting thread with the surrounding code, and exits. The session continues with that output:

```text
=== e23034  book/kern/devloop/kernel/xhci18.c:132-133
...
   131 |     t->d[2] = d2;
>  132 |     wmb();
>  133 |     t->d[3] = (d3 & ~1u) | r->cycle;
   134 |     r->pushed++;
...
--- READER, 14:24
Why must d[3] be written last, and what does wmb() add?

1 waiting for an answer
```

```mermaid
sequenceDiagram
    participant R as Reader's page
    participant S as server.py
    participant F as comments.jsonl
    participant W as comments.py wait
    participant A as Agent session
    A->>W: start in the background
    Note over A: the turn ends
    loop once a second
        W->>F: is a thread waiting?
    end
    R->>S: POST the question
    S->>F: append thread
    W->>F: is a thread waiting? yes
    W-->>A: print it and exit
    Note over A: a new turn begins
    A->>F: comments.py reply (append message)
    R->>S: poll every 2 s
    S-->>R: the file changed
```

Ten questions sent to a waiting command made it exit after 0.63 s at the median and 0.92 s at most. The one-second sleep explains most of that. The page then sees the answer at its next poll, at most about two seconds after it was written.

Two properties of this arrangement are easy to miss.

**No question can fall between two waits.** The command ends after one batch, and the agent has to start it again after answering. A question sent in between is not lost, because the command looks at the state of the file and not at new arrivals. The next `wait` finds the question and returns at once.

**The question reaches the session that wrote the code.** It is not given to a second agent with an empty context. The agent answers with everything it knows about the change, including the alternatives it rejected. The consequence is that a question sent while the agent is working has to wait until the current step ends.

The page should not promise more than this. While `wait` runs, it touches a file once a second, and the server reports whether that happened within the last six seconds. The bar at the top then says either "Claude is watching for comments" or "Claude is busy or away; comments are kept".

### 2.3 What must survive a change on screen

The page asks the server for a summary of its state every two seconds: a time stamp of the open file, of the comments and of the diary. If one of them changed, the page draws itself again. In a working tree with 835 changed files, the server needs 273 ms at the median to answer, almost all of it for asking Git what changed. The server keeps Git's answers for up to two seconds, which reduces the time to 4 ms. But a single page also asks every two seconds, so it always arrives when the stored answer has expired. The cache helps only when several requests come close together. This cost is acceptable on a desktop computer and is an obvious thing to improve.

Drawing again must not disturb the reader. Three rules follow:

- The page remembers the text of the topmost visible line and its height on the screen. After drawing, it finds the nearest line with the same text and scrolls so that it is at the same height.
- If the reader is writing, the page does not draw at all. It shows a notice with a button, and the reader chooses the moment.
- Each draft is saved in the browser with every keystroke, so it also survives a reload and a failed request.

## 3. Keeping a comment on its lines

A line number identifies a line only until someone inserts a line above it. In this project the agent edits the files that the reader is commenting on, so a stored number is soon wrong.

### 3.1 The rule

The stored text gives a better identity, but it is not sufficient alone. In the 20 C files of the development kernel, 1,156 non-blank lines have a text that occurs more than once in their file. A closing brace is the most common example. The surrounding lines distinguish the copies.

`locate()` in `store.py` receives a thread and the current lines of the file. It returns the new place and whether the text there is still the original one:

```text
locate(thread, lines):
    hits = every place where the quoted lines occur, unchanged and together
    if there are hits:
        best = the hit with the most of the old neighbours around it;
               if equal, the one nearest to the old line number
        if at least 2 of the old neighbours are there,
           or the text is 12 characters or longer and occurs once:
            return best, unchanged
    in all other cases:
        return the place with the most of the old neighbours,
               or the old line number, marked as changed
```

If a comment was stored with fewer than two non-blank neighbours, all of them must be there. A result marked as changed is not hidden. The page puts the thread at the best place it has and shows the original lines above the conversation. The reader can see that the text was different when the question was asked.

```mermaid
flowchart TD
    A[Quoted lines and<br/>three neighbours<br/>on each side] --> B{Quoted text still<br/>in the file?}
    B -- no --> G[Place with the<br/>most neighbours]
    B -- yes --> C[Copy with the most neighbours,<br/>then the nearest]
    C --> D{Two neighbours there,<br/>or long and unique?}
    D -- yes --> E[Attach the thread]
    D -- no --> G
    G --> H[Attach the thread and<br/>show the old lines]
```

### 3.2 A measurement

Whether this works is a question about data, so a script tests it. It takes the 20 C files, makes copies and applies random edits. An edit inserts, deletes or replaces a block of 1 to 12 lines, and the inserted lines are real lines from the same kernel. The script records where every original line went. The correct answer is therefore known, and three rules can be compared with it. The table adds up five runs with different random seeds.

| Edits per file | Comments on surviving lines | Old line number | Nearest line with the same text | `locate()` |
|---:|---:|---:|---:|---:|
| 3 | 17,326 | 37.6% | 96.5% | 99.9% |
| 10 | 14,971 | 15.5% | 94.2% | 99.6% |
| 30 | 10,394 | 8.0% | 92.5% | 98.4% |

For comments on lines whose text occurs more than once, the neighbours matter far more:

| Edits per file | Comments on surviving lines | Old line number | Nearest line with the same text | `locate()` |
|---:|---:|---:|---:|---:|
| 3 | 3,158 | 30.1% | 77.7% | 99.7% |
| 10 | 2,826 | 11.9% | 70.6% | 99.1% |
| 30 | 1,743 | 3.3% | 59.4% | 94.6% |

### 3.3 The fault that the measurement found

The first version of the rule had no condition on the number of neighbours. If the quoted text occurred anywhere, the best copy was accepted. For surviving lines this was slightly *more* accurate than the final version: 99.8% instead of 99.6% at ten edits.

The script also counted what happens to a comment whose line was deleted. The correct result is "changed". For lines with a common text, the first version almost never gave it:

| Edits per file | Deleted lines with a common text | First rule: shown as changed | Final rule: shown as changed |
|---:|---:|---:|---:|
| 3 | 192 | 4.2% | 72.9% |
| 10 | 572 | 14.5% | 78.7% |
| 30 | 1,570 | 23.7% | 85.2% |

The reason is simple once it is visible. If a commented `}` is deleted, a C file still contains many others. The first rule chose one of them and reported that nothing had changed. The reader would then see the question under an unrelated line, with no sign of an error. This is worse than losing the place, because the result looks correct.

The final rule asks for evidence. A common line must have at least two of its old neighbours. The number 2 is a compromise that was measured on one random seed and then confirmed on the five others shown here. Asking for one neighbour detected fewer deletions (51.5% instead of 82.6% on the first seed, at ten edits). Asking for three raised that to only 84.8%, but lost more surviving comments.

About a fifth of these deletions is still not detected. Two neighbours can also match by accident, especially in code with repeated structure. And random edits are not real edits: they do not move a function as a whole, and they do not rename a variable in every line that uses it.

## 4. Links between the code and the book

### 4.1 From a name to the sections that discuss it

![](_assets/source-reader-name-card.png)
*The card for a register name. A dotted underline means that the book discusses the name.*

The server parses the text of all chapters once and builds an index. It has 242 sections. For each one it collects the names that occur in code formatting, and from the running text those that have the shape of an identifier: capitals such as `PORTSC`, or words with an underscore. Names found in more than 14 sections are dropped, because a link to everything helps nobody.

Definitions come from a second index, made with regular expressions for functions, macros, types and enum constants. This is not a C parser. It relies on the regular style of this code, and it would miss definitions in a less regular project.

`xhci18.c` contains 113 names with a card. For 91 the kit has a definition, and for 47 the book has at least one section.

The first version of the index was too generous. The driver has functions called `address()`, `handle()` and `command()`, and these are also ordinary English words. Every section that used the word was offered as an explanation. The rule now distinguishes the two uses: a plain lower-case word counts only where the book writes it as a call, with a parenthesis.

Files need one more step. The driver started as `xhci14.c` in the kit of Chapter 14, and later chapters carry extended copies named `xhci16.c` and `xhci18.c`. The server removes the digits at the end of a file name and treats equal results as versions of one file. This is why the reader of `xhci18.c` is shown the sections about `xhci14.c`.

### 4.2 Which document does "section 4.3" belong to?

Comments in the code refer to the book by number, and these references should be links. They also refer to other documents by number. The header of the USB driver does both:

```c
/* xhci18.c — Lab 14's xHCI host controller driver and a small USB core
 * (sections 14.2 to 14.4), with isochronous endpoints for Lab 16 (section 16.7)
 ...
 * output context. The order of bring-up and enumeration is the xHCI
 * specification's, sections 4.2 and 4.3; the handoff from the firmware is
```

The book has sections 14.2, 16.7, 4.2 and 4.3. Testing whether a section exists would therefore turn all of these into links, and two of them would lead to a chapter about firmware instead of the USB specification.

The rule uses the chapter number as evidence. "Section N.M" becomes a link only if one of these is true:

1. The same comment names Lab N or Chapter N.
2. The file belongs to the kit of chapter N.
3. The book discusses a version of this file in chapter N.

In the example, the comment names Lab 14 and Lab 16, so 14.2, 14.4 and 16.7 qualify. Nothing connects the file to Chapter 4, so 4.2 and 4.3 remain text.

The kernel code of all kits contains 216 mentions that match an existing section of the book. The rule links 153 and leaves 63. These counts come from a script that applies the same rule outside of the browser. Many mentions are repeated, because the kits share files. I read all distinct ones:

| | Distinct mentions | Correct | Wrong |
|---|---:|---:|---|
| Linked | 68 | 68 | 0 |
| Left as text | 24 | 21 | 3 mean the book and could have been links; one of them is ambiguous |

The 21 correct refusals refer to the xHCI, HD Audio and ACPI specifications, to RFCs, and to a cryptography standard. The errors that remain are missing links. That is the better direction: a missing link costs the reader a search, while a wrong link gives a wrong explanation.

### 4.3 From the book to the code

In the other direction, a 51-line script in the book, `source-links.js`, asks the server for the list of files and definitions. It then turns file and function names in the text into links. A name in Chapter 14 leads to the kit of Chapter 14, even if later kits define the same function, because the text describes that version. Links on the book's pages now point to 238 different files, and all of them exist.

The script had to respect a second use of the book, which is also published as a web page without this server. It therefore runs only on a local address, and it changes nothing if the server does not answer.

The same constraint protected the book from a wrong repair. 180 of its 212 links to source files were dead locally, because they ended in `.c.txt` while the files end in `.c`. Correcting the links in the text seemed obvious. But the published copy stores the files with exactly that suffix, so the correction would have broken it. The server redirects these addresses instead.

## 5. What changed, and since when

A reader who follows an agent wants to see first what is new. The page has a selector for a commit, and everything newer than that commit is marked, including changes that are not committed. The server obtains them with `git diff -U0`, which prints changes without surrounding lines. Each block starts with a header such as `@@ -10,3 +12,5 @@`: five lines starting at line 12 replace three old ones.

One detail needs care. If lines were only removed, the header gives a length of zero and names the line *before* the gap. The page draws removed lines in front of a line, so the position has to be moved by one:

```python
at, n = int(m[1]), int(m[2] if m[2] is not None else 1)
out.append({"at": at if n else at + 1, "n": n, "old": []})
```

New lines get a bar beside their number. Removed lines are marked by a thin rule and can be shown in place.

## 6. A diary made of the same parts

![](_assets/source-reader-diary.png)
*A diary entry. The + beside a paragraph opens a comment box for that paragraph.*

The changes show what is different, but not why, and not what was tried and abandoned. For that the agent writes a diary. An entry is a Markdown file in `notes/diary/`, named by date and number, so it is versioned together with the code it describes.

Comments on entries needed almost no new code. The page splits an entry into blocks: headings, paragraphs, lists and code. Each block remembers which lines of the Markdown file it came from. A comment on a paragraph is stored as a comment on those lines, with the same event, the same `locate()` and the same `wait`. If the agent later corrects the entry, the comment follows its paragraph.

A code excerpt in an entry can name its origin, for example `` ```c book/kern/devloop/kernel/xhci18.c ``. It is then highlighted like the source and carries a link to it.

The diary and this report have different purposes. The diary is written while the work happens, for one reader, and records mistakes in their order. A report is written afterwards and explains the result.

## 7. Who may write a comment

A comment becomes input for a program that can edit files and run commands on this computer. The endpoint that accepts comments therefore needs more protection than its simple purpose suggests.

The server listens on `127.0.0.1`, so other computers cannot connect. This does not stop other web pages. A page from any site, open in the reader's browser, can send requests to a local address, because the browser runs on the same computer. Three checks address this:

- **The `Host` header must name the local address.** A site can configure its own domain name to resolve to `127.0.0.1`. The browser then treats the local server as part of that site, but it still sends the site's name in this header.
- **The `Origin` header, if present, must match the host.** Browsers add it to requests that a page sends to another site.
- **The body must be declared as JSON.** An HTML form cannot do this. A script on another site can, but the browser first asks the server for permission with an `OPTIONS` request, and this server does not grant it.

| Request | Answer |
|---|---:|
| From the page itself | 200 |
| `Host: evil.example` | 403 |
| `Origin: https://evil.example` | 403 |
| `Content-Type: text/plain` | 403 |
| `OPTIONS` from another site | 501 |
| `GET` for a path outside of the repository | 404 |

Files are never opened by the path in the request alone. The path must be in the list that Git reports for the repository, which excludes ignored files. Text from files and comments is escaped before it becomes HTML, so a `<script>` in a comment is displayed and not executed.

One gap remains by design. Any program that runs as the same user can write to the file directly. Such a program already has the reader's permissions.

## 8. Making the code fit to read

The code itself had to change as well. Many lines were longer than 150 characters, with several statements and a comment at the end:

```c
w64(x->rt + ERDP, (x->evt_dma + 16ULL * x->evt_idx) | (1u << 3));   /* the new dequeue pointer; EHB written 1 to clear it */
```

`clang-format` can enforce 80 columns, but it keeps such a comment at the end of its line and breaks it into a narrow column at the right edge. A script, `wrapcode.py`, therefore first moves long comments to the line above, and then calls the formatter. It treats assembly, Python and shell in a similar way.

This changed 821 files, too many to review by reading. The check used a property of the change instead: formatting must not alter what the code means.

| Language | What was compared before and after |
|---|---|
| C, assembly | Every file that the kits' builds produce, 481 in total, byte for byte |
| Python | The syntax tree, ignoring white space in documentation strings |
| Shell | The syntax tree, ignoring positions and line continuations |

All 481 files were identical. One allowance was necessary: the UEFI loaders contain the time of the build, so two builds of the same source already differ. The comparison sets this field to zero. One kit, `ch19`, could not be compared, because it did not build before the change either.

## 9. Later the same day

The sections above describe the first version. Several parts changed within hours, because the reader used it and asked for more. The descriptions above were left as they were; this section says what is different now.

**Storage.** Comments moved from the file of JSON events into a SQLite database. The log had been the right start: it needed no design. But private notes were added, which can be edited and deleted, and an append-only file can express a deletion only by one more event that every program has to respect. The database has two tables, one for threads and one for messages. A thread is either a comment or a note. The derived value `waiting` is still computed from the messages and not stored.

**Private notes.** The reader can write notes to themselves and set bookmarks, on the same places that accept comments. The agent's command-line tool asks the database for comments only, so that notes do not enter the agent's conversation by accident. This is a convention of the tool and not a barrier: the agent runs with the same rights as the reader and could open the file.

**Tiles.** Code, diary and textbook can be open next to each other. A link from one opens in another tile, so that the reader does not lose the place from which they came.

**Updates without reloading.** The server now sends an event to each open page when something changes, instead of waiting to be asked every two seconds. Before, each of these requests made Git compare all changed files again, which took about a quarter of a second with several hundred of them. The result of that comparison is now kept until a file changes.

**One place for the project.** An overview shows the state of the work, the runs on the laptop, open tasks and commits. The documents of the project's tickets are readable there too, and so are the Linux files that the code was compared with. Selected words in any of them accept a comment from the context menu, including those in the textbook.

## 10. What went wrong

Apart from the fault in section 3.3, these errors are worth recording, because in most cases the first result looked like an answer.

- **A comparison that compared nothing.** The first check after formatting excluded the shell archives with the pattern `book/kern/*.sh`. In `tar`, `*` also matches a slash, so every `build.sh` was excluded too, and no kit was built. The script printed "compared 0 files". Without that count, the absence of a success message could easily have been overlooked.
- **A formatter that rejected everything.** The shell syntax trees still contained positions, so every wrapped file differed from its original. The safety check worked as intended and left all files alone. The visible symptom was only that the lines were still long.
- **A security test that tested nothing.** Three requests with foreign headers were accepted. The cause was the test: the shell passed `-H Host:…` to `curl` as one word, which did not produce the intended header. With correct arguments, all three were refused.
- **A selection that grew by itself.** During a browser test, a drag over two lines selected fourteen. The test browser had a visible window, and the reader was moving the real mouse over it. The page had accepted pointer movements without a pressed button. It now ignores them.

The first three have the same structure. The tool that checks was wrong, not the thing being checked. In each case it helped to ask what the check would print if it had not run at all.

## 11. Limits and open questions

- **Long tasks delay answers.** A question interrupts nothing. If the agent works for ten minutes without a pause, the reader waits. A second agent could answer sooner, but it would not know the reasons behind the code.
- **The listener has to be started again.** After each batch of questions the agent must run `wait` once more. If it forgets, the page says that nobody is watching, but no component corrects it.
- **Renamed files lose their comments' place.** `locate()` searches only in the file that the comment names. After a rename, the thread is still listed on the comments page, but no longer beside the code. Git can detect renames, and the stored commit would be the starting point.
- **Real edits have not been measured.** The repository's history will eventually contain comments and the edits that followed them. Repeating section 3.2 with that data would show whether the random model is realistic.
- **There is one reader.** An event stores only whether it came from the reader or the agent. Several people would need names and some form of login.

### 11.1 Working rules

1. Store what identifies a thing, and treat its position as a hint.
2. When a search fails, say so. A wrong place that looks right is worse than no place.
3. Derive state such as "unanswered" from the events, and never store it twice.
4. Let a check print how many items it examined.
5. Treat every channel into an agent as a channel that can issue commands.

### 11.2 An order for building it again

1. Write the event file and the two functions that append to it and read it.
2. Add `wait` and `reply`, and test the whole cycle from a terminal. No web page is needed for this.
3. Serve files with line numbers, accept a comment, and show the threads.
4. Add `locate()` together with the test that knows the right answers.
5. Add Git's changes, then the links, then the diary.

The second step is the one to do early. It proves the unusual part, that a question can start the agent, before any time is spent on the page.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Lines | Contents |
|---|---:|---|
| `reader/store.py` | 158 | Events, threads and `locate()` |
| `reader/comments.py` | 114 | `wait`, `pending`, `reply`, `ask`, `resolve` |
| `reader/server.py` | 698 | Files, changes, indexes, the book, the checks of section 7 |
| `reader/app.js`, `app.css`, `app.html` | 1,985 | The page |
| `book/source-links.js` | 51 | Links from the book to the code |
| `tools/wrapcode.py` | 533 | Wrapping at 80 columns |
| `notes/diary/` | | The diary |

With this report:

- [source-reader-anchoring.py](_assets/source-reader-anchoring.py) is the experiment of section 3. It needs the repository's path. `NEED` 0 selects the first rule and 2 the final one.
- [source-reader-anchoring.txt](_assets/source-reader-anchoring.txt) is its output for all seeds. The tables above add up seeds 101 to 105.
