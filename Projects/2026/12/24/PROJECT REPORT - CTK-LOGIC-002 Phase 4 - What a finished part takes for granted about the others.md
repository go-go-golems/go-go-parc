---
title: "What a finished part takes for granted about the others"
aliases:
  - CTK-LOGIC-002 phase 4 report
  - Unwritten assumptions between the parts of a Datalog and a Prolog engine
tags: [project, project-report, compiler-toolkit, compilers, datalog, prolog, tabling, coroutining, incremental-computation, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/logic-phase-4
tickets: [CTK-LOGIC-002, CTK-DATALOG-005, CTK-PROLOG-004, CTK-PROLOG-005, CTK-PROLOG-006]
revision: "7784ac9f57fdb93a6e39895abeda3cc39c7e628f"
---

# What a finished part takes for granted about the others

Four services call each other. This Prolog program asks which of them `app` reaches, directly or through others, if `db` must not be used:

```prolog
:- table reach/1.
calls(app, log).  calls(app, web).  calls(log, db).  calls(web, db).  calls(db, web).

reach(app).
reach(Y) :- dif(Y, db), reach(X), calls(X, Y).

?- reach(S).
```

The program needs two features. Its second rule begins with the question that it is supposed to answer. An ordinary Prolog system would ask `reach` for ever. `:- table` makes the system remember which questions are being answered, so the run ends. And `dif(Y, db)` stands in front of everything else, at a moment when Y has no value yet. It says that Y must never become `db`, and it has to wait until Y gets a value.

Both features were built for the same compiler at the same time, on two branches. Each one was tested with random programs against a second implementation, and nobody knew of a difference. Then the branches were merged. The merged compiler passed its type check, and gave this answer:

```text
S = app ; S = log ; S = web ; S = db
```

`db` is there, although the program excludes it. I also asked a similar table with the condition in the question, `?- dif(S, db), uses(app, S)`. The first answer was `S = '$cut'`. That is the printed form of a word which only the compiler should ever see.

Neither half alone makes this mistake. The code for tables stored what is left to do of a goal, and with it the goal's variables. It took for granted that a variable without a value has nothing else about it that could get lost. That was true in every program that it had been written and tested for. This report is about such sentences: **what does a finished part take for granted about the others, and how does one find the places where that has become false?**

> [!summary] The argument in five steps
> - A part relies on sentences about the rest of the system that nobody has written down, because they are true and look like nothing special. A new feature makes some of them false, and no line of the old code changes.
> - There are three sound answers. Keep the sentence true and pay for it, change all code that relied on it, or refuse the programs in which it would be false. Phase 4 has examples of each. The fourth possibility is that nobody notices.
> - The search should begin with the new feature and not with the old code. For each of two features, list what can now happen that could not happen before, and cross the two lists. Eight places had to change in this merge. Seven of them were found by reading, and all eight lie in five cells of one small table.
> - Reading did not find everything. One place was found by random programs that use both features, one by the check of the generated code, one by a type check, and two by long random runs when everything else had passed. Each of these can see only one kind of false sentence.
> - Knowing a sentence does not protect against it. One of the mistakes had been found and written down in the previous phase, and was made again an hour later. A sentence that has been found belongs into the code as a check.

**Status.** Phase 4 is in `main`. This report describes [7784ac9](https://github.com/go-go-golems/compiler-toolkit/commit/7784ac9f57fdb93a6e39895abeda3cc39c7e628f), and Section 6.4 the corrections after it. Phases 2 and 3 were merged in the evening of 2026-12-24 as [#144](https://github.com/go-go-golems/compiler-toolkit/pull/144), and phase 4 one and a half hours later as [#146](https://github.com/go-go-golems/compiler-toolkit/pull/146) (merge [8641b84](https://github.com/go-go-golems/compiler-toolkit/commit/8641b8417a3addc8c3d086a08bd498f0c936005f)).

With the corrections, all tests of the affected apps pass on x86-64 and AArch64 (177 items). In the long random runs before them, 197 of 208 passed. The eleven others pass now, with the same seeds. The 197 were not repeated on the corrected code. After these runs came a correction of `bagof/3`, and the Prolog tests passed on both machines once more.

**One check is open.** Phase 4 was merged before GitHub's test job on it had finished. [#143](https://github.com/go-go-golems/compiler-toolkit/pull/143), a change of the shared toolkit, was merged two minutes before it. So `main` is the first code that has both. The type checks of the toolkit, of both engines and of two apps that use them pass there, and so do three tests of the engines. GitHub's job for `main` was running when this paragraph was written.

This report continues the ones on [[PROJECT REPORT - CTK-LOGIC-002 Phase 1 - What two opposite languages share in one compiler and what its checks could see|phase 1]], [[PROJECT REPORT - CTK-LOGIC-002 Phase 2 - How long a note about memory stays true|phase 2]] and [[PROJECT REPORT - CTK-LOGIC-002 Phase 3 - What must be certain before something is taken away|phase 3]]. It can be read first. The algorithms of phase 4 have reports of their own, which are linked where they are needed. All output that is not marked otherwise was printed by [one script](_assets/ctk-logic-002-phase-4-example.mjs), and [its output](_assets/ctk-logic-002-phase-4-example.txt) is stored beside it.

## 1. Two engines and four features

An **engine** here is a compiler for a language together with everything that runs its programs. The project has two of them, and they share their lower layers.

**Datalog** computes everything first. A program consists of **facts** such as `calls(app, log)` and **rules** such as `uses(X, Z) :- uses(X, Y), calls(Y, Z)`, where `:-` means "if". A **match** of a rule is a choice of rows that fits all its conditions, and each match gives a row of the result. The engine looks for matches until no new row appears. The result stays in memory, and when facts are added or removed later, the engine corrects it. One version of this engine keeps its tables in JavaScript. The other keeps them in **linear memory**, one array of bytes, and works on them with generated WebAssembly code.

**Prolog** searches for one answer at a time. Facts and rules are both called **clauses**, and all clauses with the same name and number of arguments form a **predicate**. `calls/2` means `calls` with two arguments. A **goal** is a call of a predicate, or a comparison. If a goal has several answers, the engine takes the first, and leaves a **choice point**, a record of where to go on. When a later goal fails, the search goes back to the newest choice point, and everything since then is undone. A **cut**, written `!`, removes choice points.

Phase 4 added two features to each engine:

| Feature | What a program can do now | Report |
|---|---|---|
| Removals in linear memory | A fact can be taken away from the compiled database, and what followed from it goes, too | [[PROJECT REPORT - CTK-DATALOG-005 Part A - Taking a row out of a table that nobody may change\|D6]] |
| `count` and `sum` | A row can contain a number or a sum of matches, which stays correct when facts change | [[PROJECT REPORT - CTK-DATALOG-005 Part B - Counting every match exactly once\|D7]] |
| Tables | A predicate can ask itself the same question again, and the search still ends | [[PROJECT REPORT - CTK-PROLOG-004 - When a question that asks itself has all its answers\|P9]] |
| Goals that wait | A goal can stand in front of the search and run as soon as a variable gets a value | [[PROJECT REPORT - CTK-PROLOG-005 - How a compiled clause stops for a goal that it does not contain\|P8]] |

In the following, an **assumption** is a sentence about the rest of the system that a piece of code needs to be correct. Most assumptions of a program are never written down. That is not carelessness. While the sentence is true, it does not look like a decision.

## 2. Two assumptions in Datalog

In Datalog, both threatened assumptions were known before the code was written. They were handled in two different ways.

### 2.1 Keep it true, and pay

The database in linear memory never changes a row that belongs to a finished version. Two things rely on this. A snapshot of an old version consists of two numbers only, the first and the last row that it contains. And if a batch of changes fails in the middle, the database goes back by forgetting the new rows. It has nothing to repair.

Removing a fact seems to make the sentence false. A row has to go, and it stands among others that stay.

The design kept the sentence. A row gets one additional word, its **fate**. It is 0 as long as the row is alive. Otherwise the row is dead for every version that ends at this number or behind it. Old and new versions read the same word and come to different results, and nothing else in the row changes.

One case is left. A version is identified by its end. The repair has to stop seeing a row at the moment when it takes the row out, but the version from before the batch must still see it. Both end at the same row number, so no fate can separate them. The solution is to make the ends different: the first row that goes out in a batch **uses up one row number**, which no row gets. The rows 0 to 5 are the version before the batch:

```text
row number    0        1  2  3  4  5  |  6            7
              a path   other paths    |  nobody       the same path, found again
fate          7        alive          |  7            0

the version before the batch ends at 6, and 7 <= 6 is false:  row 0 is alive
the repair and all later versions end at 7 or behind it:      row 0 is dead
```

So an old version stays readable, and giving up in the middle needs no steps to undo anything. The price is one word for each row, one number for each relation that loses rows in a batch, and a second, larger version of the generated code, which reads the fates. In the example of the report on D6, this version has 8,369 bytes instead of 2,742. It is made at the first removal, so a program that never removes a fact does not pay.

### 2.2 Have a stronger sentence ready

The second assumption concerns matches. For a relation, which is a set of rows, it does no harm to find the same match twice. The row is simply there already. For a sum it is a mistake, because the value is added twice.

This could have meant changing every place that searches for matches. It did not, because these places already did more than was needed. They found each match exactly once. An earlier package counted matches to estimate whether a repair is worth its cost, and it counted each of them once. For an estimate this would not have been necessary. But the tests had compared these counts with an independent search all the time. So the stronger sentence, "each match is found exactly once", was not only believed. It had been checked, and sums could rely on it without a change. (In the new code for removals the sentence was false in a rare case, for relations that are defined through each other. A sum is never one of these. Section 6.4 has the case.)

There was one exception. The smaller version of the generated code, the one without fates, sometimes computes a relation again from the start, and then hands all its rows on as if they were new. For sets this had been noticed and accepted, since it costs only time. For a sum, every row would be added once more. So behind such a relation, a sum now starts from zero as well.

It was the only place where the weaker sentence had been used on purpose, and it was the place that broke. Nearly the same thing happened to its test. There was one for exactly this case, but its batch also removed a fact. So the database had already changed to the larger version of the code, and the smaller one was never asked. The test now asks the database which version it uses.

Two rules follow. If the code guarantees more than its users need, test the stronger sentence, since the next feature may need it. And where a weaker one has been accepted, write down for whom it is good enough.

## 3. Two ways of waiting in Prolog

The two Prolog features have something in common. Both let a goal stop and go on later. To see what happens when they meet, one needs to know what each of them stores.

### 3.1 A goal waits for a row

`reach(S)` asks a question. The engine makes a **table** for it, runs the clauses, and stores each answer as a **row**. When the second clause asks `reach(X)`, the engine finds that this question has a table which is still **open**: its rows are not all known. So the goal cannot be answered now, and it must not start the same work again. It waits, and what is left to do behind it is stored. For each row that the table gets, the rest runs once. When no goal has rows left that it has not seen, the table is complete.

What is left to do is a chain of memory blocks. When a clause calls a predicate, it writes the variables that it still needs into an **environment** on a stack. Each environment leads to the one of its caller. The engine walks along this chain, from the goal that has to wait to the environment of the question that it works for, and makes a term from each block. Such a term is a **frame**: the number of the function that goes on, and the variables that it needs. A frame lies in the **store**, an area of memory that survives when the search fails and goes back.

For the program at the beginning, three terms are stored:

| | Contents | Meaning |
|---|---|---|
| A | `[X]` | the variables that a row gives values to |
| F | `['$frame'(3, Y, X)]` | go on with function 3, which needs Y and X |
| R | `[Y]` | the variables whose values make a new row |

### 3.2 A goal waits for a value

`dif(Y, db)` runs before Y has a value. It leaves a **record** in memory. The variable Y is the second of its four words, and the goal is the third. When Y gets a value, the engine writes a note, and sets a register that says "goals are due". The clause tests this register behind its head, and behind each goal of its own that can give a value to a variable. If goals are due, it stops there. It writes an environment, as if a call stood in this place, runs the goals, and a second function goes on with the rest of the clause.

So clauses can now stop at places where their text has no call.

### 3.3 Two assumptions that were found in the designs

The two features were designed at the same time. Both designs had the same **reviewer**, who plans the packages of the roadmap and reads each design and all of its code. That brought two assumptions to light before the new code was finished.

**The caller's goal is as good as the question.** In the first design for tables, the clauses ran with the goal of the caller. Take the two rules for `uses/2` from Section 1 as a Prolog predicate with a table, and a caller who asks `?- dif(S, db), uses(app, S)`. Then S brings a condition along. If the clauses run with this S, the condition rejects the row `db`, and the table is marked as complete without it. Every later caller who asks the same question without the condition misses a row. So the design was changed, and the clauses run with a copy of the question, which has fresh variables. This was done before anything in the compiler could wait for a value. The finished engine gives

```text
?- findall(S, ( dif(S, db), uses(app, S) ), L), findall(S, uses(app, S), M).
L = [log,web], M = [log,web,db]
```

`findall/3` collects all answers in a list. The first caller gets two rows, the second one all three.

**Nothing runs while `retract/1` removes a clause.** `retract/1` finds a clause that fits, gives values to the variables, and removes the clause by its address. If giving a value can wake a goal, this goal can remove the same clause first. Its memory can then be used for another clause, and `retract/1` removes that one. Now `retract/1` compares a number that says when the clause was added.

The reviewer then wrote into the diary of the roadmap: "Whoever adds a place where goals can run has to look for all code that relies on this." That is the right rule. When it was written, neither half was finished, and each author saw only one of them. After the merge the rule applied to seven more places.

## 4. How to look for them

Small programs with both features, and the answers that they must have, were written before anything was corrected. On the merge, 12 of 15 questions give wrong answers or crash.

A failing program shows that something is wrong, and not how many things are. To find the places, both halves were read with one question: what does this piece of code believe that the other half makes false? The question "what does this code assume?" has no end. It gets one if the new features come first: what can happen now that could not happen before? This list is short for each of the two:

- **Goals that wait** bring three new things. A variable without a value can carry goals. Giving a value to a variable can make goals run, in a place where no call stands. An answer can hold under a condition.
- **Tables** bring three as well. The library gives values to variables, from a question or from a row. The rest of a goal is taken out of the stacks, stored, and put back later. An answer is kept and read by others.

Each cell of the following table asks whether one of the first three can happen in one of the second three. The numbers are the seven places that were found by reading. The asterisk marks one that was not.

| | The library gives values | The rest of a goal is stored and put back | A row is read by others |
|---|---|---|---|
| **A variable carries goals** | 1. The list of the question's variables contains marked addresses | 3. The copy of the goal loses the goals of its variables | - |
| **Giving a value runs goals** | 2. Nobody tests the register behind a row<br>7. nor behind `shift/1` | 4. Woken goals run between two steps of the way back<br>5. The functions behind woken goals cannot be made into frames<br>\* The same for a stored clause | - |
| **An answer has a condition** | - | - | 6. A row is stored without its condition |

I arranged the places in this way for the report. The original list was made by reading both halves, without such a table. The table replaces one question without an end by nine short ones. It also shows where to look twice. The cell in the middle has two of the numbers, and the place that was missed lies there as well.

Four of the seven are small. (1) The engine reads the question's variables from the list of notes that says what to undo. A note about a variable with goals has a mark in its lowest bit, and the code did not know the mark. With it, the address reads as that of a structure. The answer `'$cut'` came from such an address. (2) The compiler counts which goals can give values, and tests the register only behind those. The two functions that take a value from a row had to be added to the count. (7) The same holds for `shift/1`, which is related to tables: it takes the rest of a goal out as a term that a program can use. (5) The compiler describes every environment for the walk of Section 3.1, but the environments behind woken goals had no description.

The other three show more.

## 5. Three places in detail

### 5.1 A goal takes its conditions along

This is the mistake of the first example. In `reach(Y) :- dif(Y, db), reach(X), calls(X, Y)`, the goal `reach(X)` has to wait. What is left to do is `calls(X, Y)`, **and** the condition on Y. The copy in the store had the first and not the second. To the function that copies terms, a variable without a value was an empty place.

Now it copies the whole record. This is the stored goal of the program, from the memory of a run. Output stops a run, so for this purpose a goal that writes stands behind `reach(X)`. The numbers with a plus sign are positions in the stored block:

```text
three lists:           +32  variable X      +36  []            A = [X]
                       +40  structure +56   +44  []            F = [the frame at +56]
                       +48  variable +76    +52  []            R = [Y]
the frame:             +56  '$frame'/3      +60  3             go on with function 3
                       +64  variable +76    +68  variable +32  Y and X
the record of Y:       +72  '$woken'/3
                       +76  own(+76)                           Y itself, without a value
                       +80  structure +88   +84  []            its goal
the goal:              +88  '$dif'/3        +92  variable +92
                       +96  variable +76    +100 db            Y and db
```

The three lists share their variables with the frame, and all of them lead to the one Y at +76. When `calls(X, Y)` gives Y the value `db` later, the goal is found and rejects it.

`own(+76)` needs an explanation. Everywhere in this engine, a variable without a value contains its own address. A variable with goals contains it in another form, shifted by two bits and with the bits `1111` at the end. This has a consequence for copies. A stored block is built in one place and moved to another. Every address in it changes by the same distance *d*, and one addition corrects it. The word `own(p)` contains the address two bits further to the left, so it has to change by 4 · *d*. And it has the form of a constant, which the code for tables left alone when it moved a block. There had never been a reason to change a constant.

Four kinds of words end with `1111`. What such a word means follows from the address that it contains:

| Address in the word | Meaning | Where it may stand |
|---|---|---|
| 0 | a cut that is still to come | in frames |
| from 1 to the beginning of the heap | the variable with this number, in a question or a row | in tables |
| in the heap, or in a copy in the store | `own(p)`, a variable with goals | only in the cell with this address |
| in the area of the choice points | the choice point that a cut goes back to | in environments, never in the store |

The report on tables describes a mistake with this kind of word: a function asked only for the bits `1111`, and took a cut for a variable. The third line of the table came with the merge. For the code that had been written before, there had been one meaning less. The three questions "is it a cut's choice point?", "is it a numbered variable?" and "is it a variable with goals?" are now three functions, one below the other in one file.

### 5.2 The order on the way back

When a waiting goal gets a row, the library does three things. It gives the values of the row to the variables in A, puts the frames F back on the stack, and adds what comes out as a row to the table I that this goal works for. All of it was one clause:

```prolog
'$hand'(W, A, F, R, I) :- '$give'(W, A), '$resume'(F), '$answer'(I, R), fail.
```

The author could take for granted that nothing happens between `'$give'` and `'$resume'`. Now goals can wake up there. This program makes use of it:

```prolog
:- table uses/1.
uses(app).
uses(Y) :- freeze(X, uses(X)), uses(X), calls(X, Y).
```

`freeze(X, uses(X))` says: as soon as X has a value, ask `uses(X)`. The question looks useless, and its answer changes nothing. But it creates the case. The row `app` arrives, X becomes `app`, and the woken goal asks `uses(app)`. To answer this, the clauses ask `uses(X)` again, and the table of this question is still open. So the woken goal cannot be finished. It has to be stored like any other, with everything between it and the table that it works for.

Now the engine walks along the environments and looks for the table I. The word I is in the environment that `'$hand'` writes when it calls `'$resume'`. But this call has not been reached:

```text
one clause                                    a predicate of its own

the woken goal                                the woken goal
   |                                             |
the rest of '$hand': F, R, I                  the rest of '$go_on': F
   |   not known as the end of the walk          |   an ordinary frame
   v                                             v
the caller of '$hand', and further out        '$hand', behind its call: I and R
   |                                             the walk ends here
   v
another table, or none at all
```

The solution is to change the order. First the environment with I and R has to exist, and only then may the values be given. A call creates an environment, so the two steps get a predicate of their own:

```prolog
'$hand'(W, A, F, R, I) :- '$go_on'(W, A, F), '$answer'(I, R), fail.
'$go_on'(W, A, F) :- '$give'(W, A), '$resume'(F).
```

If goals wake up inside `'$go_on'/3`, it stops in front of `'$resume'(F)`, with F in its environment. This is an ordinary environment and becomes an ordinary frame. F is a term, so the frames in it are stored together with this one, and nothing had to be written for this case. (The finished code has one more goal in the first clause, which Section 5.3 explains.)

I put the two steps back into one clause, in a copy of the finished compiler. The program above then ends with the error `unreachable`. This is an instruction that the author of the tables had put behind the walk, with the comment that an open table always has an evaluation on the stacks. So this assumption had been written down after all, as a crash. It helps only if the walk finds no table. With another open table further out, the walk would have ended there, and taken it for the right one.

### 5.3 An answer that holds under a condition

```prolog
:- table apart/2.
apart(X, Y) :- dif(X, Y).

?- apart(X, Y), X = Y.
```

Two things that are different cannot be equal, so there is no answer. The merged compiler answered `Y = X`.

`apart(X, Y)` has one answer: any X and Y, as long as they are different. A row has values and no conditions. So the row said "any X and Y", and `X = Y` was accepted.

This assumption, that a row says everything about an answer, is used by everybody who reads a table. There are two ways to deal with it. One could teach all readers about conditions. A row would get one more field with the goals, and whoever takes the row would run them. The difficulty is not the field. The search ends because a row that is there already is not added again, so the engine has to know whether two rows are equal. Take the rule `p(X) :- p(X), dif(X, a)`. Each round adds the same condition once more to the row of the last round. If the rows are compared as they are written, each of them is new, and the search never ends. Conditions would first need a normal form.

The other way is to keep the sentence true by refusing what would make it false. The engine does this now:

```text
?- apart(X, Y).
error: uncaught error: conditional_answer(apart(_A,_B),dif(_A,_B))
```

The error names the question and the condition. Only conditions that are still open count. `apart(log, db)` is accepted, because the two are different whatever happens. So is the program at the beginning: `calls(X, Y)` always gives Y a value, so each condition is decided before the row is stored. The most natural use of the two features together therefore works.

A refusal has to be cheap for those who do not need it. The question whether a condition is left is a goal of the library, `'$settled'/2`, in front of the one that stores a row. The linker keeps it only in programs that can reach both features, and removes it everywhere else.

This makes three sound ways to treat an assumption that a new feature threatens. All of phase 4 fits into them:

| Answer | Examples | What it costs |
|---|---|---|
| **Keep it true** | rows that nobody changes (2.1), a copy of each question (3.3) | memory, and code that seems unnecessary until one knows the reason |
| **Teach the code that relied on it** | `retract/1` (3.3), places 1 to 5 and 7 | every such place has to be found |
| **Refuse** | conditional answers (5.3), a sum that depends on itself, negation of a table that is not complete | programs that would be meaningful are not accepted |

Only the second one needs a complete list of the code that relied on the sentence. That is a reason to prefer the first where it can be afforded.

## 6. What reading did not find

### 6.1 The eighth place

After these changes, random programs with both features ran, and their rows were compared with sets that a simple loop in JavaScript computes. All of the first three seeds failed. This program shows the case. The error is what the compiler answered at that moment:

```prolog
:- table uses/1.
:- dynamic(step/3).
uses(app).
uses(Y) :- freeze(Z, uses(Z)), uses(X), step(X, Z, Y).
step(X, X, Y) :- calls(X, Y).
add :- assertz(step(db, db, cache)).

?- add, uses(S).
error: uncaught error: incomplete_table(uses(app),uses(_A))
```

`step/3` is changed by the program, so its clauses are not compiled. They are data in the store, and one predicate of the library runs them all. It makes the head of a clause equal to the goal, and then runs the body, which is a term.

The head `step(X, X, Y)` makes Z equal to X. Z gets a value, and a goal wakes up between the head and the body. If this goal has to wait, the library's environment has to become a frame. Place 5 had given a description to all such environments. But this one is special. It contains the choice point that a cut in the body would go back to, for the case that the body has a cut. The walk finds this word, concludes that a cut is still to come, and refuses the program, because a cut cannot be stored for later. In fact the body of `step/3` has no cut.

There already was a kind of frame for this case. It is used for goals that are terms, and says: look into the term, there you can see whether it has a cut. The two functions behind the head of a stored clause now have this kind.

The design had looked at this question. Some environments of the library have a special meaning, for example the one of `catch/3`. The design argued that each of them "begins behind a call", so none can belong to a function behind woken goals. That is correct for all that it named: `catch/3`, `findall/3`, `reset/3`, and the evaluation of a table. The one that runs stored clauses was not among them. An argument about "all" is only as good as the list that the author has in mind.

### 6.2 One name, two functions

To see which environments can contain an address, the reviewer compiled one program that uses nearly every predicate of the library. The search was for something else, and it found nothing of that kind. But the program did not compile. A very small one is enough to show it:

```prolog
:- table t/1.
t(X) :- atom_codes(abc, X).

?- t(X).
error: verify-mid: atom_codes/2 2.2: 1 problem
       %6 (call) in entry: 0 arguments, the callee takes 1
```

Nothing waits for a value here. The mistake was in the tables from the beginning, and their report was already published.

The runtime of the engine consists of parts, and each part declares its functions by name. A function is built when somebody asks for it for the first time. If the name is known already, the existing function is returned. The part for tables had a function `$begin`, and the part for texts had one, too. In a program with both, whoever came second got the function of the other. With `$hash` it was the same.

The error comes from the **verifier**, a check that every generated program goes through. It compares each call with the function that is called. It noticed the mistake because the functions of each pair have different numbers of parameters. If the two functions called `$hash` had agreed in this, the program would have been accepted, and one part would have used the hash function of the other.

The assumption was "a name that is there already is mine". It has nothing to do with the two features of the merge. It could also have been known. In the merge of phase 3, two authors had each written helper predicates called `'$atom'/1` and `'$name'/2`. The version control had not reported it, because they stood in different lines. This was found and written into a diary. The second `$hash` was added to the code an hour later. Now the function that declares the names throws an error if another part has the name.

### 6.3 A refusal that lost its question

`apps/sqlite` is a third compiler in the same repository. It uses the front end of the Datalog engine and translates rules for the machine inside of SQLite. It handles only some kinds of rules, so it begins by refusing the others. Until phase 4, it asked whether a relation has the property `best`, which stood for a minimum or a maximum. The package for sums needed a third value and renamed the property to `aggregate`.

In JavaScript, reading a property that does not exist gives `undefined`, and this counts as "no". So the refusal was still there, it was still called, and it had stopped refusing. This is what the app did with a sum before and after the correction:

```text
total(X, sum(W)) :- road(X, Y, W).
   apps/datalog                      (a,17) (b,1)
   apps/sqlite before the correction error: has takes * args and the attrs {on}; got undefined after the args
   apps/sqlite after it              error: apps/sqlite compiles positive rules only, and total has the sum of its last column
```

The rule went through the check and failed later, in a step that was not made to detect it, with a message that helps nobody. This is luck. The refusal exists because of an experiment in phase 2. Without it, the same app had compiled `p(X) :- node(X), not closed(X)` and left out `closed`, without any message.

The mistake was found by the type check, in the first full check of phase 4: `Property 'best' does not exist on type 'Predicate'`. The type check of the Datalog engine itself had been clean, and so had all of its tests. They could say nothing about a user of the engine that they do not know.

`apps/sqlite` has a test for this refusal, and it fails on the older version, too. But no branch had run the checks of this app after the change. An assumption about others can be checked only where the others are.

### 6.4 What the long random runs found

When all tests had passed on both machines, the random comparisons of all packages ran once more with many more programs: 208 runs, each with its own seed, and the 168 on x86-64 took 4.6 hours if their times are added up. Eleven failed. Except for this section, the report had been written by then. There were four causes. Two were in the engines, and two in the tests.

**A number that belongs to one relation.** If a fact is removed from linear memory, the engine follows each row that is gone to the matches that contained it, and counts them. The rows go one by one. A match that contains two lost rows must be counted for the first one only, so the search leaves out rows that are gone already. The row that it is following is gone, too, but it has to be read, because one row can stand in a match twice. The code said "leave out dead rows, except number p".

```text
s(Z) :- q(Z,I).      s(Y) :- s(Z), p(Y,X).      p(X,X) :- up(X,Y,J), s(Y).
q(Z,2) :- e(X,Z).

e(d,d).  up(a,c,2).  up(c,d,4).        then remove up(a,c,2)

the engine remembers 3 matches of s and p, and an independent search finds 4
```

`s` and `p` are defined through each other, and the number of a row counts from zero in each relation. While the engine followed a lost row of `s`, it read a dead row of `p` that had the same number, and subtracted their match a second time. The sentence "this number is my row" is true for rules like `path(X,Z) :- path(X,Y), edge(Y,Z)`, in which a relation needs only itself. No row was wrong: the count is used to estimate what a repair may cost, so a repair would sometimes have given up too early. The test noticed it only because it compares the count, for the reason in Section 2.2. With the two seeds that failed, it took 394 and 842 programs until the numbers met.

**An option that nobody had combined.** A program can be compiled without the memory collector. `shift/1` then did not compile, because the compiler had made a label for "collect, and call again" and never placed it. The random programs have used this option since there is a collector. `shift/1` had tests of its own, without the option. The two met in random programs that build their goals while they run, because such a program contains the whole library.

**A sum that changes and stays the same.** If a sum gets a new match whose value is 0, linear memory writes a new row with the old value. If the relation has another new row as well, the rules that read it go through both. The JavaScript database reads only one. The results are the same, and one attempt more is allowed. The test had a list of the reasons for more attempts, and this one was missing. It came with sums.

**A program that hides an error.** The error `incomplete_table` says that a goal, for example under `findall/3`, needs all rows of a table that is not finished. One random program contained `catch(Goal, _, fail)`. The underscore catches every error, so "this cannot be known yet" became "no". With empty tables, the engine and the textbook's machine gave the same two rows. After other questions, whose tables were finished, the engine gave eight. Both follow the rules of the language, but the generator had promised programs whose answers do not depend on the order. It now names the error that it expects, and the manual advises the same.

The two cases in the tests are the subject of this report once more. A test takes something for granted about the features, as every other part does. The list of allowed reasons was complete until there were sums. The promise of the generator held until there was an error that depends on the order.

### 6.5 What each method can see

| Method | What it found in phase 4 | What it needs |
|---|---|---|
| Reading two designs together | the copy of the question, `retract/1` | one reader who knows both, before the code exists |
| Reading the code for what is new | seven places | a short list of what is new, and all of the code |
| Small programs with known answers, written first | that the merge was wrong, in 12 of 15 questions | somebody who combines the features on purpose |
| Random programs | the stored clause | a generator that knows **both** features |
| The same, with many more programs | the row number, `shift/1` without a collector, two sentences in the tests | time, and a comparison that is stricter than "the rows are right" |
| The verifier | `$hash` and `$begin` | one program with both parts, and functions that differ in their form |
| The type check | `best` | a run over every app that uses the changed code |

No line of this table could replace another. The random programs of each half could not have found any of the places, however long they ran, since a generator makes only what its author has put in. The type check passed on the merge and says nothing about the order of two goals. And reading had missed everything that was not in the reader's mind.

## 7. The case that no test asks for

The combination got tests of its own: programs for each of the places, and random graphs. Then it was tried whether they notice mistakes. A script breaks one line at a time in a copy of the compiler and runs the tests. There were eleven such **planted mistakes**, and three of them passed all tests.

The three have one thing in common, and it is easier to see with small programs. I changed five lines of the finished compiler, one at a time, and ran four programs from this report on each version. A dash means that the answers were right:

| Changed line | `reach(S)` (beginning) | `uses(S)` (5.2) | `add, uses(S)` (6.1) | `apart(X, Y), X = Y` (5.3) |
|---|---|---|---|---|
| The copy leaves the goals of a variable behind (5.1) | `db` is an answer | - | - | - |
| Values and frames in one clause (5.2) | - | `unreachable` | - | - |
| No description of the environments behind woken goals (place 5) | - | `type_error(continuation, …)` | `incomplete_table(…)` | - |
| The stored clause has an ordinary frame (6.1) | - | - | `incomplete_table(…)` | - |
| No question about conditions (5.3) | - | - | - | `Y = X` |

The first program is the one that everybody would write as a test. It has a table and a condition, it needs both, and it fails on the merge. It notices one of five mistakes.

The three lines in the middle are the mistakes that had passed. They matter only if a goal that was woken by a row has to wait **itself**, for a table that is still open. Only then is something taken out of the stacks behind a woken goal. The existing tests had goals that wait inside of tables, and goals woken by rows that ask tables, but these tables were complete, or got complete at once. Every single step was tested. What was missing was the situation in which the second kind of waiting begins during the first.

This is a general property of tests for two features. A test that uses both is not yet a test in which they meet. Each cell of the table in Section 4 needs its own program, and the program has to reach the cell. The first test for sums in Section 2.2 had missed its case in the same way.

With three more questions, made for this situation, all eleven mistakes are noticed.

## 8. Where a sentence goes when it has been found

The eight places and the others in this report are corrected. The more useful question is what protects them now, when somebody adds the next feature. There are four levels, and they are not equally good.

- **A check in the compiler.** Two parts cannot have a function with the same name, because the compiler stops. Nobody has to know why.
- **A check in the compiled program.** An answer with a condition is an error, and the end of the walk for a table is an `unreachable`. These report the case when it happens, and not before.
- **A check in the tests.** After each answer, a function reads every word of all tables and of all stored goals. It knows that `own(p)` may stand only at the address p, and that no choice point may be in the store. This protects what the test programs reach.
- **A rule for people.** Whoever writes a function of the runtime that gives a value to a variable has to increase the compiler's counter, so that the register is tested behind it. The compiler does not notice if this is forgotten. The place is found only if a goal comes too late *and* a test sees it. The function `$unify` had been forgotten in this way in the package for waiting goals, and `$take` and `$give` in the merge.

The last level is the weakest, and it holds an assumption that has already failed twice. If the counter were increased by the functions themselves, when the compiler emits a call of one that is known to give values, the sentence would move up to the first level. This has not been done.

## 9. The numbers, and what they do not show

All times were measured for the ticket reports, on a CPU of an AMD Ryzen 9 3950X that is reserved for this. They belong to the packages alone, before the merge.

| Feature | Example | Time |
|---|---|---|
| Removals in linear memory | One edge less in a graph with 1,000 nodes, 2,000 edges and 671,577 paths, generated code | 0.66 ms, instead of 99.5 ms for computing all paths again |
| Sums | The number of edges at each node, 100,000 edges | 15.0 ms at first, then 3.3 µs for one edge more and 0.4 µs for one less |
| Tables | All paths in a graph with 400 nodes, WebAssembly | 31.2 ms with one question, 20.6 ms in the Datalog engine |
| The same | with 1,000 nodes | 485 ms, and 62.9 ms in the Datalog engine |
| Goals that wait | Eight queens, all solutions, machine code | 1.66 ms with the tests in front, 6.16 ms with the tests behind |

The finished phase was measured once more, on the same machine. Seven programs without any of the new features ran beside the compiler of phase 3, in turns: they take between 0.97 and 1.03 times as long. Phase 4 costs nothing where it is not used.

The tables were measured again, too, now with the additional call of `'$go_on'/3` for each row that is handed over (5.2). In the program that hands over the most rows, 2,317,499 of them, the time went from 233 to 239 ms. This says nothing about the call, because other lines of the same table moved much more between the two measurements, and in both directions. One question for all paths with 1,000 nodes took 332 ms instead of 485, and the Datalog engine, whose code is the same, 28.9 ms instead of 20.6 with 400 nodes. To see a cost of a few percent, both versions have to run in turns, as with the seven programs. That has not been done for tables.

| | After phase 3 | Now |
|---|---:|---:|
| Tests of the Datalog app | 83 | 108, one of them from Section 6.4 |
| Tests of the Prolog app | 130 (122 in the second run, with internal checks) | 167 (159) |
| Lines in the two apps, tests included | | +4,344 -649 |
| Lines of the compiler changed to combine tables and goals that wait | | +85 -39 |
| Changes in `packages/`, the shared compiler | | none |

These limits belong to the numbers:

- **The random comparison of the combination is small.** Four seeds gave 35 programs with 1,050 questions and 2,036 rows, without a difference after the last correction. The long runs of Section 6.4 compare each feature with its own reference, and do not combine tables with goals that wait. It covers rules without structures, in which tests and goals wait. It does not cover `shift/1`, sums, or clauses that a woken goal changes.
- **85 lines say little about the work.** The merge of the two halves was made at 13:33 on one day, and the last of these lines at 13:51. The reviewer made these changes, had read both designs and both halves before, and had the list of places before the first line was changed.
- **Eight is the number of places that are known.** The table in Section 4 has nine cells. Five of them contain something, and I know of no program that fails in the other four. This is no proof that they are empty.
- **My experiment in Section 7 has four programs.** It shows how differently they see. It does not measure how good the tests are.

## 10. What is left of the roadmap

Phase 4 was the last phase with a fixed plan. The remaining package, an interpreter for stored clauses, was always meant to be built only if a program needs it. Beyond this, the reports name these next steps:

- **Best answers in tables**, such as `:- table path(_, _, min)`, which keeps only the shortest path. A better row then replaces another one, so "a row that is stored stays" becomes false. By Section 5.3, this is an assumption that every reader of a table uses.
- **Conditions in rows** (Section 5.3), if a program needs them.
- **`put_attr/3` and `get_attr/3`**, with which programs define their own kinds of waiting, and after them constraints over integers.
- **Numbers with a fraction** in Prolog, which are in no package so far.

For each of them, the list of Section 4 can be written before the code: what can happen then that cannot happen now?

## 11. What to keep in mind

- Correct code relies on sentences that nobody has written, because they are true. A new feature can make them false without touching the code.
- Do not ask of old code what it assumes. Ask of the new feature what can happen now that could not happen before, and go through the old code with this list. With two new features, cross their lists.
- There are three sound answers: keep the sentence true, teach everybody who relied on it, or refuse. The second one is only as good as the search for the places.
- If the code already guarantees more than is needed, test the stronger sentence. Where you accept a weaker one, say for whom it is good enough.
- When a step can be interrupted, look at what exists at that moment. Often the solution is another order: first the memory that says who one works for, then the step that can stop.
- Long random runs at the end are worth their time, although everything has passed, if they compare more than the results. The mistake with the row numbers did not change a single row.
- A test that uses two features is not a test in which they meet. The interesting case is that the second one begins while the first is not finished.
- A refusal is code that relies on others, too. If it asks for something that has been renamed, it stops refusing, and nothing reports that.
- A rule in a diary or a report does not prevent the mistake that it describes. Move the sentence as close to the compiler as you can.

## Source and experiment guide

The links point to revision `7784ac9`. The merge of the two halves is [`17fc56c`](https://github.com/go-go-golems/compiler-toolkit/commit/17fc56cc7f43a510323218e63c4fc504807f3472).

- **Tables and frames:** [`capture.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/capture.ts) makes frames from environments and has the kinds of environments (5.2, 6.1). [`tables.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/tables.ts) has questions, rows, stored goals, and `moved`, which corrects the words of a moved block (5.1).
- **Goals that wait:** [`wait.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/wait.ts) has the records. In [`compile.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/compile.ts), `binds` is the counter of Sections 4 and 8.
- **Both:** `copies` in [`side.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/side.ts) copies terms and records. `'$hand'`, `'$go_on'` and `'$settled'` are in [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/library.ts). `isBarrier`, `isNumbered`, `isRecord` and `library` are in [`machine.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/src/machine.ts). The tests are in [`tables-wait.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/prolog/test/tables-wait.test.ts).
- **The refusal of `apps/sqlite`:** `notPositive` in [`lower.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/apps/sqlite/src/lower.ts), renamed in [`81e9e7e`](https://github.com/go-go-golems/compiler-toolkit/commit/81e9e7ec9ce2e46d5e90ad0c86c17f816e0fa922) and corrected in `7784ac9`.
- **The combination:** its [guide](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/ttmp/2026/12/24/CTK-PROLOG-006--prolog-tables-and-goals-that-wait-together/design-doc/01-tables-and-goals-that-wait-design-and-implementation-guide.md) has the seven places in Section 3, and its [diary](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/ttmp/2026/12/24/CTK-PROLOG-006--prolog-tables-and-goals-that-wait-together/log/01-diary.md) the order in which things were found.
- **The long runs (6.4):** [`16-long-random.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/9c4372f4352f9b6111a0ac4a96c349b81a0c6edc/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/16-long-random.ts) has the runs and their seeds. The corrections are in [`9c4372f`](https://github.com/go-go-golems/compiler-toolkit/commit/9c4372f4352f9b6111a0ac4a96c349b81a0c6edc), and step 30 of the [roadmap diary](https://github.com/go-go-golems/compiler-toolkit/blob/ctk/logic-phase-4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/log/01-roadmap-diary.md) lists the eleven runs with their causes.
- To run the script of this report, make a worktree at `7784ac9` with its `node_modules`, and then `node --conditions=ctk-source --stack-size=4000 _assets/ctk-logic-002-phase-4-example.mjs WORKTREE`. It copies both revisions and the changed compilers into a temporary folder, and stops if a text that it replaces is not found exactly once. It takes about half a minute.

| Numbers | Script | Output |
|---|---|---|
| All answers and errors, the stored goal, the changed compilers, `apps/sqlite` (Introduction, 3.1, 3.3, 5, 6, 7) | [`…-example.mjs`](_assets/ctk-logic-002-phase-4-example.mjs) | [`…-example.txt`](_assets/ctk-logic-002-phase-4-example.txt) |
| The 15 questions (4) | [`01-cases.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/b722f6235559aa00f27e91c7cfd058070b8ad9d4/ttmp/2026/12/24/CTK-PROLOG-006--prolog-tables-and-goals-that-wait-together/scripts/01-cases.mjs) | [`01-cases-on-the-merge.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b722f6235559aa00f27e91c7cfd058070b8ad9d4/ttmp/2026/12/24/CTK-PROLOG-006--prolog-tables-and-goals-that-wait-together/sources/01-cases-on-the-merge.txt) |
| Eleven planted mistakes (7) | [`02-planted-mistakes.py`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/ttmp/2026/12/24/CTK-PROLOG-006--prolog-tables-and-goals-that-wait-together/scripts/02-planted-mistakes.py) | step 4 of the same diary. No output is stored |
| Random programs with both features (6.1, 9) | [`17-tables-beside-a-fixpoint.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/17-tables-beside-a-fixpoint.mjs) with `WAITS=1` | step 2 of the same diary. No output is stored |
| Fates, sizes of the generated code, times of removals and sums (2, 9) | the scripts of CTK-DATALOG-005 | the two reports on this ticket name them |
| Times of tables and of goals that wait (9) | the scripts of CTK-PROLOG-004 and CTK-PROLOG-005 | the reports on these tickets name them |
| `apps/sqlite` without a refusal for negation (6.3) | [`07-sqlite.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/07-sqlite.ts) | [`08-in-the-app.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/7784ac9f57fdb93a6e39895abeda3cc39c7e628f/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/08-in-the-app.txt) |
| Lines (9) | `git diff --shortstat 2f7cc4f 7784ac9 -- apps/prolog apps/datalog`, `git diff --shortstat 17fc56c 7784ac9 -- apps/prolog/src` | counted for this report |
