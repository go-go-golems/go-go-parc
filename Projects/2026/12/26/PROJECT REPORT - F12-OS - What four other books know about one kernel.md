---
title: "F12-OS: What four other books know about one kernel"
aliases:
  - F12-BOOKS report
  - F12-README report
  - Several textbooks in one reader
tags:
  - project
  - operating-systems
  - documentation
  - web
  - iframe
  - testing
  - x86
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What four other books know about one kernel

Chapter 20 of a textbook on microkernels describes a small leak. A processor has one set of registers, and all programs take turns with it. When its kernel switches from one program to another, it saves the registers of the first and loads those of the second, and it forgets one. So a program can leave a word there, and the next program can read it.

Somebody who was adding this book to a reading program had the task to note where it and another kernel treat the same question. They looked into the other kernel's code for the same place. It was not one register there. Four were missing. A test with two small programs printed this:

```text
lab9u: seg: reader 4: ds 1b es 0 fs 1b
lab9u: seg: reader 4: ds 1 es 1b fs 1
lab9u: seg: reader 4: ds 2 es 3 fs 2
```

The program called "reader" never writes these registers. The numbers 1, 2 and 3 come from the program beside it.

The other kernel belongs to F12-OS, a set of small kernels for one laptop, the Framework Laptop 12, with a textbook that explains them. On the evening of 24 December 2026 four finished textbooks of other kinds were put beside this one, in a local web page called the *reader*. They teach capabilities, microkernels, programmable operating systems and virtual machines, and have 75 chapters together. This report is about how pages that know nothing of each other were joined without changing them, what went wrong on the way, and what the comparison was good for. Its last part is about another page of the same evening, the landing page of the repository, and how one checks sentences that everybody reads first.

> [!summary]
> - Four books by four different programs have one property in common: each is one page that goes to a place when the part of its address after `#` changes. The design rests on this property and on nothing else.
> - A book is added with four small files and no change in its own. A hash over all files proves that they are unchanged, and it has to be checked on what the version control stores, not only on the disk.
> - 124 written relations connect the chapters of the other books with places in our own code. Writing them, and not showing them, found faults: a leak of four registers in 13 kernels, and five wrong or outdated statements in our own book and its kits.
> - All tests passed while seven chapters of one book opened with a program that had stopped. A person or a program has to look at the page.
> - A relation is a statement about two texts, and it becomes false when one of them moves on. At least six of the 124 are out of date two days later, and no test says so.

**Status.** The five books have been in the reader since 24 December, 20:17. A proposal for a more modern look was made and waits for the owner's choice. The imported books are kept in a private repository, because no licence allows publishing them. The code of the reader is private too; short excerpts are shown here.

## 1. What was in the way of a second book

The reader is a page on the owner's own computer. It shows the project's book, its source files, a diary and the logs in tiles beside each other, and on any line one can write a comment that is answered. ([[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]] describes this part.)

Our own book is one HTML file with all chapters in it. Its script shows one chapter at a time. A tile contains an `iframe`, which is a page inside the page. The reader's script and the book come from the same server, so the browser lets the one use the document of the other: it can read the text, listen for clicks, and set the position to which it is scrolled.

The reader did all this with names from our book. It looked for `.doc > article.on` to find the chapter that is visible, and took `ch` followed by a number for a chapter's name. A second book has other names.

One could think of changing the books. There are two reasons against it. A newer version of a book would need all changes again, and after some time nobody could tell the author's text from ours. The second reason is that the best part of these books are programs in the page: sketches that move, small machines that can be driven step by step. They belong to their page and stop working outside it.

## 2. What the four pages have in common

Before anything was designed, the scripts of all four pages were read. They differ in nearly every point:

| | Capabilities | Microkernels | Programmable systems | Virtual machines |
|---|---|---|---|---|
| Page | 2.2 MB | 7.7 MB | 4.7 MB | 2.6 MB in 56 files |
| Chapters in the page | all, below each other | all, one visible | one, written when opened | one, fetched when opened |
| Address of chapter 8 | `#ch8` | `#ch-8` | `#ch8` | `#ch8` |
| Address of section 8.2 | `#s8-2` | `#s-8-2` | `#ch8-8-2-synchronous-…` | `#s8-2` |
| What scrolls | the page | an element `#main` | an element `#doc` | the page |

One thing is the same in all four. The part of an address after `#`, the hash, says which place the page shows. When it changes, the page's own script goes there.

This is enough. The reader can move any of these pages by setting the hash, and never has to know how the page finds the place. The hash belongs to the book: the address `/books/capstone/ch8#s8-2` hands `#s8-2` to the page as it is. A uniform scheme for sections would look tidier in the address bar, and it would need a translation in both directions for every book. For the third book such a translation could not even be written without its list of titles.

The rest are questions with different answers. Which chapter shows now? Where is its text? To which chapter does this hash belong? Each book gets one short script, the **adapter**, that answers them. This is the complete one for our own book:

```js
export default w => {
  const d = w.document,
    now = () => d.querySelector('.doc > article.on');
  return {
    showing: () => now()?.id || '',
    text: ch => (now()?.id === ch ? now() : null),
    chapter: hash =>
      d.getElementById(decodeURIComponent(hash.slice(1)))
        ?.closest('.doc > article')?.id || '',
  };
};
```

It is a function of a window. In a tile the reader calls it with the window of the frame. When somebody opens the book's page alone, the page calls it with its own window, and comments work there too.

```mermaid
flowchart LR
    M["book.json: names, chapters, relations"] --> S["server"]
    O["original/: the author's files"] --> S
    S -- "the page, with three lines added while it is sent" --> F["frame in a tile"]
    A["adapter.js: three to nine short functions"] --> R["reader"]
    R -- "sets the hash" --> F
    F -- "direct calls: text, headings, scrolling" --> R
    S -- "list of books, comments, relations" --> R
```

The usual way to talk to a frame is by messages, which works across different servers. It needs a second program inside the page, a format for questions and answers, and a state for waiting. Here a function call does the same work. The price is that the script of a book could also use the reader's page. That is acceptable for books of the owner's own, and wrong for a page from a stranger. The server also sends a rule with each page that forbids it to load anything from another site; none of the four tries.

## 3. Unchanged, and how one knows

The author's files lie in a folder of their own, and the server adds three lines when it sends the page. A script computes one hash over all files of the folder, and a test compares it with the number in the book's manifest.

For the second book this was not enough. While its 2,022 files were being added to the version control system git, it printed for more than a hundred of them:

```text
warning: in the working copy of '…/recorded/arm64-bill.txt', CRLF will be replaced by LF the next time Git touches it
```

113 files end their lines with two characters, as Windows does. A setting on this computer told git to store them with one. The test said `books ok`, because it reads the files on the disk. A copy made from the repository on another day would have had other bytes. One line in a file for git's attributes now forbids the change, and all 2,027 stored files were compared with the disk once.

A test of a copy has to test the thing that will be copied from.

The same workspace had a second trap. The author's own `.gitignore` excludes the folder `book/`, because it can be built from the sources. It contains the page itself. An ordinary `git add` would have stored the whole book without the page that one reads.

## 4. A method that was tried on one book

The first book was added by the person who had designed the method. The other three were to be added by three helpers at the same time, each with a written method and without the designer. A method that has been tried on one book is a guess about the others. So before the text was written, the three pages were put in on trial, with nothing but a manifest and an adapter, and the browser test was run on all five. Then they were taken out again.

The trial found three faults in the shared part and two in the test. One example: a page of the fourth book puts the cursor into its search field when it loads. It did this also in a tile that was hidden, and the reader took it for a step of the user to that tile. It now ignores a change of focus that no action of the user has caused.

Another one: the test looked for the first visible book tile, and with five books there were two. It was changed to find the frame by its title, and then failed again, rightly. The frames had lost their titles in an earlier change. Programs that read a page aloud need them.

The three helpers then needed no change in the reader, with one exception: a test that looks for the word `undefined` in formatted texts, as a sign of a fault in the formatter, failed on five passages of a book about JavaScript. All five were right. The test now compares how often the word stands in the source and in the result.

## 5. The page that moved a little each time

The book on virtual machines passed 54 of 55 checks. The failing one opened a menu with the right mouse button, and the menu was gone at once.

The events of the page were recorded. The menu appeared, a `scroll` event followed after 1 to 6 ms, and the reader closes its menu at every `scroll`. Nobody had scrolled. This page starts an interactive program, and gives it its height, only when it comes near the window. Everything below it then moves.

A wait of 1.2 seconds in the test would have made it pass, and a copy of the test with this wait did pass. It was not used, because the same movement had a worse effect that no test had reported. The reader stores where one stopped as a distance from the top in pixels. When a chapter was opened again, its programs had not started yet, the page was shorter, and the same distance was another paragraph. Then the programs started, and the new position was stored. For one heading that had been opened at 70 pixels below the top of the tile:

| Opened | first time | second time | third time |
|---|---|---|---|
| before | −533 | −841 | −1,149 |
| after | 70 | 70 | 70 |

Each time, the reader of the book stood 308 pixels further down.

The author's page has a switch that starts all programs at once. Setting it was the obvious repair, and it was not enough. In the book's own page the adapter comes too late for 9 of 19 chapters. For these the adapter puts the waiting programs at the top of the window for a moment, unseen, so that the page's own observer starts them. After that one chapter still moved by 1,074 pixels. Four programs run something first and grow up to two seconds later, and then the browser itself moves the position, to keep the visible text in place, and the reader stored this as a movement of the user. The browser's correction is now switched off in a tile until somebody uses the page.

The test "a reload keeps the place" had passed all the time. It compared two stored numbers, and they were equal. What had moved was the text behind them. The remark in the diary names the proper repair for all books: store the heading and the distance from it, not the pixels alone. This has not been done.

## 6. Seven chapters that opened broken

All tests of the book on programmable systems passed. Then its chapters were looked at, one after the other. Chapter 7 showed "stopped on an error" where a sketch should move. In all, 7 of 24 chapters did.

The first guess was that our tile caused it. The author's page alone had the error too, in 12 of 12 openings of that chapter. The sketch computes the time since its last frame:

```js
dt = Math.min(0.1, (now - (this.last || now)) / 1000)
```

`now` is the time that the browser hands to a program with each frame. `last` was set when the sketch was started, with the ordinary clock. One expects `now` to be later. But the browser hands over the time at which the frame *began*, and this can lie before the moment in which the program asked. It did, by 85 to 411 ms. The difference is then negative. The line has an upper limit for the case that a frame comes late, and no lower one. With −0.095 seconds and 60 steps a second, the sketch looked for step −6 and found nothing.

This holds for every page that adds up frame times: the difference needs a limit on both sides.

The author's files stay as they are. The page has a menu that opens a sketch again and clears the error, and the adapter uses it once, after the first frame. Before, 7 of 24 chapters had the error, and afterwards none.

Why had no test seen it? The page catches the error and writes it into its own text. Neither the browser's console nor its list of failed scripts contains anything. A test would have to look for the words, and nobody had known that there were words to look for. The instruction to the helpers had contained one sentence for this case: look at several chapters yourself.

## 7. 124 sentences about two texts

What makes these books useful here is their relation to our own work. Each relation is written once, at the chapter of the other book, and shown at both ends: "In our work" above the chapter, and "In other books" beside our section or our source file.

```json
{ "to": "book/kern/ch9/kernel/proc.c", "at": "schedule",
  "why": "The hole of section 20.3 was open in our kernels until 24 December 2026: …" }
```

A test checks that the target exists. It cannot check the sentence. Three rules were given for that: read both sides before writing, say what is the same *and* what differs, and say where our code has run, on the laptop or in the simulator only.

| Book | Chapters | Relations | Chapters without one |
|---|---|---|---|
| Capabilities | 11 | 18 | 4 |
| Microkernels | 21 | 38 | 3 |
| Programmable operating systems | 24 | 35 | 5 |
| Virtual machines | 19 | 33 | 5 |
| | **75** | **124** | **17** |

17 chapters have no relation, and this is intended. A shared word is not a relation, and a link to something loosely similar costs a click and teaches nothing.

The work turned out to be a review of our own kernel, made by somebody who asks questions that its authors had not asked. Every sentence of the form "our kernel does the same" has to be checked in the code, and several did not survive.

**The leak.** "Our kernel saves all registers at a switch" would have been the sentence for section 20.3. The code saves the fifteen general registers, and what the processor itself stores. The registers DS, ES, FS and GS are left over from the time when memory was divided into segments. 64-bit programs hardly use them, and any program may write to them. The test above shows the result. A stricter test, with one program that writes and one that only looks, found a foreign value in 200 of 200 looks. Our own book had said in section 9.6 that a program's registers need no saving there.

The first repair saved the four registers at each switch, and the test still failed 200 times of 200. A *new* program that took over the table entry of a finished one inherited its values. The registers of a new program begin with zeros now, and the count is 0 of 200. The fault was in all 13 kernels that run programs, since each had begun as a copy of an earlier one; [[PROJECT REPORT - F12-OS - Where a textbook is wrong although every test passes]] follows this pattern further.

The rule behind the repair is short. Whatever a program can write, the kernel must save, clear or forbid. To find what is missing, list everything that a program can write, and tick off each item.

**A limit with a gap.** One book proves before a program starts that its loops end. Our interpreter for the firmware's methods stops a loop after a million rounds. While writing down this difference, a helper asked whether two loops inside each other can run longer, and measured it: four rounds of a loop of 900,000 gave 3.6 million rounds without an error. The limit counts for each loop alone. The entry now says so.

**Sentences of our own that were wrong.** The helpers were asked to report faults and not to repair them. Among them were two values called unknown that a log of the laptop contains, a choice between locks that no kernel makes, and a page of memory that is writable and executable although the text said that there is none.

**Their own drafts.** One draft said that three of four memory barriers forbid something that a PC never does. It is two. Another left out that the simulator's USB controller saves nothing across a sleep. Both were corrected when the source was opened again.

## 8. What becomes of a true sentence

On 24 December the memory protection for devices, the IOMMU, was switched on in the simulator only. Several relations said so, carefully: "so far only in QEMU", "on the laptop a device can still write to any memory". One helper wrote into the diary which entries would become false on the day when that changes.

It changed on the next day ([[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]). Programs, which on the 24th ran in the simulator only, now run on the laptop by the dozen. On 26 December the manifests are as they were on the evening of the 24th. At least six entries about the IOMMU are out of date.

Nobody has made a mistake here that a rule would have caught. The rule "correct the book in the same piece of work" is followed for the book. The relations are statements about the same facts, in another folder, and whoever changes the kernel does not see them. What could help is a test that knows which entries speak about the state of our code, for example a date in each entry and a list of those that are older than the file they point to. This has not been built.

The same happened on a page that everybody reads first.

## 9. A landing page, and numbers from memory

The README of a repository is the page that a visitor sees. Until that evening this one had described the folders of an earlier workspace. The new page begins from the question that each kind of reader brings:

| Reader | Question | Answer on the page |
|---|---|---|
| follows a link | What is this? | the first paragraph and a picture |
| knows kernels | Does it run on the real machine? | a table in which each claim leads to a log |
| wants to try it | What do I type? | commands that were run in a fresh copy |
| doubts it | Why should I believe it? | how statements are labelled, and what is kept |

Three rules were written down before the text. The commands are typed once in an empty folder. Every link must exist. Every number is counted or looked up.

The first version broke the third rule. It said that the kernel had done its work "25 times" on the laptop and had returned "24 of 25" times. Both came from memory. The logs said that 15 runs had passed every check, 9 had failed at least one, and one had been made to hang on purpose. The kernel was not as reliable as the sentence that praised it.

The commands worked: in a fresh copy, building the kernel, running it in the simulator and checking its log took 19 seconds and ended with `OK: 0 checks failed`.

By 26 December the README has 50 commits. The number that changes most often, how many pieces of the laptop's hardware are proved, is no longer typed by anybody. One table is the place where a person writes down what is proved. A script counts its rows and writes the result into the README, the hand-over notes, the table's own introduction and the board that the laptop shows. With the option `--check` it says whether all of them agree. This is the arrangement that the relations of section 8 lack.

## 10. Mistakes, and what found them

| Mistake | Found by |
|---|---|
| four registers that a switch neither saves nor clears | writing a sentence about another book's kernel |
| the first repair, which forgot new programs | the same test, run again |
| 113 files that git would have changed | a warning during `git add`, and then a comparison of all stored files |
| the page itself excluded from the repository | a test that asks git which files it ignores |
| a position that moves by 308 pixels with each opening | a different failing check, and the decision not to repair the test |
| seven chapters with a stopped sketch | looking at them |
| "24 of 25" on the landing page | counting the logs |
| at least six relations that are no longer true | reading them for this report |

## 11. What holds elsewhere

- **Look for the one thing that systems have in common before designing an interface for their differences.** Here it was the hash. The interface became small because the common part was used as it is.
- **Try a method on the second and third case before you write it down for others.** Five of the faults would otherwise have been found three times.
- **A failing check about a small thing can be the visible end of a larger one.** The question "why did the page scroll?" was worth more than a green test.
- **A frame's time can be earlier than the clock that you have just read**, at least in the Chromium in which this was measured. Limit a time difference on both sides.
- **Comparing with another system is a review.** It asks for each of its mechanisms what yours does instead. The answer "nothing" is often a decision, and sometimes a gap.
- **A sentence about the state of something else needs an owner or a date.**

## 12. Limits and open questions

- The relations were written by helpers that are language models, each in a copy of its own, and read by one more. No person has gone through all 124.
- The position in a book is still stored in pixels for all books. For four of them this is right only as long as the tile keeps its width.
- A tile loads the whole page of its book, 1.5 to 2 seconds. Two chapters of one book in two tiles load it twice. The laptop's own library, which cuts the same five books into chapters and searches them all, takes the other way: [[PROJECT REPORT - F12-OS - Five books in one file and a program that was copied too often]].
- The tests of our own reader still cannot tell a sketch that has stopped from one that has finished.
- The look: a page shows the present style and a proposal beside each other, with a switch for each of six parts. No choice has been made.

## Sources

All of these are in the project's private repository.

- Ticket F12-BOOKS: the guide, the main diary (four steps) and one diary for each of the three later books; scripts `04-trial.py`, `10-seg.c` and `10-seg-test.sh`.
- Ticket F12-README: the design and the diary of the landing page.
- `books/README.md`, the method; `reader/books.js` and `reader/books.py`, the shared part; `books/*/book.json`, the relations.
- Commits 640d4de and 7162fab (the first book and the reader), 85afbe8 (what the trial showed), 5f19df7, b892694 and 052e07a (relations), 679537b (the four registers), 179a1ca (98 browser checks without a window, one browser for each book).
- The script that writes the numbers of proved pieces: `03-pieces.py` of ticket F12-HARDWARE.

## Related notes

- [[PROJECT REPORT - F12-OS - Where a textbook is wrong although every test passes]]: the review of our own book on the same evening
- [[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]]: the reader and its comments
- [[PROJECT REPORT - F12-OS - Five books in one file and a program that was copied too often]]: the same books on the laptop
- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]: the change that made some relations false
- [[PROJECT REPORT - F12-OS - What it takes to say that each of 52 pieces of a laptop works]]: the table behind the number on the landing page
