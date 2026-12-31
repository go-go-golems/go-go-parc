---
title: "Marginalia - Folders from JavaScript rules, and limits for untrusted scripts"
aliases: ["Settings in JavaScript for Marginalia", "Running a repository's JavaScript inside a Go server", "Time limits for scripts in goja"]
tags: [project, marginalia, go, javascript, goja, api-design, agents]
type: project
status: active
created: 2026-12-31
repo: /home/manuel/code/wesen/go-go-golems/marginalia
written: 2026-12-31T12:30-05:00
commit: 4e1df5d
branch: task/js-api
worktree: /home/manuel/code/wesen/go-go-golems/marginalia
model: claude-opus-5-6
session: 189c8e61-d743-48c1-877b-9b5b971052c9
---

# Folders from JavaScript rules, and limits for untrusted scripts

[Marginalia](https://github.com/go-go-golems/marginalia) is a program that shows a git repository in the browser. People read its texts and source code there and write comments beside them, and coding agents answer. It is a server written in Go, with a page written in TypeScript. What is special about one repository, such as its title and which texts belong together, is stored in a settings file in YAML.

Many of the repositories contain *tickets*. A ticket is a folder with documents about one piece of work: a design, a diary, a list of tasks. A command-line program, `docmgr`, creates these folders. The repository of go-go-goja, a library that will appear again below, has 149 of them. Marginalia showed them as one list with 149 lines.

The owner of the program asked for folders in this list. Some repositories need them by month, others by topic or by the first letters of a ticket's name. A settings file can hold a value, such as a title. How to find the folder of a ticket is a *rule*, and a rule is a function. This report describes how such functions came into Marginalia as JavaScript, which runs inside the Go server. The larger part of the work was to decide what happens when the code is wrong, slow, or written by a stranger.

> [!summary]
> - A script describes, and later decides. It runs once and gives plain data. The functions in it are kept, numbered, and called again after files have changed.
> - The data has the form of the old settings file and goes through the same decoder. So a default or a check cannot exist for only one of the two.
> - A timer cannot stop everything. The interpreter looks for the stop signal between two instructions, and one search with a regular expression is a single instruction.
> - A timer that fires just when a script ends stops the *next* script. In an experiment this happened about 400 times in 200,000 runs, and never with a lock.
> - A result that is kept for everybody must not depend on the request that happened to start it.

## A script and its folders

A repository puts a file `.marginalia.js` at its top, in place of `.marginalia.yaml`:

```js
const { site, by } = require("marginalia");

module.exports = site("go-go-goja").tickets(t => t
  .folders(by.year)
  .folders(by.month, f => f.order("newest"))
  .folders(by.prefix, f => f.order("size")));
```

`site(…)` begins a description. Each word after it, such as `tickets` or `folders`, adds something to the description and gives the same object back, so the calls can be written one after the other.

The first argument of `folders` is a **rule**, a function that gets one ticket. It gives the name of a folder as a text, or a list of such names if the ticket belongs into several folders, or nothing. A ticket without a name for its folder comes into one with the title "Other", which is always the last. `by.year`, `by.month` and `by.prefix` are ready-made rules. The last one takes the letters from A to Z at the beginning of the ticket's identifier: `XGOJA` for `XGOJA-ESSAY-CLEANUP`.

The second argument says more about the folders of this level. `f` is an object with words for it. `f.order("size")` puts the largest folder first, and `f.title(m => MONTHS[m - 1])` would show "June" in place of `06`.

The three calls of `folders` are three levels. The page then looks like this:

![The page Tickets: the year 2026 with 149 tickets is open, in it the months from July to March with their numbers, and in June the folders XGOJA with 33, GOJA with 11, BUMP, xgoja and Other with one each](_assets/marginalia-script-folders.png)

*The tickets of go-go-goja, divided by the script above. The number at the right counts the tickets in a folder. The titles are links: each folder has a page of its own.*

A rule can be written in place, too. `x => x.topics` gives a list, and the ticket is then in the folder of each of its topics. The rest of this report follows the simpler rules and one ticket, `XGOJA-ESSAY-CLEANUP`, from the script to its place on the page.

## Description and rules

The functions in the script do not all run at the same time, and the difference decides most of the design.

- `t => t.folders(…)` and `f => f.order("newest")` **describe**. They run once, when the server starts and loads the script. What they get is an object with the words of the description.
- `by.year`, `by.month` and `by.prefix` **decide**. They run later, once for each ticket, when somebody asks for the list. After a change to a file of the repository they run again at the next request. What they get is a ticket.

When the script has run, its description is data. This is the complete result for the example:

```json
{ "settings": { "title": "go-go-goja" },
  "lists": [
    { "of": "tickets",
      "folders": [
        { "by": "fn 0" },
        { "by": "fn 1", "order": "newest" },
        { "by": "fn 2", "order": "size" } ] } ] }
```

A function cannot be written as JSON. In its place stands a name, `fn 0`, and the function itself stays in the interpreter, in a list, at position 0. Beside the script of the repository, the interpreter has loaded a second one, `run.js`, which belongs to Marginalia. When the server wants to divide the tickets, it calls a function of `run.js`. This function reads the data and finds the rules by their numbers.

The simpler design has no data in the middle: `folders(…)` could call a function in Go directly. Two things speak for the data. The whole description can be printed, compared and tested without running a single rule. Only what is inside of the rules stays hidden. And it allows the next decision, which is about the settings.

### Settings from YAML and from JavaScript

The script can say everything that the YAML file can: titles, collections of texts, the folders of the source code. So there are now two ways to the same settings. Each setting has a default and perhaps a check. For example, a collection may only name a group of readers that is defined.

If the script filled the settings by itself, somebody would sooner or later add a default to one of the two ways and forget the other. Therefore the part `settings` uses the names of the YAML file. In a script one writes `.compileCommands("build/compile_commands.json")`, and this word puts the value under the name `compile_commands`. JSON is also valid YAML, so the server gives this part to the decoder that it already has:

```go
// Read takes settings in YAML, which come from this file. JSON is YAML, too.
func Read(root, from string, b []byte) (*Config, error)
```

The decoder also has the effect that a script cannot use a setting that YAML does not know. The opposite is possible: somebody adds a setting and forgets to give it a word in JavaScript. A test looks for this. It has one YAML file and one script that use every setting, requires that both give equal results, and requires that no setting is empty in them. It has a gap, which I found while writing this report. A setting with a default is never empty, so the test does not notice when it is missing. It has to compare with the defaults as well.

```mermaid
flowchart LR
  JS[".marginalia.js"] -->|runs once| D["data:<br/>settings, lists"]
  JS -->|functions stay| F["fn 0, fn 1, fn 2<br/>in the interpreter"]
  Y[".marginalia.yaml"] --> R["config.Read<br/>defaults and checks"]
  D -->|settings| R
  R --> C["Config"]
  D -->|lists| R2["run.js<br/>divides the tickets"]
  F --> R2
  T["tickets<br/>from the files"] -->|first request after a change| R2
  R2 --> P["folders with addresses"]
```

*A repository has either the script or the YAML file. The settings are made once. The tickets are divided again at the first request after a change.*

## From a ticket's file to its folder

The interpreter is [goja](https://github.com/dop251/goja). It is a library in Go that runs JavaScript inside of the Go program. No other process is started, and nothing has to be installed. go-go-goja, whose tickets serve as the example, adds what a program around goja needs. It makes sure that only one function at a time uses an interpreter, and it has functions with which a script can work with files or databases.

The file `index.md` of the ticket begins with these lines:

```yaml
Title: Remove stale goja-repl essay deployment artifacts
Ticket: XGOJA-ESSAY-CLEANUP
Status: complete
Topics: [goja, deployment, gitops, documentation]   # shortened to one line
```

Go reads them and makes an *entry*, which is what a rule gets to see. The date is not in the file. It comes from the name of the folder, `ttmp/2026/06/16/XGOJA-ESSAY-CLEANUP--…`.

```json
{ "id": "XGOJA-ESSAY-CLEANUP", "status": "complete", "date": "2026-06-16",
  "topics": ["goja", "deployment", "gitops", "documentation"],
  "open": 0, "done": 9, "path": "ttmp/2026/06/16/XGOJA-ESSAY-CLEANUP--…/index.md" }
```

*Shown without its title and its description. `open` and `done` count tasks.*

The path is there because an identifier is not enough. Three tickets of go-go-goja have the identifier `GOJA-053`. The finished folders therefore contain paths.

All 149 entries go to the interpreter as one text in JSON. There, one function of `run.js` divides them level by level:

```text
split(entries, levels, address):
    if no level is left: return the paths of the entries
    for each entry:
        keys = what the rule of the first level gives for it
        put the entry into the group of each key, or into "Other" without one
    sort the groups
    for each group:
        a folder with its title, its number of entries,
        the address  address + "/" + key,
        and in it  split(group, the other levels, that address)
```

For our ticket, the first rule gives `"2026"`, a group that has all 149. The second gives `"06"`, with 47. The third gives `"XGOJA"`, with 33. The address has grown with each step and is now `/tickets/2026/06/XGOJA`. The ticket `20260603-go-codegen-patterns` begins with a digit. Its third rule gives `undefined`, and so it is in the folder "Other" of June.

### Keys, titles and addresses

An address has to stay right for a long time, because people send it to each other. Three details follow from this, and I had each of them wrong at first or found it in the data.

**The address contains the key and not the title.** If the folder `06` is called "June" today and "Jun" tomorrow, the address is still `/tickets/2026/06`.

**Capital letters stay.** My first version turned keys into small letters, because such addresses look tidier. The repository has 33 tickets in June that begin with `XGOJA`, and one that begins with `xgoja`. In my first version, these were two folders with one address.

**A key can be any text.** The function `encodeURIComponent` of JavaScript makes a text safe for an address, but it leaves `.` and `..` unchanged. A browser removes these two from an address before it sends it. A folder with the key `..` would open the page above it. Such keys get a `~` in front, and so does every key that begins with `~`, so that two different keys never have the same address. The folder "Other" has the address `-`, and a key `-` becomes `~-`.

## Mistakes in a rule

Somebody who writes a rule has no ticket in front of them. They have to remember which fields it has. Suppose that they write `x => x.topic`, although the field is called `topics`. In JavaScript, a field that does not exist is not an error. It has the value `undefined`. The rule would give `undefined` for every ticket, and the page would show one folder "Other" with 149 tickets. This looks like a result. Nothing tells the person where to look.

The entries therefore stand behind a *Proxy*. This is an object of JavaScript that calls a function of ours whenever somebody reads or writes one of its fields. The function knows which fields exist:

![The page Tickets with a frame at the top: This list has no folders, because there is a mistake in the script: a ticket has no "topic". Did you mean "topics"? Below it the fields that a ticket has, and the place .marginalia.js:6. The complete list of tickets follows](_assets/marginalia-script-mistake.png)

*What the page shows for `x => x.topic`. The list itself is still there.*

The suggestion comes from counting how many letters have to change to get from one word to the other. The same mechanism watches the words of the description: `t.folder(…)` gives `.tickets() has no "folder". Did you mean "folders"?`

The two kinds of mistakes have different consequences, because of the two times at which code runs. A mistake in the description stops the server at its start. The settings are not known, and everything after them would be built on a guess. A mistake in a rule stays where it is. That one list is shown without folders, with the message above it, and all other lists keep theirs.

The Proxy had a second reason. A rule could also *write* into an entry, and the next rule would see the change. My first protection was `Object.freeze`, which makes an object unchangeable. It has to be called for each object and each list within it, before any rule has run. I measured this with a repository that has 2,086 tickets. Passing the entries to the interpreter took 54 ms, and more than half of that was freezing. With the Proxy it takes 20 ms. It refuses to write as well, and costs something only for the fields that a rule looks at.

Goja can also show Go's own data to a script without a copy: one passes a Go value to `vm.Set`. I tried this and wrote `ticket.title = "changed"` in the script. The title was then changed in the server's memory, for everybody. The copy through JSON is what prevents this.

## Limits for untrusted scripts

Somebody clones a repository from the internet and starts Marginalia in it. If there is a `.marginalia.js`, it runs. There is no question before. This is only acceptable if the script cannot do much. Three things have to be limited: what it can reach, how long it runs, and how much memory it uses. The first two have an answer.

All rules of one repository share an interpreter, and one of them can leave something in a global variable for the others. That is not prevented. They were written by the same people, and a mistake there harms only their own repository.

### Access to files

An interpreter for JavaScript is not a browser and not Node. It has numbers, texts, functions and lists. It cannot read a file unless the Go program gives it a function for that. Marginalia turns off all functions of go-go-goja for files, programs and databases. What remains is `require`. It gives a script our own module `"marginalia"`, or another file of the same repository.

This second use needs care. A repository can contain a symbolic link, a file that only names another file, for example one outside of the repository. Go has a function, `os.OpenInRoot`, that opens a path below a folder and refuses if the path or a link leads out of it. All files of a script are opened with it. One surprise came from the library that provides `require`, `goja_nodejs`. Before it asks for a file, it calls `filepath.EvalSymlinks` with the name of the file. This function follows links on the disk, and it looks for them from the folder in which the server was started. That is not always the repository. Marginalia replaces this step by one that only joins the names of folder and file.

### Time limits and regular expressions

A script that contains `for (;;);` never ends. Goja has a function to stop it from outside, `vm.Interrupt`. A timer calls it when the time is over. The script then ends with an error that it cannot catch. Marginalia uses a limit of 2 seconds. For the experiments I set it to 200 ms, and the endless loop ended after 200.4 ms.

I believed that this was enough. Then I tried a regular expression. Some patterns make the search try a number of ways that doubles with each letter of the text. `^(a+)+$` on a row of the letter `a` with a `b` at its end is the usual example:

| What ran, with `vm.Interrupt` after 200 ms as its only limit | It ended after |
|---|---|
| `for (;;);` | 0.200 s |
| the pattern on 22 letters | 0.630 s |
| the pattern on 24 letters | 2.21 s |
| the pattern on 28 letters | 29 s |

*The first three rows are from a repeated run for this report, the last one from the diary of the project.*

The reason is where the interpreter looks for the signal. Goja translates a script into small instructions, such as "add" or "call this function", and looks between two of them. A search is *one* instruction. As long as it lasts, nobody looks.

Go's own library for regular expressions does not have this problem. It searches in a time that grows with the length of the text and nothing else, and needed 40 microseconds for the pattern on 24 letters. But it does not know everything that JavaScript allows in a pattern, for example a condition on what stands *before* the match. Goja therefore uses another library, `regexp2`, for all patterns.

This library has a limit of its own for one search. Marginalia sets it to 200 ms, in addition to the 2 seconds for the script. The search on 28 letters then ended after 0.3 s, with an error in the script. A script may catch *this* error and go on, but only until the 2 seconds are over: a test starts one slow search after the other and is stopped then.

The general form of this finding is useful elsewhere. A limit that is checked at certain points is only as good as the longest stretch between two of these points. So the question to ask about any such limit is: what is the longest thing that happens between two checks?

### Late timers

The time limit is short to write. This version starts a timer and gives back a function that ends it:

```go
func naive(vm *goja.Runtime, d time.Duration) func() {
    t := time.AfterFunc(d, func() { vm.Interrupt("too long") })
    return func() { t.Stop(); vm.ClearInterrupt() }
}
```

`Stop` prevents a timer from firing. It does not wait for one that has *just* fired. Its function runs at the same time as the rest of the program. So this order is possible:

1. The script ends. At the same moment, the timer fires, but its function has not come to its first line yet.
2. `Stop` finds nothing to stop. `ClearInterrupt` removes a signal that is not there.
3. Now the timer's function calls `Interrupt`.
4. The next script begins, finds the signal, and is stopped. It did nothing wrong.

Is this only possible, or does it happen? For this report I ran 200,000 short scripts, with limits between 0 and 59 microseconds, about as long as the scripts themselves. After each of them, a second script without any limit had to succeed. I repeated the whole experiment four times, and the table shows the lowest and the highest numbers.

| | stopped by its own limit | the script after it stopped wrongly |
|---|---|---|
| the version above | 2,259 to 2,334 | **353 to 436** |
| the version with a lock | 1,695 to 1,958 | 0 |

The first column differs, too. A signal can be so late that it misses the second script as well. It then stops the first script of the next round, which counts in this column. I did not check whether this explains the whole difference.

In real use, a script would have to end at nearly the same moment as its two seconds. That is rare. The error would then appear at a place that has nothing to do with it, with no way to repeat it. The repair is a value that says whether the script is over, and a lock, so that nobody can look at the value while the other one changes it:

```go
func limited(vm *goja.Runtime, d time.Duration) func() {
    var mu sync.Mutex
    over := false
    t := time.AfterFunc(d, func() {
        mu.Lock()
        defer mu.Unlock()
        if !over {
            vm.Interrupt("it took longer than " + d.String())
        }
    })
    return func() {
        t.Stop()
        mu.Lock()
        over = true
        mu.Unlock()
        vm.ClearInterrupt()
    }
}
```

Either the timer's function gets the lock first. Then the signal is there before `ClearInterrupt`, which removes it. Or the end of the script gets it first. Then `over` is true, and no signal is sent.

### Memory

Goja has no limit for memory. A script that joins texts for two seconds can use a large amount of it, perhaps more than the computer has. I know no way to prevent this within one process. The alternatives are a second process, which the operating system can limit, or a question before a script runs. Marginalia does neither today, and its help page says so.

## Shared results and cancelled requests

Dividing the tickets again for each request would be wasteful. In the first experiments it took 3.6 ms for 149 tickets, but more than 250 ms for a repository with 10,132. The result is therefore kept until a file of the repository changes. The next request after a change computes it. Requests that arrive in the meantime wait, and all further ones get what is there.

This brings a question with it that one computation for each request does not have. In Go, each request carries a *context*, a value that says whether the one who asked is still waiting. If somebody closes the page, the context is cancelled, and work for this request can end early. This is good as long as the work is only for them.

Suppose now that the request that begins the computation is cancelled in the middle of it. I removed the protection in a copy of the program and tried it. The first line is the answer for the request that was cancelled, and the second is the one for a later request that nobody cancelled:

```text
who has gone:    Error: runtime call canceled: context canceled
who asks later:  Error: runtime call canceled: context canceled
```

The error was kept in place of the result. Everybody would have seen a list without folders, until somebody changed a file. The protection is one call, `context.WithoutCancel(ctx)`. It gives a context with the same contents that nobody can cancel. The work then finishes even if nobody waits for it. That is right here, because its time is limited and its result is for others, too.

Other errors are kept in the same way. For a mistake in a rule this is correct: it stays until somebody changes the script. For a rule that was too slow only because the computer was busy, it is not, since the folders would be missing until the next change. This is not solved yet.

## Differences between the design and the program

The interface was designed before it was built, in a guide of about 2,100 lines. A small program outside of Marginalia, about 1,000 lines, ran each example of the guide on the real tickets. It found most of what this report describes, before any of it was in Marginalia: the search that cannot be stopped, the two folders with one address, the cost of freezing.

Some things came out differently:

- **The guide passes all entries to the interpreter once after each change,** keeps them there, and lets all later questions use them. The program sends the entries of a list each time that it asks for the folders of this list. That is the only kind of question so far, and its result is kept, so nothing is sent twice. For the parts that come next, which ask more often, the design of the guide will be needed.
- **The guide has a function that completes the settings of a script.** It was not needed. The decoder for YAML could read them.
- **The size of the program was measured wrongly.** I had built a program that imports the libraries, and compared. The library that translates `import` and `export`, which goja does not know, seemed to cost 16 kB. But the program that builds Go leaves out functions that nobody calls, and my program called none. With real calls this library costs 4 MB. The interpreter and everything that it needs come on top. A release of Marginalia has grown from 40.7 to 52.3 MB.

One failure was in my own way of working. All five new tests in the browser failed with "Timeout 8000ms exceeded", as if the page had no folders. It had none, because it was still the page from before my change. The new one had not been built, since TypeScript had found an error. I had sent the output of the build through `| tail`, and in a shell, the success of such a line is the success of its *last* program. `tail` had succeeded. The command `set -o pipefail` changes this rule.

## Open questions

- **Nobody has used it for daily work.** It was tried on a copy of one repository with 149 tickets, on Marginalia's own settings, and on small repositories made for tests. Whether people want to write such rules, and which words they miss, is open.
- **Attacks by a script** were tested only with the attempts that I thought of: files outside, full paths, links, endless loops and calls, slow patterns. Nobody else has looked for others.
- **The rest of the design is not built:** pages made by a script, words that become links, what appears when the pointer rests on a link, and scripts that answer comments. The guide describes them, and its small program has run examples of them. They are the next steps.

## General lessons

- **Let a program that configures give data, and keep its functions beside the data.** One can then look at the configuration, test it, and send it through the checks that exist already. This holds as long as the functions stay in the same process.
- **Ask of each time limit what the longest step between two checks is.** One can test it by looking for one built-in operation whose duration depends on its input.
- **A timer that was stopped may have fired already.** This holds wherever the timer's function can run at the same time as the code that stops it. In a browser, both run one after the other, and the problem does not exist. One can test it with limits that are as long as the work itself.
- **Do not tie shared work to the request that began it.** Otherwise, one person who closes a page can take the result from all others.
- **Reading a field that does not exist should be an error in a script for users.** The value `undefined` moves the mistake to a place where nobody looks for it. The message should name the fields that exist, because its reader has nothing else at hand.

## Exercise

This needs Go 1.26, Node and pnpm 10. The tickets are those of [go-go-goja](https://github.com/go-go-golems/go-go-goja), in the state that this report describes.

```bash
git clone https://github.com/go-go-golems/marginalia
cd marginalia
git checkout 4e1df5d
make build
cd ..
git clone https://github.com/go-go-golems/go-go-goja
cd go-go-goja
git checkout e9bc789
# now write the script from the beginning into .marginalia.js
../marginalia/dist/marginalia config
../marginalia/dist/marginalia serve --port 8770
```

`config` prints what Marginalia understood, and runs the rules once for it. Its line `folders /tickets` should say "27 folders on all levels". The page `http://127.0.0.1:8770/tickets` should look like the first picture.

Then change `by.prefix` to `x => x.topic` and call `config` again. In place of the number of folders, the line should now say that a ticket has no "topic". Change it to `x => x.topics`, and predict before you look: why is the sum of the numbers in the folders of one month now larger than the number of the month?

This check shows that rules run and that a mistake is found. It does not show that the limits hold. For these, there are tests in `pkg/script/limits_test.go` and `pkg/script/script_test.go`.

The guide with the complete design is in the repository, in `ttmp/2026/12/31/MARG-JS--configure-and-run-marginalia-with-javascript/`. The words that exist are explained by `marginalia help javascript`.
