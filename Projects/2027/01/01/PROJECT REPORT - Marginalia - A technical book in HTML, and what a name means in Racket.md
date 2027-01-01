---
title: "Marginalia - A technical book in HTML, and what a name means in Racket"
aliases: ["Reading a compiler book in Marginalia", "Comments on lines inside finished HTML", "Racket names with check-syntax"]
tags: [project, marginalia, go, typescript, react, racket, mathml, html]
type: project
status: active
created: 2027-01-01
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2027-01-01T11:00-05:00
commit: 65f5ccd
branch: task/books
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 2e2c3c40-c902-4e53-8897-6dd3a26c74ee
---

# A technical book in HTML, and what a name means in Racket

[Marginalia](https://github.com/go-go-golems/marginalia) is a program that shows a git repository in the browser. People read its texts and its source code there and write comments beside them, and coding agents answer. A name in a text, such as `map_image()`, is a link to the function in the code. Marginalia consists of a server in Go and a page in TypeScript.

This report is about a day on which it learned to show a technical book. The occasion was a textbook about compilers, *Essentials of Compilation* by Jeremy Siek. It explains one compiler for three processors, it has hundreds of formulas and numbered figures, most of its figures are programs, and its readers write their own compiler in the language Racket, beside about 80 files of code that come with the book. Each of these properties met something that Marginalia could not do.

Five additions came out of this. Four concern the text: parts for one processor, formulas, previews of figures, and comments on a single line of a program. The fifth concerns the code: what does a name mean in Racket? All five work and have tests. On the day of this report they are on the branch `task/books`, which is not merged. The book itself is not in the public repository, since its licence does not allow passing on a changed version. All examples here are my own.

> [!summary]
> - A comment in the middle of finished HTML does not have to be a part of that HTML. An element is added to the page afterwards, and React draws into it. The HTML stays the same, and so somebody who is writing keeps the cursor.
> - In Racket, whether a line defines a name depends on the brackets around it. A reader of 300 lines that only matches brackets found the same 612 definitions as Racket's own analysis.
> - Racket's analysis says more than I had expected in one case, and nothing at all in another. A guess that fills such a gap needs a condition that is checked before it becomes a link.
> - A chapter with 319 links had convinced me that the links were right. A page with one sentence showed that they worked for the wrong reason.

## A small text that needs everything

The examples of this report come from a repository with one text and two Racket files. This is the text, `text/sums.html`, slightly shortened:

```html
<h2 id="many">A sum of many numbers</h2>
<p>The function <code>sum_to</code> of <a href="#fig-sum">figure 1</a>
adds the numbers from 1 to <math><mi>n</mi></math>. …</p>
<figure id="fig-sum"><pre><code class="language-racket">(define (sum-to n)
  (if (= n 0)
      0
      (+ n (sum-to (- n 1)))))</code></pre>
<figcaption>Figure 1. The sum, as a function in Racket.</figcaption></figure>
<h2 id="result">Where the result is</h2>
<!-- x86 -->
<p>On x86 this register is <code>rax</code>.</p>
<!-- arm -->
<p>On Arm it is <code>x0</code>.</p>
<!-- both -->
```

And this is the file that defines the function, `code/sum.rkt`:

```racket
#lang racket
(provide sum-to (struct-out item))

;; Adds the numbers from 1 to n.
(define (sum-to n)
  (if (= n 0)
      0
      (+ n (sum-to (- n 1)))))

(struct item (price))
```

In Racket, every expression is a list in brackets, and its first word says what happens. `(sum-to 3)` calls the function `sum-to` with 3, and `(define (sum-to n) …)` defines it. `(struct item (price))` defines a record with one field. It makes several functions at once: `(item 5)` creates a record, and `(item-price x)` gives its price.

Marginalia shows the text like this:

![The page "Sums": a sentence with the links sum_to and figure 1, a formula with a sum and a fraction, a listing in colours. Below the last line of the listing stands a comment, "Does this need a stack frame for each n?". Further down a coloured part for x86 begins, and one for Arm.](_assets/marginalia-book-text.png)

*The switch at the top right chooses x86, Arm or both. The comment belongs to one line of the listing.*

## From an HTML file to the page

The path of an HTML text has one rule that decides most of the design: **nothing of the file reaches the browser as it is.** The file can come from somebody else, and the page has the right to write comments in the name of its user. A script in the file could use this right.

So the server parses the file into a tree, and writes HTML anew from this tree. An element or an attribute is written only if it is on a list. The result is a list of **blocks**. A block is a paragraph, a heading, a listing, a table or a figure, with its first and last line in the file. A comment is stored with such line numbers, the text of these lines, and a few lines around them. If the file changes later, Marginalia looks for the same text. If it occurs several times, the place with the most of the old neighbours counts, and among equal ones the nearest.

Three of the additions are changes at one point of this path.

**Parts for one processor.** `<!-- arm -->` is an HTML comment, which the server had ignored. Now it reads the word in it. All blocks that follow get the field `only: "arm"`, until the next mark. The server sends all blocks, and the page hides those for another processor when the reader uses the switch. It did this before, because texts in Markdown have had such marks for longer. So nothing changed in the page.

**Formulas.** MathML is the part of HTML for formulas, and all current browsers draw it. The server had removed `<math>` together with its content, next to `<script>`. This was a sensible precaution: known attacks hide HTML inside of a formula, at a place that the checking program and the browser read in different ways. Formulas now have lists of elements and attributes of their own. A test takes what the server has written, parses it once more as a browser does, and requires the same elements in the same order. It does this for a collection of hostile files.

**Previews.** When the pointer rests on a link, Marginalia shows a small window, the *card*. For "figure 1" it used to say what the chapter is about, which the reader knows already. Now the server looks for the block with the place `fig-sum` and sends this block.

The fourth addition does not fit into this path, and was the difficult one.

## A comment in the middle of finished HTML

The comment in the picture stands inside of a listing, directly below the line that it is about. For the page, however, the whole listing is a single string of HTML. It comes from the server, the page adds colours and links, and then hands it to React, the library that builds the page:

```tsx
<div dangerouslySetInnerHTML={{ __html: html }} />
```

React does not know what is inside of this string. It compares the string with the one from before. If they are different, the browser throws all elements away and makes new ones from the new string.

The obvious solution is to put the comment into the string, directly after its line. Assume that somebody is writing a comment on line 2 of a listing, and an agent answers another comment on line 4. Now the string changes, since the answer is in it. The browser makes all elements anew, also the field in which the person is writing. The words are still there, as they are stored elsewhere, but the cursor is gone, and the next key goes nowhere.

The string must therefore stay the same as long as the file does. React has a tool for this, the *portal*: a component can draw its output into any element of the page, also into one that React has not made. The solution has three steps:

1. Each line of the listing becomes an element with its number in the file: `<span class="cl" data-n="9">`. This depends on the file only.
2. The browser makes elements from the string. Only then can something be added to them, so this is done by an *effect*, a function that React calls after the page has changed. It inserts an empty `<div class="incode">` as the next element after each line that has a comment. On the page, this is the place directly below the line.
3. React draws the comment into this element, with a portal.

```mermaid
flowchart TD
  F["text/sums.html"] -->|only when the file changes| H["string of HTML,<br/>each line an element"]
  H --> E["elements on the page"]
  C["comments of this text"] -->|whenever one comes or goes| D["div.incode<br/>after line 9"]
  E --> D
  D -->|portal| R["React draws the comment here"]
```

*The left path and the right path meet on the page and not in the string.*

Two things were missing in this design, and a test found both. It writes a comment while another one arrives and while a paragraph is inserted above, and then goes on writing.

- An element that is *moved* loses the cursor, too, even if it is the same element. So the effect remembers which field has the cursor, and gives it back.
- The blocks of a text were numbered by their position. With a new paragraph at the top, block 5 became block 6, and React took it for another one. Blocks are now recognized by their text. The fault had been there before, and had concerned comments on paragraphs as well.

## What is a name in Racket?

The links from names to code come from an *index*. For each name it knows the definitions, and for each file the places where names are used. Programs that understand a language can fill the index, for example the type checker of Go. Without such a program, Marginalia searches the text. In most languages a list of regular expressions is good enough to find the lines that define something, such as `^def (\w+)\(` for Python.

Three properties of Racket break this.

| | C or Python | Racket |
|---|---|---|
| What is a word? | letters, digits and `_`; `all-items` is a subtraction | nearly all characters; `all-items`, `empty?` and `for/sum` are one word each |
| What is a call? | `total(x)`, the bracket is after the name | `(total x)`, the bracket is before it |
| What defines a name for other files? | the line alone shows it | the same words define a local name within a function |

The third property is the serious one. `(define x 1)` at the top of a file defines `x` for the whole file. Within another `define` it is a local name. Only the brackets around it tell the difference, and a regular expression for one line does not see them.

Matching brackets is easy, however. `pkg/names/racket.go` reads a file into a tree. An entry of the tree is a word or a list, with the line where it begins and the line where it ends. The reader has to know what does *not* count as a bracket: those in comments, in strings, and single characters such as `#\(`, which is how Racket writes the character `(`. With the tree, each question has a short answer. A definition is a list at the top whose first word is `define`, `struct` or one of a few others. Its last line is where its bracket closes. A call is the first word of a list in round brackets. A word after a quote, as in `'read`, is data and no name.

This needs no Racket on the computer. It also works for a file with a mistake in it, and a compiler that somebody is just writing has one most of the time. But the tree cannot say everything. If two files define `item`, it can only take the nearer one.

### Asking Racket itself

Racket can say exactly what a name means. Its library `check-syntax` is what the editor DrRacket uses to draw arrows from a name to its definition. It *expands* a file, which means that it runs all macros in it, until only the basic forms of the language are left. After that the meaning of each name is known.

Consider the second file of the example, `code/main.rkt`. The prefix `s:` is put before all names that come from the other file:

```racket
#lang racket
(require (prefix-in s: "sum.rkt"))

(define (report n)
  (printf "~a: ~a\n" n (s:sum-to n)))
```

check-syntax reports where each word of this file is defined. If that is in another file, it calls the report a *jump*: a range of characters, a name, and the file that defines it. For `s:sum-to` in line 5 it says that the characters 92 to 100 mean `sum-to` in `code/sum.rkt`. The program `examples/racket-names` turns this into a line that Marginalia reads:

```json
{"call":true,"col":27,"line":5,"path":"code/main.rkt","use":"code/sum.rkt:sum-to"}
```

The column is 27 and not 25, because the name begins after the prefix. Marginalia looks at each such place and checks that the name really stands there. If it does not, the use is thrown away and counted as wrong.

With these facts the card of `sum_to` knows who calls the function:

![The card of sum-to, opened from the word sum_to in the sentence: "Adds the numbers from 1 to n.", then the first line of the definition. Defined in code/sum.rkt:5, called by report, used in main.rkt and sum.rkt, explained in Sums.](_assets/marginalia-book-card.png)

*The text writes `sum_to` and the code `sum-to`. The book does the same, since one text serves for an edition in Python, too. Marginalia tries `-` for `_` if the word itself is not defined, and only for Racket.*

### Three surprises

I had written down in the design what check-syntax would report, after trying it on three small files. The code of the book showed three things that those files did not contain.

**It knows parts of a word.** `(struct item (price))` makes the function `item-price`, and nowhere in the file stands this word as a definition. My design said that such a name gets no link. But check-syntax reports that the first four characters of `item-price` are the `item` of the struct. So the link exists, and it is better than what I had planned. It required one more change: the page had looked for a link only at the first character of a word, and now it looks at each one. This also serves names with a prefix.

**A contract hides the name.** A Racket file can export a struct with a *contract*, a condition that is checked at run time. Racket then exports a different, generated name. What arrives is `provide/contract-id-item.1`, and no such definition exists. The program takes the original name out of it.

**In a pattern it says nothing.** `match` takes a value apart: `(match x [(item p) p])` gives the price of an item. If `item` has a contract, check-syntax reports nothing for the word `item` in the pattern. Here the program has to help itself. It works in two passes. In the first it goes through all files, one after the other, and collects definitions and uses. In the second it prints them.

In the first pass, after the expansion of a file, it can ask Racket for the *binding* of any word, which says from which file the word comes. This is a guess, because the word could be something else at this place, such as a name that is only local. So the guess carries a condition: it is printed only if the definition is a struct. This definition can be in a file that comes later in the list. The condition is therefore checked in the second pass, when the kinds of all definitions are known.

For the book's code, the last two points brought 492 uses more, from 8,447 to 8,939. Marginalia rejected none of them.

### Two ways that check each other

The reader for brackets and Racket's analysis share no code, and they get the places of names in different ways. This makes them a test for each other. I compared their definitions in all files that Racket could expand. Both had found 612, and they were the same 612. Kind and last line also agreed, except for one. There the program for check-syntax had taken a macro for a variable:

```racket
(define-syntax-rule (define-debug-level name level) …)
```

The inner list begins with a word that looks like a definition, and the program had taken the inner list for the form that defines the name. No example of mine would have contained this.

The comparison says nothing about a mistake that both share. I wrote both, and the table that says which form is a function and which a type is the same in both.

## A slow program that runs often

A first run over the 83 files takes 42 seconds, 16 of them in two large files. Marginalia starts such a program again whenever a file changes, and somebody who writes a compiler changes files all the time. The programs for other languages had no such problem, or Marginalia's own memory was enough: it keeps the whole result until any file changes.

So `racket-names` has a memory of its own, for each single file. Racket's result for a file depends on the file, on all files that it requires, directly or not, and on the program itself. The memory stores a hash of each. If all hashes are as before, the old result is used. An unchanged second run takes 6 seconds, and 5 of them go to 14 files that cannot be expanded here. Without these files it takes about one second. Ten of them need a library that is not installed, and four require a file that does not exist. They are tried each time, since nobody tells the program when a library has been installed. Marginalia searches them as text.

## What the tests did not see

At the end of the day, 69 tests in a real browser passed, and far more without one. Four faults had passed them as well, or had been hidden by the way in which a test was written. They were found in other ways, and the way is the interesting part.

**A page that no test was about.** The element for a comment in a listing first had the class `here`, with the rule `.here { position: sticky }`. The strip of tabs above the active half of the window had long been using the class `here`, too. From then on the tabs of the right half stood 245 pixels too far to the left. All browser tests passed with this fault. I saw it in a picture of a page that I had taken for another reason. The comparison with the installed version then showed that the new branch had caused it.

**A test that passed for the wrong reason.** A formula can move its content with an attribute, so a hostile file could draw words over the controls of the page. A rule in the style sheet prevents this, and a test was to show it. It moved a formula 900 pixels down. The test passed, and it also passed when I removed the rule. At 900 pixels the formula was outside of the window, where nothing can be found in any case.

**A large example that hid a fault.** For this report I needed a picture without text of the book, so I wrote the page "Sums". Its `sum_to` had no link, although the chapter of the book had 319. The server searched the HTML file for names with its tags. In Racket, `<` and `>` may be in a name, and so `<code>sum_to</code>` was one single word. In the chapter nearly every name also stands in a listing, without tags around it, and one find is enough for all places. Five names did not, among them `pe_add`, and I had not missed them.

**A picture that I had looked at.** The card of a name lists the texts that explain it. For a name with `-` in it this line was missing. I had taken a picture of such a card before, to check it, and had looked only at what was there.

The test for the tabs ran against the version with the fault first, and failed there. After the experience with the formula I want to see this each time: a test that has never failed has not shown that it can.

## Where the result differs from the design

| The design said | What was built | Why |
|---|---|---|
| `item-price` gets no link | It leads to `item` | check-syntax itself knows the part |
| check-syntax reports all uses, except those of methods | Names with a contract and patterns need help | found only in the code of the book |
| A word in a text leads to one of its definitions | A method of several classes gets no link in a text, unless a plain function has the same name | In the book's code, 19 classes have a method `interp_exp`, and the link led to an arbitrary one. Now it leads to the only plain function with this name |
| A comment gets an element after its line | The same, and blocks are recognized by their text | otherwise a new paragraph above still took the cursor |

The third row follows from a principle of Marginalia's index: no link is better than a wrong one. A reader who follows a wrong link does not notice it.

## If I began again

I would keep the order: first convert one real chapter roughly, see what is missing, and only then design. Two early ideas did not survive this. Markdown could not be the format, because it has no places for figures and no formulas in Marginalia. And the formulas of the e-book could not be used, because they were pictures with a white background. The author's LaTeX source has the formulas themselves.

I would write the small page "Sums" on the first day and not at the end. It has each of the five additions once, and nothing that could hide a fault. The chapter and the page answer different questions. The chapter answers whether the additions are enough for a real book. The page answers whether each one works by itself.

I would also compare the two readers of Racket earlier. I did it when both were finished. With only the comparison as a test, the special cases in the second program would have shown up while I wrote it.

## What may still hold in five years

**Two programs that find the same facts in different ways are a strong test**, if one can compare their complete output on real input. This holds as long as they share neither code nor source of knowledge. It can be tried wherever a quick approximation stands beside an exact tool: compare all results once, and read each difference.

**When one success can stand for many places, count the failures.** The chapter had 319 links, and this number could not show what was missing. A list of all words in code without a link would have shown `pe_add` at once.

**If a library draws part of a page from a string, leave the string alone.** What changes more often than the string belongs beside it in the page, and not in it. React's portals are one way to do this. The reason, that new elements lose the cursor, the selection and the scroll position, is a property of browsers and not of React.

## Try it

You need Racket in its full version, which contains `drracket/check-syntax`, and the branch `task/books` of Marginalia. Put `code/sum.rkt` and `code/main.rkt` from above into an empty folder, and call the program there by its path:

```bash
printf 'code/sum.rkt\ncode/main.rkt\n' | …/marginalia/examples/racket-names | grep '"use":"code/sum.rkt:sum-to"'
```

You should see one line for the call in `main.rkt`, with column 27. There are two more for `sum.rkt`: the word in `provide`, and the call in line 8. Now change `(provide sum-to …)` to `(provide (contract-out [sum-to (-> integer? integer?)]) …)` and run it again. The line for `main.rkt` is still there, although Racket now exports another name.

This shows that the program finds the definition. It does not show what Marginalia makes of it. For that, `marginalia names check` in a repository with a setting for Racket counts the uses at which the name does not stand. The setting is described in `marginalia help name-sources`.

## What is open

- The branch is not merged. Of the book, chapter 2 is converted. Chapters 3 to 9 need listings inside of tables, which the converter does not know yet.
- `(send x area)` calls the method `area` of the object `x`. The program gives it no link unless `x` is the object itself, because the class of `x` is not known.
- Files that Racket cannot expand are tried in every run.
- In an HTML text, a plain word in a listing, such as `report` in `(report 10)`, does not count as a place that explains `report`. The part that collects these places does not know the language of the listing.

## Where things are

| What | Where in the repository |
|---|---|
| Design and diary of the four additions for texts | `ttmp/2027/01/01/MARG-BOOKS--…` |
| Design and diary for Racket | `ttmp/2027/01/01/MARG-RACKET--…` |
| From an HTML file to blocks; formulas | `pkg/htmltext/write.go`, `pkg/htmltext/math.go` |
| Comments below a line | `web/src/views/InCode.tsx`, `web/src/text/codelines.ts` |
| The reader for brackets | `pkg/names/racket.go` |
| The program that asks Racket | `examples/racket-names` |

Related: [[PROJECT REPORT - Marginalia - Folders from JavaScript rules, and limits for untrusted scripts]]
