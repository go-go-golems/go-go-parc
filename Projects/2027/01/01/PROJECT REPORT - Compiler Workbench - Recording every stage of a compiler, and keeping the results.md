---
title: "Compiler Workbench - Recording every stage of a compiler, and keeping the results"
aliases: ["Compiler workbench with a live Racket backend", "Which pass broke the program", "Results under a hash of their arguments"]
tags: [project, racket, compilers, debugging, caching, javascript]
type: project
status: active
created: 2027-01-01
repo: /home/manuel/code/wesen/2027-01-01--essentials-of-compilation
written: 2027-01-01T20:00-05:00
commit: d575c61
branch: compiler-workbench
worktree: /home/manuel/code/wesen/2027-01-01--essentials-of-compilation
model: claude-opus-5-6
session: ef430a14-11ba-4052-993e-d17e5bc2b964
---

# Recording every stage of a compiler, and keeping the results

A compiler translates a program in several steps. When the finished program gives a wrong number, one of these steps is to blame, and the number does not say which. The *compiler workbench* is a page in the browser that answers this question. You choose a program and a compiler. The page shows the program after every step, runs each of these versions, and marks the first one that gives a wrong result. Click on an instruction, and it shows which part of the source program it was made from, and which line of the compiler made it.

The workbench is for people who write a small compiler in the language Racket as an exercise. It arrived as a zip file: a page, a correct compiler, a program called the *recorder*, and about 500 recordings. A **recording** is everything that the page shows about one run of a compiler with one program: the program after every step, the result of each version, and where each part came from. Most of the page showed the stored recordings and nothing else. The button "Undo this mistake" did not change a compiler, and "Make it smaller" did not search for a smaller program that fails. Each loaded another stored file. A change to the compiler in the editor of the page was not compiled.

The task was to replace the stored files by a server that computes what the page shows when somebody asks for it. This works now. The compiler can be edited, in the page or elsewhere, and a mistake in it can be searched for, reduced and saved as a test. This report explains how a recording is made, when its result may be kept, how the work is divided among processes, and what I found out to be different from what I had believed.

> [!summary]
> - A recording depends only on the compiler, the program and a few settings. If it is stored under a hash of all of these, nothing has to be deleted when a file changes. The difficult part is to find everything that it depends on. The recorder's own code belongs to it.
> - Loading a compiler takes up to 3.5 seconds, and recording a program takes a tenth of a second. So the processes that have loaded a compiler stay alive.
> - One rule for these processes makes many simultaneous requests three times as fast. I had believed that it also speeds up the table of the page, until I measured that alone.
> - 497 stored recordings were a better test than any that I could have written. All twelve differences had a reason.

## Finding the first wrong stage

In Racket every expression is a list in brackets, and its first word says what happens. `(- 5 x)` subtracts `x` from 5. `let` introduces a variable with a value, `set!` changes it, and `begin` does one thing after another and gives the value of the last. This small program shows one of the mistakes:

```racket
(let ([x 4])
  (begin
    (set! x (- 5 x))
    x))
```

It gives `x` the value 4, then changes it to 5 − 4, and returns it. The result is 1.

The compiler does not go from this text to machine code at once. It is a list of functions, called *passes*. Each takes the whole program as a tree and returns another tree. A node of the tree is, for instance, a subtraction, and below it are its two operands. An early pass gives every variable a name of its own. A later one takes nested expressions apart, so that every step of the computation has a line of its own. Then each variable gets a *register*, one of the few places for a number inside the processor, and at last each line becomes instructions of the processor. There are ten stages: the source program, and the result of each of nine passes.

Here are the last two stages, as a compiler with a mistake makes them. `%rax` is the name of a register. An instruction has its target on the right, so `subq a, b` computes b − a and puts the result into b.

```text
after allocate-registers        after select-instructions

start:                          start:
  %rax = 4;                       movq $4, %rax
  %rax = %rax;
  %rax = (- 5 %rax);              movq $5, %rax
                                  subq %rax, %rax
  return %rax;                    jmp conclusion
```

The left version is right: with 4 in `%rax`, 5 − `%rax` is 1. The right version puts 5 into `%rax` first. This overwrites the 4, and `%rax` − `%rax` is 0. The two lines at the end come from a function that has to subtract `b` from `a` and put the result into `d`:

```racket
(define (select-sub d a b)
  (cond [(equal? a d) (instr 'subq b d)]
        [(equal? b d) (cons (Instr 'negq (list d)) (instr 'addq a d))]
        [else (append (move a d) (instr 'subq b d))]))
```

The mistake is that the middle line is missing. It is for the case that `b` and the target are the same place. Then the value must be negated first, and `a` added to it: `negq %rax`, `addq $5, %rax`.

How does one find this? The result 0 gives no hint. But each of the ten stages is a program, and each can be run. The course for which this compiler was written provides *interpreters* for all ten forms: programs that compute the result of a tree directly, without compiling it. Even the instructions of the last stage have one. After it comes the assembled program itself.

```text
source … lower-calls        1    right
allocate-registers          1    right
select-instructions         0    the first wrong stage
finished program            0
```

`lower-calls` is the seventh pass, and up to there all results are 1. So the search for a mistake in 675 lines becomes a comparison of ten numbers. This works because of a property of this kind of compiler: **every intermediate result has a meaning of its own.** A compiler whose intermediate results can only be understood by its next pass could not be examined like this.

## The origin of an instruction

The first wrong stage is not yet the line with the mistake. The workbench can go further, because it knows for each part of a stage where it comes from.

![The workbench with the small program. At the top the ten stages and the finished program, each with its result: 1 everywhere, and "0, not 1" in red for the last two. Below, three stages side by side. In select-instructions the instruction subq %rax, %rax is marked, and in the source and in allocate-registers the expression (- 5 x) is marked too. The line at the bottom says: Made by select-assign, line 578 and 546.](_assets/compiler-workbench-origin.png)

*The marked instruction was clicked. The other marks follow from it. On the right, each row is a test and each column a compiler.*

The passes know nothing of this. They are ordinary functions, and the tree that they return has no reference to the tree that they were given. The recorder gets the information by changing the compiler while it is loaded. Racket makes this possible: a program can read the text of another one, have Racket translate it into a much smaller language with few kinds of expressions, change the result, and compile that. The files stay as they are.

Two changes are made. Every function body is put into a call of `call-recorded`, and every place that creates a node is put into a call of `made`, together with its line number. This is the essence of both:

```text
call-recorded(arguments, body):
    part = the one node of the input tree among the arguments, if there is one
    remember what was current; if there is a part, current = part
    result = body()
    every node in result that has no origin yet:  origin[node] = current
    current = what it was before
    return result

made(line, node):
    if node has no line yet:  maker[node] = line
    return node
```

`origin` and `maker` are tables of the recorder. Two nodes are the same only if they are the same object in memory, so two subtractions of the same numbers are kept apart. `current` changes when a function begins to work on a part, and goes back when it returns.

The assumption behind it is that a pass is written as a recursive function over the tree. While `select-assign` works on the line `%rax = (- 5 %rax)`, everything that it creates is there because of this line. For the small program, the recording has these entries:

| Number in select-instructions | Node | Comes from, in allocate-registers | Made in lines |
|---|---|---|---|
| 9 | `movq $4, %rax` | number 4, the `4` | 546 and 601 |
| 12 | `movq $5, %rax` | number 10, `(- 5 %rax)` | 546 and 578 |
| 14 | `subq %rax, %rax` | number 10, `(- 5 %rax)` | 546 and 578 |

Two lines are kept for each node. Line 546 is where the node is built, in a helper that builds nearly every instruction. This line alone would be useless. Line 578 is the case of the pass that was being worked on, `[(Prim '- (list a b)) (select-sub …)]`, and this is the line that one wants to read. The recorder finds it because calls return from the inside to the outside: the last return that still belongs to the same part of the input is the case that handled it.

The table also shows what the method cannot do. It leads to the function call with the mistake, and not to the missing line. A line that is not there creates no node.

## When a result may be kept

In the version from the zip file, one run of a program took 3.7 seconds. I measured the parts:

| Step | Time |
|---|---|
| load the compiler: read, expand, change, compile | 3.5 s |
| record one of three test programs, with all stages and the finished program | 0.05 to 0.11 s |

The server did the first step again for each request, also when the compiler was the same. The page has a table of 34 tests and 14 compilers, the correct one and 13 with a mistake each. Without any improvement, its 476 cells would take half an hour.

The design rests on one observation: a recording depends on nothing but the text of the compiler, the program, its input, and a few settings. It is a *function* of these *arguments*. So the result can be stored under its arguments and does not need to be computed again. To keep the names short, the key is a *hash*: a number of fixed length that is computed from all arguments and that differs, for all practical purposes, when any of them differs. SHA-1 in the diagram is a usual way to compute one.

```mermaid
flowchart LR
  A["texts of the compiler"] -->|SHA-1| V[version]
  V --> K[key]
  P["program and input"] --> K
  E["settings: processor,<br/>registers, heap"] --> K
  R["the recorder's own code<br/>and the version of Racket"] --> K
  T["which assemblers and<br/>emulators are there"] --> K
  K --> F[("one file<br/>for each result")]
  style K fill:#f6d5d5,stroke:#900
  style F fill:#e8e8e8,stroke:#333
```

The usual alternative is to store a result under a name, such as "loop_spill with work-1", and to delete it when `work-1` changes. Then somebody has to notice every change, also one that was made with another editor while the server was not running. With the hash there is nothing to notice. A changed text has another version, this leads to another key, and under this key there is nothing yet. If the change is undone, the old version is back, and with it the old results.

The work is in the list of the arguments, because **a forgotten argument is a wrong result that looks right.** Two boxes of the diagram are easy to forget:

- **The recorder's own code.** The compiled form of each compiler is kept too, and it contains the calls of `call-recorded`. If the recorder is changed and the key has only the version of the compiler, the old code goes on running. My design said this in the text, and its pseudocode left it out. A reviewer, the language model DeepSeek, noticed the contradiction. Somebody who had built it from the pseudocode would have got old recordings after each change to the recorder. So both keys contain a hash of the workbench's own files.
- **The tools that are installed.** An *assembler* turns the instructions into a file that the processor can run. The compiler also makes programs for two other kinds of processor, RISC-V and ARM, and to run these one needs an *emulator*, a program that carries out the instructions of another processor. Without one, the result is "not run here". After the emulator has been installed, the same program gives a result. So the presence of the tools is an argument as well. Their version is not in the key, and by the rule above it should be. I left this open.

Time is an argument that cannot be put into a key. A pass that runs into its limit of a few seconds on a busy computer might finish on an idle one. Such a result is shown and not stored.

There is also a kind of program for which the observation is not true. One of the 13 mistakes makes programs that return what happens to be in a register, and this can be an address in memory, another number in each run. Such a program has no fixed result, and the store keeps the one that it gave first. For the page this is good enough, because every one of these numbers is wrong, and a wrong result that stays the same is easier to examine. But it means: a kept result is *a* result of these arguments, and the only one if the finished program behaves the same in each run.

The 13 compilers with mistakes are made with the same idea. In the zip file, a script wrote them as 13 folders, which had to be made again after each change to the correct compiler. But a compiler is only a table from file name to text, and so a mistake is a pair of texts, the right piece and the wrong one. The table with the wrong piece exists in memory only. Racket's loader can be told to take the text of a module from such a table and not from a file. The loader must still be given the name of a folder, one that does not exist. The choice matters, because the compiler refers to the course's own files by relative paths. If these paths lead to the same files by another name, Racket loads them a second time, and a node that was made with the first copy is unknown to the second.

## Worker processes

A result that has never been computed still needs a loaded compiler. So the server starts other processes, the *workers*, and keeps them. Each has loaded Racket's libraries and some compilers, and waits for work on its standard input. There are four reasons for processes, and not threads in the server. The tables `origin` and `maker` exist once in a process, so it can make only one recording at a time. A compiler with a mistake can use up all memory. An old version of a module stays in memory for as long as the process lives. And several processes use several cores.

In the diagram, `good` is the correct compiler, `one-round` is one of those with a mistake, and `work-1` is a copy that somebody is editing. Version 3 is its text after the second change.

```mermaid
flowchart LR
  B[page] -->|a program, a compiler| S[server]
  S -->|key| C[(kept results)]
  S -->|not kept| P["pool: one thread<br/>that assigns the work"]
  P --> W1["worker 1<br/>good, one-round"]
  P --> W2["worker 2<br/>good, work-1 version 3"]
  P --> W3["worker 3<br/>empty"]
  W1 -.->|compiled code| D[(kept code)]
  W2 -.-> D
  style P fill:#dde8f6,stroke:#225
```

Racket calls each file of a program a *module*, and identifies a loaded module by its path. Therefore a worker can hold `good` and `one-round` at the same time, but not two versions of `work-1`. This one fact decides the rules by which the pool assigns work:

1. A free worker that holds this version gets the work.
2. Otherwise a free worker that holds no other version of this compiler gets it, and loads it. But if another worker is compiling the same version at this moment, the work waits until the compiled code is stored, and then it is only read.
3. Otherwise a new worker is started, up to six. If there are six, the one that has been idle longest is ended and replaced.
4. When nothing waits, the pool makes sure that one worker holds no copy such as `work-1`, in any version, and starts one if necessary. If somebody then saves a change to any copy, this worker can load it at once.

Work in the background, such as the cells of the table, gets at most five of the six workers at the same time. A person who presses Run is served while the table is being filled.

With these rules, a check of the program `(+ 40 2)` takes the following times. The test starts with an empty store.

| Situation | Time |
|---|---|
| the first request of all; it includes the start of a worker | 3.5 s |
| the same compiler again; the result was not kept in this test | 0.09 s |
| an edited compiler, first version, in a worker that has been started before | 2.5 s |
| its next version, after saving again | 2.0 s |
| back to the version before | 0.05 s |
| for comparison: every request to the server from the zip file | 3.7 s |

So a person who changes their compiler waits two seconds after each save, and a person who only changes the program waits a tenth of a second.

### The effect of waiting for compiled code

The second half of rule 2, to wait for the code that another worker is compiling, was not in the design. When I recomputed all stored recordings for the first time, it took 99 seconds, and all six workers were compiling the same compilers at the same time. I added the rule, made a job begin with one piece of work for each compiler, changed a few other things, and it took 57 seconds. In my diary and in the guide for new developers I wrote that the rule had made "large jobs" so much faster.

When I wanted to quote this here, I looked at the record of that day and saw that the two runs differed in several changes. So I made copies of the workbench in which only one rule was switched off, and ran each twice, in the order A B B A, each time with an empty store:

| Load | Waits for the code | Does not wait |
|---|---|---|
| the table of the page, 476 cells | 17.7 and 18.7 s | 15.6 and 19.8 s |
| 112 recordings requested at the same moment, 8 for each of 14 compilers | 19.0 and 19.2 s | 54.5 and 58.2 s |

Read the second row first. Without the rule the requests take three times as long, and the processors work four times as much. The system counted about 300 seconds of processor time for all processes together, against 73. This fits six workers that each compile nearly every compiler. The rule does what it was made for.

In the first row there is no difference that one could tell from the difference between two equal runs, which is up to 4 seconds. A smaller effect could be hidden in it. An effect as in the second row could not. The table does not ask for everything at the same moment. It asks in pieces of up to twelve programs, three pieces for each compiler, and so a compiler can be compiled three times at most and not by all six workers. The rule is right, and my explanation for the speed of the table was wrong. What remains is that a rule should be measured with the load that it was made for, and alone. Two runs before and after an afternoon of work cannot show which change helped.

## Limits for time and memory

The workbench runs compilers that are being written. Their mistakes include endless loops. The design had a limit for the time of each pass, and a limit for the memory of the whole process. I had expected to need the second one rarely.

The first test with an endless recursion ended the whole worker, with everything that it had loaded. The limit for time had not been reached. A loop that never ends usually builds something on its way, a list or a stack of calls, and it fills the memory before its time is over. So each pass needs both limits, and the pass has to be stopped without ending the process. Racket has an object for this, the *custodian*. It owns threads and open files, and can have a limit for memory. When it is shut down, the threads that it owns are ended:

```racket
(define (limited seconds bytes f)
  (define answer #f)
  (define own (make-custodian))
  (custodian-limit-memory own bytes)
  (define t (parameterize ([current-custodian own])
              (thread (lambda () (set! answer (f))))))
  (define ended? (sync/timeout seconds t))
  (custodian-shutdown-all own)
  (cond [answer answer]
        [ended? "used too much memory"]
        [else "did not finish"]))
```

`sync/timeout` waits until the thread has ended, or until the time is over. If the memory goes over the limit, Racket shuts the custodian down, which ends the thread. Then `ended?` is true although there is no answer, and this is how the two cases are told apart.

The same problem came back in another place. "Make it smaller" takes a program that fails and removes one piece after another, as long as the rest still fails *in the same way*: the same stage is the first wrong one, and the kind of failure is the same. Without this condition the search could leave the mistake that one is looking for and end at another. The small program at the top of this report comes from a random program with 100 expressions. The search went from 100 to 27, 15 and 9 expressions in 18 attempts, in about a second. But if one removes the line that counts down from a loop, the loop never ends, and then each attempt costs the full limit. One search took more than a minute. Now each candidate is first run by the interpreter of the source language, with a limit of a fraction of a second. A program that does not finish there has no correct result to compare with, and is useless anyway. For a mistake that itself consists in not finishing, the limits are longer.

## Mistakes found by tests, rules and random programs

With results that are kept, a larger question can be asked: would the tests notice each of the 13 mistakes? Each of the 13 is run with 34 tests, with the same tests and few registers, and with 200 random programs. These are 13 × 268 = 3484 runs. They take two to three minutes the first time. The second time, all answers come from the store within 0.2 seconds.

Four kinds of check are compared. The first is the usual one, 34 test programs and their results. The second adds seven rules that the recorder checks in the stages themselves, for instance: two variables whose values are needed at the same time must not be in the same register. The correct compiler breaks none of them in the 34 tests. The third runs the tests again with only three registers, so that many variables have to move to memory. The fourth takes 200 random programs.

| Checks | Mistakes found, of 13 |
|---|---|
| results of 34 tests | 7 |
| and the seven rules | 10 |
| and the tests with three registers | 11 |
| and 200 random programs | 11 |
| only the 200 random programs, with the rules | 10 |

The step from 7 to 10 is the instructive one. Take the mistake that a function does not save the registers that belong to its caller. The damage shows only if the caller still needs what was in them. In the 34 tests, no result is wrong. But the rule is broken in 11 of them. **A rule reports that the program is wrong. A result reports only that it was wrong this time.**

The last two lines show that the two sets of programs do not contain each other. The random programs miss the mistake in `or`, which one of the tests finds. And two mistakes get past everything. One of them compiles `>=` as `>` when the result of the comparison is stored in a variable. To notice it, a program has to compare two *equal* numbers in this way, and the result has to depend on it. None of the 234 programs does this. A test of three lines finds it. The numbers hold for these 13 mistakes, which somebody thought up, and say nothing about how often real mistakes are found.

## 497 recordings as a test

The page no longer needed the stored recordings from the zip file, but they could serve as a test. They had been made before any of my changes, and the explanations on the page, with their numbers, had been written for them. A script computed each of them again and compared it part by part. One comparison is, for instance, the texts of all stages of one recording, or all its origins, or its broken rules.

Of 4527 comparisons, 4515 were equal. I looked at each of the other twelve. In six, a compiler with a mistake had made a program that returns an address in memory, and this is another number in each run. In four, a change to the compiler was shown with one line more or less around it. In two, a command on the page named the compiler by another name.

A test like this covers what nobody would have written an assertion for. I had rewritten how compilers are loaded, how their code is kept, and how the finished program is built, and each of these could have shifted a line number or lost an origin. What the test does not show is that the old recordings were right. It shows that nothing has changed.

One detail of the recorder turned out to be necessary for it. The compiler numbers its variables, `tmp.14`, and would go on counting from one program to the next. So the recorder sets the count back before each recording. Without this, the names would depend on what the process had done before, and a recording would have one more argument, which no key contains. With processes that live long, this line is more important than it was when it was written.

## The page

The page kept its look. Where it used to load a file, it now sends a request. Where something takes long, such as the table, the server starts a *job*, and the page asks every 400 milliseconds what is new. It changes single cells and does not draw the table again, because that would lose the place to which the reader has scrolled.

A copy of a compiler is a folder with ordinary files. So two programs can write to it, the page and the reader's own editor. When the page saves, it sends the version of the text with which it began. If the file has another version by now, the server writes nothing and says so, and the reader chooses between the two texts.

After saving, the page asks for a new recording. If the compiler does not load, the answer is an error with the file and the line. The editor marks this line, and the last recording stays on the page, so that one can go on looking at it. In the table, the compiler then fails every test.

![A copy of a compiler in the editor of the page. Line 24, (shrimp p), is marked in red, and the line at the bottom says: work-1 does not load. compiler.rkt, line 24: shrimp: unbound identifier. The stages above still show the last run. In the table on the right, the column work-1 has a cross in each row.](_assets/compiler-workbench-error.png)

*After saving a line with a name that does not exist, `shrimp`.*

A test drives a real browser through all 38 steps of the nine guided stories on the page, and then through a session of work: write a program, save it as a test, copy a compiler, break it, get a conflict with another editor, undo the mistake, search with random programs, reduce what was found. In its first run one check failed, and the check itself was wrong: it expected a short test to have two lines.

Then I looked at the pictures that the test had taken. The column for one's own compiler was the last of fifteen, outside the window. Below the editor, an error message began with the full path of a folder and was cut off before the error. On the guided days, a new button had pushed the button of the story out of sight. No check had noticed any of this, because each element was there, with the right text. Whether a person can see it was not in any check.

There is one more thing to say about the server: it runs the code that it is given. That is its purpose, but only the person at the computer may ask for it. Any page on the internet can send a request to `localhost` while the browser is open. So the server listens only on this computer, and refuses requests that come from another page. The browser writes the address of the page into the header `Origin` of such a request, and a page cannot change it. This does not protect from the compiler itself: if it contains code that deletes files, this code is run.

## Where the result differs from the design

I had written a design with about 10,000 words before the code. These are the places where the code became different:

| The design said | Now | Reason |
|---|---|---|
| a worker holds one compiler | many, but one version of each | a table needs 14 compilers, and six workers would be replaced all the time |
| nothing about code that is being compiled | other workers wait for it | six processes did the same work |
| a limit for the time of a pass, and for the memory of a process | both for each pass | an endless recursion fills the memory first, and ended the worker |
| a search stops at the first failing program | it shows all | the shortest one is the easiest to understand, and it is rarely the first |
| the person gives the expected result of a saved test | the server computes it with the interpreter | an expectation with a typing mistake cannot be saved |
| a job ends when it is done or stopped | also when nobody has asked for 30 seconds | pages are closed without saying so |

What did not change is the central idea, results under a hash of their arguments, and the form of the recordings, which the page depends on.

## If I began again

**I would compare with the stored recordings from the first day.** I built loading, workers and jobs first, and compared then. All differences were harmless, but if one had not been, I would have had to search for it in all of these parts at once. The script for the comparison does not need a server.

**I would take pictures from the beginning and look at them.** The three problems above were each a matter of minutes. They would have been just as visible in the first picture.

**I would write down a measurement together with what it was made with.** "99 seconds" without the load and without the list of changes became a wrong explanation within hours, and I was the only one who wrote and read it.

**I would keep the processes and the hash.** They are about 250 lines. Because of them the table, the search and the checks need no code of their own for speed.

## What may hold elsewhere

**If every intermediate result can be run, the search for a mistake is a comparison.** This holds for compilers, and for every other chain of transformations whose intermediate results have a meaning: conversions of documents, pipelines for data, optimisers for queries. The condition is that somebody writes an interpreter for the form in the middle. To test whether it is worth it, take a past mistake in such a chain and ask at which stage one could have seen it.

**Results under a hash need no rule for deleting, but the list of arguments must be complete.** To check the list, change each thing that could matter, one at a time, and look whether the key changes: the input, a setting, the tool itself, the version of an installed program. Two things are easy to forget, because they are in no file: the work that the process did before, and whether the result is the same at all when nothing is changed.

**A rule about the inside of a result finds more than the result.** Three of 13 mistakes broke a rule in programs whose results were all right. This needs a rule that can be stated and checked, and it costs the work of writing it down.

## Try it

The repository is private, because it also contains a book whose licence does not allow passing on a changed version. But the limits can be tried alone. Put the function `limited` from above into a file `limit.rkt`, with the line `#lang racket/base` before it and this after it:

```racket
(define (count n) (if (= n 0) "done" (count (- n 1))))
(define (spin) (spin))
(define (grow l) (grow (cons (make-bytes 1000) l)))

(for ([name '("count" "spin" "grow")]
      [f (list (lambda () (count 1000000)) spin (lambda () (grow '())))])
  (define start (current-inexact-milliseconds))
  (define answer (limited 3 (* 200 1024 1024) f))
  (printf "~a: ~a, ~a ms\n" name answer
          (round (- (current-inexact-milliseconds) start))))
```

`racket limit.rkt` should print something like this:

```text
count: done, 2.0 ms
spin: did not finish, 3000.0 ms
grow: used too much memory, 314.0 ms
```

`spin` and `grow` are both endless. Only `grow` builds a list, and it is stopped long before its three seconds are over. Now remove the line with `custodian-limit-memory` and watch the memory of the process while it runs, with a smaller limit for the time if your computer has little memory. The experiment shows that the two limits catch different loops. It does not show how exact the limit for memory is: Racket checks it when it cleans up its memory, so a process can go over it for a short time.

With the repository, `make run` in the folder `workbench/` starts the server, and `make test` runs all tests in about a minute and a half.

## What is open

- The limits for time were chosen on one computer with 8 cores. On a much slower one, a correct pass could be reported as "did not finish".
- The key contains whether an assembler or emulator is there, and not its version.
- The store only grows. `make clean` empties it, and then everything is computed again.
- The workbench knows programs that consist of one expression. Later chapters of such a course add functions, and then a program is a list of definitions. The recorder, the rules and the page would all have to change.
- In a narrow window the page works, but the editor shows only two lines.

## Where things are

| What | Where in the repository |
|---|---|
| Design, diary, measurements | `ttmp/2027/01/01/EOC-WORKBENCH-001--…` |
| Where each part comes from | `workbench/bench/annotate.rkt`, `hooks.rkt` |
| All stages, limits, the finished program | `workbench/bench/recorder.rkt` |
| Keys and kept results | `workbench/bench/cache.rkt` |
| The processes | `workbench/bench/pool.rkt`, `worker.rkt` |
| The 13 mistakes | `workbench/bench/mistakes.rkt` |
| The table, the search, the checks | `workbench/bench/jobs.rkt` |
| What the page sends and changes | `workbench/bench/page/js/server.js`, `live.js` |

Related: [[PROJECT REPORT - Marginalia - A technical book in HTML, and what a name means in Racket]], about the program in which the same book is read.
