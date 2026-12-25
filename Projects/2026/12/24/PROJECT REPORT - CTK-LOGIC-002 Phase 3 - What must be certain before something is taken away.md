---
title: "What must be certain before something is taken away"
aliases:
  - CTK-LOGIC-002 phase 3 report
  - One-sided tests in a Datalog and a Prolog engine
tags: [project, project-report, compiler-toolkit, compilers, datalog, prolog, memory-management, incremental-computation, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/logic-phase-2
tickets: [CTK-LOGIC-002, CTK-DATALOG-004, CTK-PROLOG-003]
revision: "2f7cc4f39d24760303e75404b95a7173110f62e4"
---

# What must be certain before something is taken away

Four services call each other. A Datalog program lists the calls and computes which service uses which other one, directly or through others:

```prolog
calls(app, log).  calls(app, web).  calls(log, db).  calls(web, db).  calls(db, web).
uses(X, Y) :- calls(X, Y).
uses(X, Z) :- uses(X, Y), calls(Y, Z).
```

Now two of the calls are removed: first the one from `app` to `web`, then the one from `log` to `db`. After that, `app` calls only `log`, and `log` calls nothing. So `app` does not use `web` any more. I changed one line of the finished database, and it kept, among others, two rows that say that `app` uses `web` and `db`. Each of them had a reason. `app` uses `web`, because `app` uses `db` and `db` calls `web`. And `app` uses `db`, because `app` uses `web` and `web` calls `db`.

The second engine runs Prolog, where a program can change its own facts while it reads them. This question reads the calls of `app`. At each answer it removes the call to `web`, and adds one to `cache`:

```prolog
?- calls(app, S), retractall(calls(app, web)), assertz(calls(app, cache)).
```

The Prolog standard says that a goal reads the facts that existed when it began. So the right answers are `S = log ; S = web`. I changed one line of the finished compiler, and the answers were `S = log ; S = cache`. The memory of the removed fact had been used for the new one, while the goal was still going to read it.

Both mistakes are easy to avoid. The database can refuse to believe any such reason, take out every row in doubt, and compute it again. The Prolog system can keep every removed fact for ever. I tried these two changes as well. All answers were right. But on a larger graph the database read 3.8 times as many rows, and a small loop in Prolog ran out of memory.

Both engines belong to [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit). In phase 3 of their common roadmap, both learned to take something away. This report follows one question through both: **when may an engine take something away, if it would cost too much to know for sure?**

> [!summary] The argument in five steps
> - The exact answer is expensive in both engines. So each one asks a cheap test on a small number. The test has two results: "certain", and "I do not know".
> - Only one side of such a test is certain. It has to be the side whose mistake nobody repairs later. For a row of a table this is "it stays". For the memory of a removed clause it is "it goes". So the two engines, which do nearly the same, are careful in opposite directions.
> - Where no cheap test exists, the engine keeps everything. A Prolog program that can make new names never gives a name back, and it contains the whole library.
> - "I do not know" is always allowed, but it costs work or memory. A limit has to stop this cost. Three times a limit did not hold, because it was asked too rarely, compared with the wrong table, or counted something else than what grew.
> - Mistakes on the side that must be certain change results, so random programs can find them. Mistakes on the other side change only the cost, and no comparison of results can see them. A test has to read the numbers themselves.

**Status.** Phase 3 is built and merged into the branch `ctk/logic-phase-2` at [2f7cc4f](https://github.com/go-go-golems/compiler-toolkit/commit/2f7cc4f39d24760303e75404b95a7173110f62e4). Since the evening of 2026-12-24 it is in `main`, together with phase 2, as [#144](https://github.com/go-go-golems/compiler-toolkit/pull/144) (merge [5ab0f24](https://github.com/go-go-golems/compiler-toolkit/commit/5ab0f243f31cbebd26aa480751e087f7f1b016f4)).

**The full check.** It was still running when this report was written, and the report uses no result of it. All test suites that the two phases can affect have passed on the finished code: 153 items on two machines, one with x86-64 and one with AArch64. GitHub's own test job has passed, too. The long random runs found no difference either, 358 of them on x86-64 and 84 as machine code on AArch64. The review of #144 found one mistake afterwards, in `bagof/3`. It is corrected in `main`, and [[PROJECT REPORT - CTK-PROLOG-003 Part A - What a compiled Prolog program can still ask about its own terms|the report on the built-in predicates]] describes it in Section 9.5.

This is the sequel to the reports on [[PROJECT REPORT - CTK-LOGIC-002 Phase 1 - What two opposite languages share in one compiler and what its checks could see|phase 1]] and [[PROJECT REPORT - CTK-LOGIC-002 Phase 2 - How long a note about memory stays true|phase 2]]. The packages of phase 3 have reports of their own, on [[PROJECT REPORT - CTK-DATALOG-004 - Which rows lose their reason when a fact is removed|removing facts in Datalog]], on [[PROJECT REPORT - CTK-PROLOG-003 Part A - What a compiled Prolog program can still ask about its own terms|the built-in predicates of Prolog]], and on [[PROJECT REPORT - CTK-PROLOG-003 Part B - Which calls can still read a removed clause|clauses that change]]. They explain the algorithms. This report compares them, and it can be read first. All output in Sections 2 to 8 that is not marked otherwise was printed by [one script](_assets/ctk-logic-002-phase-3-example.mjs), and [its output](_assets/ctk-logic-002-phase-3-example.txt) is stored beside it. In all these runs of the database, the limit of Section 6 is turned off. With it, a table of nine rows is simply computed again.

## 1. Two engines, and what they can take away

An **engine** here is a compiler for a language together with everything that runs its programs. The two engines share their lower layers, but they compute in opposite directions.

### 1.1 Datalog computes everything first

`calls(app, web)` is a **fact**. All facts with one name form a **relation**, a table with **rows**. A line with `:-` is a **rule**, and the sign means "if". The second rule for `uses` says: X uses Z if X uses some Y, and Y calls Z.

A **match** of a rule is a choice of rows that fits all its conditions. The rows `uses(app, log)` and `calls(log, db)` are a match of the second rule, and the match gives the row `uses(app, db)`. The engine starts with the facts, and then looks for matches with new rows, until no new row appears. So a row is in the table if at least one match gives it.

The result stays in memory, and the program can stay open. A **batch** adds or removes facts, and the engine corrects its tables. There are two Datalog engines in the project, a database in JavaScript and one that is compiled to WebAssembly. In this report "Datalog" is the database. Removing in the compiled one belongs to phase 4.

### 1.2 Prolog searches for one answer at a time

Prolog reads facts and rules as instructions for a search. Both are called **clauses**, and all clauses with one name and one number of arguments form a **predicate**. `calls/2` means the predicate `calls` with two arguments.

The question `?- calls(app, S)` is a **call** of this predicate. It takes the first clause that fits, and reports `S = log`. If somebody asks for another answer, or if something later fails, the search goes back and takes the next clause. The place where another clause is still possible is a **choice point**. It is a block of memory on a stack. A call that has left a choice point can come back, and a call without one cannot.

Up to phase 2, all clauses of a program were compiled to code, and nothing could change them. Now a predicate can be declared with `:- dynamic(calls/2).` Its clauses are kept as data, in an area of memory called the **store**. `assertz/1` adds a clause at the end, and `retract/1` and `retractall/1` remove clauses.

### 1.3 The three packages

D5, P5 and P6 are the names of the packages in the roadmap.

| Package | What is new | What may be taken away |
|---|---|---|
| D5, CTK-DATALOG-004 | A batch can remove facts at a cost near to what changes. Before, each group of relations that a removal could reach was computed again from the start | Rows that no match gives any more |
| P6, CTK-PROLOG-003 part B | Clauses that change while the program runs | The memory of removed clauses |
| P5, CTK-PROLOG-003 part A | Built-in predicates, now 94 together with the older ones. Some of them take terms and names apart and make new ones | Predicates that a program does not need, and names that it does not use any more |

In all three cases there is an exact answer, and it is not hard to describe. A row may go if it cannot be made step by step from the facts that are left. A clause may go if no call can come back to it. A predicate can be left out if no run ever calls it. The first two take time that grows with the whole table or with all choice points. The third cannot be computed at all, because it depends on what the program will do.

## 2. Datalog: a row may stay only with a proof

### 2.1 Why "it has a match" is not enough

When a match is lost, the row that it gave is in doubt. The obvious question is whether another match gives the same row. In the introduction, this question led to a wrong table. After both batches, `uses(app, web)` and `uses(app, db)` each have a match, and each of these matches uses the other row. Neither row can be made first.

So the engine has to know more than that a match exists. It must know that the match does not depend on the row in question.

### 2.2 Heights

The finished database gives each row a number, its **height**. The rule for these numbers is: *each row has at least one match whose rows of the same group are all lower.* (A **group** is a set of relations that depend on each other. Here it is only `uses`.) If one follows such matches from row to row, the numbers get smaller each time. So the way must end, and it ends at a match that uses only facts. A match from lower rows is therefore a proof.

The numbers cost nothing at first. A row is put into the table after the rows that it was made from, so its position in the table is a height that fits the rule. (With several relations in a group, it is the number of the round in which the row was added.) Only the first removal writes the heights down. This is the table before the first batch, with the height in front of each row:

```text
1:(app,log)  2:(app,web)  3:(log,db)  4:(web,db)  5:(db,web)  6:(app,db)  7:(log,web)  8:(web,web)  9:(db,db)
```

The first batch removes `calls(app, web)`. The row (app,web) has lost a match, and its height is 2. There is another match: (app,db) and the call from `db` to `web`. But (app,db) has the height 6. This match is no proof, since (app,db) could itself depend on (app,web). The database does not know, and it does not try to find out. It takes the row out.

This puts (app,db) in doubt, because (app,web) and the call from `web` to `db` were one of its matches. Here the test has the other result. (app,db) also has a match with (app,log), whose height is 1. This is lower than 6, so (app,db) certainly stays.

Rows are decided from the lowest to the highest. When it is the turn of a row, all lower rows have been decided. If a lower row is still in, it stays, and the test can rely on it.

### 2.3 What "I do not know" leads to

In the first batch, (app,web) should have stayed. The way through `log` and `db` still exists. So there is one more step at the end. For each row that was taken out, the database asks once more, now without looking at heights: is there a match from the rows that are still in? These rows are certain, so any match will do. For (app,web) there is one. The row comes back, with a new and larger height:

```text
- calls(app,web)     1:(app,log)  3:(log,db)  4:(web,db)  5:(db,web)  6:(app,db)  7:(log,web)  8:(web,web)  9:(db,db)  10:(app,web)
                     {"matches":2,"searches":3,"searched":10,"out":1,"back":1}  added -  removed -
```

`matches` counts the matches that were lost: one of (app,web), and one of (app,db). `searches` says how often another match was looked for: once for each of the two rows, and once more at the end. `searched` says how many rows were read for all this. One row was taken out, and one came back. Readers of the database see no change.

The second batch removes `calls(log, db)`:

```text
- calls(log,db)      1:(app,log)  4:(web,db)  5:(db,web)  8:(web,web)  9:(db,db)
                     {"matches":6,"searches":8,"searched":27,"out":4,"back":0}  added -  removed (log,db) (app,db) (log,web) (app,web)
```

Now (app,web) stands at 10 and (app,db) at 6. (app,db) has a match from (app,web), but 10 is not lower than 6, so it goes. Then (app,web) goes, because its only other match uses a row that is out. (log,db) and (log,web) go in the same way. At the end nothing brings the four back.

This is the whole test, from [`repair.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/datalog/src/repair.ts). `except` has the rows that a search must not use. For the test, `height` is the height of the row in doubt, and for the question at the end it is infinite:

```ts
const except = { has: (r: Row) => out.has(r) || height < Infinity && heights!.get(r)! >= height };
```

A match that is found under this condition is certain. If none is found, this says only that the numbers do not show one.

## 3. Prolog: memory may go only with a proof

### 3.1 Seeing and keeping are two questions

The store has a counter that grows by one with each change. Every clause contains two numbers, `born` and `died`: the changes that added and removed it. Every call notes the counter when it begins, and it sees a clause if `born <= number of the call < died`. The report on phase 2 describes the same method for Datalog's snapshots. So what a call *sees* is always exact, and it costs one comparison of three numbers.

The memory is a different question. A removed clause can stay in the store for as long as we like, because no new call will see it. But if a program replaces a clause a million times, a million old clauses cannot stay. When can the memory be used again? When no call can come back that still sees the clause.

### 3.2 Readers

A call that leaves a choice point in a predicate of the store is noted as a **reader**, on a stack of its own. The note contains the number of the call, the address of its choice point, and the first word that stands there. If a clause is removed, it is put on the waiting list of the oldest reader that can see it. This is the store at the first answer of `?- calls(app, S), retractall(calls(app, web)).`

```text
calls(app,log)     born 0   died -
calls(app,web)     born 0   died 1
calls(log,db)      born 0   died -
calls(web,db)      born 0   died -
calls(db,web)      born 0   died -
free
call 0 began at 0; waiting for its end: calls(app,web)
```

The clause for `web` was removed by change 1, but its memory is still in use. (`free` is the unused rest of the store.) When call 0 cannot come back any more, the clause goes.

The difficulty is to learn when that is. Prolog has the **cut**, a way to say that no more answers are wanted. `once(G)` uses it: it takes the first answer of G and forgets the rest. A cut removes any number of choice points in one step, by setting the address of the newest choice point back to an older one. It tells nobody. That is why it is fast, and it is also why a reader does not know that its call is over.

### 3.3 The test

A function called `settle` looks at the newest reader. The call is certainly over in two cases:

- The address of its choice point lies above the newest choice point. Then the stack has become shorter, and the choice point is gone.
- The first word at that address is not the one that was noted. Then something else has been written there since.

Otherwise the call may still come back. This is not certain. At the same address there may be something else that has the same first word by accident. (The first word of a choice point is the number of a function, for example 19. A cell for the name with the number 1 is also written as 19.) So `settle` stops at this reader, and its clauses wait.

"I do not know" has a second form here. `settle` runs only when a call of a changing predicate begins, when a clause is removed, or when there is no room for a new one. Between these moments a call may be over, and nobody has asked. In a loop that replaces one clause 1,000 times, I counted what was in the store at the end. There were the five clauses of the program, and one removed clause. It was the last one, and the call that it had waited for was over.

## 4. Two tests in opposite directions

### 4.1 The same form

Next to each other, the two tests have the same form:

| | Datalog, a row in doubt | Prolog, a removed clause |
|---|---|---|
| The question | Does it stay in the table? | Does its memory go? |
| The exact answer needs | a chain of matches down to facts | a look at every choice point |
| The number | the height of the row | the number of the call, and the first word of its choice point |
| Where the number comes from | the order in which rows were added | the order in which calls began |
| "Certain" | it **stays**: there is a match from lower rows | it **goes**: the oldest reader that can see it is over |
| "I do not know" | it goes out, and is asked again at the end | it stays, and is asked again at the next change or call |
| The price of not knowing | work | memory |

The numbers are cheap for the same reason. Neither engine has to search for them. Each number notes an order that exists anyway: rows are made from older rows, and of all open calls the newest one ends first. Such a number can prove something, because the order cannot contain a circle.

```mermaid
flowchart LR
  Q1["Datalog:<br>a row in doubt"] --> T1{"a match from<br>lower rows?"}
  T1 -- "certain" --> S1["the row stays"]
  T1 -- "I do not know" --> O1["the row goes out"] --> A1{"at the end: a match<br>from any row that is in?"}
  A1 -- "yes" --> S1
  A1 -- "no" --> G1["the row is removed"]
  Q2["Prolog:<br>a removed clause"] --> T2{"is its oldest<br>reader over?"}
  T2 -- "certain" --> G2["the memory is free"]
  T2 -- "I do not know" --> W2["the clause waits"] -- "next change or call" --> T2
```

But the bold words in the table are opposite. Datalog is certain when something stays, and Prolog is certain when something goes. Why?

### 4.2 The side that nobody repairs

A test with two results can be wrong in two ways. What matters is what happens afterwards.

**Datalog.** If a row goes out although it should stay, the last step finds a match for it and puts it back. If a row stays although it should go, no later step looks at it again. It is in the result, and in the next batch other rows can rely on it. So "it stays" must be certain.

**Prolog.** If a clause stays although it could go, no call sees it, because each call compares `born` and `died`. It takes up memory until somebody asks again. If a clause goes although a call can still come back to it, the call reads whatever is at the address by then. Nothing can bring the clause back. So "it goes" must be certain.

The rule behind both is this: **write down the two mistakes, and ask for each one who would repair it. The test must be certain against the mistake that nobody repairs.** The words "keep" and "remove" say nothing about it. In a table of results, keeping is the dangerous side. In a memory with readers, removing is.

### 4.3 An experiment

To see both sides, I made four changed engines. Each is the finished code with one line replaced. In one version of each engine the test always answers "certain", and in the other it always answers "I do not know".

For Datalog I took a graph with 100 services and 200 random calls, and removed 40 of the calls, one in each batch. A plain search computed the right rows after each batch.

| Datalog | Rows taken out | Of them came back in the same batch | Rows read | Batches after which rows were wrong |
|---|---:|---:|---:|---:|
| Finished | 5,818 | 3,250 | 63,417 | 0 of 40 |
| Always certain: any other match lets a row stay | 803 | 0 | 11,629 | 33 of 40, up to 1,789 wrong rows |
| Never certain: every row that has lost a match goes out | 25,269 | 22,701 | 240,973 | 0 of 40 |

For Prolog I used the question of the introduction, and a loop. Each turn of the loop asks for one answer with `once/1`, and then replaces the clause that it got. The store was made small, 64 KB, so that a mistake shows soon.

| Prolog | Answers to the question | Removed clauses in the store after 100 turns | After 1,000 turns |
|---|---|---:|---|
| Finished | `log ; web` | 1 | 1 |
| Always certain: every call counts as over | `log ; cache` | 0 | 0 |
| Never certain: no call counts as over | `log ; web` | 100 | the store was full in turn 904: `resource_error(memory)` |

![Three panels. Left, the number of rows in the table uses after each removed call: the finished engine falls from 7,149 to 4,581, the version that is always certain stays above it and ends at 6,346. Middle, the rows read so far: 63,417 for the finished engine and 240,973 for the version that is never certain. Right, the bytes in the Prolog store: the finished engine stays at 432, the version that is never certain grows by 72 bytes per turn until the store of 64 KB is full in turn 904.](_assets/ctk-logic-002-phase-3-both-sides.png)

*Left: always certain, and wrong. Middle and right: never certain, and right, but the cost grows. The version of the left panel has too many rows. The finished engine and the one that is never certain have the right rows in each of the 40 batches.*

The table for Datalog also shows the price of the finished test. More than half of the rows that it takes out come back. For each of them the numbers did not show a proof that existed. This is the cost of a cheap question, and it is accepted because the other way to be right costs much more: on this graph 3.8 times as many rows are read.

A variant without heights is known from the literature as "delete and rederive": take out everything that depends on the lost row, then see what can come back. The ticket measured it on a graph with 1,000 nodes and 2,000 edges, where one removed edge makes about 1,300 of 663,000 rows wrong. That method took out 500,793 rows on average, and needed 8.3 seconds. Computing everything again needed 3.2 seconds. With heights, the median is 0.05 seconds.

### 4.4 A wrong answer can wait

There is one more result of the experiment that the table does not show. I asked the question of the introduction also without its last goal:

```prolog
?- calls(app, S), retractall(calls(app, web)).
```

The version in which every call counts as over gives the memory back too early here, too. The answers were right all the same: `S = log ; S = web`. The memory was free, but nobody had used it for something else, so the old clause was still readable. Only the added clause for `cache` made the mistake visible.

The compiler has an option for tests. It runs a garbage collection at every call, which takes back the memory of values that the program cannot reach any more. It also overwrites each clause that is given back. With this option, the same question ended after the first answer with `out of bounds memory access`. Section 7 comes back to this delay between a mistake and its effect.

## 5. Where no cheap test exists

A value in Prolog is called a **term**. It can be a name, a number, or a structure such as `calls(app, web)`, which has the same form as a fact. Package P5 lets a program take names and other terms apart and make new ones. `atom_chars(P, [c, a, l, l, s])` makes the name `calls` out of five characters. `call(P, app, S)` then calls the predicate with this name. Two questions about taking away follow from this. For one of them there is a rough test, and for the other there is none.

### 5.1 Which predicates may be left out?

The library of the Prolog system has many predicates, and most programs need few of them. So the **linker**, a step in front of the compiler, keeps only what the question can reach. If no goal is made at run time, this is easy: it follows the calls in the text.

`call/3` runs a goal that is a term. The linker cannot know which one it will be. But the name of the predicate must come from somewhere. If the program cannot make names, each name that it can use stands in its text. So the linker keeps the predicates whose names occur there. This is a one-sided test, too: a predicate whose name does not occur is certainly not called.

If the program can make names, this proof is gone. I ran two questions, once with the finished linker, once with a version that ignores the names that are made at run time, and once with a version that always keeps everything:

| Question | Linker | Functions | WebAssembly | Answers |
|---|---|---:|---:|---|
| `calls(app, S)` | finished | 27 | 6,870 bytes | `log ; web` |
| | keeps everything | 653 | 169,684 bytes | `log ; web` |
| `atom_chars(P, [c, a, l, l, s]), call(P, app, S)` | finished | 654 | 170,200 bytes | `log ; web` |
| | ignores new names | 91 | 19,601 bytes | `existence_error(procedure, calls/2)` |

The version in the last line leaves out a predicate that exists, and then says that it does not exist. This mistake cannot be repaired at run time, because the compiler is not there any more. So "it can be left out" must be certain, and if the program makes names, the finished linker leaves out nothing.

The answer is coarse. One goal in the text decides about 150 KB. The report on part A gives the time for such a program: 1.3 seconds until the first answer on a busy laptop, instead of 0.2.

### 5.2 May a name be given back?

Each name has one row in a table. A **cell** is a word of memory that holds a value, and for a name it contains the number of this row. So two names are equal exactly if their cells are equal. A program that makes a million names fills the table.

When may a row be used for another name? When no cell contains its number. Cells with names are in the heap, where terms are built, on the stacks, in the store, and as constants in the compiled code. The garbage collector does not know all these places. There is no small number that would prove for one name that nobody uses it.

So this system always answers "I do not know", and names are never given back. The table has room for 65,536 rows, and the texts have 4 MB. When one of them is full, the program gets a `resource_error(memory)`, which it can catch.

Even this simple rule needed one correction. At first, a full table made `atom_codes/2` fail also for a name that was already in it. The characters are collected at the place where a new name would stand, and there was no room to collect them. Now the last 4 KB are kept free for looking up names. The limit was meant for new names, but it also stopped a question that needs no new row.

## 6. When "I do not know" comes too often

"I do not know" is always allowed, but it costs something each time. If it comes very often, the careful way costs more than the simple one. So there has to be a limit.

### 6.1 Giving up

A chain of 400 nodes is cut in the middle. Half of all paths go, and none of them comes back. The database looks at each of these rows, finds no proof, looks again at the end, and finds nothing. Without a limit this took 3.4 times as long as computing the smaller table from the start.

So the database counts what a repair costs. It counts the rows that it reads, and adds 8 for each search and 8 for each row that it takes out. The sum is doubled, because each step of a repair is slower than a step of a new computation. It compares this with an estimate for starting again. When the repair reaches 60% of the estimate, it gives up, and the group is computed again. On this chain, attempt and restart together then took 1.7 times as long as the restart alone.

With this, there are three levels. A proof is cheapest. Without one, the row is asked again at the end. If there are too many questions, the engine stops asking and uses the method that needs no proof. The last level is slow but always right, so every step before it may give up.

The Prolog engine has no level of this kind. If there is no room for a new clause, `settle` is asked once more. If that does not help, the program gets an error. An exact look at all choice points is not built. It would find more only in the case of the accident of Section 3.3.

### 6.2 A limit holds only for what it counts

In three places a limit was not a limit.

**It was asked too rarely.** In the prototype, the database compared the cost with the limit after it had finished all rows of one height. If all edges of a graph are removed at once, all the work is at the first height. The batch took 11 times as long as starting again, although the limit was set to a tenth. Now each search gets the rest of the budget and stops when it is used up.

**It is compared with an estimate for the wrong table.** The cost of starting again is estimated from the table before the batch. If a batch removes half of all edges of a random graph with 300 nodes, the new table is much smaller, and starting again would take only 28 ms. The repair uses up a budget that belongs to the old table, and the batch takes 231 ms, 8.3 times as long. If all edges are removed, it is 14.7 times. The cost of the new table is not known before it has been computed, so the finished database still has this weakness. On the branch of phase 4 the work is counted earlier, as soon as it is certain to come. On a laptop, removing all edges then took 3 to 4 times as long as starting again ([246a1f5](https://github.com/go-go-golems/compiler-toolkit/commit/246a1f5a1aa1d578b02c23dc7729fb99274a3d05)).

**It counts entries where nothing is entered.** Prolog's comparison of two terms goes through their arguments. It keeps a list of what is still to do, and a full list is an error that a program can catch. A term can contain itself, since `X = f(X)` is not checked. The comment in the code promised that comparing two such terms ends with this error. But the last argument is not put on the list, because the comparison can go on with it directly. So the promise depends on the position:

```text
?- X = f(X, a), Y = f(Y, a), X = Y.
   uncaught error: resource_error(memory)
?- X = f(X), Y = f(Y), X = Y.
   stopped after 5 s
```

The second question never ends. (I stopped it after 5 seconds.) The standard leaves open what happens with terms that contain themselves, so the comment and the manual were corrected, not the code.

In all three cases there was a limit, and the code asked it. What failed was the sentence that goes with it: "so this cannot take longer than that". Such a sentence is true only if everything that can grow is counted, if the count is asked while it grows, and if it is compared with the right thing.

## 7. First decide, then destroy

A test that can say "I do not know", and a limit that can say "stop", have a consequence for the order of steps. As long as the decision is open, nothing may be destroyed that is needed for the other decision. Each package has such a place.

**A repair is a plan.** The function `retract` in `repair.ts` changes no table. It returns a list of rows to take out and a list of rows to put back. If it gives up, there is nothing to undo.

**A failed batch keeps its heights.** A batch can also fail as a whole, for example because a rule adds up a value that is not a number. Then the rows are put back from an undo list. The heights of removed rows are deleted only when the entire batch has succeeded.

**A new clause is complete before it is visible.** `assertz/1` can fail, because the store is full. So it first makes the copy and takes the memory. Only then does it change the predicate.

**A removed clause is marked before others are given back.** `retract/1` may be asked to remove a clause that somebody else has removed already. It has to look at `died` first, and call `settle` afterwards. In the other order, `settle` may give back exactly this clause, and then `died` is read from free memory.

Breaking such a rule shows late. For three of the four, somebody broke the rule on purpose and looked at what the tests saw. Some of these tests are fixed. Others make **random programs** and compare the answers with those of another implementation.

| Broken rule | What happens at once | When it becomes visible |
|---|---|---|
| Heights are deleted before the batch has succeeded | The rows are right. Some have no height | One test sees it, which reads the heights after a failed batch |
| A full store is noticed only after the predicate has changed | Nothing, if there is room | One test with a full store. 200 random programs did not see it |
| `settle` runs before `died` is read | The right number is read, because free memory still has its old content | Only if free memory is overwritten: the sixth random program with this option |

So the option that overwrites free memory changes the program under test on purpose. It turns a mistake that shows much later, or never, into one that shows at once. For heights the same is done by a test that reads all of them after each batch, and looks for a match from lower rows.

## 8. Two halves that are both right

The two parts of the Prolog package were built at the same time, on two branches, by two authors. Part A had the names and the built-in predicates. Part B had the store. Each passed its own tests. When they were put together, four mistakes became possible that neither half could have had alone.

### 8.1 A name that remembers too much

The store has an entry for each row of the table of names. It says whether a predicate with this name exists, and where its first clause is. This question makes a name that its text does not contain, asks whether the predicate exists, and then adds a clause to it:

```prolog
?- atom_concat(calls_, v2, N), G =.. [N, app, cache],
   catch(( call(G), Before = known ), error(Before, _), true),
   assertz(G), findall(S, call(N, app, S), After).
```

`=..` builds the term `calls_v2(app, cache)` from a list. `catch/3` runs a goal, and if there is an error, it puts the reason into `Before`. `findall/3` collects all answers in a list. A compiled question can run several times, and each run begins with the facts of the program text. So each run should say that `calls_v2/2` does not exist at first. I ran it three times in one engine. The second version lacks one line of the merged code, which writes zeros into some of the entries:

```text
finished
run 1: 312 -> 314 rows of names; Before = existence_error(procedure,calls_v2/2), After = [cache]
run 2: 314 -> 314 rows of names; Before = existence_error(procedure,calls_v2/2), After = [cache]
run 3: 314 -> 314 rows of names; Before = existence_error(procedure,calls_v2/2), After = [cache]

without the zeros
run 1: 312 -> 314 rows of names; Before = existence_error(procedure,calls_v2/2), After = [cache]
run 2: 314 -> 314 rows of names; no answer
run 3: 314 -> 314 rows of names; no answer
```

The names stay in the table after the first run, because names are never given back (Section 5.2). In part A this is harmless, since a name knows nothing except its characters. In part B, a run gets a fresh copy of the store, and this was complete, since no names were added while a program ran. Together, the entry for `calls_v2/2` survives in a place that no fresh copy covers. It says that the predicate exists, and points to a clause that does not. The missing line writes zeros over the entries of such names when a run begins.

### 8.2 The other three

| True in part A | True in part B | Together |
|---|---|---|
| When the code for arithmetic is made, all functions that the program uses, such as `max`, are known | The clauses of the store are data, so they can be written at the end, when all code is ready | `max` occurs only in a clause of the store, and the code for arithmetic does not know it |
| Nobody else has helpers with the names `'$atom'/1` and `'$name'/2` | The same | Two helpers of each name with different meanings. They stand in different lines, so the version control reports no conflict |
| If the tests put the table of names back before each question, nothing of the last question is left | What the store knows about a name stands in another area of memory | The tests put back one area and not the other. The same question, asked four times, had the right answer once, and then no answer three times, on two of the three engines |

The last mistake was only in the test code, but it is the same one as in 8.1, one level higher. The line that repairs 8.1 finds the entries by comparing the number of rows with the number in the program text. The tests had reset this number.

### 8.3 What found them

No random program found any of the four, and none could have. The random programs of part B never make names, and those of part A never change clauses. The generator of each half knows only its half.

They were found in other ways. The design of part B had a section with all places where the two halves would touch. It was right about the places, wrong about what happens at one of them, and two were missing. The author then read the whole difference between part A and the merged code, also where the version control had reported no conflict. One leftover was found by the type checker. The mistake in the test code was found because the reviewer asked: does anything of one question stay behind for the next one? (The **reviewer** plans the packages of the roadmap, and reads and checks each of them.)

Even a test that was written for one of these mistakes did not see it at first. The program for `max` had no clause that changes, so it had no store, and the mistake could not happen. The author added such a clause. The test still passed with the mistake, because another clause in the same program contained `=..`, and with it the code for arithmetic gets all functions. Only in a program of its own did the test do what it was for. This was noticed only because the mistake had been planted again to try the test.

An assumption of this kind is not written anywhere, since it is true when the code is written. "A name has no state." "No name appears while a program runs." The question for a merge is therefore not only which lines both have changed. For each half, one has to ask what it adds that can now happen at a time, or exist in a place, that the other half believes to be empty.

## 9. What the checks could see

A **planted mistake** is a change that makes the code wrong on purpose. The tests run on it, and somebody looks at whether they notice. All packages of this phase used this method on their own tests. The reviewer used it on their own check scripts as well.

### 9.1 One side is invisible

For the store, 25 changes were planted. Six of them change the moment at which memory is given back:

| Planted in the store | Direction | Seen by up to 200 random programs |
|---|---|---|
| A removed clause goes at once, whoever reads it | too early | yes |
| It waits for the newest reader, not for the oldest | too early | yes |
| A call that began at the change right after the clause was added is not counted | too early | yes |
| A reader is over as soon as its choice point is the newest one | too early | yes |
| Only the address of the choice point is compared, not the word there | too late | no |
| The search for the oldest reader goes too far | too late | no |

The random programs compare answers with a second implementation. They saw the four mistakes on the side that must be certain, and neither of the two on the other side. The second half of this is no accident. "I do not know" is always allowed, so the answers stay right whenever a test says it too often. The two mistakes in the last lines were found by tests that read the memory of the store, or that run in a store that is too small for clauses that stay.

The first half is not guaranteed. A seventh change let a predicate keep the address of a clause whose memory is given back later. That is a mistake on the dangerous side, and 200 random programs did not show it. A test written for this case does. So comparing results *can* find mistakes on the certain side, if a program reaches them. On the other side it cannot, however many programs run.

Datalog shows the same. In the prototype, 44 mistakes were planted, and 39 were noticed at first. Of the five others, one only caused more work, and two concerned the limit, which changes only work, too. The last two needed a batch that only adds facts and fails, and then a removal. The generator had put a removal into almost every batch. For 23 of the 39 that were noticed, the first differences that the check printed were only about heights or numbers of matches, not about rows. The heights are wrong at once, and a row is wrong only when a later batch relies on a wrong height. So a test that compares only rows sees such a mistake later, or not at all.

This gives a rule for tests of such engines. For the side that must be certain, compare results. For the other side, results say nothing, and one has to check the cost: count the work, read the memory, or make the memory small.

### 9.2 The engine repairs the mistake

The reviewer had written scripts of their own that compare both engines with simple programs in JavaScript. All of them had run without a difference. Then mistakes were planted, 37 in the first trial:

| Script compares | Planted | Noticed | Not noticed | Refused by the compiler's own checks | Not planted, because the text to change was not found |
|---|---:|---:|---:|---:|---:|
| Errors and long runs | 9 | 4 | 3 | 0 | 2 |
| Errors in `findall/3` | 3 | 3 | 0 | 0 | 0 |
| Built-in predicates | 8 | 4 | 2 | 1 | 1 |
| Graphs with removals, in the database | 3 | 1 | 1 | 0 | 1 |
| The same, in linear memory (phase 4) | 7 | 3 | 3 | 0 | 1 |
| Sums and counts (phase 4) | 7 | 7 | 0 | 0 | 0 |
| **All** | **37** | **22** | **9** | **1** | **5** |

The fourth and fifth line surprise most. They belong to one script, which had compared thousands of batches before. Of the 8 mistakes that were really planted for it, it missed 4.

The reason was the size of its graphs. They had 30 nodes and more. In a graph like this nearly every row has several reasons to stay, so, as the diary says, "a wrong step was made good by another one". For example, if the code overlooks that a row has lost a match, this has no effect as long as the row has a second one. Now half of the graphs have 6 to 17 nodes, where many rows hang on a single match, and there are rules in which two relations lose rows in the same batch.

The script for built-in predicates compared the written form of the results. If a mistake makes a name twice, there are two rows with the same characters. Written down, they look the same. The script now asks the engine itself whether the two are equal.

After these changes, 31 of 39 mistakes are noticed. Eight are not, and five of them belong to the script for errors and long runs, which was not changed. For six of the eight the diary names another test that sees them, for example the random programs of the app with a collection at every call. A seventh is seen by the script for sums. That is why the long random runs are part of the full check, and not only these scripts.

### 9.3 A check that looks where nothing can happen

Another script of the reviewer tests clauses that change. Its first version ran without a difference. Then the most obvious mistake was planted: a removed clause is gone at once, also for calls that are reading. 88 random goals did not show it.

The library looks for the next clause before it uses the present one. If the next clause is removed while a call reads, the call has it in hand already. Only the removal of a clause further down makes a difference, and the random goals hardly ever did that. After the script had goals that change the predicate they are reading, all four planted mistakes were seen within three rounds.

The random programs of part B had a gap of this kind, too. `?- p(X), retractall(p(_)).` had no answer at one point, instead of all of them. The linker had left out the predicate `true/0`, because no text mentions it. It is the body of every fact in the store. No random program showed this. The generator puts a `catch(…, G, true)` around each question, and so each program did mention `true`.

In both cases the check was right about everything it looked at. A frame that is the same in every random program, or a step that the engine always takes first, removes some states from the test, and the count of programs does not show it.

### 9.4 Planted mistakes that are none

The method has its own mistakes, and all of them look like success.

- **The change does not compile.** The compiler has a check of its own for the code that it generates. If it refuses the change, every test "notices" it. This happened to three rows in the first table for the store, to one of 11 mistakes in part A, and to one in the reviewer's trial. The last is the column of its own above.
- **The change is not there.** The code had been edited since, and the text to replace did not exist any more. The reviewer's script tests this and reports it, five times in the first trial. Otherwise the correct code would have run.
- **Something else stopped the test.** On a busy laptop, three rows of the first table for the store were counted as noticed because a time limit had ended them.
- **The change is no mistake.** One planted change was seen by nothing. It turned out that the code it removed was not needed. The readers that it cleaned up would have been found by the next `settle`. The code is gone now.

So a planted mistake counts only if the unchanged code passes the same test under the same conditions, and if the changed code compiles. The scripts now check both.

## 10. The numbers, and what they do not show

The roadmap had three conditions for the end of this phase:

| Condition | Result |
|---|---|
| Removing one edge from a graph with 1,000 nodes is at least 10 times faster | 3,059 ms before, 48.7 ms now: 63 times, in the median of ten removals |
| 180 of the 210 questions from the Prolog standard have the right outcome | 187. After phase 2 it was 132 |
| A clause can be added and removed a million times at constant cost | 158 ns for a change in the first 100,000, and 155 ns in the last, as machine code |

These are other effects of the phase:

| | Before phase 3 | After |
|---|---:|---:|
| Datalog: one more closed node, 20,000 nodes and 60,000 edges | 77.1 ms | 0.20 ms |
| Datalog: one weighted edge less, 20,000 nodes and 100,000 edges, shortest distances | 334 ms | 0.14 ms |
| Tests of the Datalog app | 75 | 83 |
| Tests of the Prolog app | 101 | 130 (122 in the second run, with internal checks) |
| Lines in the two apps, tests included | | +3,851 -728 |
| Changes for this phase in `packages/`, the shared compiler | | none |

The first line is about a program with negation: `reach(Y) :- reach(X), edge(X, Y), not closed(Y).` One more fact in `closed` takes rows away from `reach`. Before, `reach` was computed again. Now this is a removal like any other.

These limits belong to the numbers:

- **The full check came after this report.** The numbers of tests are those that the configuration expects at this revision. The last complete run on a laptop had 128 Prolog tests, and two were added after it. What is known about the runs on two machines stands at the beginning, under Status.
- **The median hides the first removal.** It took 457 ms, because the heights and some indexes are made then. The mean of the ten is 98.9 ms. After the first removal, heights take about 44 bytes per row.
- **Batches that remove much are slower than before.** For 10% of the edges of the graph in Section 6.2 it is 1.8 times, and for all of them 14.7 times.
- **A stored clause is slower than a compiled one.** Reversing a list of 30 elements takes 1.9 µs with compiled clauses and 31 µs if the same clauses are in the store.
- **Some programs that use nothing new became slower.** After part A, the program `tak` needed 8% more time as machine code and 20% more as WebAssembly, but fewer instructions than before. So it does not do more work. Where the functions stand in memory may explain it, but this was not tested.
- **"No difference" is a statement about the programs that ran.** For Datalog, the reviewer's script compared 18,312 batches on 307 databases. For clauses that change, it was 624 goals. Section 9 says what such numbers can hide.
- **My experiment in Section 4 is small.** It has one graph and one loop. It shows the direction of the two mistakes, and not typical factors.

## 11. What leads to phase 4

- **Removals in linear memory, and `count` and `sum`** (CTK-DATALOG-005). The compiled Datalog engine never changes a row that somebody may be reading. A removed row therefore gets a number that makes it invalid for later versions only. A sum needs something new: each lost match has to be subtracted exactly once. There, neither side of a test may be uncertain. Both parts are finished on a branch of their own and have reports, on [[PROJECT REPORT - CTK-DATALOG-005 Part A - Taking a row out of a table that nobody may change|removals]] and on [[PROJECT REPORT - CTK-DATALOG-005 Part B - Counting every match exactly once|sums]].
- **Tables** (CTK-PROLOG-004). A Prolog predicate can remember its answers, so that `uses/2`, written as in Datalog, ends also in a circle of calls.
- **Goals that wait** (CTK-PROLOG-005). `freeze(X, G)` runs G as soon as X gets a value. This breaks an assumption of part B. When `retract/1` takes the last clause that fits, it notes no reader, because nothing can run between reading the clause and removing it. With goals that wait, something can. If that goal removes the same clause, its memory is used again, and `retract/1` removes another clause. The reviewer found this while reading the design. It has the form of Section 8: each package is right alone.
- **The full check** of phases 2 and 3, and then the pull request. Both are done (see Status at the beginning).

## 12. What to keep in mind

- If the exact answer is too expensive, use a test that is certain on one side. Write down the two possible mistakes, and who would repair each. The test must be certain against the one that nobody repairs.
- A good number for such a test notes an order that exists anyway. It costs nothing to compute, and an order has no circles.
- If there is no cheap test, "I do not know" for everything is a correct engine. Say what it costs, and give it a limit with an error that a program can catch.
- For each limit, ask two questions. What can grow without being counted? Where can the work go on without the limit being asked?
- Destroy nothing before the decision is made. A mistake of this kind shows only when the memory is used again, so let the tests overwrite what is free.
- Comparing results can find mistakes on the certain side only. For the other side, measure work and memory.
- When two halves are joined, ask of each what it believes to be empty, constant or finished. The other half may have changed that.

## Source and experiment guide

The links point to revision `2f7cc4f`. The state of the Datalog code before this phase is `a73b5b4`, and that of the Prolog code is `8bd2c17`.

- Datalog: [`repair.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/datalog/src/repair.ts) decides which rows go. [`incremental.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/datalog/src/incremental.ts) has the batches, the limit and the undo list, and [`execute.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/datalog/src/execute.ts) gives new rows their heights.
- Prolog: [`store.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/prolog/src/store.ts) has the clauses that change, the readers, `$settle` and `$erase`. [`link.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/prolog/src/link.ts) decides what is compiled. [`names.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/prolog/src/names.ts) has the table of names, [`walk.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/prolog/src/walk.ts) the comparison of terms, and [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/apps/prolog/src/library.ts) the predicates that are written in Prolog.
- The plan is in the [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) and its [work packages](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/reference/01-work-packages.md): D5, P5 and P6. The reviews are steps 14 to 26 of the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/log/01-roadmap-diary.md). The designs are the guides on [removing facts](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/design-doc/01-datalog-removing-facts-by-height-design-and-implementation-guide.md) and on [clauses that change](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/design-doc/02-clauses-that-change-design-and-implementation-guide.md).
- To run the script of this report, make a worktree at `2f7cc4f` with its `node_modules`, and then `node --conditions=ctk-source --stack-size=4000 _assets/ctk-logic-002-phase-3-example.mjs WORKTREE`. It makes the changed engines in a temporary folder and prints which text it replaces if that is not found exactly once.

| Numbers | Script | Output |
|---|---|---|
| Both examples, the changed engines, sizes of programs, three runs in one engine, terms that contain themselves (Introduction, 2 to 5, 6.2, 8.1) | [`…-example.mjs`](_assets/ctk-logic-002-phase-3-example.mjs) | [`…-example.txt`](_assets/ctk-logic-002-phase-3-example.txt) |
| The figure | [`…-figures.py`](_assets/ctk-logic-002-phase-3-figures.py) | drawn from this output |
| Method without heights (4.3) | [`08-on-uu.sh`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/08-on-uu.sh), with the prototype | [`03-uu-variants-of-heights.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/03-uu-variants-of-heights.md) |
| Chain, half and all of the edges, one edge less, closed nodes (4.3, 6, 10) | [`08-on-uu.sh`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/08-on-uu.sh) | [`07-uu-the-app-before-and-after.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/07-uu-the-app-before-and-after.md) |
| 11 times with a limit of a tenth (6.2) | - | step 3 of the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/log/01-diary.md) of CTK-DATALOG-004. No output is stored |
| Planted mistakes, Datalog (7, 9.1) | [`11-mistakes.py`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/11-mistakes.py), [`13-mistakes-in-the-app.py`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/13-mistakes-in-the-app.py) | [prototype](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/05-mistakes-before-the-generator-was-changed.txt), [finished code](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/09-mistakes-in-the-app.txt) |
| Planted mistakes, Prolog (7, 9.1, 9.4) | [`04-planted-mistakes.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/scripts/04-planted-mistakes.mjs), [`34-planted-mistakes.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/scripts/34-planted-mistakes.ts) | [part A](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/sources/04-planted-mistakes.txt), [part B](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/sources/34-planted-mistakes.txt) |
| The merge (8) | - | steps 6 and 7 of the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/log/02-diary-of-part-b.md) of part B |
| The reviewer's scripts tried with planted mistakes (9.2) | [`15-do-the-checks-notice.py`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/15-do-the-checks-notice.py) | [`14-do-the-checks-notice.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/14-do-the-checks-notice.md) |
| The reviewer's comparisons (9.3, 10) | [`11-larger-graphs-with-removals.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/11-larger-graphs-with-removals.mjs), [`14-changing-clauses-beside-a-model.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/14-changing-clauses-beside-a-model.mjs) | [removals](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/10-removals-finished.txt), [clauses](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/13-changing-clauses-beside-a-model.txt) |
| Times of changes and of stored clauses (10) | [`32-speed.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/scripts/32-speed.ts) | [`prolog-003-merged.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/sources/prolog-003-merged.md) |
| Times and instructions after part A (10) | [`05-speed.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/scripts/05-speed.ts) | [`prolog-003-speed.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/sources/prolog-003-speed.md), [`05-instructions.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/sources/05-instructions.txt) |
| Tests | `npm test -w apps/datalog`, `npm test -w apps/prolog` | the diaries of the tickets, and [`10-suites-packages.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2f7cc4f39d24760303e75404b95a7173110f62e4/.gate.d/10-suites-packages.ts). I did not run them again |
| Lines (10) | `git diff --shortstat a73b5b4..2f7cc4f -- apps/datalog`, `git diff --shortstat 8bd2c17..2f7cc4f -- apps/prolog` | counted for this report |
