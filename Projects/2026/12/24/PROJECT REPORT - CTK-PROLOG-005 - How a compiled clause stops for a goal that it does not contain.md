---
title: "How a compiled clause stops for a goal that it does not contain"
aliases:
  - CTK-PROLOG-005 report
  - freeze, dif and when in a compiled Prolog
tags: [project, project-report, compiler-toolkit, compilers, prolog, logic-programming, coroutines, webassembly, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/prolog-005
tickets: [CTK-PROLOG-005, CTK-LOGIC-002]
revision: "2b880f260202e1004b3dec7d5b9398c360e77354"
---

# How a compiled clause stops for a goal that it does not contain

This is a small Prolog program with a query:

```prolog
step(N, X) :- X is N + 1, !, note(N, X).
step(N, N).
note(_, _).

?- freeze(X, X =\= 5), step(4, X).
```

`X =\= 5` says that X is not 5. Without a value for X it is an error. `freeze/2` lets it wait: the goal runs as soon as X gets a value. Then `step(4, X)` is called. Its first clause computes `X = 5`. Now the goal runs and fails, so the first clause was wrong. The second clause gives `X = 4`, the goal holds, and that is the answer.

This works only if the goal runs at the right moment. Behind the `is` comes a cut, written `!`. It says that this clause is the right one, and it removes the way back to the second clause. If the goal runs behind the cut, the query has no answer.

The clause `step/2` was compiled to a function. Nothing in its text says that a goal may run in the middle of it, and the compiler does not know which goal it will be. It can be long, have several solutions, throw an error, or need more memory than there is. This report explains how the Prolog compiler of [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) stops a function at such a place and goes on later, and why programs without `freeze/2` do not pay for it.

> [!summary] The argument in five steps
> - A variable with goals is a small record in memory. Its cell contains its own address in a marked form, and this word stands nowhere else.
> - Giving such a variable a value writes one word on the trail and sets a register. Which goals have to run is read from the trail afterwards.
> - A place where goals may have to run is treated as a call. What the rest of the clause needs goes into an environment, and a second function goes on with the rest. So failure, several solutions, errors and garbage collection work there without any new code.
> - A waiting goal is written such that it can simply be run again. This replaces all code that would have to join or repair lists of goals.
> - Whether the test for woken goals stands at every place that needs it is counted by the compiler while it emits code. A place that was forgotten does not lose a goal, it only delays it, and most programs do not show that.

The report covers the ticket `CTK-PROLOG-005` at [revision 2b880f2](https://github.com/go-go-golems/compiler-toolkit/tree/2b880f260202e1004b3dec7d5b9398c360e77354). It repeats what it needs of [[PROJECT REPORT - CTK-PROLOG-002 - What a Prolog program still needs when its memory is taken back]] and [[PROJECT REPORT - CTK-PROLOG-003 Part B - Which calls can still read a removed clause]]. You should be able to read program code. The memory contents were printed by the finished code; the sources are listed at the end.

## 1. When a goal may run

### 1.1 Four predicates

| Predicate | What it does |
|---|---|
| `freeze(X, G)` | runs `G` now if X has a value, and otherwise when it gets one |
| `dif(X, Y)` | the two terms never become equal; a step that would make them equal fails |
| `when(C, G)` | runs `G` when the condition holds: `nonvar(X)`, `ground(T)`, `?=(X, Y)`, and these with `,` and `;` |
| `frozen(T, G)` | `G` is the conjunction of the goals that wait for variables of `T` |

With them a test can stand in front of the search that it restricts. Eight queens can be placed on a board first and tested then. Or all tests are stated first, and each one runs as soon as the two queens in it have a place. The second program is the same in all other clauses, and it is about four times as fast here (Section 7).

### 1.2 Three possible moments

A machine for Prolog tries the clauses of a predicate in order. If others are left, it makes a **choice point**, a record of the state with the clauses that are left. To fail means to go back to the newest choice point. A cut removes choice points.

- **At the binding itself** is too early. In a clause head such as `p(X, f(Y))`, the first argument has been compared and the second one has not. The machine is in the middle of a sequence of instructions, with addresses in registers.
- **At the next call** would be easy, because a call is a place where everything that is needed is in memory anyway. It is too late: in the example the cut comes first.
- **Behind the head, and behind each goal in the clause that has given a value**, is right. The head is complete then, and no cut has run.

The third one is what this compiler does. "Goal" means here a goal that is compiled to instructions within the function, like `=/2` and `is/2`. The conditional `( X = 1 -> A ; B )` needs no rule of its own. The compiler makes a predicate with two clauses from it, and the first one is `h :- X = 1, !, A`. So a goal that X wakes runs in front of this cut. It belongs to the condition, and if it fails, B runs.

## 2. A variable that carries goals

### 2.1 One word with its own address

A value is a word of 32 bits. The two lowest bits say what it is. `00` is a reference to another cell, `01` a structure, `10` a list and `11` a constant. A variable without a value is a cell that refers to itself. To find the value of a term, `deref` follows references until it comes to something else or to a cell that refers to itself.

A variable with goals is the second cell of a block of four. This is the memory of the example when the goal runs for the first time. In this version the goal is `( write(X), X =\= 5 )`, because the run pauses for output and the memory can be read then:

```text
    0   ref 52         X, the variable of the query
    4   ,/2            the goal of the program: ( write(X), X =\= 5 )
    8   str 16
   12   str 24
   16   write/1
   20   ref 0
   24   =\=/2
   28   ref 0
   32   5
   36   $freeze/2      the goal that waits: '$freeze'(X, Goal)
   40   ref 0
   44   str 4
   48   $woken/3       the record
   52   5              the variable; it contained `var 52` until now
   56   str 36         its goals
   60   []             the next record that was woken with it
```

`var 52` stands for the word `52 << 2 | 15`. The bits `1111` were still free among the constants. So the variable at 52 without a value contains its own address as a constant.

This word stands **only in its own cell**. Everywhere else the variable is an ordinary reference to 52. That matters because values are copied: into arguments, into structures, into saved state. If the word itself were copied, a copy would go on saying "no value" after the variable has got one, because nobody follows a constant. With the reference, only the end of the chain has two forms:

```text
deref(x):   y = the cell at x
            y == x               a plain variable
            y == x << 2 | 15     a variable with goals; the result is x in both cases
            y is no reference    a value
            otherwise go on with y
```

All code that asks "is this a variable?" gets the same answer as before, and most of the compiler did not have to be changed. The original plan of the project had the other form, in which `deref` returns the marked word. The reason above excludes it.

### 2.2 More goals, and two variables

A second goal for the same variable is added by writing `'$and'(Old, New)` into the goals cell. So the goals keep their order.

If a plain variable and one with goals become equal, the plain one refers to the other. If both have goals, the younger one refers to the older one, and **the goals of the younger one run**. This looks wrong, because no variable has got a value. But each goal decides for itself what to do. `'$freeze'(X, G)` finds that X still has no value and waits again, now with the older variable. `dif(X, Y)` with these two variables finds that they are equal, and fails. So there is no code that joins two lists of goals, and `dif/2` is asked at the only moment at which its answer can change.

## 3. Going back

When a goal fails, all values given since the newest choice point have to be taken away. The **trail** lists them: each entry is the address of a cell. Now there are three things to undo. An address is a multiple of four, so its two lowest bits can say which one it is:

| Entry | What happened | How it is undone |
|---|---|---|
| `r` | a plain variable got a value | the cell refers to itself again |
| `p \| 1` | a variable with goals got a value | the cell contains `var p` again, and the link to the next record is `[]` |
| `q \| 2` | a goal was added at q | the cell gets the first argument of the `'$and'` in it |

The third line is where one would expect the old content in the entry. The textbook on which this system is based stores it there. An entry then has two words, and the old content can be the only reference to some goals, so the garbage collector has to follow it. It is not necessary here. A goals cell changes in one way only, by a new `'$and'` around its old content. So the old content can be read from the present one.

An entry `p | 1` has a second use. The register `woken` contains the address of the first such entry since goals ran last, or 0. The entries from there to the top of the trail are the variables whose goals have to run, in the order in which they got their values. So at the moment when a value is given, the code writes only the value, one entry and the register. It needs no memory for a list, and no loop. This is the reason why the entry is always written, also for a variable that is younger than the newest choice point. For a plain variable this is the case in which the entry is left out.

In the example, the trail contains exactly one entry when the goal runs: `52 | 1`.

## 4. Out of the clause and back

### 4.1 A place like a call

The project's plan was to write the rest of the clause as a term, and to run this term behind the woken goals. That does not work for every clause. The rest can contain a goal that exists only as instructions of the library, a predicate that the compiler has made for an `->`, or the address of a choice point for a cut. None of these has a name that a term could contain. The rest would also be interpreted, and not compiled.

But the compiler has always been able to leave a clause in the middle. At each call `p(X)` in a clause, the function ends. In front of the call it writes an **environment**: the variables that the rest of the clause needs. A register says which function goes on with the rest. The called predicate jumps there when it has succeeded.

A place at which goals may have to run is treated in the same way, although the text of the clause contains no call there:

```text
behind `X is N + 1`:

    woken == 0  ------------------------->  go on with the cut
        |
        | otherwise
        v
    write an environment:   N,  X,  the choice point that the cut goes back to
    the function that goes on is  "step/2 1.0@1"
    link the woken records, set woken to 0
    jump to '$wake'(records)

function "step/2 1.0@1":
    load N, X and the choice point;  the environment is given up
    cut,  note(N, X)
```

`"step/2 1.0@1"` is the name in the compiled program: clause 1, the part in front of the first call, goal 1.

### 4.2 What follows without new code

The rest follows from the fact that this is an ordinary call:

- **The goal fails.** The run goes back to the newest choice point, here to the second clause of `step/2`. The environment lies above everything that this choice point protects, so it is gone.
- **It has several solutions.** Its choice points protect the environment. To go back into the goal means that the function `@1` is entered once more. The cut behind it removes these choice points, because the address in the environment is older.
- **It throws an error.** The machine looks for a `catch/3` along the chain of environments, and the one of the clause is in this chain.
- **It needs memory.** Each predicate begins with a test of the free memory, and `'$wake'` is one. The collector finds what the clause still needs in the environment. A table describes it, as for every other environment.

If nothing is left of the clause, not even an environment is written. The second clause of the example, `step(N, N)`, jumps to `'$wake'`, and behind the goals the run goes on with the caller.

### 4.3 How much code this is

A clause with n unifications has n such places. If each second function contained all of the rest, the code would grow with n². So a function `@j` contains only the goals up to the next place at which goals may run. There it always writes an environment and jumps, to `'$wake'` or directly to the next function. This path is slower than the clause itself. But it is taken only after goals have run, and running a goal costs much more than a few words of memory.

### 4.4 Which places

The compiler does not have a list of goals that can give a value. All code that gives one is emitted by one method, or it is a call of one of a few functions. Both increase a counter in the compiler. If the counter behind a goal differs from the one in front of it, the test is emitted. A head such as `p(X, Y)` with two different variables gives no value, so there is no test. `N1 is N - 1` with a new variable `N1` has none either.

## 5. The collector

The garbage collector marks what the run can still read, and slides it together. A record is an ordinary structure, so most of the collector did not change. Three questions were new.

**Who needs the goals?** Whoever can read a variable without a value also needs its goals, because it can give the variable a value. So a reference to `var p` marks the whole record. If the variable has a value, a reference needs only this value. The goals that have run are given up. A producer and a consumer that wait for each other over a list of 200,000 elements run in a small heap for this reason, and a test checks that.

**What does an older choice point need?** If the variable got its value behind a choice point, going back turns it into a variable with goals again. So an entry `p | 1` that is kept marks the whole record, too, although at present nobody can reach the goals.

**What if nobody younger can reach the cell?** Then the value will not be read by anything before the run goes back. The collector undoes it immediately, and the entry can go. This existed for plain variables. For an entry `q | 2` it means that the newest goal is taken out of the list before the older choice point is looked at. So the goal's memory is given up if nothing else needs it.

## 6. The library

### 6.1 `dif/2` waits for the first equation

`dif(f(A, B), f(1, 2))` cannot be decided. A function of the machine unifies the two terms, looks at the first variable that got a value, and undoes everything. The result is "equal", "can never be equal", or one equation, here `A = 1`. The goal waits for the variables of this equation only. As long as A has no value, the terms can still become different, and nothing else has to be asked. If A becomes 1, the goal is woken, finds the next equation, `B = 2`, and waits for B.

An equation can have two variables, and then the goal waits with both. The first one that gets a value wakes it, and it waits again as a new goal. The old goal is still in the list of the other variable. A term `'$dif'(D, X, Y)` has a first argument that gets a value when it has run, so the old one does nothing. Without it the number of goals could double with each pair of variables that become equal.

`when(?=(X, Y), G)` looks similar and is different. `?=` holds if the terms are equal or can never be. `?=(f(A, B), f(1, 2))` is decided when B becomes 3, whatever happens to A. So it is not enough to wait for the first equation. My first design had this mistake.

### 6.2 What is left at the end

```prolog
?- dif(X, 1), X = f(Y), dif(Y, 2).
X = f(Y), dif(Y, 2)
```

The first `dif/2` is decided, the second one is not. The answer holds only under this condition, so the condition belongs to the answer. The host reads the records of all variables that the answer contains, and of those in the goals that it finds there.

### 6.3 An address and a number

Clauses that change were built by somebody else at the same time. `retract(p(X))` finds a clause, unifies it with the argument and removes it. Nothing could run between the last two steps, so the address of the clause was safe. With waiting goals something can:

```prolog
:- dynamic([p/1, q/1]).
p(1).

?- freeze(X, ( retract(p(1)), assertz(q(1)) )), retract(p(X)).
```

The outer `retract/1` has the address of `p(1)`. The woken goal removes `p(1)`, its memory is free, and `q(1)` gets the same address. Then the outer one removes what is at this address. It is the wrong clause, and nothing reports an error.

An address says where something is, and not what it is. The store counts all changes, and each clause notes the number at which it was added. So `retract/1` notes the number when it begins. Before it removes the clause, it compares. If nothing has changed since, the clause is the right one. Otherwise the address must be in the list of `p/1`, and the clause there must be older than the noted number. The reviewer found this case by reading the two designs side by side, before the two parts had been in one program.

## 7. What it costs

**Programs that name none of the four predicates** contain nothing of all this. The functions of the seven programs of the benchmark are the same as before, byte for byte. Each program has one more global variable, which nobody reads. There is one price that is not paid in time: a program that makes names while it runs, for example with `atom_codes/2`, could make the name `freeze`. It does not find the predicate then, and gets an error. Otherwise every program with such names would pay.

**Programs in which goals can wait, but none does,** pay for the tests. The seven programs were compiled once more with one additional clause that contains `freeze/2`:

| Program | Native, µs | with the tests | Ratio | WebAssembly, µs | with the tests | Ratio |
|---|---:|---:|---:|---:|---:|---:|
| nrev | 1.69 | 1.89 | 1.12 | 2.05 | 2.41 | 1.17 |
| tak | 602 | 581 | 0.97 | 994 | 1070 | 1.08 |
| qsort | 3.30 | 3.42 | 1.03 | 4.19 | 4.83 | 1.15 |
| queens | 381 | 398 | 1.05 | 556 | 586 | 1.05 |
| deriv | 0.651 | 0.663 | 1.02 | 0.889 | 0.989 | 1.11 |
| zebra | 516 | 495 | 0.96 | 594 | 633 | 1.06 |
| primes | 5.85 | 6.31 | 1.08 | 9.24 | 9.52 | 1.03 |

The times are from a reserved CPU of an AMD Ryzen 9 3950X. Two ratios are below 1. More work cannot make a program faster. In this system the place of a function in memory alone changes a time by a few percent, so differences of this size say nothing here.

**Programs with goals that wait:**

| Program | Native, µs | WebAssembly, µs |
|---|---:|---:|
| Eight queens, all solutions, the tests behind all places | 6160 | 9070 |
| The same with the tests in front, in `freeze/2` | 1660 | 2250 |
| A list of 10,000 elements, made and then read | 173 | 234 |
| The same, each element made when it is read | 1130 | 1420 |

To let a goal wait and to run it costs about 0.1 µs in the last program. For the queens this is a good exchange, because most boards are given up after a few queens. For the list it is a loss, unless the list is not needed as a whole.

**A bad case.** `dif/2` begins at the front of its terms each time it is woken. For two lists of N variables that become equal pair by pair, this takes N times N steps:

| Millions of instructions | N = 500 | N = 1000 | N = 2000 |
|---|---:|---:|---:|
| `dif/2` on the two lists, and each pair becomes 1 | 45 | 137 | 506 |
| The same without `dif/2` | 0 | 0 | 1 |

The first column has an error of about 30. This was measured and left as it is. A `dif/2` that goes on where it stopped would have to keep a list of the pairs that are still open.

## 8. What the tests could see

### 8.1 A goal that comes late

The first version ran the example correctly. It also ran `freeze/2` with several goals, with choices and with cuts correctly. Then this query gave X a value and printed nothing:

```prolog
?- freeze(X, write(woken)), Z = 1, X = Z.
```

Both sides of `X = Z` are known only at run time, so the unification goes through a general function, `$unify`. It gives values, and the counter of Section 4.4 did not count its calls. So no test was emitted behind it.

The values and the trail were right, and the register `woken` was set. But no place with a test followed, so nobody looked at it. This is what a missing test does in general. The goal is not lost: it runs at the next place that has a test, and if the run ends before that, it does not run at all. Many programs have the same answers in the first case. So the fixed tests have a cut directly behind the place, or they end there.

### 8.2 Random programs, and a difference in the reference

The textbook of this project has a machine with goals that wait, written in JavaScript in another way: it interprets instructions, and it can stop between any two of them. Random programs with `freeze/2` and `dif/2` in front of heads, unifications and cuts run on both. All answers, their order and the goals that are left have to be the same. The generator produced 850 programs, and 806 of them could be compared. There was no difference:

| Engine | Programs | Compared | Answers | With goals left |
|---|---:|---:|---:|---:|
| Interpreter for the intermediate code | 500 | 473 | 1232 | 1013 |
| WebAssembly | 250 | 237 | 589 | 498 |
| Native, x86-64 | 100 | 96 | 230 | 200 |

The others did not end in time or built a term that contains itself. The first two rows were run before the last change of the compiler, the removal of an unneeded test of the memory (Section 8.3).

The reviewer wrote a separate check, with random conditions in front of a program and the same conditions as a filter in JavaScript behind it. It has 69 programs with 4,267 answers, and shows no difference either.

The comparison reported three differences at the beginning, and all three were mistakes of the comparison or a different decision of the textbook:

- The generator had put a body with `;` into a text without parentheses.
- The textbook lists a waiting `dif/2` with a variable that it no longer waits for.
- The textbook keeps the goals of `freeze/2` and `dif/2` on one variable in two separate lists, so the two kinds run in another order. This can be seen only if a goal writes, throws or does not end. The manual of SWI-Prolog leaves this order open. The generator makes no such goals, so **this order is not compared**.

### 8.3 Planted mistakes

A script changes one thing in a copy of the compiler and reports which tests notice it:

| Change | Fixed tests that fail | First group of ten random programs, of 20 |
|---|---:|---:|
| No test behind a head | 7 | 1 |
| No test at the end of a clause | 9 | 2 |
| The counter does not count `$unify` | 7 | 2 |
| `woken` is not set to 0 when the run goes back | 1 | none |
| The entry of a value has no mark | 14 | 1 |
| A value is noted only for a variable older than the choice point | 12 | 1 |
| A goal that is added is not noted | 4 | 3 |
| `term_variables/2` notes a variable with goals like a plain one | 2 | none |
| Going back leaves the link to the next record | 1 (new) | none |
| The younger variable refers to the older one, whichever has goals | 0 | none |
| The collector does not mark the goals of a variable | 13 | 1 |
| It does not mark the record of an entry that stays | 10 | 1\* |
| It loses the mark of an entry that it moves | 10 | 1 |
| It drops an entry for an added goal without undoing it | 1 | none |
| `dif/2` waits only for the first variable of an equation | 2 | 2 |
| A goal on two variables does not say that it has run | 2 | none |
| `retract/1` does not ask whether the clause is still there | 1 | none |
| `retract/1` finds a clause at the address and does not look at its age | 1 | none |
| A function `@j` does not test the memory at its end | 0 | none |

\* The program did not end in time. The unchanged compiler needed less than a third of the limit at the same moment.

The table was made with revision `3010e96`, and the row marked "new" with `8318758`. In each run, the unchanged compiler passed everything first.

At first, three rows were noticed by nothing, and each one meant something else.

**A test was missing.** When a variable loses its value again, the link from its record to the next one has to be removed. Without that, all tests passed. The link is read only by `'$wake'`, and it is written again before that. But the collector follows it. If the next record belongs to a variable that was made behind the choice point, its memory is given up, and the link leads into it. This needs two variables, one older and one younger than a choice point, that get their values in one unification, then a failure, and then a collection. No random program had that. There is a fixed test now.

**The code was not needed.** I had added a test of the free memory at the end of each function `@j`, because the guide asked for it. Leaving it out changed nothing. `'$wake'` has tested the memory shortly before, and one clause cannot write more than what this test guarantees. The addition is gone.

**It was no mistake.** If a plain variable is older than one with goals, the variable with goals can also refer to it. Its goals run, find no value and wait again. The answers are the same, only more work is done.

### 8.4 Tests that change each other

The new tests had passed on their own. Then all files ran in one process for the first time, and 14 of 145 tests failed, all of them in old files. The compiler was not wrong.

The textbook's chapters are scripts that find each other through global variables. The old tests load the chapters up to 9, and the new random programs loaded them again, up to 11. The second load put new objects in the place of the old ones. The old tests still held objects of the first load, and these now found the globals of the second. Now one file loads the chapters once, and all others import it from there.

The failing files passed after this change. The whole suite was not run again for this report, and not with the second mode of the tests, in which a collection runs at every call. It runs on the code in which this work is combined with the tables.

## 9. Limits, and what comes next

- **Tables of answers** were built at the same time, on another branch ([[PROJECT REPORT - CTK-PROLOG-004 - When a question that asks itself has all its answers]]). A table must not be computed with the variables of its first caller: if one of them had goals, they would reject rows, and the table would be incomplete for every later caller. So a table is computed with its own copy of the question. What is still missing is the code that finds a question, or takes a goal out of the stacks, when a variable in it has goals.
- **`put_attr/3` and `get_attr/3`**, with which programs define their own waiting goals, are missing. A program that replaces an attribute needs the old content on the trail. One kind of entry, `| 3`, is still free for this.
- **Constraints over integers** need these attributes, so they come after them.
- **RV32 was not tried.** The tests ran on x86-64, as machine code, as WebAssembly and with the interpreter.
- **Copies have plain variables.** `findall/3`, `copy_term/2`, `throw/1` and `assertz/1` leave the goals behind.

## 10. What to keep in mind

- If a program has to be interrupted at a new place, look for the place at which it can already be interrupted. Here a call was already a complete solution for failure, errors, several solutions and memory. What was missing was only a way to make a call that the text does not contain.
- A word that says something about a memory cell should stand in that cell only. Each copy is one more place that has to be told when it is no longer true.
- If a change can only add something, the old state is still there, and nobody has to save it.
- An action that can be repeated without harm replaces the code that decides whether it has to be repeated.
- An address identifies something only as long as nothing can be given back. Afterwards it needs a number that is never used twice.
- A check that comes too late and a check that comes in time have the same result in most programs. The test must make the difference visible on purpose.

## Source and experiment guide

Source files are in [`apps/prolog/src`](https://github.com/go-go-golems/compiler-toolkit/tree/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src):

| File | Subject | Section here |
|---|---|---|
| [`wait.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src/wait.ts) | records, going back, the woken goals, what goes into the environment, the goals of an answer | 2, 3, 4, 6.2 |
| [`compile.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src/compile.ts) | `wake` and `resumed`: the test and the functions `@j` | 4 |
| [`machine.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src/machine.ts) | `assign`, and the counter `binds` | 3, 4.4 |
| [`collect.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src/collect.ts) | the collector | 5 |
| [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src/library.ts) | the four predicates in Prolog | 6 |
| [`store.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2b880f260202e1004b3dec7d5b9398c360e77354/apps/prolog/src/store.ts) | `still`: is it the same clause? | 6.3 |

The tests are `test/wait.test.ts`, and the random programs `test/waiting.ts`. In `ttmp/2026/12/24/CTK-PROLOG-005--prolog-goals-that-wait-for-a-value/`:

| Script | Result | Section here |
|---|---|---|
| `scripts/01-programs-without-waiting.ts` | `sources/01-programs-without-waiting.txt` | 7 |
| `scripts/02-speed.ts time`, on the timing machine | `sources/prolog-005-waiting.md` | 7 |
| `scripts/03-many-dif.ts` | `sources/03-many-dif.txt` | 7 |
| `scripts/04-planted-mistakes.ts` | `sources/04-planted-mistakes.txt` | 8.3 |
| `scripts/05-report-values.ts` | `sources/05-report-values.txt` | 2.1, 3 |

`npm run -s fuzz -w apps/prolog -- mid 1 1000 waits` compares more random programs. The design guide in `design-doc/` has the full list of places that ask for a variable, and the rules that the code relies on.
