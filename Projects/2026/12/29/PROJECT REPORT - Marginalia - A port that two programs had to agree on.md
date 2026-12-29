---
title: "Marginalia - A port that two programs had to agree on"
aliases: ["Marginalia", "Port of the Glimmung OS reader", "Comparing two servers on real data"]
tags: [project, marginalia, go, react, porting, testing]
type: project
status: active
created: 2026-12-29
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-29T14:30-05:00
commit: 810ce9c
code: https://github.com/go-go-golems/marginalia/tree/810ce9c
branch: task/port-reader
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# A port that two programs had to agree on

A program works well, and people use it every day. It has to be written again in another language. How does one find out what the new one does wrong, before the people who use it do?

The program is a page for reading a repository. At the left is a text, for example a lesson about an operating system. At the right is the source code that it talks about. A reader can press a line and ask a question there. An LLM that works on the project sees the question together with its line, and its answer appears below that line. Functions and files that a text or the source mentions are links: a press on `map()` shows where `map` is defined and who calls it.

It grew inside the repository of that operating system, Glimmung OS, as a server in Python and a page in plain JavaScript. The names of that project were in its code, so no other repository could use it. It is now a project of its own, **Marginalia**: one program in Go, with a page in TypeScript, React and Redux inside it. This report is about the port: which mistakes a comparison of both programs found, and which it could not find.

> [!summary]
> - The new server gave the same data in the same form as the old one. So a script could ask both 1,811 questions and compare the answers. It found three mistakes that no test had found.
> - The comparison shows only that two programs do the same. The old page remembered the place of a covered text in the wrong unit, and the new one had copied that.
> - A program for one trusted repository ran a command that was written in a file there. For a program that opens any repository, this is a hole.
> - The old program still runs. The change to the new one waits for a decision.

![A lesson at the left, its source code at the right, and a question with its answer below line 91.](_assets/marginalia-lab-and-source.png)

*Marginalia with the first lesson of Glimmung OS. The source is shown as it was when the lesson was finished; "as of lab 1" at the top right says so. Ann and her question were made up for this picture, on a copy of the repository.*

## One question from the page to the LLM

Ann presses the number 91 beside the function `map` and writes "What does `map()` do if a part of the file is empty?" The page sends the text, the file, the line, and what stands in the line. The server puts that into a database, which is one file on the same computer.

The LLM works in a terminal. It has started a command that waits, and that now ends and prints this (shortened):

```text
$ marginalia comments wait
=== 2bfca5  boot/image.c:80-80
    79 | /* Not every processor knows pages of 1 GiB, so 2 MiB is the largest we use. */
>   80 | int map(struct region *r, u64 root, u64 v, u64 p, u64 bytes, u64 rights) {
    81 |     while (bytes) {
--- READER (Ann), 2026-12-29 14:12
What does `map()` do if a part of the file is empty? It gets 0 bytes then.

1 waiting for an answer
```

Ann asked on line 91, and the LLM reads line 80. Both are right. Ann reads the source as it was at the end of the lesson. The file has changed since, and `map` stands in line 80 today. That is why the text of the line is sent along: the program looks for this text in the present file.

Before it answers, the LLM can look up `map` with `marginalia names show map`, which prints what the function does, what it calls, and each place that uses it. It answers with `marginalia comments reply 2bfca5` and the text. Ann's page hears from the server that something has changed, and shows the answer without being loaded again.

Three parts take part in this: a **page** in the browser, a **server** that answers its questions, and **commands** for the LLM. The commands use the database directly, so they work without the server.

## Comparing the two servers

The plan had one rule that decided most of what followed: the new server first gives exactly the old data to the page, with the same fields under the same addresses, and improvements come later. The only exception is what had been in the code for this one project, such as the list of lessons: it now comes from a file with settings. Some of it could be arranged better: one answer has 34 KB and is sent again at each change. But if the arrangement and the programming language change together, each difference has two possible causes.

So both servers ran at the same time on one computer, for the same folder and the same database, each on a port of its own. A script sent the same questions to both and compared the two answers. The questions only read: files, names, tickets, commits, and the comments that were there. Nothing was written meanwhile. That was 1,811 questions in 32 seconds. No test that I could have written by hand would have asked that much, and I would have tested the cases that I had thought of.

It found three mistakes in the new server:

1. For one lesson, an empty list was missing in the answer.
2. In JavaScript, a string such as `` `at ${place}` `` contains code between `${` and `}`. The new program skipped the whole string, and with it the names in it.
3. A regular expression such as ``/[`]/`` contains a quotation mark that does not begin a string. The new program thought that it did, and found no end. In one file of the page, 300 of 449 links were left.

The third one is a good example of what this method is for. The program did not fail. Two thirds of the links of that file were there, and nobody would have missed the others for weeks.

At the end, 58 answers still differed, and all of them for a reason that is written down: 53 because words in JavaScript's strings are no longer links (in `"load the map"`, `map` is a word and not the function), 5 because the functions of Go and TypeScript files are now found, too.

The same was done for the part of the page that turns a text into HTML. Both versions got 1,944 files. 451,370 lines and paragraphs were the same, and 8 differed, as intended.

## What a comparison cannot show

A comparison says that two programs do the same. It does not say that this is good, and it says nothing about what happens over time: a press, a drag, a tab that is covered and comes back. For that, 20 tests use the page in a real browser without a window. They type and drag as a person does.

17 of them passed when they ran for the first time. Of the other three, one had a mistake in the test itself. The other two led to one mistake in the new page, and to one that is as old as the page.

**The new one.** A comment that is resolved is folded, so that it takes no room. If the reader had folded and unfolded it before, it stayed open. The page remembered the choice of the reader and preferred it to everything else.

**The old one.** The window can be split into tiles, as in the picture, where the lesson has the left one and the source the right one. Each tile can have several tabs, and shows one of them. A text that is covered by another tab has to come back at the same place. The old page remembered this place as pixels from the top of the text (`app.js:618`), and I had ported that faithfully. The test lays the source over the lesson, so that one tile fills the whole width, and then goes back to the lesson. There the lines are longer and the text is shorter, so the same number of pixels leads further down: to the paragraph at line 13 of the file and not at line 11. Now the page remembers the paragraph.

I first took this for a mistake of the test. It scrolled the lesson to 300 pixels, moved tabs, and expected 300 pixels at the end. It found 327. Browsers can move the scroll position by themselves to keep a paragraph in place while the lines above it wrap differently, and I explained the 27 pixels with that. If this was right, the paragraph at the top would be the same one. So I changed the test to compare the paragraph and not the pixels, and expected it to pass. It failed.

## A command in somebody else's file

To know what `map` means, the server asks clang, the C compiler. It needs the options with which each file is compiled. Many projects have a file for that, `compile_commands.json`, with lines such as:

```json
{"file": "boot/image.c", "arguments": ["clang", "-std=c11", "-c", "boot/image.c"]}
```

The old server ran the command that stood there. In one's own repository, that is the compiler. But Marginalia opens any repository, also one that somebody has just downloaded. There, the first word could be another program, and it would run as soon as one looks at the page.

Nobody changed that line for the worse. It became dangerous because the program is now used for something else. Marginalia runs only a compiler with the name clang from outside the repository, and refuses options that load further code. Whether clang has another such option is not fully checked; the function is `safe` in `pkg/names/clang.go`.

## What the design expected

| Expected | What happened |
|---|---|
| At most about twice as many lines as before | From about 8,400 to about 14,500, without tests: 1.7 times |
| Drawing takes at most 100 ms longer | A lesson: 250 ms before, 249 ms now, the middle of five runs. A file with 3,511 lines: 742 and 793 ms, only one run each |
| Pictures of both pages can be compared | Not done by a program. I looked at the new page, and it uses the old styles |
| The new server can serve the old page for a while, and the other way round | Wrong. The new page needs the settings of the repository, and the old server does not know them. The review of the design found it before the page was begun |
| Reading all names takes as long as before | 5.3 s, and 14.8 s before |

React was the part where I expected loss of speed. Two decisions avoided it. A line of source is one element with finished HTML in it, and not twenty components. And the pointers of other people, which move many times in a second, are drawn past React, because otherwise each movement would check the whole text again.

What was not planned: a guidebook for LLMs, as a help page of the program, and `marginalia names show map`, which prints what a function does and who calls it. The first was asked for during the work. The second was in the design as a small extra. While I wrote the guidebook I saw that an LLM needs it for almost every answer.

## What is not proven

- Marginalia has been used for one repository, by the person for whom it was made and by the LLM that wrote it.
- The way of publishing a release has never run. Only its settings were checked.
- One of the largest C files that people know, `quickjs.c` with 66,211 lines, is shown by neither page.
- The old program still answers on its own port. That person reads with it every day, and decides when it goes. Both write to the same database, which works because each takes a lock before it reads what it is going to change. A test with six writers at once lost nothing.

## Rules for the next port

- **Keep the form of the answers until both sides are replaced.** It costs some ugliness for some days, and it makes everything comparable.
- **Compare on real data, and write down why each remaining difference is right.** This holds where the old program can be asked for an answer and gives the same one each time.
- **Then test what a comparison cannot see,** as a person uses it: keys, drags, reloads, another width.
- **Ask again what the program trusts.** A file, a name or a network that was one's own may now belong to somebody else.
- **If you explain a failed test, test the explanation.** Mine predicted that the paragraph would be the same, and it was not.

If I began again, I would write the browser tests against the old page first. They would have run against both, and the paragraph that moved would have been found before I ported it.

## Trying it

```bash
git clone https://github.com/go-go-golems/marginalia && cd marginalia
make build                      # needs Go and Docker; with BUILD_WEB_LOCAL=1 Node and pnpm
cd /some/git/repository
/path/to/marginalia/dist/marginalia serve
```

Until the first pull request is merged, the code is on the branch `task/port-reader`. Open the page, press a line number and write a comment. Then run `marginalia comments pending` in another terminal: it prints your comment with its lines. Add some lines above it in the file and run it again. The number changes, and the text is the same. That shows that the place is found by its text. What happens if the line itself changes is a second thing to try: the output then says "changed since" and shows the old line.

The guidebook is `marginalia help guidebook`. The design, the diary and the scripts of both comparisons are in the repository, in `ttmp/2026/12/29/MARG-READER-PORT…/`.
