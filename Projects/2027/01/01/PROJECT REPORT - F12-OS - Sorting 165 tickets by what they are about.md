---
title: Sorting 165 tickets by what they are about
aliases: ["Subjects from weak signs in F12-OS", "The reading site of Glimmung in small scripts", "A classification that failed without a message"]
tags: [project, f12-os, marginalia, javascript, classification, documentation]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 701c8c4
ticket: F12-MARGINALIA-SCRIPTS
model: claude-opus-5-6
session: 2e2c3c40-c902-4e53-8897-6dd3a26c74ee
---

# Sorting 165 tickets by what they are about

Glimmung is a small operating system for one laptop, the Framework Laptop 12. Its repository also holds the writing about it. Every piece of work has a **ticket**: a folder with a design guide, a diary, a list of tasks and a changelog, created by the command-line program `docmgr`. In nine days, 165 tickets came together, and beside them about 320 entries of an engineering journal.

People read all this in the browser, with a program called [Marginalia](https://github.com/go-go-golems/marginalia). It shows the texts and the source code of a repository, and readers write comments beside them. Until this work, its page of tickets was one column with 165 names. Somebody who wanted to know what had been learned about battery life had to know already that the answer was in `F12-HWP-STUDY`.

This report describes how the tickets got folders and subjects, and what each document now says about itself when the pointer rests on its name. The scripts for this are short. What took the work was to find out which of the things that we already write down can be trusted to sort them, and how to notice when the sorting is wrong.

> [!summary]
> - The obvious data was too weak. Of 164 tickets, 65 had only topics such as `kernel` or `hardware`, which fit nearly everything in an operating system.
> - Several weak signs together were enough: the topics, and words in the name and the title. Each ticket has one to four subjects.
> - A change of notation took a subject away from four tickets. Nothing reported it, and every total that the test looked at was still right. Comparing the complete result before and after showed it.
> - The reader of the site wanted the list of tickets by *day*, and not by subject. Where something stands and what it is about are two questions, and they got two pages.

## The site and its scripts

A repository can tell Marginalia what its site should look like in a folder `.marginalia.d`. Each JavaScript file in it describes one part. This is the one for the list of tickets, shortened:

```js
import { shortDay } from "./lib/days.js";

export default s => s.tickets(t => t
  .folders(x => x.date, f => f.title(shortDay).order("newest")));
```

`s` stands for the site. The function `x => x.date` is a **rule**. Marginalia calls it for each ticket, and its result names the folder in which the ticket stands: all tickets with the same date share one. `shortDay` turns the name `2026-12-30` into the title "Wed 30 December 2026". When a new ticket appears in the repository, the rule runs for it, and nobody has to touch the script.

A rule can also return a list of names. Then the ticket stands in several folders. This matters below.

Ten such files and four helpers describe the whole site, in about 500 lines. The rest of this report follows the one question that they could not answer by themselves: which name should a rule return, if the folders are to say what a ticket is *about*?

## What a ticket says about itself

Each ticket begins with a block of metadata, which a person or a coding agent fills in when the ticket is made. For one of them it contains this:

```yaml
Title: Characterize HWP response under controlled loads
Ticket: F12-HWP-STUDY
Topics:
    - hardware
    - kernel
```

HWP is a mechanism of Intel processors that chooses the clock rate. So the ticket is about the processor and about energy. I expected the field `Topics` to say this, because that is its purpose. It says `hardware` and `kernel`. The line `Ticket` holds the **name** of the ticket, by which other texts refer to it.

Before writing any rule, I counted what the three possible sources contain. There were 164 tickets at that time.

| Source | What I found | As folders |
|---|---|---|
| `Topics` | In 65 tickets, each topic is a general one | One folder with 65 tickets |
| The beginning of the name, such as `HWP` | 123 different ones | 123 folders, most with one ticket |
| Words in the name and the title | Present in every ticket, in no fixed form | Need a list of words |

I called a topic general if it says only that the work happened in this project: `kernel`, `hardware`, `services`, `bench`, `microkernel`, and `devloop`, the name of the kernel's folder. `F12-HWP-STUDY` is one of the 65.

None of these topics is wrong. The ticket about HWP *is* about hardware and the kernel. The topic only fails later, when it has to tell one ticket from another. A word that fits nearly everything separates nothing.

## A rule from several weak signs

The rule that came out of this knows ten subjects. Each has a list of topics and a list of words. This is the one for power:

```js
{ name: "Power",
  topics: ["power", "energy"],
  words: any("power, energy, battery, sleep, idle, heat, hwp") }
```

A ticket has this subject if one of its topics is in the first list, *or* if one of the words stands in its name or its title. One sign is enough. The function `any` makes a pattern from the words, which fits only whole words, in capital or small letters: `heat` fits "Heat", and not "theatre". In the name, the hyphens count as blanks.

`F12-HWP-STUDY` contains the word `hwp`. It stands in the list of Power and also in that of Processors. So the rule returns both names, and the ticket is under both. Somebody who looks for clock rates finds it, and so does somebody who looks for battery life. Neither has to guess which of the two the author would have chosen.

![The page Subjects with "Power" chosen: the list begins with "Runtime device power and deep idle on the Framework 12" and contains "Characterize HWP response under controlled loads", F12-HWP-STUDY](_assets/f12-site-subject-power.png)

*The page Subjects, with Power chosen. Below the tickets follow their guides and diaries.*

Of today's 166 tickets, 73 have one subject, 61 have two, 24 have three and 8 have four. None has none. The largest subject, Graphics, has 67.

The words need care, because they mean different things in different places. "Image" is a picture in one ticket and a boot image in the next, so only longer forms count, such as "image graphs". "Start" stands in many titles and does not count at all, while "start menu" does. I found these by reading the list of tickets of each subject, one after the other. No count would have shown them.

## The mistake that the test did not see

I first wrote the words as regular expressions, the notation for patterns in JavaScript, and then changed them to plain lists, which are easier to read and to extend. The function `any` got a text with commas and made the pattern from it. The site started. The test, which asks for each ticket whether it has at least one subject, said that all was well.

Two things had gone wrong.

- **A lost character.** `touch\w*` means "touch, and any letters after it". In a regular expression this is right. Inside an ordinary JavaScript text, `\w` is not a known escape, and JavaScript drops the backslash without a complaint. The rule now looked for "touch" followed by letters *w*. "Touches" no longer fitted.
- **A line break.** The lists are wrapped at 80 columns, and "image graphs" had come to stand across the end of a line. The pattern now asked for these two words with a line break and several blanks between them. No title has that.

Four tickets lost a subject. Later I put both mistakes back into the present scripts to see the effect again. The word lists have changed a little since, and now it is three:

| Ticket | Title | Lost subject | Kept | Cause |
|---|---|---|---|---|
| F12-FRAME-PACING | Measure picture age and schedule Classic frames | Processors | Graphics, Desk and apps | `schedul\w*` lost its backslash |
| F12-VM-REUSE | Reuse browser memory and reduce repeated first touches | Devices and network | Browser, Processors, Memory | `touch\w*` lost its backslash |
| F12-GRAPH | Compile motion scores into reusable image graphs | Graphics | Languages and systems | the line break in "image graphs" |

Look at the column "Kept". Every ticket still has a subject. The sizes of three subjects have changed by one, among numbers between 10 and 67. A person who opens the page sees nothing unusual, because a ticket that is missing from a list looks exactly like a ticket that does not belong there. The very property that made the rule useful, that one sign is enough and several may fit, also covers the loss of a sign.

What showed it was a file. I had written the complete result, each ticket with its subjects, into a text before the change, did the same after it, and compared the two. Four lines differed.

The general form of this is worth keeping. A change that should only alter the notation makes a strong promise: *the result stays the same, for every input*. That promise can be checked directly when the inputs are at hand, and here they were: 165 tickets, in less than a second. A test of totals checks something much weaker. The repaired function understands `touch*` and evens out blanks, and both cases are in the test with their known answers.

This does not catch everything. A ticket about a camera, with "pictures" in its title, would come under Graphics, and no test would object. Only a reader can notice it. For that case, `.marginalia.d/README.md` in the repository names the file with the words. One takes "pictures" out of the list of Graphics, or puts a longer form there.

## By day or by subject

In my first version, the page of tickets had folders by subject. It seemed the natural use of the work above. Then the person who works with this list asked for folders by day.

The two orders answer different questions. *What do we know about battery life?* is a question about the content. *Where is the thing that we did on Wednesday?* is about a place, and this is what the list was needed for. For a place, other properties count:

- A ticket has one day, and it never changes. A ticket with three subjects stands in three folders, which makes a list longer and raises the question whether one has seen all of it.
- The day needs no rule that could be wrong.

So the list of tickets, and the list of files at the left, have folders by day: nine lines in place of 165. The subjects have a page of their own, in which one chooses a subject and sees its tickets, guides and diaries together. Design guides and diaries, which one rarely looks for by date, kept their folders by subject.

![The site: at the left, tickets in folders by day with the folder of 30 December open; beside the diary of F12-OBSERVER a card with its title, 11 steps, the date, and the newest step with its first paragraph](_assets/f12-site-days-and-card.png)

*The list of files at the left, and the card of a diary.*

## What a document can say about itself

A name such as `01-diary.md` says little, and there are 184 files of this name or a similar one. Marginalia can show a **card** when the pointer rests on a link, and a script can say what is in it. Until now, this worked for links in texts. For this ticket it was extended to the list at the left, and a script now gets the metadata and the sections of a document for its card.

I counted again before deciding what a card should show. Of the 600 documents that `docmgr` had made, all had a title, a ticket and a status. Only 276 had a summary, and about 185 said what they are for. A card with fixed rows would have been half empty for half of the documents. So a row without a value is left out, and without a summary the first paragraph takes its place.

What is useful depends on the kind of document:

| Document | What its card shows |
|---|---|
| Design guide | Summary, purpose, source files, and the titles of its chapters |
| Diary | The number of steps, and the newest step with its first paragraph and its commits |
| Tasks | How many are done, and the first open ones |
| Changelog | The last entry |

The newest step is the last one in the file. That holds because the steps of all 184 diaries are in rising order, which I checked and did not assume. The check also found something else. The newest step of one diary is called "Step — Include the missing deep package residency". It has no number. The pattern for a step was `/^Step \d+/`, so the page of this diary had shown the step before it as the newest one. Nobody had noticed, for the same reason as above: a page with one step too few looks complete. The pattern is `/^Step\b/` now, the word "Step" at the beginning, and the page and the card share it. The picture above shows this step in the card.

To see whether the cards work, I asked the server for the card of each of the 1,662 Markdown files of the repository. None had an error. Twelve had no title, because these files have no heading, and their cards began with four asterisks: the marks for bold text with nothing between them. They now show the name of the file.

## A list that should not exist

The plan had one more page, a table of all system calls, the requests by which a program asks the kernel for something. Marginalia knows the functions in the source, and those that carry out system calls have names that begin with `sys_`. The page was three lines of script and showed 17 rows.

I looked up how a program makes a call. It does not use these names. It uses constants, `UCALL_…`, and there are 29. Several of them are handled without a function of their own. The table would have looked complete and lacked nearly half. They stand in the source like this:

```c
enum {
    UCALL_DESCRIBE = 1050,
    UCALL_SEND = 1051,
    UCALL_WAIT = 1052,
    /* … 26 more */
};
```

A script can ask Marginalia for a function, a type or an `enum` by its name. This `enum` has none, and its members are not listed by themselves. So the page could not be made right, and I removed it.

The search had answered the question that was easy to ask, which functions have this beginning, and the title of the page claimed the answer to another one.

## Two names that are the same

The review of the changes in Marginalia found a mistake of a related kind. The list at the left asked for the card of a ticket by its identifier, such as `F12-HWP-STUDY`. Two ticket folders can have the same identifier, and Marginalia had always allowed that. The server answered with the first one that it found. For the older of the two folders, the card then showed title, status and tasks of the newer.

The list knows precisely which folder the pointer rests on. It had given up this knowledge by asking with a weaker name. Now it asks with the path of the folder. F12-OS has no two tickets with one identifier, so the mistake would not have appeared here. It was found by reading.

## Merging beside somebody else's work

The result had to go into the branch `main`, and the folder with `main` was in use. Another coding session had edited files in it, and one file was **staged**, which means marked for its next commit.

Git refuses an ordinary merge in this situation. A merge writes a new commit from the staging area, and it cannot know whether the staged file should be a part of it. In a small repository made for this test, Git 2.43 stops with the message that local changes would be overwritten, although the merge does not touch the file.

There is a second way to change a branch. If a commit already contains everything that the branch has, the name of the branch can simply move **forward** to this commit, and nothing new is written. `main` had commits of its own, so it could not move forward to my branch. But it could move to a merge commit, if somebody made one elsewhere. When a branch moves forward, Git only replaces the files that differ between the two commits, and leaves all others as they are, staged or not. If one of the files in question had local changes, it would refuse. So the work can be divided:

1. In a second working folder (`git worktree`), check out the present commit of `main` without its name (`git checkout --detach main`) and merge the branch into it (`git merge --no-ff`). This creates the merge commit, while `main` still stands where it was. The test can run on the result.
2. In the folder that is in use, `git merge --ff-only` with the merge commit. `main` moves forward to it.

If `main` has moved in the meantime, the second step refuses, and one repeats the first. I compared checksums of the other session's changes before and after, both staged and not staged. They were the same.

## What I would do again, and what not

I would count before writing rules. Both counts changed the design: the first removed the idea of folders by topic, the second the idea of a card with fixed rows.

I would ask earlier how the site is used. The folders by subject on the page of tickets were built, tested and described in a guide before the person who works with the list said that they look for days. One question at the beginning would have been enough.

I would save the complete result of a classification from the first day on, as a file that a comparison can use. I had it by luck, from an earlier step.

## Open questions

- **Are the subjects right?** I read the lists once. Whether they help somebody who does not know the project has not been tried.
- **The words will age.** When a new area of work begins, its tickets get a wrong subject or none. The test fails for none. For a wrong one there is no alarm.
- **34 of 327 journal entries have no subject.** They have no ticket, so the rule reads their title and first paragraph. Many of them are about a ticket and do not name it.
- **Guides name source files that are gone.** In the cards, 30 of these links lead nowhere.

## General lessons

- **Measure how well a field separates, before sorting by it.** Count how many items have only values that nearly all others have, too. A field can be filled in everywhere, and correctly, and still be useless for this.
- **When only the notation changes, compare complete results.** This works when the inputs can be listed and the rule is fast. Totals and rules such as "each has at least one" are for the time after that, when inputs are added.
- **The more signs a rule accepts, the less one notices the loss of one.** Each sign needs a known case of its own.
- **Ask whether the title of a list promises more than its search finds.** A list with missing entries gives no sign of it.
- **Pass on the most precise name that you have.** If a part of a program knows the path, it should not ask with a shorter name that two things can share.

## Exercise

F12-OS is private, but the mistake with the lost characters fits into three tickets. This needs Marginalia at commit `b18f1e2` or later, built with `make build`, and called `marginalia` below.

```bash
mkdir subjects && cd subjects && git init -q .
new() {
  d="ttmp/2027/01/0$1/$2--x"; mkdir -p "$d"
  printf -- '---\nTitle: %s\nTicket: %s\nStatus: active\nTopics: [%s]\n---\n' \
    "$3" "$2" "$4" > "$d/index.md"
}
new 1 AB-1 "Touchscreens that wake up" hardware
new 2 AB-2 "A touch of the keyboard during sleep" kernel
new 3 AB-3 "Less power at rest" "kernel, power"
```

The rule, as `subjects.js`:

```js
const any = words => new RegExp(`\\b(${words
  .split(",").map(w => w.trim().replace("*", "\\w*")).join("|")})\\b`, "i");
const SUBJECTS = [
  { name: "Input", topics: ["input"], words: any("touch*, keyboard") },
  { name: "Power", topics: ["power"], words: any("power, sleep, wake") },
];
export const subjects = t => SUBJECTS
  .filter(s => s.words.test(t.title) ||
    t.topics.some(x => s.topics.includes(x)))
  .map(s => s.name);
```

And `list.js`, which prints the complete result:

```js
import { tickets } from "marginalia";
import { open } from "marginalia/live";
import { subjects } from "./subjects.js";
for (const t of open().get(tickets()))
  console.log(t.id, subjects(t).join(", "));
```

`git add -A`, then `marginalia run list.js > before.txt`. All three tickets have a subject, and AB-1 and AB-2 have two.

Now remove `.replace("*", "\\w*")` and predict two things before running it again: which line changes, and whether a test "each ticket has a subject" would fail. Then `marginalia run list.js > after.txt` and `diff before.txt after.txt`. AB-1 loses Input and keeps Power. AB-2 keeps both, although it contains the same word. Why?

The exercise shows that a comparison finds the loss. It does not show whether "Input" was the right subject for AB-1 in the first place.

The design guide and the diary are in the ticket `F12-MARGINALIA-SCRIPTS`. The changes in Marginalia are [pull request 11](https://github.com/go-go-golems/marginalia/pull/11). `marginalia help javascript` explains all words that a script can use.
