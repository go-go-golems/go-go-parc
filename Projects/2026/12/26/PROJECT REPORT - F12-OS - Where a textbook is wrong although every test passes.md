---
title: "F12-OS: Where a textbook is wrong although every test passes"
aliases:
  - F12-BOOK-AUDIT report
  - Checking a textbook against its own programs and logs
  - The audit of The Whole Laptop
tags:
  - project
  - operating-systems
  - documentation
  - testing
  - review
  - evidence
  - x86
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Where a textbook is wrong although every test passes

A laptop with a hinge measures the angle of its lid. On the Framework Laptop 12, a small second computer on the board, the embedded controller, reads two motion sensors, one in the lid and one in the base, and offers a table of 255 bytes that the main processor can read at any time. A textbook about this laptop said that the angle is not in that table. It gave a reason: the option that switches this on is not set in the controller's published source.

Two files in the same repository held the 16 bytes in question. One had been written by the project's own kernel, the other under Ubuntu. Decoded with the layout from the controller's own header file, they say 123 degrees and 140 degrees. Next to the angle lie two acceleration vectors, and the angle computed from them is 123.3 and 139.8 degrees.

The sentence was wrong, and nothing had noticed. The book's checking program passed. The tests of its interactive examples passed. All its programs could be built. None of these compares a sentence with a log.

F12-OS is a set of small kernels, written for this one laptop and explained in a textbook called *The Whole Laptop*. On 24 December 2026 the whole book, then 20 chapters and an appendix of about 218,000 words, was read against its own programs, against the logs of 26 runs on the laptop, and against the sources that it cites. This report is about that check: how it was done, what kinds of error it found and how each kind arises, what it could not find, and what now keeps the book from drifting away from the machine again.

> [!summary]
> - The check gave 118 findings, 13 of them errors. All 13 were corrected on the same evening, three of them also in the programs that belong to the book.
> - The errors fall into five kinds: a conclusion from something that was not found, a program that does not do what the text asks for, a warning that a later chapter walks into, a fact that belongs to another machine, and a sentence that is older than the measurement.
> - 46 further claims were marked as unproven. For 21 of them the answer already lay in the repository, and nobody had looked there.
> - The check was itself wrong in five places, found by opening every line once more before anybody acted on the list.
> - Reading cannot find an error that the text, the program and the simulator share. Three such errors came to light a day later, when labs were compared with the registers of the real device.

**Status.** The errors are corrected, and 26 claims have been settled from logs. Open are the read-only scripts of 16 labs, which have not yet been run on the laptop, and three interactive examples that do not use the laptop's own values yet. The code and the logs are in a private repository; short excerpts are shown here.

## 1. A book with labels, programs and checks

The book makes statements about hardware, and it tells the reader how each one is known. Every factual claim carries a label:

| Label | What it promises | How often on 24 December |
|---|---|---|
| documented | a manual, a specification or published source code says so | 607 |
| reported | somebody observed it on one machine: a log, a teardown, a run of our own | 294 |
| modelled | it was computed from a stated model | 26 |
| unknown | no public source settles it; a guess stands beside it, with the experiment that would decide | 59 |

Each chapter from the second on has a **kit**, a folder with a small kernel, a script that builds it, a script that runs it in the simulator QEMU, and a script that checks what it printed. Most chapters also have interactive examples, which the book calls playgrounds, with tests of their own. A checking program walks through the finished page. It verifies that every term is defined before it is used, and that every playground named in the text exists.

On the evening of the check, all of this was run again. The kits of chapters 2 to 20 were built, the checking program passed, and the tests of 16 chapters passed. (The tests of four chapters could not run, because they open files that exist only on the computer of the person who wrote them.)

So the book had tests, and the tests were good at what they did. Each of them compares two things inside one part: a page with its own table of terms, a kernel with the output that its author expected. The errors lay between the parts.

```mermaid
flowchart LR
    T["text of a chapter"]
    K["kit: the program of the chapter"]
    S["simulator"]
    L["logs from the laptop"]
    Q["sources: manuals, headers, Linux"]
    T -- "checked: terms, playgrounds" --> T
    K -- "checked: expected output" --> S
    T -. "not checked by anything" .-> K
    T -. "not checked by anything" .-> L
    T -. "checked once, when it was written" .-> Q
    K -. "not checked by anything" .-> L
```

## 2. How the check was made

The reviewer was a language model with the repository's files and a shell. It had no access to the laptop and was not allowed to change the book. Its task was a list of findings that somebody else could act on without a second review.

**Reading with line numbers.** A small script removed the markup from a chapter and kept the line number of the source in front of each paragraph. Then all chapters were read from beginning to end, one after the other. This sounds obvious, and there is a cheaper way that suggests itself: search the text for words that usually mark a problem. A search finds only what one already suspects. Most errors were found as contradictions between two places that are far apart. Section 9.3 said "Chapter 20 adds them" about two protective instructions; line 238 of chapter 20 says that an exercise asks the reader to add them.

**Comparing with the logs.** For every claim labelled "unknown" or taken from another machine, the reviewer looked for an answer in the saved logs.

**Comparing with the programs.** Where the text said what a kit does, the code was opened. Where the text said what every kernel must do, a search over all kits counted how many do it.

**Searching for subjects.** A second script counted 67 subjects, from "swap" to "time zone", in all chapters. Its result was treated as a hint where to read. The word "swap" also occurs where two registers are exchanged.

**Five words for a finding.** A list in which everything is "a problem" cannot be worked through. Each finding got one of five kinds:

| Kind | Meaning | Findings |
|---|---|---|
| error | the text is false, contradicts itself, or the program does not do what the text says | 13 |
| unproven | marked as unknown or assumed, or taken from another machine | 46 |
| thin | named, and not explained well enough to build it | 24 |
| missing | not there | 31 |
| no exercise | explained, and the reader never has to use it | 4 |
| | | **118** |

The first line has a strict rule. A claim that the book itself marks as open is not an error, even if the answer is known. Without this rule the count of errors would have been larger and would have meant less.

Each finding also says what it needs: nothing but the repository (62), a read under Ubuntu on the laptop (14), or a run of our own kernel, which restarts the machine (42). This column decided the order of the work more than the kind did.

## 3. Five ways in which a careful text becomes wrong

### 3.1 A conclusion from something that was not found

The sentence about the lid's angle rested on the name of an option in the controller's source, `CONFIG_MOTION_FILL_LPC_SENSE_DATA`. The option is not set. The author concluded that the bytes are not filled.

Here are the bytes, from two runs with the lid in two positions:

```text
our kernel, run 25:       8c 00 7b 00 00 02 10 36 70 23 a0 01 10 00 40 40
Ubuntu, chapter 13:       85 00 8c 00 90 01 a0 29 d0 31 90 01 a0 ff 50 40
                          |     |     |                 |
                          |     |     first vector      second vector
                          |     angle, low byte first
                          status: bit 7 = sensors present, bits 0 to 3 = sample number
```

`7b 00` is 007Bh, which is 123. `8c 00` is 140. One could still say that these are leftovers of something else in memory. Two properties rule that out.

The first is the length of the vectors. A motion sensor at rest measures the acceleration of gravity, 1 g, for which this table uses the number 16,384. The first vector of run 25 is (512, 13840, 9072), and its length is 1.011 g. The other three have 1.004, 1.015 and 1.005 g. Four groups of three arbitrary numbers do not have the same length by accident.

The second is that the parts agree. Take 180 degrees minus the difference between the directions of the two vectors across the hinge:

```text
180° − ( atan2(13840, 9072) − atan2(16, 16448) )  =  123.3°     the table says 123
180° − ( atan2(10656, 12752) − atan2(−96, 16464) )  =  139.8°   the table says 140
```

What went wrong in the text is a step of logic. "The option that I know is not set" was read as "nothing fills these bytes". The repository holds only some of the controller's files, and which other code fills the table is still unknown. A missing name proves something about the place where one looked. The two reads prove something about the machine.

### 3.2 A program that does not do what the text asks for

A device on the PCI bus can write to memory without asking the processor. The unit that limits this, the IOMMU, translates each address of a device through tables that the kernel writes. (How this works is the subject of [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]].) One bit in the unit's registers says whether it looks into the processor's caches when it reads these tables. If the bit is 0, a table entry that the kernel has just written may still be in the cache, and the unit reads an old one from memory. The kernel then has to flush the entry: write it back explicitly.

Section 11.7 of the book said this correctly. On this laptop the bit is 0 in both units; the log of 24 December has their registers. The check then counted:

```sh
grep -ci 'clflush\|wbinvd' book/kern/*/kernel/iommu.c
```

The answer was 0 for each of ten files, nine kits and the kernel that runs on the laptop. A second look at the same files showed that every one of them takes the first unit in the firmware's table. On this laptop the first unit belongs to the graphics engine, and section 11.6 says to leave that one alone.

Why had no test failed? The simulator has no caches between processor and memory, so a program without the flush works there every time. It also reports the bit as 0, so even a test that looks at the bit sees nothing unusual. And its table has another order. The kits were tested against the only machine on which both mistakes are harmless.

The text was right, and the programs were wrong. A reader who learns by reading the code would have learned the mistake.

### 3.3 A warning that a later chapter walks into

This one takes a little preparation. A kernel for several processors keeps a small structure for each processor, and finds it through a register called GS. A program has a value of its own in GS. So the first instruction on the way into the kernel, `swapgs`, exchanges the two. Between the entry and this instruction the processor is already in the kernel and still has the program's value.

Ordinary interrupts are switched off in this gap. Three kinds of event cannot be switched off: the non-maskable interrupt (vector 2), the double fault (8) and the machine check (18), with which the processor reports a hardware error. If one of them arrives in the gap, its handler uses the program's value as the address of the kernel's structure.

Chapter 9 explained exactly this, said how Linux handles it, and said that its own kernel does not. That is a fair decision for a teaching kernel in which machine checks are off. Chapter 20 then switches machine checks on, returns from them, and has the same entry code; the two files are identical. Its text does not mention the case.

A gap of a few instructions cannot be hit by waiting. The test therefore builds the same state:

```c
__asm__ volatile("pushfq; cli; swapgs; int $2; swapgs; popfq" ::: "memory");
```

The kernel exchanges the values, raises interrupt 2 by itself, and exchanges them back. The handler writes down what it finds in the register:

```text
before   lab20: gs window: the handler found 0, this kernel has ffffffff80046a00
after    lab20: gs window: the handler found ffffffff80046a00, this kernel has ffffffff80046a00
```

The repaired entry does not guess where it came from. It reads the register's base and looks at the top bit. Addresses of the kernel have it set, and a program of this kernel cannot load a base that has it:

```asm
	mov	$0xc0000101, %ecx	/* IA32_GS_BASE */
	rdmsr
	test	%edx, %edx
	js	1f
	swapgs
	inc	%ebx
1:	call	trap
```

Linux solves it in the same way and calls these entries "paranoid". The repair was needed in 13 kernels, because each kit had begun as a copy of an earlier one. Copying makes a kit complete and readable by itself. It also copies each mistake, and a repair has to reach every copy.

### 3.4 A fact that belongs to another machine

Four errors have this form. They look harmless one by one:

- The book counted a fingerprint reader among the laptop's devices. Its source was the port of an open-source firmware to this board, which names a USB port "fingerprint reader". The port exists. In 25 of 26 runs our kernel's log shows it, and each time it says "nothing connected". The reader is an optional part that was announced later.
- It said that every device that can access memory by itself is soldered in. The book itself says in its first chapter that the SSD and the Wi-Fi card are plugged in. The difference matters, because the paragraph is about who could attach a hostile device.
- It said that a kernel which does not announce a sleep leaves the keyboard's light on. The keyboard deck of this model has no light; the controller's configuration file says so in a comment.
- It numbered the USB ports of one controller 1 to 4, after the firmware's description. The controller numbers them 2 to 5, and a driver must use the controller's numbers.

A name in a source says what a board can have. A log says what this one has. The firmware's file, the controller's configuration and the maker's announcements are all correct, about something slightly different.

### 3.5 A sentence that is older than the measurement

Three places said that something had not been seen yet, and a later paragraph of the same appendix described how it was seen. One place said that a certain cost "was measured on the laptop" by a lab that had never run there. Its author had written down the plan of the lab as its result.

Errors of this kind have one cause. The same fact lives in a log, a diary entry, a ticket and one or more chapters, and only some of them are changed when it changes.

## 4. The answers that were already there

The label "unknown" is one of the best things about this book. It loses its value when the answer lies in a file beside it: a reader who notices one such case doubts all the others.

46 findings were claims without proof, and 21 of them needed no laptop. On the same evening 26 claims in the text were settled, with the existing logs and two more readings under Ubuntu. Some examples:

| The book said | A log said |
|---|---|
| The mode in which the firmware leaves the interrupt controller of each processor is unknown | `IA32_APIC_BASE fee00900 … mode xAPIC` |
| The table of processors for this laptop is not published, so another model's stands in | 32 entries, of which 8 are enabled |
| The rate of the processor's clock is "about 2.5 GHz" | 2,496,003,056 Hz |
| The USB contract of the charger is from a model | 20 V and 3 A |

The second row is more than a filled gap. 24 of 32 entries describe processors that do not exist, and a kernel that does not test the "enabled" flag tries to start them. The simulator's table has no such entries. The laptop's own table made a better lesson than the borrowed one.

One finding of this group was a suspicion about our own measurements. The kernel measures the rate of the processor's clock against another clock, the power management timer, which counts at a fixed rate behind a port. A measurement of one clock against another is worth something only if the two are independent. The log of run 25 has two lines that do not fit together. An early line reads the port twice and finds it "counting". A later one reads the switch of that timer in the chipset, and says "the timer was off; switched on". Something had answered at the port while the timer stood still.

A comment in Intel's firmware package offered an explanation: the processor's microcode can imitate the timer. The review wrote this down as a guess, with an experiment that would decide it. The question was settled in the following two days from more starts. In 19 starts from the firmware the kernel found the switch off, and in each of them the port had counted at the right rate, to 3 parts in a million. The processor answers. Its imitation takes the time from the same crystal that drives the clock to be measured. So the timer is a second view of that crystal, and no independent witness. What the firmware of this laptop has written into the register that controls the imitation is still unknown.

## 5. Who checks the checker

A wrong finding does harm. Somebody trusts the list and "corrects" a correct sentence. So before the list was handed over, a script compared every quotation with the line that it names, and the evidence of each row was opened once more. Five statements of the reviewer were wrong:

| The first version said | True is |
|---|---|
| the kits never use the controller's command for the charge limit | one kit asks which versions of the command exist |
| 23 of 26 runs show the empty fingerprint port | 25 of 26; two more are in the network's copy of the log |
| the other chapters cite version 2.11 of a specification | only chapter 12 does |
| the facts about the SSD are in section 12.3 | they are in section 12.9 |
| an address is "the same as" the one in the simulator | nothing shows it; the sentence was removed |

None of these is a deep mistake. Each is a small statement from memory, written in the flow of a sentence about something else. This is the usual form in which wrong facts enter a careful text, in a review as well as in a book.

The review also ends with a list of what it could not check: the laptop itself, citations of manuals that are not in the repository, most of the web pages, the code of the kits as a whole. This list turned out to be the most useful part, as the next section shows.

## 6. What reading cannot find

On 25 December three more errors were found in the kits. The review had not seen them, and it could not have.

**The time without power.** A panel must stay without power for some time before it is switched on again. A register field holds this time. The kit of chapter 17 wrote 5 for 500 ms. Intel's manual says that the field is the delay divided by 100 ms, plus one, so it must be 6, and the laptop's register holds 6. The kit's test runs against an imitation of the display engine, and this imitation read the field without the "plus one" too. Both came from the same wrong idea, and they agreed.

**A panel that asks for patience.** The same kit gives up reading the panel's description when the first answer is not "yes". The laptop's panel puts off each question once. The imitation had never put off a question. On the laptop the lab would have printed that the panel has no description.

**Which piece of sound is being played.** The kit of chapter 16 computed from a position register which of eight pieces the sound controller is reading. The register counts what has gone out over the wire, and at the end of a piece the last 192 bytes have not. Of 20 ends that were measured on the laptop, the kit's formula would have been wrong at 14. In the simulator the position is always past the end by the time a program looks.

The three have one structure. The text, the program and the imitation were written from the same understanding. A check that compares any two of them finds agreement. The fourth source, the register of the real device, had not spoken yet.

| What is compared | What such a check can find |
|---|---|
| text with text | contradictions, sentences older than others |
| text with program | what was promised and left out |
| text with saved logs | claims that are false or needlessly open |
| program with imitation | slips in the program |
| program with the real device | wrong ideas that all of the above share |

This is why the review called something else than an error the largest weakness of the book: no kernel of chapters 4 to 20 had run on the laptop. The project's own judgement of its proofs, with one more such case, is in [[PROJECT REPORT - F12-OS - What it takes to say that each of 52 pieces of a laptop works]].

## 7. The part of the plan that was rejected

The review had a second half. It asked which subjects a person's everyday operating system needs and the book does not teach, and found 22, from locks that sleep to files that survive a power cut. It proposed 20 new chapters. The book would have grown to about 420,000 words.

The laptop's owner decided otherwise on the same evening. The book is about the hardware: all of it that this machine has, and the smallest system that proves each piece. Files, users and programs are the subject of other books.

The review had asked a question about a purpose. The answer replaced it with a question about the machine: what does this laptop contain, and which of it does no chapter mention? That question led to a list of pieces with a proof for each, and the list found abilities of the processor of which the review says nothing, such as shadow stacks and a recorder called processor trace. The review had compared the book with an operating system and not with the processor. The rejected table of contents is kept in the ticket, with a note that says by what it was replaced.

By 26 December the book has 23 chapters. The same rough count that gave 227,162 words on the 24th gives 439,153, so the size that was thought too large was reached all the same, with other contents. The number of claims marked "unknown" grew from 59 to 176. More measurements have produced more open questions, and the label is still used for them.

## 8. How the book stays right

A review is one moment. In the 40 hours after it, 266 commits touched the chapters, and most of them belonged to work with another aim, such as a driver. Three habits keep the text near the machine.

**Correct the book in the same piece of work.** Whoever finds that the book is wrong corrects the section, the kit, and the other kits that have the same mistake, before going on.

**A place for what must wait.** Sometimes the section is being changed by somebody else, or a second measurement is missing. Then the finding goes into a file of its own with four parts: the section, what the book says now, what is true, and how we know it. Whoever puts it into the book deletes the file in the same commit. Thirteen such notes were written within a day, and on the morning of 26 December the folder is empty.

**Tests that read the logs.** The tests of 14 of 23 chapters now open the logs and compare them with the numbers in the text. A line from the test of chapter 22, shortened:

```js
const d = json(log, 'devices');
ok(d.write_mb_s === 1429 && d.read_mb_s === 3333 && …, 'the disk, …');
has('23,309 pages', 'the text');
```

`json` takes a result out of a saved log, `has` looks for the words in the chapter. To see that the test tests something, three mistakes were planted: in a cell of a table, in a number of pages, in one byte of a request. Each made one check fail.

The last step of this work showed why such tests should start from the logs. Two waiting notes about guests were to become a section. Before anything was copied from them, each line that they cite was opened again. In five places the note was less exact than its source. One said that a certain decision is made in one line of Linux; it is made in two, and these lines give no reason; the reason is in two commits from 2015. One left out a row of a table in which the result was the other way round. One contained an instruction that does not exist. One gave a difference of 4.1 ns without saying that it is the middle of five differences; the difference of the two middle values is 4.5 ns.

A note is written by somebody who has just seen the evidence. It is still a summary, and a summary of a summary moves a little further away each time.

## 9. Mistakes, and what found them

| Mistake | Found by |
|---|---|
| "the lid's angle is not in the table" | decoding two saved reads |
| no flush in ten kits, and the wrong unit chosen | a search over all kits for what the text asks for |
| the unsafe entry kept while machine checks are switched on | comparing two chapters' entry files |
| "measured on the laptop" for a lab that never ran there | looking for the log |
| a lock described in an interface that no kernel has | another reader, who compared the chapter with a second book ([[PROJECT REPORT - F12-OS - What four other books know about one kernel]]) |
| five wrong statements in the review | opening every line again |
| two faults in the display lab, one in the sound lab | the registers of the real devices |
| five inexact places in two notes | opening the cited lines before copying |

## 10. What holds elsewhere

The numbers belong to this project. The kinds of error do not.

- **Tests inside the parts do not say that the parts agree.** Any project with code, documentation and measurements has at least three such borders. For each border one can ask which program or person compares its two sides.
- **A simulator hides what it does not have.** A flush without a cache, a panel that never says "later", a table without disabled entries. For each kit it is worth writing down which of its steps the simulator cannot refute.
- **An imitation written by the author of the driver is a test of slips, and no test of understanding.**
- **"Not found" is a statement about a search.** It needs the place that was searched.
- **Kits that are copies share their mistakes.** The alternative, one shared kernel, makes each chapter harder to read alone. This project kept the copies and repairs all of them with one script; that is a choice with a price.

## 11. Limits and open questions

- One reader made the review. What two independent readers would have found is unknown. That a comparison with other books found a further fault on the same evening suggests that the list is not complete.
- "Thin" and "missing" are judgements. The 13 errors are the part that can be checked.
- The scripts of 16 labs that only read, under Ubuntu, have not been run on this laptop. They would settle several of the claims that are still open.
- The rough counts of words and labels were made with one command over the finished page. They serve for a comparison and not as exact numbers.
- Whether the rules hold when the pace of the changes drops, or when nobody has a review fresh in mind, will only be known from the next review.

## 12. Working rules

1. Read the whole text once, with line numbers. Contradictions do not show in a search.
2. Separate errors from wishes, and do not count an openly marked gap as an error.
3. For every "the program does X", open the program. For every "a kernel must do X", count how many of yours do.
4. Before writing "unknown", search your own logs.
5. Ask of every fact about a device: does the source speak of this machine, or of what such a machine can have?
6. Open every line of evidence a second time before you hand over a list.
7. Write down what you could not check. That is where the next errors are.
8. Take numbers from the log with a program, and let a test compare them with the text.

## Sources

All of these are in the project's private repository.

- Ticket F12-BOOK-AUDIT: the analysis with its 118 findings, the diary with five steps, and the scripts `01-chapter-text.py`, `02-subject-search.py`, `03-count-findings.py` and `04-gs-window.sh`.
- Corrections: commits 5932d40 (the errors, and the entry for vectors 2, 8 and 18), 679537b (the flush, the choice of the unit), e21f5a8 (26 claims), eb0fa3f (section 22.9 and its tests).
- Logs: `2026-12-24-cycle25-kernel.txt` (the table of the controller, the timer), `lab13-linux.txt`, `2026-12-24-linux-iommu.txt`, `2026-12-25-sound-06-position-at-the-interrupt.txt`.
- The controller's layout: `ec_commands.h` of Framework's branch of the embedded controller's source. Intel, VT-d specification 4.1, section 11.4.3, for the bit of the IOMMU.
- The labs that shared a mistake with their imitation: tickets F12-DISPLAY (diary, step 8) and F12-SOUND (step 9).

## Related notes

- [[PROJECT REPORT - F12-OS - What four other books know about one kernel]]: a second way to find faults, by comparing with other books
- [[PROJECT REPORT - F12-OS - What it takes to say that each of 52 pieces of a laptop works]]: the list that replaced the plan of this review
- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]: what the flush and the choice of the unit are for
- [[PROJECT REPORT - F12-OS - When a display engine reads the picture]] and [[PROJECT REPORT - F12-OS - Which sample is being heard now]]: the devices whose labs were wrong
- [[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]]: the reader in which the book is read and discussed
