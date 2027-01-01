---
title: "GLIMMUNG-OS - Marginalia configuration in JavaScript"
aliases: ["Moving the reading site from a settings file to scripts", "Marginalia scripts for Glimmung OS", "From .marginalia.yaml to .marginalia.d", "Which of two functions a name in a text means"]
tags: [project, glimmung, marginalia, javascript, documentation, testing]
type: project
status: active
created: 2027-01-01
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2027-01-01T17:07-05:00
commit: 8f836bd
code: https://github.com/go-go-golems/glimmung-os/tree/8f836bd
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 03f72d03-6e08-4b58-8059-b810c506e5c0
---

# Marginalia configuration in JavaScript

Glimmung OS is a small operating system that we write together with its explanation: lessons, which we call *labs*, reports, and design documents. People read all of it in the browser, with a program called [Marginalia](https://github.com/go-go-golems/marginalia). It runs on one's own computer, shows the texts and the source code of a repository, and lets readers write comments beside them. If a text mentions a function such as `interrupts_off()`, Marginalia makes the word a link to the line where the function is defined.

What is special about one repository used to be in a settings file, `.marginalia.yaml`: the title, which files are labs, which folders contain source. Marginalia can now read small JavaScript files in a folder `.marginalia.d` instead. On 1 January 2027 we moved the site of Glimmung OS there.

This report shows what the scripts look like and what the page can do with them, so that you can do the same for a repository of your own. Most of it follows one short rule, which decides where a name leads if two functions have it. That rule was wrong twice while its test passed.

> [!summary]
> - A setting is a value. A script can also hold a rule, a function that Marginalia calls for each text, ticket or name. That is the reason to move.
> - The rule for names was tested in a fresh clone and did nothing in the real folder. The two differ in something that git does not carry: the permission to run a compiler.
> - The second version counted words. It was wrong for the first lab and for three READMEs, and only a list of its decisions for real texts showed it.
> - A page needed nearly all of the 500 milliseconds that it may take. It worked each time that we looked, until the computer was busy.

![Two windows side by side. Left: the list of files has names such as "3 exceptions" and "5 what did the kernel do differently this time". Right: the same list has the titles "03 Exceptions and crash reports" and "05 What did the kernel do differently this time", the bar has more pages, and "lab 1" in the text is a link](_assets/glimmung-page-before-and-after.png)

*The same lab before (left) and after (right). The list at the left now has the titles of the texts and not their file names. In the text, "lab 1" is a link. The bar has the new pages Labs on Arm, Guides, Processors and Now.*

## From values to rules

This is a part of the old file:

```yaml
title: Glimmung OS
collections:
  - name: Reports
    one: Report
    files: reports/*.md
source:
  first: [boot, arch, nucleus, monitor, lib, user, services]
```

Every line is a value. A *collection* is a list of texts that belong together, and `first` says in which order the folders of the source are shown. The same things in JavaScript, from two of the new files and shortened:

```js
// 10-site.js
import { site } from 'marginalia';

export default site('Glimmung OS')
  .source(s => s
    .first('boot', 'arch', 'nucleus', 'monitor', 'lib', 'programs',
      'services', 'runtimes', 'abi', 'js'));

// 20-texts.js
export default s => s
  .collection('Reports', c => c.one('Report').files('reports/*.md'))
  .sidebar(b => b
    .file('{handbook,reports}/**/[0-9][0-9]-*.md', f => f
      .label(d => d.title && `${d.name.slice(0, 2)} ${short(d.title)}`)));
```

One file makes the site with `site(…)`. Every other file exports a function that gets this site, `s`, and adds something to it. Marginalia reads the files in the order of their names, which is why they begin with numbers.

Up to `.collection(…)` nothing is new except the notation. `.label(…)` is different. What stands in its brackets is a function, and Marginalia keeps it. Whenever it draws the list of files, it calls the function with each document `d` and shows what comes back: here the number from the file's name, and the title without "Lab 3:" in front (`short` is a small function further down in the file). Such a function is called a **rule**. When somebody changes the title of a lab, the list follows, and nobody touches the script.

Writing the list again also showed a mistake in the old one. It named a folder `user`, which the repository does not have, and it left out five that exist. Marginalia had said nothing about that.

## What the scripts do

There are seven scripts, three small files with helpers, and a test, 338 lines together.

| File | What it says |
|---|---|
| `10-site.js` | the title, and which folders are source |
| `20-texts.js` | the lists of texts, and their names at the left |
| `30-tickets.js` | tickets and diaries |
| `40-links.js` | words that become links: "lab 5", "report 05", "M2" |
| `50-labs.js` | what is closed in a lab at first |
| `60-processors.js` | the page "Processors", and a line on the cards of names |
| `70-search.js` | what the search with Ctrl-K finds |

### Rules that come with Marginalia

Each piece of work in this repository has a *ticket*, a folder with a design, a diary and a list of tasks, made with the command-line program `docmgr`. Marginalia brings rules for such folders along, as a **pack**. The whole of `30-tickets.js` is this:

```js
import docmgr from 'marginalia/docmgr';

export default s => s.use(docmgr());
```

It puts the tickets into folders by day, opens diaries at the newest step, and adds a page "Now" with everything that is not finished.

![The page "Now": eight active tickets with open tasks, each with its number of open and finished tasks, and below four active tickets where all tasks are done](_assets/glimmung-page-now.png)

*The page "Now" is made from the task lists of the tickets. The lower list is useful, too: four tickets are still called active, but nothing is left to do in them.*

Look for a pack before you write rules for tickets. An earlier site, described in [[PROJECT REPORT - F12-OS - Sorting 165 tickets by what they are about|Sorting 165 tickets by what they are about]], has ten scripts, and some of them do what the pack does now.

### Words that become links

Our texts say "as in lab 5". This rule makes a link of it:

```js
.link('lab', l => l
  .match(/\b[Ll]abs? (\d)\b/)
  .within(NOT_ARM)
  .to((m, repo) => repo.text(numbered('handbook', m[1])))
  .must())
```

`match` is the pattern to look for, and `to` finds the text whose file name begins with this number. `must()` says that a word without a target is a mistake, which the command `marginalia check` reports.

`within` limits the rule to some files, and it is the part that needs knowledge about the project. There are two handbooks, one for each kind of processor, and in the one for Arm "lab 5" means another text. The milestones of our roadmap are similar: M2 and M3 changed places on 28 December 2026. In a diary from the day before, "M2" means what is called M3 today. A link would lead every reader of that diary to the wrong section, so the rule is valid only for texts that were written after the change. No program could have found that out from the word.

### Closed answers

Each lab ends with questions and their answers. Before, the answers were in view while one was still reading the questions.

![The end of lab 3: four questions, the sources, and a closed section "Answers" with the line "Closed, so that you can try the questions first."](_assets/glimmung-page-answers-closed.png)

*`50-labs.js` is nine lines long. `.section('Answers', x => x.about('Closed, …').fold())` is what closes the section.*

### Search

Ctrl-K opens a window that searches everything. A script can add lines to it. Ours adds eleven commands that one looks up again and again, and Enter copies them. It also answers a number: "5" is lab 5, and "arm 5" is the lab with this number in the other handbook.

![The search window with "arm 5" typed. The first result is "Lab 5 · Two kernels in one machine", with the remark "Labs by number"](_assets/glimmung-page-search-arm-5.png)

*The first line comes from our script. The others are what Marginalia finds by itself: the same text by its title, commits, and places inside of texts.*

## Two functions with one name

Glimmung runs on two kinds of processors: x86-64, which is in the laptop that the system is made for, and AArch64, the 64-bit version of Arm. Most source files are the same for both. What differs is in two folders with the same function names. `interrupts_off()` is defined in `arch/x86_64/cpu.h` and again in `arch/aarch64/cpu.h`, since the two processors have different instructions for it. Of all names, 136 exist twice in this way.

So where should the word `interrupts_off()` in a text lead? In a report about Arm it should lead to the file for Arm, and in all other texts to the file for x86-64.

![Report 12 with the pointer on "interrupts_off". A card says: defined in arch/aarch64/cpu.h:26, lists the functions that call it, and ends with the line "On x86-64: arch/x86_64/cpu.h:83"](_assets/glimmung-page-card-other-processor.png)

*Report 12 is about Arm, so the name leads to `arch/aarch64`. The last line of the card is from our script and leads to the same function for the other processor.*

Marginalia has a place for such a decision. `.source(s => s.choose(f))` gives it a function `f(word, all, text)`. `all` is the list of all definitions with this name, and `all[0]` is the one that Marginalia would take without the rule. `text` is the whole text in which the word stands. The function gives back one of the definitions.

I made the scripts in a fresh clone of the repository, so that the page that people were reading would not change all the time. In this clone, and without a rule, these names led to the folder `aarch64` in every text. So `all[0]` was the definition for AArch64. The explanation seemed clear: Marginalia sorts by path, and `aarch64` comes before `x86_64` in the alphabet.

### First version: correct in the clone only

The first version of the rule said, in words:

1. If `all[0]` is not for AArch64, leave it as it is.
2. Otherwise count how often the text names files in `aarch64/` and in `x86_64/`. If there are more for AArch64, keep `all[0]`.
3. Otherwise take the definition for x86-64.

Its test passed, and the links in the clone were right wherever I looked. Then the scripts moved into the real folder. The command `marginalia config` shows what each rule does, and for this one it said:

```text
choose   1   1 words lead to another symbol than without it, 0 nowhere
```

One word in one text. For a rule that exists because of 136 names, that could not be right.

The reason is the first step, and where Marginalia gets its definitions from. It has two ways to find them:

- **It searches the text of the files** for what looks like a definition. This always works. The list is then in the order of the paths.
- **It lets a compiler read them**, for C the program clang. The compiler is exact, but it reads the files for one processor, with the options from our build, and that is x86-64. What it has found comes before what was only found by searching.

Marginalia starts clang only after a person has allowed it for this folder on this computer, since the options come from the repository and could be anybody's. The permission is not stored in the repository, so a clone does not have it.

| | Clone | Real folder |
|---|---|---|
| May clang run? | no | yes |
| `all[0]` for `interrupts_off` | `arch/aarch64/cpu.h` | `arch/x86_64/cpu.h` |
| Names that exist for both processors | 115 | 136 |

The last row has the same reason. Clang also finds constants in an `enum` and variables that only one file can see, such as `TRAP_PAGE_FAULT`. The search in the text misses them.

So in the real folder the rule stopped at step 1, for nearly every word. Texts about Arm led to the source for x86-64, which was the opposite of the mistake that I had set out to repair.

The test could not see this. It called the function with a list that I had written down myself, `[arm, x86]`, in the order that I had seen in the clone. It had my assumption in it.

### Second version: counting

The repair seemed simple: do not look at which definition comes first. Count, and take the folder that wins. Now `marginalia config` said that 182 words in 30 texts lead elsewhere. That looked plausible, and the test passed again, this time with both orders.

But a total does not say *which* texts. So I listed all texts in which files for AArch64 win. These are six of them:

| Text | Names files for AArch64 | for x86-64 | Should lead to |
|---|---|---|---|
| Arm lab 1 | 2 | 0 | AArch64 |
| Report 12 | 6 | 0 | AArch64 |
| Lab 1 | 8 | 6 | x86-64 |
| `README.md` | 7 | 0 | x86-64 |
| `arch/README.md` | 6 | 4 | x86-64 |
| `monitor/README.md` | 3 | 0 | x86-64 |

For the last four, the rule gives the wrong answer. The first README explains how to build the system, and has a section on how to build it for Arm. It names files for AArch64 *because* they are the exception. What is usual is not mentioned. The number of mentions says what a text has to explain, and that is a different thing from what it is about.

### Third version: what a text says at its beginning

Our texts say at their beginning what they are about, since we write them like that. This is the final rule:

```js
export function aboutArm(text) {
  const beginning = text.slice(0, 600);
  const about = /^Ticket: (.*)$/m.exec(beginning)?.[1] ?? beginning;
  return /\b(arm|arm64|aarch64)\b/i.test(about) && !/\bx86/i.test(about);
}
```

A text is about Arm if its first 600 characters name Arm and do not name x86. Before using it, I let it decide for all texts of the repository and compared the result with the names of the files and tickets. It differed in 16 cases. Two of them were reports about Arm whose file names do not say so, and there the rule was right. The other 14 belong to tickets, and nearly all of them name both processors at once ("one nucleus on x86-64 and AArch64"). For those, the line `Ticket:` at the top is the better sign, and the second line of the function reads it: `GLIM-ARM-MONITOR` is about Arm.

Now 119 words in 33 texts lead to another place than without the rule. In lab 1, all eight links to such names go to x86-64. The 33 texts are about Arm, and without the rule these words would lead to the source for x86-64.

The table shows what each version did with a few real texts in the real folder. I ran the three of them side by side afterwards.

| Text | No rule | First | Second | Third | Right |
|---|---|---|---|---|---|
| Lab 1 | x86-64 | x86-64 | **AArch64** | x86-64 | x86-64 |
| `README.md` | x86-64 | x86-64 | **AArch64** | x86-64 | x86-64 |
| Arm lab 1 | **x86-64** | **x86-64** | AArch64 | AArch64 | AArch64 |
| Report 12 | **x86-64** | **x86-64** | AArch64 | AArch64 | AArch64 |

*Wrong results are in bold. The first version is not different from having no rule at all.*

The test now reads eight real texts from the repository, and tries both orders of the list for each. Three are about Arm: Arm lab 1, report 12, and the page of the ticket `GLIM-ARM64`. Five are not: lab 1, `README.md`, `arch/README.md`, `monitor/README.md`, and `docs/patterns/guarded-call.md`, which explains a method that both processors use.

## A page close to its limit

The page "Processors" lists the 136 names, with both places for each.

![The page "Processors": a table with the columns Name, x86-64 and AArch64, and rows such as alarm_start, arch/x86_64/alarm.c:10, arch/aarch64/gic.c:164](_assets/glimmung-page-processors.png)

*The page is made anew from the source. If a function moves, its line here changes.*

While I took the pictures for this report, three browsers and a script were running at the same time, and the page looked like this:

![The page "Processors" is empty except for one line: There is a mistake in the script. it took longer than 500ms at .marginalia.d/lib/processors.js:13](_assets/glimmung-page-too-slow.png)

*Marginalia stops a page that needs more than half a second. Otherwise a mistake in a script could hold up the server for everybody.*

Line 13 was a search. For each name from `x86_64/`, the function looked through the whole list of 681 definitions for the one in `aarch64/`. Seven runs of this function took between 145 and 219 ms, with 156 ms in the middle. The page has three tables and called the function for each of them. Three times 156 is 468 ms, and with a few slow runs it is more than 500. I did not measure the page itself before the repair, but this explains why it worked at each earlier look and failed on a busy computer.

The function now walks through the list once, puts the definitions for AArch64 into a `Map` with their names as keys, and looks each name up there. One call takes 5 ms and gives the same 136 names.

## Moving a repository of your own

1. **Make the scripts in a clone and try the page there on another port**: `marginalia serve --port 8777`. Only one of `.marginalia.yaml`, `.marginalia.js` and `.marginalia.d` may exist, so remove the old file in the clone.
2. **Carry the values over first, and add rules afterwards.** Then a difference on the page has one possible reason.
3. **Look for a pack**: `marginalia pack list`.
4. **Read all of `marginalia config`.** It has a line for each rule with the number of things that it applies to. A 0 or a 1 where you expect many is the most useful message that you will get.
5. **Read it again in the real folder.** What a clone does not have: permissions, files that git ignores, and results of a build.
6. **Write a test that reads your real texts**, and run it with `marginalia run .marginalia.d/test/site.js`. Ours also checks that each lab can be found by its number, that the roadmap still has the headings that "M1" to "M7" lead to, and that the programs in the copied commands exist.
7. **Check which Marginalia is installed.** Our scripts use the pack, which is from the same day. The older program stopped with `there is no module "marginalia/docmgr" here`, and not only for the page: every `marginalia` command reads the scripts. We installed the new program before the scripts came into the repository.

What a running page does after a change depends on what was changed. Functions, such as `aboutArm` or a label, count as soon as the file is saved. Values, such as the title, the lists of texts or the folders of the source, are read at the start. If one of them is different, the page says that it has to be started again, and the old script counts until then.

## What is open

- **A lab links to itself.** In the heading "Lab 3: Exceptions and crash reports", "Lab 3" is a link to the same page. The rule gets the word and the repository, but not the text in which the word stands.
- **The rule depends on how we write.** A text about Arm that begins with a comparison to x86 would lead to the wrong files. Nothing would report that, unless the text is one of the eight in the test.
- **The order of `all` is not described as something to rely on.** The help says that functions come before types, "and then takes the first".
- **The bar is full.** In a window of 1300 pixels, its last entries are cut off, and one has to scroll there.

## Try it

You need Marginalia from 1 January 2027 or later, and a clone of Glimmung OS. Go into the clone and run the test:

```sh
mkdir -p reader/private
marginalia run .marginalia.d/test/site.js
```

It ends with `all fits`. Before that, it says that 115 names exist for both processors, and not 136. From this you can see that clang may not run in your clone, and that you are in the situation in which I wrote the first version.

Now put the second version back. In `.marginalia.d/lib/processors.js`, replace the three lines inside of `aboutArm` by this one:

```js
return text.split(ARM).length > text.split(X86).length;
```

Five of the texts in the test should lead to x86-64: lab 1, the three READMEs, and `docs/patterns/guarded-call.md`. The last one names two files for AArch64 and three for x86-64. Which of the five will fail? The table of the second version has the numbers for the others. Write it down, and run the test again. I got this:

```text
marginalia: Error: 4 wrong
  README.md is not for x86_64
  arch/README.md is not for x86_64
  monitor/README.md is not for x86_64
  handbook/01-initial-boot.md is not for x86_64
  at .marginalia.d/test/site.js:63
```

The test for the second version had passed with the same rule, because it used two sentences that I had made up. What the experiment does not show is whether the eight texts are enough. They are the ones where we have been wrong so far.

## What to keep from this

A rule that sorts or chooses things can be wrong without any message, since each of its answers is a valid one. Three checks found what the tests did not:

- **Count what the rule changes**, and compare the number with what you expected *before* you look. "1 word" was the only sign that the first version did nothing.
- **List its decisions for real data**, and read the list. The total of 182 looked right, and four texts in the list did not.
- **Run it where it will be used.** A clone has the same source, but not the same permissions, and here this changed the result.

And for a program with a time limit: measure how close to the limit it is. That it works says only that it was fast enough this time.

## Read on

- [[PROJECT REPORT - Marginalia - Folders from JavaScript rules, and limits for untrusted scripts|Folders from JavaScript rules, and limits for untrusted scripts]] explains how Marginalia runs these scripts, and why there are limits.
- [[PROJECT REPORT - F12-OS - Sorting 165 tickets by what they are about|Sorting 165 tickets by what they are about]] is about another site with scripts, and another rule that was wrong without a message.
- `marginalia help javascript` describes all words, and `marginalia help live` the scripts that one starts by hand.
- The scripts are in `.marginalia.d/` of the repository. Its `README.md` says which file is for what.
