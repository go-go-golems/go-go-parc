---
title: "F12-OS: Documentation that a running system gives about itself"
aliases:
  - F12-DOCS report
  - A documentation browser without a second text
  - Guides that a service brings along
tags:
  - project
  - operating-systems
  - documentation
  - javascript
  - yaml
  - testing
  - api-design
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Documentation that a running system gives about itself

Glimmung is a small kernel for the Framework Laptop 12. Its services are separate programs, most of them in JavaScript, and a person can send a new one while the system runs. On 25 December 2026 it had 34 services with 221 calls, 27 files of drivers, and a set of functions that every line at the prompt can use. The page of a service showed what could be called as four grey texts that unfolded. This report describes what took their place: one page on which everything that can be called is found, read and tried, and in which no sentence was written for the page. It also describes how the parts were tested whose mistakes nobody sees: a value that is written in another form, an example that nobody runs, and a tutorial that has grown old.

> [!summary]
> - The page is made from three things that exist anyway: the descriptions with which the kernel checks calls, the comments in the source that runs, and texts that a service brings along. So it says what this system does now, and not what another one did last month.
> - One list of entries serves the page, the prompt's completion, and scripts, among them the lines of the language model that works on the system. All of them read the same words.
> - Each claim has a check that does not come from the author of the claim: a YAML parser that we did not write reads our YAML, a test runs every example, and a program goes through the tutorial by its buttons and asks each step for its result once too early.
> - A service comes from whoever may send one, and so does its text. Markdown becomes a tree of known parts and never HTML, so there is no list of dangerous things that has to be complete.

The browser and the guides have run on the laptop since the same day. The tests of the guides ran in the simulator only.

![One call: what it takes, what it gives, the line that runs, and the answer](_assets/f12-docs-a-call.png)

## 1. Where the sentences come from

The usual documentation of an interface is a second text beside the program. Both agree on the day on which they are written. Later somebody changes the program, and nothing fails. There are two ways to avoid this: to generate the text when the program is built, or to ask the program. In a system in which services are replaced while it runs, only the second is right, because what was built is not what runs.

### 1.1 Services describe themselves

Each service is one file that says what it is, with words that can be chained:

```js
service("ec")
  .doc({ text: "The embedded controller: battery, temperatures, …", group: "The machine" })
  .call("fan", {
    doc: "The speed of the fan, in turns a minute.",
    example: "(await services.ec.fan()).rpm",
    returns: { rpm: "number?" },
    run: () => ({ rpm: read().rpm }),
  })
```

`"number?"` is a *shape*. The first word is a type, the question mark says that the value may be missing, and what follows a comma is a note for the reader. The kernel's library checks with these shapes what goes into a call and what comes out. So the description is not a comment: a call whose answer does not fit is a mistake that somebody sees.

When a service is loaded, the functions are taken out of this object and the rest is kept as plain data, outside the service. It can be read while the service hangs or after it has ended. The browser draws its chapter from this data, and a service that is sent while the page is open appears with its calls about 0.2 s later.

### 1.2 Our own library is described by its comments

A line at the prompt can use more than services: `bench.services()`, `screen.canvas()`, the drivers for HID, PCI or the TPM. These are ordinary objects. What they do was said in the comments of the source and nowhere else. A list by hand would have been the second text again.

The source is part of the system, because its scripts are made of it. So a small function reads it:

```js
    // another number for each new version
    serial: (name) => native.serial(String(name)),
```

The rule is short. The files are formatted by one program, prettier, so all parts of an object begin in the same column. What a part does stands in the comment directly before it. In pseudocode:

```text
members(text, at):                       at: the line in which the object begins
    own  = the number of spaces before that line
    body = everything up to the next line that begins in column own
    for each line in body that begins in column own + 2 with a name:
        text  = the comment that ends directly before it
        takes = what stands in the brackets behind the name
        if the line only mentions the name ("fan," or "...{ read, write }"):
            look up where the name is made in this file, and use the comment there
```

No parser is needed, and this has a price that should be known: a file that is formatted in another way gives fewer entries. The function then finds less. It does not find anything wrong, because every word on the page is a word of the program.

On the laptop 753 entries come out. For about a hundred there is no sentence; those are helpers inside drivers. A test lists them in the log, so the gap is known.

### 1.3 Texts that a service brings along

A description says what a call takes and gives. It cannot say how the angle of a hinge comes from two sensors that feel gravity, or in which order somebody writes a first service. That needs paragraphs, numbers and a drawing. So a service can have texts, in a folder beside its page or as a word in its description:

```js
service("dice")
  .state({ thrown: 0 })
  .guide("Why seven comes most often", "There are 36 ways in which two dice can fall …")
  .guide("What they have shown", ({ state }) => `${state.thrown} throws so far.`)
```

The second form is made when somebody reads it, and shows present values. The text belongs to the service like its program: it is sent with it, replaced with it, and gone when the service is removed.

![A guide on the laptop: a line that can be run stands in the text, and its answer below it](_assets/f12-docs-a-guide.png)

In this picture the lid's sensor says 0.885 along y and 0.48 along z. The arrow is turned by atan(0.885 / 0.48) = 61.5° from the lid's z, the one of the base by −0.3°, and 180 − 61.5 − 0.3 is 118.2. The controller says 118.

## 2. One list for everybody who looks

All of this becomes one list of entries of the same small form:

```js
{ id: "ec.fan", in: "ec", name: "fan", kind: "call", text: "The speed of the fan, …" }
{ id: "js/bench.services", in: "js/bench", kind: "function", takes: "", text: "All of them: …" }
{ id: "guide/ec/the-fan", in: "ec", kind: "guide", markdown: "…" }
```

```mermaid
flowchart LR
  A[descriptions of the services] --> E[entries.js]
  B[comments in the source that runs] --> E
  C[guides of the services] --> E
  E --> P[the page docs]
  E --> S[completion at the prompt]
  E --> F["docs.find, docs.read"]
  F --> M["scripts, and the language model's lines"]
  style E fill:#d0fa3a,color:#1c1c1a
```

The same file runs in the browser and in the kernel's service `docs`. So a person on the page and a script in the system find the same things, with one ranking that is tested once.

An id is also an address, `…/docs/ui/#ec.fan`. So an entry can be sent to somebody, a guide can link to a call, and the browser's "back" works without any code of ours.

The language model that works on the system can use `docs.find` and `docs.read`. They have limits for it: `find` gives at most 12 entries, and `read` at most 2,000 characters for a call. Both stand in the table of services with which each of its conversations begins. The instructions around that table still name an older function, which gives the description of one service that is known by name. Whether the model uses the search by itself has not been looked at. The companion report on the agent explains its side ([[PROJECT REPORT - F12-OS - What a language model needs to look into a running system]]).

### 2.1 The search

Each word of a question is compared with the name, the id, the sentence, and last with the notes of the arguments. Each place has a value, from 10 for the exact name to 1.5 for a word in the sentence that begins alike. An entry's place in the list is the mean of its words, and more the more of them it has. Services and calls come a little before the inside of drivers.

Whether that is good cannot be derived. So 20 questions were written down before the ranking, each with the entries that a person could mean: "hinge angle", "take a picture", "send a service", "look up an address". The rule was that at least 18 find their entry among the first three. This test repaid its cost twice:

- The first version kept only the entries that fit the most words of a question. "fan speed" gave `ec.turn` alone, since the sentence of `ec.fan` said "how fast". Now an entry that lacks one word comes later and is not lost.
- When guides came into the list, the guide about the fan pushed `ec.fan` to the fourth place. The ranking was not at fault. The sentence was "How fast the fan turns.", without the word that people use. It is "The speed of the fan, in turns a minute." now, which is the better sentence without any search, too.

## 3. A value in a form that is easier to read

A call answers with JSON. JSON puts quotation marks around every name and every text, and a person who looks for a number reads past them. YAML can write the same value with less around it, and it allows any number of spaces after a comma, so that a list of small objects can be a table and still be YAML:

```yaml
programs:
  - { name: web,     kind: service, share:  0.03, kib: 1312 }
  - { name: tiles,   kind: service, share: 0.017, kib: 1256 }
  - { name: monitor, kind: service, share: 0.004, kib: 1180 }
```

One answer with 34 programs has 34 such lines instead of 270. The wire stays JSON; only what a person sees has changed.

### 3.1 Quotation marks, and who judges them

What may be left out is a question with many answers. `version: 1.0` is a number, `note: a: b` is a mistake, and `mode: off` is a text in YAML 1.2 and `false` for many parsers of version 1.1. One can read the standard and write a function. A test by the same person then shows that the function agrees with its author, who may have understood the standard wrongly.

So the rule for passing was fixed before the code: *a parser that we did not write reads our YAML and gets the value that we began with.* And in the other direction: quotation marks are there exactly if the parser reads something else without them. The cases were 145 awkward texts (`null`, `1.0`, `- a`, an empty one, one with a line break at its end) at nine places each, the descriptions of all 34 services, and 20,000 values made at random.

The awkward texts passed at the first run. The random values found this:

```text
Unexpected , in flow sequence at line 19, column 10
```

A long row is broken into several lines. If already its first value was wider than the line, the program began with an empty line and a comma. Every example of ours had a short first value, because nobody had thought of another one. Random values are worth their few lines exactly for that.

### 3.2 When the new form would be a lie

A page sees only what JSON has kept. The line `({ f() {} })` gives an object with a function, and JSON makes `{}` of it. If the page shows `{}`, it states something wrong, and nothing on the page's side can notice.

The side that has the real value can. The system has a function `show()` that writes any value as a text, and the prompt has always used it. Shortened, the comparison is:

```js
const json  = JSON.parse(JSON.stringify(value));
const shown = show(value);
const whole = show(json) === shown;    // did JSON keep everything that a person would see?
```

Only with `whole` does the page use YAML. Otherwise it shows the text of before. The general form of this: when a value is converted for display, let the side that still has the original compare, and send the result of the comparison along.

## 4. Trying a call, and what may run

Each call has a field for every argument, and below them a line of JavaScript that changes with each key. The button runs the text that stands there. It is not an illustration of a hidden request. So what a person learns on the page works at the prompt, in a test and in another service, and a mistake in how the page builds a call is visible as a wrong line.

Some calls should not run because somebody was curious: one overwrites a memory card, one makes a sound, one takes a picture. The author of the service says so with one word in the description, and gives the reason:

```js
doc: { text: "New bytes for 1 to 256 blocks. Never for block 0.", ask: "it overwrites what the card holds" }
```

The page shows such a call in another colour, and the first press shows the reason with "Yes, run it" and "No". The agent reads the same word and asks a person before it makes the call. One mark serves both, made by the one who knows the device.

A related question is what an address may do. "To the prompt" leads to the prompt's page with the line in the address. It fills the field and does not run it. If it ran, a link on any page of the web could run a program on the laptop.

## 5. Texts from strangers

Whoever may send a service sends its guide with it. The guide appears on the same page as ours. What happens with this one?

```text
<img src=x onerror='…'>    [press here](javascript:…)    ![](http://192.0.2.1/x.png)
```

The usual way is to make HTML of the Markdown and to remove from it what is dangerous. Safety then depends on a list of dangerous things being complete. Here the direction is the other one:

1. `markdown.js` makes a tree of 22 kinds of parts: a paragraph, a table, a link, a block of code. It never makes HTML. What it does not know stays a text, so a tag in the source is a text with a `<` in it.
2. `guide.js` makes elements of this tree one by one, with `createElement` and text nodes. There is no place where a text is read as markup.
3. A link may begin with `http://`, `https://` or `#`. A picture has the name of a file and no address, so it comes from the guide's own folder or not at all.
4. The page's content security policy forbids the browser to load anything from another machine and to run any script that is written into the page. This is for the case that the first three have a hole.

A test sends exactly this text and then asks three things: whether the tags can be read as text, whether an element was made of them, and whether the browser asked another machine for anything.

What a line in a guide *does* is another matter. It runs in the system, after a press, in a program of its own that ends with the line. The writer of a guide marks a line that is heard or seen with `ask:`, and can forget it, so the page also looks for calls in the line that carry the mark themselves. This helps against mistakes. It does not stop somebody who means harm, and it does not have to: whoever may send a service can do all of this without a guide. The border is who may send, and not what a text says.

## 6. Keeping it true

A page that is made from the program has no old sentences about calls. Two kinds of text can still grow old: examples and tutorials.

**Examples.** Seven of the examples that services had in their texts were wrong from the beginning. One said `await log.last(5)`, but at the prompt `log` is the function that writes into the log. Nobody had run it. Now `example` is a word of the grammar with a rule that makes a test possible: unless its call has `ask`, an example only reads. One test runs all of them as lines at the prompt.

This test met the laptop on the same day, and failed. 63 examples ran, and one said "there is no card reader", because the cable with the reader was out. The example was right, and so was the system. The test had assumed a device. It now asks first whether the card is there, and lists in the log what it could not try. A test that runs on a real machine has to know the difference between "wrong" and "not here", or people stop reading its failures.

**Tutorials.** "Your first service" has six steps. A tutorial grows old unnoticed, since those who know the system do not read it. A step can end with a line that has to be true:

```text
js check: Whoever listens hears it

const dice = await use("dice");
const heard = new Promise((done) => dice.on("rolled", done));
await dice.roll(6);
(await heard).sides === 6
```

The reader presses Check and learns whether they can go on. The same line is our test. A program without a window goes through the tutorial by its buttons and presses each Check twice, before the step and after it. The first answer has to be no. A check that says yes too early would tell a reader that something works which was never done, and only asking too early finds that.

On its first run this program saw "no" after every step, although the services ran. The page had left the old answer standing while the new one was on its way, and the program had read it. A person would have read it, too. The page says "One moment." now. The test had found a fault in the page while it looked for faults in the text.

## 7. What it cost, and where it went wrong

**Five seconds for the first question.** The engine in this kernel, QuickJS, interprets JavaScript and never makes machine code of it. To find where a name is made, the first version searched the whole file again for each name: about 60 names in 39,000 characters for one file of many. One look now collects all places in a table. Under node the same file went from 35 ms to 1.4 ms, and in the simulator the first question went from more than 5 s to 0.15 s. In a browser both versions feel the same, which is why the first one was written.

**Failures that looked like a busy computer.** Two groups of tests failed with exceeded limits while other simulators ran beside them, and it was reported as load. Asked to run them again before saying so, the second run failed as well, and one line was not about time: "no memory for the interpreter". The kernel promises all programs together at most half of the free memory. With 36 services, each with a promise of about 8.7 MiB, the simulator's 768 MiB were no longer enough. The new service had made it a little worse and was not the cause alone. The number of services is a cost that no single service sees. The simulator has 1024 MiB now.

**A correction that would have undone a decision.** Two calls say in their sentence "Only when a person has asked", and have no mark `ask`. This looked like a slip, and the marks were added. Two checks of the agent's tests failed, one with a comment: what these calls do can be seen and is undone at once, so they need no yes. Somebody had decided it and had written the reason beside a check. The marks were taken back. A decision that only stands in a document would have been lost here.

**Services do not have what the prompt has.** Inside a service, `services` holds only what the service has asked for. At the prompt it holds all. Code that is tried at the prompt first and then moved into a service fails with "cannot read property 'guides' of undefined". This happened in two services within an hour. In the second one a `catch` turned the mistake into a harmless answer that was wrong.

## 8. What is known

| Statement | How we know it |
|---|---|
| The YAML says the same as the JSON | under node, against the package yaml 2.9.0: 145 texts at 9 places, 20,000 random values, 34 descriptions |
| 18 of 20 questions find their entry among the first three | the test `docs.entries`, in the simulator and on the laptop |
| The slowest of these searches took 14 ms, all of this test 0.5 s | on the laptop, run 43 |
| 63 examples ran, one failed because the card reader was unplugged | on the laptop, run 43; corrected since, and not run there again |
| The guides' lines run, their links lead somewhere, the tutorial works from its first to its last step | in the simulator, with a browser without a window |
| All pages fit into 400 pixels | the same |
| A guide can be read 0.26 to 0.43 s after its address was opened | on the laptop, three times on 25 December, with a browser on another computer; the rule was less than a second |
| Whether the tutorial helps somebody who has never written a service | unknown; no check can tell |

## 9. What holds elsewhere

- **A description that is used is a description that is right.** If the shapes only served the page, they would grow old like any text. They are right because each call goes through them.
- **Let someone else's program be the judge.** For a format with a standard, the round trip through a parser that you did not write tests your understanding, and not only your code.
- **Ask a check too early.** A check that has never said no has not been tested.
- **Construct, and do not clean.** A tree with a fixed set of parts cannot contain what nobody has allowed. A filter can miss what nobody has thought of.
- **Give programs and people the same entry.** A second documentation for a language model would be the second text again.

What belongs to this system only is the way the comments are read. It depends on one formatter for all files, and on a source that is present where the program runs.

## 10. Where to look

In the repository, under `book/kern/devloop`:

| File | What it does |
|---|---|
| `js/grammar.js` | the words with which a service describes itself, with `example` and `guide` |
| `js/www/entries.js` | descriptions, comments and guides as one list; the search; an entry as a text |
| `js/services/docs/` | the service with `find` and `read`, the page, and the tutorial |
| `js/www/docs.js`, `guide.js`, `markdown.js` | a call with its fields, a guide, and the tree of a Markdown text |
| `js/www/yaml.js`, `host/yamltest.mjs` | a value as lines of YAML, and the test against a parser |
| `js/tests/docs.js` | the 20 questions, all examples, and all guides |

The ticket F12-DOCS has the design with the rules that were fixed before the code, the diary with every error, and the two checks in a browser. The project's own diary has two entries for readers: number 58, "The system explains itself", and number 66, "A guide that runs".

Outside sources:

- [YAML 1.2.2, section 10.3, the core schema](https://yaml.org/spec/1.2.2/#103-core-schema): which plain texts are numbers, truth values or nothing.
- [Content Security Policy Level 3](https://www.w3.org/TR/CSP3/), W3C: what a page may load and run.
- [Secure contexts](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_Contexts), MDN: why a page that came over plain HTTP has no `navigator.clipboard`, so that copying needed another way.

## Open questions and next steps

- Sentences for the hundred names in drivers that have none.
- A run of `docs.examples` and `docs.guides` on the laptop.
- One sentence in the agent's instructions about `docs.find`, and a look at whether it helps.
- Guides for more services. There are four so far, for the embedded controller, the battery and the documentation itself.
- Removing a service that does not exist answers with status 500 instead of 404. Known, and not repaired.
