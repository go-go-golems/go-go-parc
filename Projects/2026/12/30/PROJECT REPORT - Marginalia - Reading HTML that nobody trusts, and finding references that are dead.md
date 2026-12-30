---
title: "Marginalia - Reading HTML that nobody trusts, and finding references that are dead"
aliases: ["HTML texts in Marginalia", "marginalia check", "When is a reference in a document wrong"]
tags: [project, marginalia, go, html, security, documentation, git]
type: project
status: active
created: 2026-12-30
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-30T13:58-05:00
commit: ef87691
code: https://github.com/go-go-golems/marginalia/tree/ef87691
branch: task/html-and-check
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# Reading HTML that nobody trusts, and finding references that are dead

A document about code contains two kinds of statements that a program could verify. One is a path with a line number, such as `boot/image.c:912`. The other is a name, such as `map_all()`. When somebody renames the function, the document becomes wrong, and nothing says so.

It is easy to write a program that looks for such mistakes. My first version took one rule: a name is wrong if no source file contains this word. On a book of 24 chapters it reported 52 names. All 52 were false alarms. They were functions of the Linux kernel, such as `smp_rmb()`, in passages that explain Linux correctly.

This report is about two additions to [Marginalia](https://github.com/go-go-golems/marginalia). Marginalia shows a git repository in the browser: its texts on one side, its source code on the other, with comments beside both. People read and ask on the page, and a coding agent answers on the command line. The first addition lets it show texts that are written in HTML. The second is that check, `marginalia check`. They belong together because each depends on one question that has a tempting wrong answer. For HTML it is: what is dangerous? For references it is: what is missing?

> [!summary]
> - An HTML text is parsed and written anew from a list of what may stay. A list of what must go would never be complete.
> - A parser gives the structure of a file, and a tokenizer gives its lines. Comments need both, so each start tag gets its line before the file is parsed.
> - A name is reported only if the repository *had* it once and has it no more. This removed all 52 false alarms, and costs a search through git's history.
> - Two properties that must hold for every file, tested on a real book, checked more than the examples that I had thought of.

## Why an HTML file is a problem

In Marginalia, each paragraph of a text can have comments. A comment is stored with a path, line numbers and the words on those lines. When the file changes, the server looks for the old words and finds the new lines. So the page has to know for each paragraph on which lines it stands. I call a paragraph, a table, a heading or a drawing with its lines a **block**.

For Markdown, the page makes the blocks itself. It goes through the lines, and every character of the file is escaped: `<` is written as `&lt;`. A text can therefore never bring HTML of its own into the page.

This matters more here than on an ordinary web page. The page can write comments, and an agent acts on comments. If a script from a repository ran inside the page, it could write a comment in the reader's name, and the agent would follow it. A repository can come from anybody, so opening it must never run its code.

A text in HTML needs what the rule forbids. Its tables and its emphasis are HTML from the repository. There were three ways:

| Way | What it gives | Why not |
|---|---|---|
| Show the file in a frame of its own | it looks as its author wanted | no blocks, so no comments, no links to source, no outline |
| Convert it to Markdown | everything else works at once | loses what Markdown cannot say, and the lines no longer fit the file |
| Read it into the same blocks | comments, links and outline, on the lines of the file | the HTML has to be made harmless |

I took the third.

## Saying what may stay

The first idea for making HTML harmless is to remove what is dangerous: `<script>`, attributes such as `onclick`, addresses that begin with `javascript:`. It fails for a simple reason. One forgotten case is enough, and browsers get new elements and attributes.

The package `pkg/htmltext` works the other way round. It has a list of 52 elements and six attributes that may stay. It parses the file into a tree, goes through the tree, and writes new HTML. What is on the list gets written, and what is not on the list has no code that could write it:

```go
if !kept[name] {        // <div>, <section>, something unknown
    p.children(n)       // only what is inside
    return
}
p.out.WriteString("<" + name)
for _, a := range n.Attr {
    if !attributes[name][a.Key] {
        continue        // onclick, style, id, whatever comes in 2030
    }
    …
```

(This is shortened. Another list names elements that go together with their content, such as `<script>`.)

A test with 20 attacks shows how this behaves with input that is made to confuse parsers. One of them is:

```html
<noscript><p title="</noscript><img src=x onerror=steal()>"></noscript>
```

Whether this contains an image or a paragraph with a strange title depends on whether the reader runs scripts. Two programs can read the same bytes differently, and a filter that edits the source would have to know how the browser reads it. We do not send the source. The test takes *our* output, parses it again as a browser does, and compares every element and attribute with the lists.

A drawing is handled in another way. An `<svg>` in the text has dozens of elements of its own, and a script may be among them. None of it gets into the page as an element. The program writes the whole drawing as text, encodes it as an address, and puts that into an image: `<img src="data:image/svg+xml,…">`. In an image, a browser runs no script, calls no `onload`, and loads nothing from other addresses. So here it is the browser that makes the content harmless, and everything in the drawing can stay, including its classes. The test in the browser has a drawing with a script and an `onload`, and fails if either runs. These need a style sheet, and an image does not see the one of the page. So the settings can name a file, and its text goes into the image:

```yaml
collections:
  - name: Book
    files: book/ch*.html
    style: book/book.css
```

![A chapter on the page: a heading, a paragraph with links, a table and a blue box](_assets/marginalia-html-text.png)

*The chapter of the browser test. The blue of the box comes from the style sheet. "nothing" was a link to `javascript:` in the file, and "no such picture" an image with `onerror`. `map_image()` leads to the source.*

## A tree without lines

Go has a parser for HTML, `golang.org/x/net/html`. It builds the same tree as a browser, even if end tags are missing, as in `<ul><li>one<li>two</ul>`. But an element of this tree does not say where in the file it was. Without lines there are no comments.

The same package has a simpler part, a **tokenizer**. It goes through the source from left to right and gives each tag with its exact bytes. Counting newlines gives the line. But it knows nothing about missing tags.

The solution uses one after the other. The tokenizer writes the source again and puts the line into each start tag:

```html
<ul data-line="36"><li data-line="36">one<li data-line="36">two</ul>
```

Then the parser reads this. It treats `data-line` like any other attribute and keeps it. Now each element that was written in the file has its line. The program stores it in the block, as a number beside the HTML: `{kind: "ul", a: 36, b: 37, html: "<ul>…"}`. In the HTML itself the attribute is not needed, and the writer leaves it out like every other one that is not on the list.

Two cases remain. The parser adds elements that a file may leave out, such as `<tbody>`; they take the line of the first marked element inside. And words can stand between two blocks without an element of their own. For these, the program counts the newlines since the last mark.

How do we know that this is right? Examples show the cases of which I thought. So one test states two properties that must hold for *every* HTML file:

1. The words in all blocks, one after the other, are the words of the file, without the elements that are removed.
2. The first words of each block stand on the lines that the block claims.

`BOOK=folder go test ./pkg/htmltext` runs it on all HTML files of a folder. It ran on the 24 chapters of the book, 3.8 MB. One chapter failed, at `15 W`. Between the number and the unit stood U+00A0, a space at which a line must not break. That was a mistake in my test: the pattern `\s` does not include this character, and `strings.Fields`, which the program uses, does. After that, all chapters passed. I trust this more than twelve hand-made cases, three of whose line numbers I had counted wrong.

## When a reference is dead

`marginalia check` reads the texts and prints what a reader could follow into nothing:

```text
kind  path          line  written           problem
line  docs/boot.md  14    boot/image.c:912  boot/image.c has 340 lines
file  docs/boot.md  31    boot/old.c        the file was removed or renamed
name  README.md     22    map_all           the source has this word no more
```

If there is any, the command ends with an error. So a build can use it, and an agent can call it after a change.

The plan had simple rules, which I call the first rules. They are not in the program any more. A name was dead if no source file had this word. A path was dead if there was no such file and its *first* folder existed here, since `drivers/gpu/i915.c` is probably a file of another project. I read what they found in real texts:

- 52 names in the book were functions of Linux.
- `arch/x86/kernel/smpboot.c` is a file of Linux as well. The repository that mentions it has a folder `arch/` of its own.
- A lab that belongs to an older state of the source, marked by a git tag, mentions files that came later.

The rules were not a little imprecise. They asked the wrong question. "Does this exist here?" has the answer "no" for a mistake and also for every correct sentence about something else. The source of today cannot tell them apart.

Git can. A reference that has become wrong was right at some time. So the repository once contained that word or that file, and a commit has removed it. A function of Linux was never there. The question becomes: **did this exist here, and does it exist no more?**

```text
missing = names in the texts that no source file has today
if missing is not empty:
    for each line that any commit has removed:      git log -p -U0
        for each word in it:
            if word in missing: report it
```

"Contained the word" is meant literally: a word in a comment counts. This is cruder than asking for a definition, and it needs no knowledge of the language.

For paths, `git log --diff-filter=D --name-only` lists all files that were ever deleted. The final rule for a path in running text that leads to no file is:

| The path | Example | Reported |
|---|---|---|
| was deleted by a commit | `boot/old.c` | yes |
| was never there, but the folder that should contain it is | `boot/imgae.c` | yes, probably misspelled |
| neither | `arch/x86/kernel/smpboot.c`, though `arch/` exists | no |
| fits two files, or has no folder | `util.c` | no |

The address in a Markdown link `[words](address)` needs no such care. It is always meant as an address, so a missing file is a mistake.

| Texts | Findings with the first rules | With the history | Of these wrong |
|---|---|---|---|
| Marginalia's own | 1 | 0 | 0 |
| Glimmung OS, 36 texts | 34 | 10 | 0 |
| The book | 68 | 14 | 4 |

I read all findings of the first two. The ten in Glimmung OS are in dated reports, which name files that have since been renamed. The labs, which are meant to be true today, have none. The four wrong ones in the book are paths whose folder existed. I worked on a private copy without history, and I had not copied the files that end in `.mjs` and `.svg`. So the book shows what the new rule leaves out, and not what the history finds.

The book had 302 more findings, all with the kind `file`, which are not in the table. They are links to a folder `kern/`, written for the place into which the book is built. In the finished book they work. Beside the source files there is no such folder, so a reader on Marginalia's page cannot follow them.

### What the history costs, and what it cannot see

I measured the command of git before I built it in. Reading every removed line took 0.3 seconds for the 151 commits of one repository, and 12 seconds for 5,565 commits of another. It is done only if a name is missing, and once for all names.

A better precision was bought with silence:

- A name that never existed is not reported. If somebody writes `map_al()` for `map_all()`, or an LLM invents a function, the check says nothing. The first rule would have found it, among 52 others.
- A copy without history, as many build services make it, finds fewer names and files.
- A line that exists but shows something else by now is not noticed. For this, one would need to know what the line said when the reference was written.
- "We removed `map_all()`" is a correct sentence and is reported. Diaries and dated reports consist of such sentences. The settings can name them, and they are left out.

I think that this is the right side on which to err. Somebody who has seen three false alarms stops reading the list, and then a complete list finds nothing.

## One rule in two languages

Which file is meant by `image.c`? The page decides it in TypeScript: a path from the top, else a file beside the text, else the only file with this name. If two have it, there is no link. The check needs the same rule, and it is written in Go. If the two differ, the check reports links that work.

One rule in one place would be better. I considered two ways. Go could run the page's code with a JavaScript engine, a large part for about 60 lines. Or the server could make all links, but the page also makes them in a comment that somebody is still typing, and each would need a request. So the rule exists twice, and the file `web/src/text/references.json` holds both to the same 29 examples:

```json
{"in": "docs/boot.md", "written": "util.c", "leads": "", "why": "two of ours have this name"}
```

A test in each language reads it. This does not prove that the two agree. It shows that they agree on the cases that somebody has written down, and it gives a place for the next one.

This file taught me something about the build, too. At first it was in `testdata/`, at the top of the repository, and all tests passed on my computer. The page is built in a container that gets only the folder `web/`, and there the examples were missing. The build failed. I missed the message, started the browser tests with the previous page, and one of them failed for yet another reason: it took a comment that was still being written for one that had been sent. I repeated that test eight times without a failure before I understood it. Two mistakes at once looked like one unreliable test. The examples are below `web/` now, and the Go test reads them there.

## What I would do again, and what not

I would write the two properties before the examples. They needed 30 lines and were tried on 24 files that I had not made.

I would not trust a rule for false alarms before it has run on real texts. My plan did name the risk: "We removed `map_all()`" would be reported. It did not foresee texts about other people's code, though every book about an operating system is full of them. Reading 34 findings took minutes and changed the design.

What should still be true in some years:

- **For untrusted input, write down what you accept and produce the output yourself.** It holds wherever output can be generated from a parsed structure. It costs whatever the list does not know. Here these are the frames around remarks and the interactive figures of the book, of which only the captions remain.
- **To find what has become wrong, look for a change and not for an absence.** An absence has many causes. This needs a history, and it says nothing about what was wrong from the beginning.

## Try it

In a repository with some age, with Marginalia built from the branch `task/html-and-check`:

```bash
marginalia check
marginalia check --tickets
```

Expect the first list to be short. If a finding is wrong, look at `git log -S'the_name'`: it shows the commits that added or removed the word. If one of them is about something else with the same name, this is a case that the rule cannot tell apart. The second command reads docmgr tickets as well, where most findings are correct descriptions of the past.

The pull request is [number 6](https://github.com/go-go-golems/marginalia/pull/6). When this was written, it was not merged. The guide for newcomers and the diary are in `ttmp/2026/12/30/MARG-HTML-CHECK--read-html-texts-and-find-references-that-lead-nowhere`.
