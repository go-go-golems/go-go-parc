---
title: "F12-OS: What a file needs so that it is never half written"
aliases:
  - F12-OS files in SQLite
  - Glimmung home and private
tags:
  - project
  - operating-systems
  - file-systems
  - sqlite
  - crash-consistency
  - microkernel
  - testing
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a file needs so that it is never half written

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The newest of them, Glimmung, runs its services as isolated programs that send messages to each other. It could already write files to a FAT volume on its card, which any other computer can read. This report is about a second place for files, with other promises: two services that keep folders and files in SQLite databases of their own. One is for the person who uses the machine, the other has a private tree for each service.

The occasion was a rule of the same day. Programs of others that are brought to Glimmung, such as an interpreter for Scheme, shall not find a Unix there. An interpreter still has to load its library from somewhere. It gets it by asking a service, and this is that service.

Three questions decide how such a thing is built. What does a loss of power leave? Who may see which file? And how does one find out whether the answers are true, before a file is lost? The third one took the most work and found a mistake that was older than the project's file service itself.

> [!summary]
> - A file's name and its bytes are two rows in two tables. To write a file means to add new bytes beside the old ones and then to change one number in the row of the name. A reader finds the old number or the new one.
> - The same rule gives older versions, a wastebasket and changes of several files at once almost for nothing.
> - Who may see which file is decided by what the kernel says about the sender of a message, and never by a name inside the message. A service that speaks for a person must not lend this right to another service that asks it.
> - The real programs were run on a simulated card whose power went at every single write, with 21 different kinds of damage for each. 7 of 31,227 trials lost everything. All of them were at the first write of a new database, which an earlier test with 20,000 cuts had left out.
> - After one more flush at that place, 31,269 trials passed.
> - On the laptop the two services keep all nine rules that were written before the first run. The times that had been calculated were wrong by up to a factor of 2.5, in both directions, and section 5 says why.

**Status.** Built, tested on a simulated card, and in use on the laptop since 26 December 2026. Sections 1 to 4 describe the way there, and the speeds in them were calculated before the first run on the laptop. Section 5 has the measured ones. The code is in a private repository; short excerpts are shown here.

## 1. Two tables instead of one

A file has a place, such as `home:/notes/today.md`, and it has bytes. Most programs treat these as one thing. When a program opens a file and writes into it, the bytes under that name change one after the other, and whoever looks in the middle, or finds the disk after a loss of power, sees a part of each text.

Glimmung's tables keep the two apart. A row in `node` is a folder or a file: the number of the folder above it, a name, and the number of a *content*. A row in `content` says how long a sequence of bytes is and when it came. The bytes themselves are in `piece`, 64 KiB in each row.

| node | parent | name | content |
|---:|---:|---|---:|
| 7 | 0 | `notes` | – |
| 9 | 7 | `today.md` | **640** |

| content | size | | piece | bytes |
|---:|---:|---|---:|---|
| 640 | 11 | | 640 · 2²⁰ | `Buy bread.` |

Somebody saves `Buy milk.` under the same name. The service adds content 812 with its piece, and changes the last column of node 9 from 640 to 812. Content 640 stays as it is, and so does every content from the moment at which it is complete.

SQLite makes the steps of one transaction count together or not at all, so the number is 640 or 812 at every moment. This is enough for the promise, and it does not depend on the size of the file. A film of 300 MB arrives in many transactions, one for each megabyte. Its content has no node yet, and nobody sees it. The last transaction only sets the number.

### What follows without further work

**Older versions.** Content 640 is still there. If the file keeps a list of the contents that it has had, a person can go back, and that means to change the number again. Glimmung keeps ten for each file, for 30 days, and gives them up earlier when a new file needs the room.

**A wastebasket.** A node has a column `gone`. To remove a folder is to write the time into one row, however many files are below it. Everything below is then out of reach, because each path leads through this row. To restore it is to take the time out.

**Several files at once.** A program of five files works only if all five are of the same version. Their contents arrive first, unseen. Then one transaction changes five numbers.

```js
await folder("home:/site").together((site) => {
  site.file("index.html").write(page);
  site.file("old.html").remove();
  site.file("draft.md").move("home:/site/about.md");
});
```

**Reading goes on undisturbed.** Whoever reads a large file in pieces asks for them by the number of the content. If somebody writes the file meanwhile, the reader still gets the old bytes to the end.

### Why pieces of 64 KiB

SQLite keeps a table in pages, here of 4 KiB. A value that is longer than a page continues in a chain of further pages, and each names the next one. So whoever wants the last bytes of a value of 1 MiB reads 256 pages before them. Short values avoid this, but each value costs a row, and each separate question to the card costs 0.35 ms before the first byte arrives.

The trial counted the questions, blocks and flushes for 30 combinations of page and piece, and turned them into times with a formula that fits what the laptop has measured on this card:

| Page | Piece | 32 MiB written | and read | 4 KiB in the middle | a small file written |
|---:|---:|---:|---:|---:|---:|
| 4 KiB | 4 KiB | 11.1 MB/s | 25.5 MB/s | 0.9 ms | 1.7 ms |
| **4 KiB** | **64 KiB** | **12.4** | **71.3** | **2.1** | **1.7** |
| 4 KiB | 1 MiB | 12.4 | 81.0 | 13.8 | 1.7 |
| 64 KiB | 64 KiB | 11.8 | 56.1 | 1.9 | 10.6 |

All of these are calculated; the measured values are in section 5. The column "written" shows the price of the whole design. In SQLite's log mode each byte goes to the card twice, first into the log and later into the database. The FAT volume on the same card takes 48.5 MB/s, measured. So the documentation of the service sends large files to the FAT volume, from 32 MiB on. The words in a script are the same for both places, and only the beginning of the path differs.

## 2. Whose file is it?

The second service, `private`, has a tree for each service that asks for one. When the service `notes` writes `private:/cache/index.json` and the service `lamp` reads the same path, `lamp` gets "there is no private:/cache". The path does not name an owner, because a name in a message proves nothing: anybody can write it.

What proves something is the envelope. Glimmung's kernel delivers each message and adds two facts that the sender cannot change: the name of the program that sent it, and whether this program is the one that came with the kernel, or a text that somebody has sent to the machine later under the same name. Both together are the owner. A later `notes` from a stranger does not open the files of the built-in one. In the program every question to the database begins with the owner's number, and 13 versions of the program with one planted mistake each, among them one that forgets the owner in a single statement, made sure that the tests would notice.

### Speaking for somebody else

A person should be able to look into the files of the services, for instance to see what fills the card. But a person does not send messages. A web page does, and it asks by way of the service `files`. So `private` has to open everything to `files`, and here a well-known difficulty begins. If `files` passes on whatever it is asked, then every service can read the files of all others by asking `files`. In the literature this is the *confused deputy*: a program with more rights than its caller, which uses them for the caller.

There are two parts to the answer. `files` looks at who asks, and passes a question for `private` on only if it comes from the web server or from the prompt. And the web server offers services a call to make a request of it; there it refuses the paths of `private`, also when they are written in another way, such as `%70rivate`. One start of the whole system in a simulator had a service that was sent for this purpose and tried every way:

| Way | Answer |
|---|---|
| its own `private:/` | its own files |
| `private:/session` | `missing: there is no private:/session` |
| through `files` | `locked: … A service asks private for its own` |
| through the web server | `locked: ask the service private for your own files` |
| the whole database as a file | `locked: this has the files of all, and is for a person` |
| the blocks of the card | `these blocks belong to the services db, home and private` |

The last line is a wall one level below. The two new services and the older service `db` share an area of 1 GiB on the card. A small service, `block`, gives each of them blocks that begin at number 0 and adds the real beginning itself, by the asker's name as the kernel says it. None of the three can even express the number of a block of another one.

## 3. A test for the worst moment

A test that writes a file and reads it back shows nothing about a loss of power. The dangerous moments last microseconds, and pulling the plug by hand finds them rarely. SQLite's own authors simulate the disk instead and cut there. The same can be done with whole services, if their connection to the kernel is narrow. Here it consists of a few calls: send, receive, memory, the clock.

The test runs the real programs as processes of an ordinary computer and plays the kernel and the card. A script lets a person and a service write, move, remove, restore and replace files. The simulated card keeps a list of every write and every flush. Then, for each place in the list:

```text
for each place k in the list of writes and flushes:
    for each of 21 kinds of damage:
        card = everything before the last flush in front of k
        of the writes between that flush and k:
            some arrive and some do not, in any order;
            one may be half new and half old, or noise
        start the programs on this card
        both databases have to be whole
        every file has to be, byte for byte, what it was
            before or after the step that was cut
```

A flush is the only promise that a card makes. What was written before it is safe, and among the writes after it the card chooses the order freely. So "some arrive, in any order" is no exaggeration. It is what the standard allows.

### Seven of 31,227

In the first complete run, 31,220 trials passed. The other seven all said "file is not a database", and they lay at two places of the list, number 8 and number 35. These were the very first page of the one database and of the other.

Everything that SQLite changes in log mode is protected by the log, whose entries have checksums. An incomplete entry is recognised and ignored. But the first page of a new database goes directly to its place, since at that time there is nothing to protect. SQLite's connection to numbered blocks, which is our own code, then noted the new length of the database in a separate block, and sent one flush for both:

```text
write   the first page
write   the length: 1 page
flush
```

If the length arrived and the page did not, the next start found a database of one page, full of zeros. This is not repaired by anything, and the service would have refused every question from then on.

The correction is one flush between the two writes, only as long as the length is still 0:

```c
if (p->kind == F_DB && (u64)db_bytes != rec.bytes) {
    /* But the first page of all is not in a log. Until it is safe, there is
     * no database: its size stays 0 */
    if (!rec.bytes && blk_flush()) return SQLITE_IOERR_FSYNC;
    if (rec_store()) return SQLITE_IOERR_FSYNC;
}
```

With it, 31,269 trials passed.

The mistake was not new. The same file had been in use under another database since the day before, and had been tested with 20,000 cuts. That test began each time with a database that existed, because the creation was regarded as preparation. It was the one moment with a mistake. **The setup of a test is a part of the system that the test does not look at.** It is worth asking of each test what it does before it begins to count.

The rule behind the correction holds for every storage format. A block that says "this other block is valid" needs a flush between the two, unless a checksum lets the reader notice that the other one never came.

### Two mistakes that were none

Thirteen versions of the program with one deliberate mistake each check the test itself. Two of the first thirteen were not noticed, and both times the test was right.

One replaced `count > size - from` by `from + count > size`. A sum of two numbers from a stranger can overflow and then pass a check, so this looks like a classic mistake. Here `from` has been compared with the size one line earlier, `count` is limited to 1 MiB, and the function that reads numbers takes at most 18 digits. The sum cannot overflow, and both lines do the same.

The other left out a precaution. Before a new area gets its mark, three blocks are filled with zeros, so that no log of an earlier life can be taken for a new one. The simulated card had always begun with zeros, so the test got a card with an old log, whole and full of files. Still nothing was lost. The reason is in SQLite's source: it removes a log by itself when the database beside it has no page. The zeros are a second protection, and the comment in the code says so now.

An earlier run had reported both as "noticed". In that run the test's words did not fit the programs any more, and it failed on every version, also on the right one. So a run with planted mistakes says something only if the version without a mistake passes in the same run.

## 4. What only the whole system showed

The tests above play the kernel, and have no web server and no page. One start of everything together, in a simulated machine, found four more mistakes in an hour, all in the JavaScript around the two services:

- The service `files` did not start at all. It listened to an event of `home` without naming it as something that it needs. A check of all descriptions, which takes one second, existed and had not been run.
- A file came out of the web server with 0 bytes. The code that adds times to a folder's list asked whether the answer has `entries`. An array of bytes has a function with this name, so a piece of a file was taken for a list. In JavaScript the question has to be whether `entries` is an array.
- The button "Restore" stood in seven lines, with one letter in each. The automatic check of the page had clicked it successfully. A picture showed it at once.
- The script that shall later run on the laptop used a word that does not exist there. It now runs in the simulator first.

## 5. On the laptop: nine rules, and two wrong calculations

A script writes, reads and compares on the real card. It has nine rules with limits, which were fixed before its first run. The first rule protects what is already there: before the script writes anything, SQLite has to say that the older database on the same card is whole, and once more at the end.

The first run stopped at exactly this rule and wrote nothing. The service `db` ends each statement after one second, because it answers one question at a time, and the check of 17.7 MB took longer. The way out was to divide the question and not to weaken the rule. SQLite's `integrity_check` accepts the name of a table. So the script asks for each of the 26 tables, and other services are answered in between. These two kinds of check also got four seconds, and every other statement still has one.

The second run passed all nine rules, with a new kernel in the middle of it:

| | Limit | Calculated | Measured |
|---|---:|---:|---:|
| a small file written, in the middle of 200 | 5 ms | 1.7 ms | 2.17 ms |
| a small file read again | 3 ms | 0.51 ms | 0.17 ms |
| 32 MiB written | 8 MB/s | 12.4 | 10.6 |
| 32 MiB read | 40 MB/s | 71.3 | 52.3 |
| 4 KiB anywhere in it, in the middle of 200 | 5 ms | 2.1 ms | 4.24 ms |
| longest wait of a question to the other database meanwhile | 100 ms | – | 7.12 ms |
| the check of the old database, asked as one question | – | 3.4 s | 1.38 s |
| after another kernel has started | same bytes | – | 200 of 200 files, 32 of 32 pieces |

A service that wrote 17 MiB into its 16 was refused, and the room of the person's files did not change.

### Where the calculations went wrong

All of them used one formula: a question to the card takes 0.35 ms, and 0.042 ms for each block of 4 KiB in it. It had been made from the speed of one long reading and from the time of single writes.

**The check was 2.5 times as fast.** I had assumed that SQLite reads each page twice, once to check the shape of its trees and once to check the rows. A test with 30 MB seemed to confirm it: 1.96 questions for each page. But the rows in that test had 1,100 bytes. A value that is longer than a page continues in overflow pages, and the second part of the check does not look at them. Counting again with other rows shows it:

| Size of a row | Questions for each page |
|---:|---:|
| 1,100 bytes | 1.91 |
| 5,000 bytes | 1.18 |
| 16,000 bytes | 1.22 |
| 262,144 bytes | 1.00 |

The laptop's database holds mostly program texts and firmware, in parts of up to 256 KiB. So the factor of 2 was right for the test and wrong for the machine. The remaining factor of 1.2 is the formula: one page after the other takes 0.31 ms and not 0.39.

**4 KiB anywhere took twice as long.** The service needs four questions with 22 blocks for it, which is 2.3 ms by the formula, and 4.24 were measured. The formula knows nothing about the distance between two places. That the card needs longer for a jump is a guess so far, and a measurement of single jumps would show it.

So the same formula was too high for neighbouring pages and too low for distant ones. It had been fitted to neither.

## 6. What to take along

- **Separate the name from the bytes.** If bytes never change after they are complete, then replacing, undoing, removing and changing several files at once are all changes of a few numbers.
- **Know where the log does not reach.** A transaction protects what goes through it. The creation of the log, of the database and of its own notes about sizes happens outside.
- **Ask the envelope, not the letter.** Who sends a message is a fact that the kernel has. And a service with more rights than others has to look at who asks it, each time.
- **Run the real program in the test.** A narrow interface to the kernel makes a service testable thousands of times in minutes, without a machine.
- **Plant mistakes.** A test that has never failed says little. Here each of 13 deliberate mistakes had to be noticed.
- **Give a test the data of the real machine.** A count that was right for short rows was wrong for long ones by a factor of 2.

## 7. What is open

- Everything rests on the card's flush. SQLite's documentation warns of devices that report it too early. Whether this card keeps its promise can only be shown by cutting its power for real.
- Whether 512 MiB are enough for a person's files will show in use. The next larger place on the card belongs to the FAT volume.

## Sources

- SQLite documentation, version 3.55.0: "Write-Ahead Logging" (`wal.html`), "How SQLite Is Tested", section 3.3 "Crash Testing" (`testing.html`), "Internal Versus External BLOBs" (`intern-v-extern-blob.html`), "Database File Format" (`fileformat2.html`), "How To Corrupt An SQLite Database File" (`howtocorrupt.html`).
- Earlier reports of this project: [[PROJECT REPORT - F12-OS - What a disk from a stranger may claim and what our own must keep]], on the FAT volume; [[PROJECT REPORT - F12-OS - What has to be true before a database may say saved]], on the database below.
