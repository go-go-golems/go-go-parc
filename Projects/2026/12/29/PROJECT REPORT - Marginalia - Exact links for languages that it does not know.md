---
title: "Marginalia - Exact links for languages that it does not know"
aliases: ["Sources of names in Marginalia", "Plugins for Marginalia", "SCIP, go/packages and clang behind one interface"]
tags: [project, marginalia, go, typescript, code-navigation, plugins]
type: project
status: active
created: 2026-12-29
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-29T15:39-05:00
commit: 6f28e2c
code: https://github.com/go-go-golems/marginalia/tree/6f28e2c
branch: task/name-plugins
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# Exact links for languages that it does not know

A line of Go says `x, _ := n.now(at)`. A reader wants to know what `now` does and who else calls it. In this program, several types could have a method `now`. Which one is meant depends on the type of `n`, and that is written somewhere else, perhaps in another file.

[Marginalia](https://github.com/go-go-golems/marginalia) shows a repository in the browser: its texts, its source code, and comments beside both. In the source, names are links. One presses a name and gets a card with its comment, the functions that call it, and every place where it is used. LLMs use the same information in the terminal, with `marginalia names show now`.

Until today this was exact only for C, because Marginalia asked the C compiler clang. For all other languages it searched the text. Now any program that knows a language can tell where names are defined and where they are used. The two new ones are Go's type checker and an indexer for TypeScript. This report is about what such a program has to deliver, when it runs, and what I had expected wrongly.

> [!summary]
> - A list of definitions and uses, each with file, line and column, is enough for links, callers and "every use".
> - I expected many wrong links from searching the text. There were few. But 28 to 57 of 100 links were missing, depending on the language.
> - One of the programs needs 5 seconds. So a page never waits for it, and results count only for files that have not changed since.
> - These programs are named by the repository. So nothing runs before the user has allowed it.

![The method now() is pressed in the source, and a card shows its signature, its callers and what it calls.](_assets/marginalia-go-names.png)

*Marginalia shows its own source. In line 65, `n` is of the type `Names`, so `now` is the method of this type. The card says who calls it: `Of`, `Complete` and `Reports`.*

## What a program has to deliver

Clang delivers a tree of the whole C file, with much that nobody needs here. Marginalia took two lists from it, and these lists contain nothing that belongs to C. This was the idea of the whole work: make the lists the interface, and let others fill them. I call a program that does this a *source of names*.

A small example. The file `shop/cart.py` defines a method `add`, and `shop/main.py` calls it in line 7. A source prints this:

```json
{"def": "shop.Cart.add", "name": "add", "kind": "function", "path": "shop/cart.py", "line": 12, "col": 9, "last": 20, "of": "Cart"}
{"use": "shop.Cart.add", "path": "shop/main.py", "line": 7, "col": 6, "call": true}
```

The text behind `def` and `use` connects the two lines. It has no other meaning, and each source can choose it as it likes. Everything else follows from these lines. The link in `main.py` leads from line 7, column 6, to line 12 of the other file. A function reaches from `line` to `last`. So the caller of `add` is the function in `main.py` whose lines contain line 7; it has a definition of its own in the list, which is not shown here.

There are four ways to fill the lists:

| Source | For | How |
|---|---|---|
| clang | C | As before, now behind the interface |
| go | Go | Go's own type checker is a library and part of Marginalia. It starts the `go` command to find the packages and to compile what they import |
| scip | TypeScript, and others | An indexer writes a file in the format [SCIP](https://github.com/scip-code/scip), and Marginalia reads it |
| lines | Everything else | A command prints lines as above. An example for Python has about 100 lines |

Not used are *language servers*, the programs that serve editors. They answer a question about one place. For the callers of all names, one would have to ask about each place, some ten thousand times.

## Moving clang without changing anything

Before I touched the code for clang, I wrote everything that Marginalia knew about one real repository into a file: each link and each name of [Glimmung OS](https://github.com/go-go-golems/glimmung-os), a system in C, 17 MB of JSON. Then I put clang behind the interface and wrote the file again.

Of 12,446 entries, 17 were different. All 17 have to do with macros, and 11 of them look like this one:

```c
EFI efi_status (*exit_boot_services)(void *image, u64 key);
```

The card of `exit_boot_services` had shown the first line of another structure, since clang gives the place of the macro as the beginning. The new code does not accept a beginning that lies behind the name. In the other six, a macro makes the name itself, and the card now shows the line with the name. So the differences were old mistakes that nobody had noticed, and I kept the new state.

## What I had expected wrongly

In the design I explained why the search in the text is not good enough. If two types in a folder have a method with the same name, it takes the nearer one, and that can be wrong. I wrote this down as the reason for the work.

When Go and TypeScript worked, I could measure it. For Marginalia's own source, I compared each exact link with what the search had made at the same place. I counted only uses, and only of functions, types, constants and variables that are valid outside of a function. Parameters, local variables and members are left out, because the search never tried to find those. That is why the numbers are smaller than those of `names check` below.

| Files | Exact links | Right by search | To the wrong definition | Missing |
|---|---|---|---|---|
| `.go` | 2,204 | 1,533 | 3 | 668 (30 %) |
| `.ts` | 1,471 | 1,057 | 2 | 412 (28 %) |
| `.tsx` | 1,117 | 474 | 1 | 642 (57 %) |

In addition, the search made 76 links at places where the exact list has none of these names, for example at a local variable that is called like a function elsewhere. That makes 82 wrong links beside 3,064 right ones. The search left out `n.now(at)` whenever it could not know the type of `n`, and in Go that is nearly every call of a method.

For a reader, this is worse than it sounds. A wrong link is noticed when one arrives. A missing one looks like a word without meaning. And in a list of callers, nothing shows that a third is missing. An LLM that asks "who calls this?" before it changes a function gets a list that looks complete.

I would still build the same thing. But the reason in the design was wrong. The trial with Go's type checker that I made before the design had all that was needed to measure this, and I only looked at its speed. The numbers are for one repository with few names that occur twice. In a larger one, there can be more wrong links.

## Nobody waits for an indexer

The time decides how such a program can be used. Go's type checker needs 0.4 s for Marginalia. The indexer for TypeScript needs about 5 s, for 76 files. While an LLM works, a file changes every few seconds, and somebody reads at the same time. If the page waited, it would nearly always wait.

So the page gets an answer at once, from what is known at this moment. The source runs in the background. When it has finished, the server tells all open pages, and they ask again. This also made the start faster: Glimmung OS appeared after 5 s before, because the page waited for clang, and now after 0.2 s.

But what is "known at this moment", if a file has just changed? Suppose somebody writes a new line at the top of `main.py`. The call of `add` stands in line 8 now, and the source had said line 7. All its lines for this file are wrong by one.

The rule for this is short: **what a source has said about a file counts only while the file is as it was when the source started.** Marginalia notes the size and the time of the last change of each file before the start. For a file that is different now, names are searched in the text until the source has read it. The other files keep their exact links. If the change happens while the source is running, the file differs from the note, too. (A change that leaves both size and time as they were would not be noticed. With times in nanoseconds I accept that.)

One inaccuracy is left. A change in one file can give a name in another file a new meaning. Then that link is out of date until the source has finished, for some seconds.

## Checking what a source says

A program written by somebody else makes mistakes. The likeliest one is the column. It can begin at 0 or at 1, and it can count bytes, characters or something in between. For `/* ü */ add(1)`, bytes and characters differ by one behind the `ü`.

So Marginalia looks at each place. A definition or use counts only if exactly this name stands there, as a whole word. If not, it is left out and counted as `wrong`. A use whose definition is not in the list, such as one of a library, is counted as `unknown`. `marginalia names check` shows both, here for Marginalia itself:

```text
| source | files | definitions | uses  | wrong | unknown | seconds | problem |
| go     | 78    | 3571        | 11778 | 0     | 0       | 0.4     |         |
| scip   | 76    | 3819        | 10092 | 0     | 0       | 5.2     |         |
```

So 0 in the column `wrong` means that all places are right. It does not mean that all connections are: if a source connects a use of `add` with another method `add`, the name stands there, and the link leads to the wrong one.

SCIP itself leaves two things open that Marginalia needs, and there it has to guess. It does not say whether a use is a call; Marginalia takes it for one if `(` follows the name, or if `<` stands directly before the name of a function, as in `<Frame title={t}>`. That is how a component of React is used. And `const add = (a, b) => a + b` is a constant for the indexer, although one calls it. It counts as a function, because the indexer gives a range for its whole definition.

## Permission

For whom does all of this run? The repository says in a file, `.marginalia.yaml`, which command is to be started:

```yaml
names:
  - files: "**/*.go"
    use: go
  - files: "**/*.py"
    command: [tools/python-names]
```

If somebody downloads a foreign repository to read it, that command belongs to a stranger.

So Marginalia starts none of these programs until the user types `marginalia names allow` in that repository. The answer is kept in the user's own folder, together with a hash of this part of the settings. `marginalia names allow --remove` takes it back. If the repository later brings another command, the hash is different, and it has to be allowed again.

This holds for clang and Go, too, although they only read. They take options from the repository, and there are options that load further programs. In the state before, Marginalia had a list of dangerous options for clang. A list can be incomplete. A question to the user cannot.

It does not help against everything. If the *content* of a permitted script changes, nobody is asked. Whoever allows a repository trusts it as much as when running its `make`.

## Mistakes on the way

- **A limit that was none.** The output of a command is limited to 256 MB. My buffer for that had Go's `bytes.Buffer` embedded, with a `Write` of its own that counts. But an embedded buffer also brings its method `ReadFrom`, and `io.Copy` prefers that one to `Write`. So nothing would have been counted. No test failed. I saw it when reading the code again, and there is a comment now.
- **Links in comments.** When a file has changed, its names are searched in the text until the source has read it again. I did this for each file, also in languages for which Marginalia has no rules at all. There it does not even know what a comment is, and made links inside of them. A test for something else found this. In such files, only a source makes links now.
- **Half a signature.** The card for a React component showed `export function Frame(;`. The code took the first line that ends with `{` for the end of the signature. The tests did not see it, one look at the page did.

## What is not proven

- Of the indexers for SCIP, only the one for TypeScript was tried. The others are probably similar, but they may differ in what they leave open.
- 5 s are for 76 files. For a large TypeScript project it will be more, and each change starts the indexer for the whole project again.
- A method that is called through an interface shows few callers in Go: the call belongs to the interface. This is right, and still not what a reader expects.
- The code is in a pull request and has not been read by anybody else.

## What is worth keeping

- **Look for the interface in what already works.** The lists existed inside the part for C. The new part was to say what they mean without C.
- **Write down everything that a program knows before you rebuild it,** and compare afterwards. This works where the output is the same in each run.
- **Measure the reason for the work before the work.** Mine was plausible and wrong.
- **For slow helpers: answer from what is known, and note for which state it holds.** A stamp from *before* the start is enough. One from the end would hide changes in between.
- **Check foreign data at the one place where a mistake becomes visible.** Here that is the word in the line.

## Trying it

```bash
git clone -b task/name-plugins https://github.com/go-go-golems/marginalia && cd marginalia
make build     # needs Go, and Docker for the page; with BUILD_WEB_LOCAL=1 Node and pnpm instead
cd /a/repository/in/Go
/path/to/marginalia/dist/marginalia names show SomeMethod
/path/to/marginalia/dist/marginalia names allow
/path/to/marginalia/dist/marginalia names show SomeMethod
```

No server is needed for this. Take a method that is called as `x.SomeMethod()`. The first answer says "found by searching the text", and its list of uses is probably short. The second one should be longer. If both are the same, the method is perhaps called only through an interface, or `marginalia names check` shows a problem.

How to write a source for another language is in `marginalia help name-sources`. Design, diary and the review of the design are in the repository, in `ttmp/2026/12/29/MARG-NAME-PLUGINS…/`.
