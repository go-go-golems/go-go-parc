---
title: "F12-OS: Five books in one file and a program that was copied too often"
aliases:
  - F12-OS library
  - Glimmung's textbooks
tags:
  - project
  - operating-systems
  - sqlite
  - full-text-search
  - memory
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Five books in one file and a program that was copied too often

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The newest of them, Glimmung, runs its services as isolated programs and shows a desk of windows. Since 25 December 2026 one of these windows is a library: five textbooks, 99 chapters with their figures and interactive programs, and one search over all of them. It works on the laptop alone, without a network.

This report has two subjects. The first is a design: how pages that were written for a browser on a large computer become one read-only SQLite file, and what follows from that decision. The second is a failure. The library ran well, a new kernel started, and the program was gone. To store its 1.8 MB, a database needed up to 16,803,520 bytes of memory and had 16,777,216. The cause is common wherever bytes travel in JSON, and the reason why a correct test did not find it is more common still.

> [!summary]
> - A set of documents that is written once and read often can be one SQLite file with its search index inside. Replacing it is then a change of a file's name, and no half state exists.
> - The index is a part of the file, so it can be made on another computer. The laptop does no work for a new edition except to verify a checksum.
> - Bytes as base64 inside JSON cost a third more on the wire. In the memory of the program that parses them they cost a multiple: here about 13 MB for 1.8 MB, because each step of parsing makes a copy, and the allocator rounds each copy up to a power of two.
> - A memory limit that was tested with an empty database has not been tested. The same request succeeded with 3 other programs stored before, and failed with 6.
> - On the laptop the first search takes 47 ms and later ones 7 to 20 ms. Without a question the service uses no processor time.

**Status.** The library runs on the laptop and is in use. One thing is open: whether the place where one stopped reading survives a restart there (in the simulator it did). The code is in a private repository; short excerpts are shown here.

## 1. What the books are, and what is wrong with them

Each book is a web page with programs in it. Two of the five put all chapters into one document and hide the ones that are not being read. The others bring their text or their programs as JSON, and a script writes a chapter into the page. One book is a page of 3.3 MB with 2.3 MB of scripts; another needs 7.7 MB, of which 6.3 MB are the sources of its interactive sketches.

In a browser on a development machine this is no problem. For a window on a small desk it is one, because each window would load a whole book to show one chapter. And no book can be searched together with the others.

So three things have to be made once, before anybody reads: smaller pages, a list of passages, and an index. The authors' files must stay as they are.

### Cutting without rewriting

A build step makes one page for each chapter by leaving out what belongs to the others. It keeps the frame, the styles and the scripts, and of the data it keeps what this chapter names. The largest page then has 881 KB, and most have far less.

Two alternatives were rejected. A page of our own that shows only the text would lose the interactive programs, which are the reason why these books are pages. Writing our own version of each program would be work without end, and a second version that can be wrong.

A **passage** is the unit of the search: a paragraph, an item of a list, a row of a table, a heading, or a program. The build step gives each one a number in its chapter:

```html
before:  <p>A <b>doorbell</b> is a register.</p>
after:   <p data-lib="57">A <b>doorbell</b> is a register.</p>
```

This is the only change in a chapter's text, and that can be tested: when the numbers are taken out again, the result must be the author's text, byte for byte. The number is also the way from a search result back to the place in the page.

Links need more care than text. `#s13-4` used to be a place in the same document, and is now on another page. The build step knows which chapter has which identifier and writes a table of its links into each page. A link that no chapter answers stops the build. In 1,766 links none was missing.

## 2. One file

The five books, their pages and scripts, 18,262 passages and the index are one SQLite file of 56,442,880 bytes.

```mermaid
flowchart LR
    subgraph dev["development computer"]
        A["authors' files, unchanged"] --> B["cut: chapters, passages, links"]
        B --> C["one SQLite file with its index"]
    end
    subgraph lap["laptop"]
        D["file on the memory card"] --> E["service files"]
        E --> F["service library: SQLite, read-only"]
        F --> G["web server: a chapter as a page"]
        F --> H["search"]
        I["service db: where one stopped"] --- F
    end
    C -->|"sent, then checked"| D
    style C fill:#dbeafe
    style F fill:#dcfce7
```

The laptop already has a database for everything that its programs want to keep. The obvious step was to import the books there. A comparison spoke against it:

| | A file of its own | Import into the shared database |
|---|---|---|
| A new edition | one file more, then the older one is removed | delete 56 MB and write 56 MB, in several transactions |
| The power goes in the middle | the old file is whole | a mixture, unless every row carries the number of its edition |
| A slow search | only the library waits | settings, notes and all others wait as well |
| What a reader's SQL can reach | the books, because nothing else is in the file | every table |
| Checking a copy | any computer with SQLite can open it | not possible |

The import has one advantage: it needs no second program with a copy of SQLite, which costs about 1 MB of memory. Everything else speaks for the file.

### A new edition without a half state

The file's name contains when it was made and the beginning of the SHA-256 of its content. From this follows a procedure in which each interruption leaves something usable:

```text
publish:
    build the file; the same books give the same bytes and so the same name
    if the laptop has this name: nothing to do
    send it in pieces, under a name that ends in .part
    after the last piece: give it its real name
    tell the service to look again
        it takes the newest file whose checksum fits, and opens it
    compare: is that the edition which was sent?
    only now: remove the older files
```

If the power goes while the file is being sent, the old edition is still the newest whole one. If it goes before the last step, two whole files lie there, and the newer one is taken. No step needs a note about what was going on.

The checksum of a large file is computed once, when it is new. On the laptop, sending took 1.9 s over the network cable, and with all checks 2.7 s.

### SQLite reads through another program

A service in Glimmung cannot open files. It asks the service `files`, which asks the driver of the card. SQLite separates itself from such questions by its *VFS*, a table of functions for reading, writing and locking. Ours has a function that reads, and its functions that write return an error.

SQLite asks for 4,096 bytes at a time. One message for each of them would be slow, so the VFS reads pieces of 64 KiB and keeps 128 of them. Which pages a question touches then matters more than how many rows it reads. The first search for *page table* sent 71 messages. The reason was a detail in the ranking: SQLite read every passage that it had found, with its whole text, only to learn whether it was a heading. A small index with exactly the columns that the ranking needs reduced this to 31.

## 3. A search that does not have to be learned

SQLite's full-text search, FTS5, has a language of its own. In it `c++`, a single quotation mark or the word `and` alone are mistakes. A person who types into a field does not know this language, so the service writes the question:

```text
typed:    nvme "phase tag" doorb

stage 1   the words side by side           "nvme phase tag doorb"*
stage 2   passages that have all of them   nvme AND "phase tag" AND doorb*
stage 3   only if there was nothing yet    nvme OR "phase tag" OR doorb*
```

The last word is a beginning, because somebody may still be typing. Within a stage FTS5's measure bm25 decides, multiplied by a weight for the kind of passage: a heading with these words counts more, a program less. One section gives at most two passages, so that a chapter about the subject does not fill the list.

These weights were a guess. To judge them, twenty questions and the section that each should find were written down *before* the search existed, with the rule that 18 of 20 must be among the first three results. All 20 were. 300 strings of quotation marks, operators and other scripts gave no error.

## 4. The pages in a browser engine that only interprets

The desk's engine is Blink from Chromium 122, without the operating system that it expects. Its JavaScript engine, V8, runs in a mode that interprets and never produces machine code, because a program that may write its own machine code needs a permission that this kernel does not give lightly. In this mode V8 has no WebAssembly.

**So interactive figures that need WebAssembly do not run on the laptop's own screen.** In one chapter three figures say so when the page opens; 31 files of the five books mention WebAssembly, and some say it only when they are started. In a browser on another computer they work.

Running all 99 chapters in this engine on the development machine showed two mistakes that an ordinary Chromium had hidden. A button's symbol did not exist in the engine's fonts. And one book could not load its text: the page's security policy allowed the name of the machine that had been asked for, and in this engine the page's own address has another name.

## 5. The program that was gone

The library came to the laptop at 23:23. It ran, it searched, all measurements were inside their limits. A few minutes later a new kernel started. The books were on the card, and the program that shows them did not start.

A service that is sent to Glimmung runs at once, and another service, `store`, writes it into the laptop's shared database, so that the next kernel can start it again. `store` had reported:

```text
library is not kept: statement 12: out of memory
```

"It" is the program and not the books: a compiled file of 890,848 bytes and an archive of 921,600 bytes with the same file once more, its page and its guide. Together these are 1,812,448 bytes. The database program had 16 MiB for SQLite.

### Following the bytes

`store` cuts the program into eight parts of at most 262,144 bytes. All of them go into one request, because either all rows should be there or none. A request is JSON, JSON has no form for arbitrary bytes, and so each part is written in base64, four letters for three bytes. The request has 2.4 million characters.

The database program takes the request apart with SQLite's own JSON functions. At the worst moment the following things are in SQLite's memory together. The column on the right says how each number is known:

| | Bytes | |
|---|---:|---|
| what SQLite holds in an empty database | 253,312 | measured |
| database pages that it remembers | 3,705,152 | measured, after 20 other programs had been stored |
| copies of all statements, made before the first one runs | 3,671,040 | measured, and it agrees with a calculation |
| the whole request in SQLite's compact form for JSON | 4,194,304 | read in SQLite's source: the buffer doubles until the text fits |
| statements being cut out; SQLite remembers the last four with their compact forms | about 5.0 million | the rest of the sum |
| **together** | **16,803,520** | measured |

16 MiB are 16,777,216 bytes.

The third line looks like waste and is not. While a query over the request is still open, SQLite does not remove a table, and a later statement in the same request may want to. So all statements are copied, the query is closed, and then the first statement runs.

### Why each copy takes twice its size

SQLite gets one block of memory at the start and divides it itself. Its allocator, *memsys5*, gives out powers of two, which keeps fragmentation within a bound that can be proved (SQLite's documentation, "Dynamic Memory Allocation In SQLite", sections 3.1.4 and 4). Each request is rounded up.

The parts have 262,144 bytes because that is a round number: 2 to the power of 18. In base64 a part has 349,528 letters, and gets 524,288 bytes. Six full parts and two smaller ones make 6 × 524,288 + 2 × 262,144 = 3,670,016, and 3,671,040 were measured. Database pages suffer in the same way: 4,096 bytes with their administration get 8,192.

### Why the test had passed

The same step had been tested in a simulator less than an hour before. The program was sent and stored, the machine was switched off and on, and the program came back. This test was correct. Its database was new.

With 16 MiB, and with more and more other programs stored before:

```text
 0 other programs:   stored
 3 other programs:   stored
 6 other programs:   out of memory
 9 … 30:             out of memory
```

What the other programs have written fills the pages that SQLite remembers. In an empty database the peak is 13,098,368 bytes and fits. In one that has been used it is 3.7 MB higher.

The laptop failed at statement 12, and the measurement on the development machine at statement 5. This looked like a contradiction for some hours. It is the same statement: `store` begins each request with seven statements that create its tables if they are missing, and the measurement had left them out.

### The check that printed it

The script that brings the library to the laptop had ended with these lines:

```text
     in the database: 0 version(s) of the service in store,
     …
all good
```

There should have been one version. The number was printed as information about what remains on the card, and nothing compared it with an expected value. The script now waits until `store` calls the version good, and fails otherwise. This was tried in both directions against a stand-in that answers in the laptop's place.

## 6. Two repairs

**More memory.** SQLite has 64 MiB now. Memory that is never touched costs nothing in this kernel, since a page is only assigned when it is first used. Whether 64 MiB are enough can be answered, because the size of a request is limited to 4 MiB and 64 KiB. For one with 4,135,121 characters and 20 other programs stored before, the peak was 20,211,392 bytes. So there is no permitted request of this kind that comes near the limit. With this change the library came back by itself on the laptop in each of the next two kernels that were started.

**No copies.** Messages in Glimmung can carry bytes behind their JSON, and the service that stores raw blocks uses that already. A request to the database could say where its bytes are and not contain them:

```text
JSON:    ["insert into store_text values (?, ?, ?, ?)",
          [id, "text", 0, {"$at": [0, 262144]}]]
behind:  1,812,448 bytes, as they are

when the value is bound:
    is [from, from + count) inside the bytes?     otherwise an error
    sqlite3_bind_blob64(statement, 4, bytes + from, count, SQLITE_STATIC)
```

`SQLITE_STATIC` tells SQLite that the place stays valid and that it need not make a copy. The JSON would shrink to some hundred characters, and the estimated peak is about 5 MB, most of it remembered pages. This was a proposal when the report was first written, with a condition: a request of 4 MiB, with 20 other programs stored, must stay below 8 MiB (8,388,608 bytes). On 26 December it was built, and **that condition is not met**: the whole database program needs 8,908,800 bytes at its peak on the development machine, the message included. The rule in the design guide, fixed before the code, had been written as a ratio instead, at most 2.5 times the bytes sent. The first version missed that one too, with 2.53; after a second saving, in the memory for remembered pages, it is 2.12. For the 1.8 MB of the library the peak is 6,758,400 bytes and no longer 17,481,728. On the laptop this has not been measured yet.

## 7. Results

| | Result | Where |
|---|---|---|
| Expected section among the first three results | 20 of 20 | development machine |
| All 99 chapters open at a given passage | yes, except the figures of section 4 | development machine, the desk's engine |
| Search, chapter, restart, the place is still there | yes | simulator |
| 56 MB sent, compared and opened | 2.7 s | laptop |
| First search after the start | 47 ms; the limit was 500 | laptop |
| Later searches | 7 to 20 ms; the limit was 100 | laptop |
| A chapter of 202 KB, handed out by the web server | 29 ms | laptop |
| The largest chapter, 881 KB, the same | 76 ms | laptop |
| Processor time in 20 s without a question | 0 ms | laptop |

The limits were written down before the service existed.

The time until a chapter *stands on the screen* was measured later, on 26 December, once for each of two chapters. The largest one, with 881,239 bytes, shows its first lines on the laptop's own screen 151 ms after the click; the limit was 1.5 s. The second, a chapter with many figures, needs 177 ms, and then its scripts keep the page busy for another 118 ms. On the development machine the same engine took 0.14 to 0.26 s for the largest. A small chapter is the slow one there: its first lines come as quickly, and then its scripts calculate for 13 to 19 s, during which nothing on the desk answers.

## 8. What holds elsewhere

- **A file that is only read can be replaced by a name.** Content that is made in one place and read in another needs no synchronisation protocol, if a new version is a new file, its name contains its checksum, and the old one is removed last.
- **An index is data.** If the format does not depend on the machine, it can be made where there is time and electricity.
- **Count the copies, not the bytes.** Base64 in JSON is known for its extra third. The larger price is paid by the parser, in memory, and only for large values. A format that carries bytes beside the JSON avoids both.
- **A round number can be the worst size.** A part of 2 to the power of 18 bytes becomes a little larger in each encoding, and an allocator with powers of two then gives it twice the room.
- **Test a limit in the state in which it will be met.** For a database that means after use.
- **A test that prints a number has to know which number is right.**

## Open questions

- Is the place where one stopped reading still there on the laptop after a restart?
- How long does the largest chapter take on the laptop's screen, and is interpreted JavaScript the reason?

## Related notes

- [[PROJECT REPORT - F12-OS - What a disk from a stranger may claim and what our own must keep]]: the volume on which the file lies, and how a renaming survives a loss of power.
- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]: how a service is replaced and kept.
- [[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]]: the engine that shows the pages.
