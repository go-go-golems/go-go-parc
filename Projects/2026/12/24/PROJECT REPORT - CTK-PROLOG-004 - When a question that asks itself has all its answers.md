---
title: "When a question that asks itself has all its answers"
aliases:
  - CTK-PROLOG-004 report
  - Tables of answers in a compiled Prolog
tags: [project, project-report, compiler-toolkit, compilers, prolog, logic-programming, tabling, continuations, webassembly, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/prolog-004
tickets: [CTK-PROLOG-004, CTK-LOGIC-002]
revision: "7e657594d661114265ea1e963aed5e818f5aaa4e"
---

# When a question that asks itself has all its answers

Three facts and two rules describe which nodes of a graph can be reached from which others:

```prolog
edge(a, b).  edge(b, c).  edge(c, a).
path(X, Y) :- edge(X, Y).
path(X, Y) :- path(X, Z), edge(Z, Y).

?- path(a, Q).
```

There are three answers: b, c and a. A Prolog system finds them and then does not stop. The second rule begins with the question `path(a, Z)`. That is the question it was called for, so the second rule is called again, and asks again. With the goals in the other order, `edge(X, Z), path(Z, Y)`, the run follows the edges round the circle for ever and gives each answer again and again. The rules are correct in both forms. What does not end is the way in which Prolog looks for their answers.

One line changes that:

```prolog
:- table path/2.
```

Now the program ends in both forms, on every graph, and gives each answer once. The idea behind the line is old and short: write down each question with its answers, and if a question is asked again while it is still being answered, do not begin again but wait for the answers that will be found. This report explains what a compiler has to do for this sentence. Two parts of it are difficult. A goal that waits has work to do afterwards, and the machine has to keep this work while it does something else. And somebody has to decide that no more answers will come, although the goals that could still find one are waiting for each other.

> [!summary] The argument in six steps
> - A goal that waits is taken out of the machine as a term: a list with one entry for each clause that still has something to do. The compiler already knows which words such an entry needs, because the garbage collector needs the same ones.
> - Nearly all words of such an entry mean the same at any place and time. The exceptions are addresses of choice points, which a cut, `catch/3` and `findall/3` keep. Each of them needs a rule of its own.
> - A question is found again by giving numbers to its variables. After that it is a term without variables, and hashing, comparing and copying need no special case.
> - Tables that ask each other form a group, and the oldest one completes all of them together. Whether a table is still the oldest one of its group can change with every goal that runs, so this has to be asked directly before the completion.
> - A caller gets answers only from a complete table. This one rule makes cuts and negation simple.
> - Mistakes in this mechanism often leave the answers right. Four of the first eighteen planted mistakes were not noticed by the tests, and one real one was found by reading.

The report covers the ticket `CTK-PROLOG-004` of [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) at revision `7e65759`. It builds on [[PROJECT REPORT - CTK-PROLOG-001 - What a Prolog compiler needs when a goal can be a term]], [[PROJECT REPORT - CTK-PROLOG-002 - What a Prolog program still needs when its memory is taken back]] and [[PROJECT REPORT - CTK-PROLOG-003 Part B - Which calls can still read a removed clause]], and explains again what it needs from them. You should be able to read program code. The memory contents and counts were printed by the finished code; the scripts are listed at the end.

## 1. The machine

### 1.1 Terms and calls

A Prolog program is a list of **clauses**. The clauses with the same name and number of arguments form a **predicate**, such as `path/2`. A **term** is a constant, a variable, or a structure such as `f(X, 7)`. In memory a term consists of 32-bit words, called **cells**. The low bits of a cell say what it is: a constant, or the address of a structure, a list or another cell. A variable without a value is a cell with its own address in it. Terms are on the **heap**.

The compiler turns each predicate into a function, and also each piece of a clause that begins behind a call. Take the second rule:

```prolog
path(X, Y) :- path(X, Z), edge(Z, Y).
```

There is one function that begins the clause and calls `path/2`, and a second one that goes on with `edge(Z, Y)`. All functions end with a jump. None of them waits for another one to return. So what is left to do cannot be in the stack of the host. It is in an area of the program's own memory, as a chain of **environments**. An environment has the variables that a clause needs behind its call, here Z and Y. It also has the number of the function that goes on after this clause, and the address of the environment that this function works with.

```text
     goes on with "edge(Z, Y)"
     its environment --> +--------------------+
                         | Z   Y              |
                         | prev    next = 17  |
                         +--|-----------------+
                            v
                         +--------------------+
                         | the variables of   |
                         | function 17        |
                         | prev    next = ... |
                         +--------------------+
```

At the moment of a call, this chain is everything that is left to do if the call succeeds.

What is left to do if it fails is elsewhere. When a predicate has more than one clause that may fit, the machine makes a **choice point**: a record with the arguments of the call, the sizes of all areas, and the function for the next clause. A failing goal goes back to the newest choice point, and everything that was written since then is forgotten. The **cut**, written `!`, removes choice points, back to the one that was the newest when its clause was called.

### 1.2 Failing forgets, so the answers have to be elsewhere

To find *all* answers of a goal, a program lets the run fail after each one, and the machine goes back for the next. After each failure the heap and the environments are what they were at the choice point. This is useful here, because the evaluation of a question can run as long as it likes in the same memory. But the answers must survive, and so must the goals that wait.

The compiler has had a place for such things since [[PROJECT REPORT - CTK-PROLOG-003 Part B - Which calls can still read a removed clause|the last package]]. It is the **store**, an area from which blocks are taken and given back in any order. It holds clauses that a program adds with `assertz/1`. A clause is stored as a copy, and the addresses inside of a copy lead only to other places in the same copy. So the garbage collector, which moves terms in the heap, never has to look into the store. Tables use the blocks of the store and follow the same rule: *no word in a table leads into the heap*.

## 2. One question

### 2.1 The steps

The question `path(a, Q)`, with the table directive and the rules in the order of the beginning:

| Step | What happens | Rows of the table | Waiting |
|---:|---|---|---|
| 1 | No table has the question `path(a, _)`. One is made, and the clauses begin | | |
| 2 | The first clause gives Q = b. The row is new. The run fails, to look for the next answer | b | |
| 3 | The second clause asks `path(a, Z)`. The table has this question and is not complete. The rest of the clause is stored as the goal W, and the run fails | b | W |
| 4 | No clause is left. W has not seen the row b, so it comes back into the heap | b | W |
| 5 | W gets Z = b. `edge(b, Y)` gives the new row c. Fail | b c | W |
| 6 | W gets Z = c. `edge(c, Y)` gives the new row a. Fail | b c a | W |
| 7 | W gets Z = a. `edge(a, Y)` gives b, which is there already. Fail | b c a | W |
| 8 | W has seen all rows. The table is complete, and W is given back | b c a | |
| 9 | Now the call of step 1 gets its answers: b, c, a | b c a | |

The program ends because of step 7. A row that is there already changes nothing, and a finite graph has finitely many different rows.

### 2.2 The memory in step 6

The next listing comes from a run that was stopped in step 6, when W has got Z = c and `edge(c, Y)` has given Y = a, but before a is added as a row. (The second clause has a `write/1` at its end for this purpose, because output stops a run.) The table is open and has two rows, and one goal waits.

```text
row b, 24 bytes at 34668784      row c, 24 bytes at 34668880
  hash  2f740f73                   hash  12ebaa83
  next  34668880  (row c)          next  0
  cell  63        (atom b)         cell  73        (atom c)

waiting goal, 72 bytes at 34668808
  next     0
  cursor   34668896                 = 34668880 + 16, the word `next` of row c
  into     34668688                 the table that gets the rows of this goal

  +20  A = the list at +32          +32  variable Z     +36  []
  +24  F = the list at +40          +40  the structure at +56     +44  []
  +28  R = the list at +48          +48  variable Y     +52  []
                                    +56  '$frame'/3     +60  1     +64  Y     +68  Z
```

The waiting goal consists of three terms. A is the list of the variables that a row gives values to: `[Z]`. F is what is left to do: one entry with the function 1, which goes on behind the call, and its two variables. R is the list of the variables whose values make a new row for the table `into`: `[Y]`. The three terms share their variables. If the cell of A gets the value c, then the call `edge(Z, Y)` in F asks for the edges of c, and the value that it gives to Y is in R.

The cursor is an address and not a number of a row. It is the address of the word that will hold the next row. Row c has none after it so far, so this word is 0, and the goal has seen everything. When the row a is added behind c in the next moment, its address is written into the same word, and the goal has something to do. Nobody has to visit the waiting goals to tell them.

### 2.3 The evaluation as a Prolog program

The loop of steps 1 to 9 is not a function of the machine. It is written in Prolog, in the library that is compiled with each program:

```prolog
path(X, Y) :- '$table'(S, T, V, path(X, Y)), '$asked'(S, T, V).

'$asked'(new, T, _) :- '$question'(G, V, T), '$enter'(G), '$answer'(T, V), fail.
'$asked'(new, T, V) :- '$close'(T, V).
'$asked'(open, T, V) :- '$wait'(T, V).
'$asked'(complete, T, V) :- '$rows'(T, V).
```

The first line takes the place of the clauses of `path/2`, which get another name. `'$table'` finds the table T of the question or makes one. It says whether the table is new, open or complete, and gives the list V of the variables of the question. For a new table, `'$enter'` runs the clauses. Each answer is added as a row, and then the clause fails. When no clause is left, the second clause of `'$asked'` hands the rows to the goals that wait.

`'$question'` looks unnecessary. It makes a new copy of the question, and the clauses run with this copy instead of the goal that the caller has. The two are equal, and the caller's goal is there already. In the first version of the design the clauses ran with the caller's goal. The copy came in because the next package of the roadmap adds goals that wait until a variable gets a value. If the caller's Q carries such a goal, for example one that rejects c, then the row c would be missing in the table, and every later caller would miss it, too. Since the clauses never see the caller's variables, this cannot happen. The copy had a second effect that nobody had asked for; Section 6 uses it.

## 3. The rest of a goal as a term

### 3.1 What the garbage collector already knows

To store a waiting goal, the machine walks through the chain of environments, from the goal that asks to the environment of the evaluation, and makes one **frame** for each. A frame is a term with the number of the function and the words of the environment that this function and those behind it still need. In the example there is one frame, with Y and Z.

Which words are needed is a question that the compiler had to answer once before. The garbage collector has to know which words of an environment lead to terms that are still in use. So there is a record for each function with the positions of these words. Frames use the same record. The words that are missing in it are not needed later, and may contain anything.

One thing is missing in the record. A later piece of the same clause may write into positions that are not in use yet. So the way back needs the size of the whole environment, not only its living words. The records of a program with tables have it as an additional word, and programs without tables keep the short ones.

The way back is short. For each frame the machine makes an environment on top of the stack, writes the words into it, and links it to the one before. Then it jumps to the function of the innermost one. The function cannot see a difference to its first run.

Programs can use this mechanism without tables. `reset(Goal, Ball, Rest)` runs a goal, and if the goal calls `shift(Term)`, then the run goes on behind the `reset/3`, and Rest is the list of frames in between:

```prolog
price(Y) :- shift(number(X)), Y is X * 3.
bill(T) :- price(Y), T is Y + 1.

?- reset(bill(T), number(N), Rest), ( N = 2 ; N = 5 ), call(Rest).
T = 7   with Rest = call_continuation(['$frame'(6,7,6),'$frame'(8,6,2)])
T = 16  with Rest = call_continuation(['$frame'(6,16,15),'$frame'(8,15,5)])
```

Rest has two frames, the one of `bill/1` first. It was made once and called twice, with two values for N. The words show the values after each call, because Rest shares its variables with the program.

### 3.2 Words that count only where they were made

A term in a frame means the same at every place and every time. An address of a choice point does not. When the frame comes back, something else is at this address, or nothing. There are three ways in which such an address gets into an environment.

**A cut that is still to come.** In `p :- q, !, r` the environment behind q has the address of the choice point that was the newest when p was called. If the goal in q is taken out and comes back later, the cut gets a new meaning: it removes the choice points that were made since the frame came back. So it removes what this rest has made itself and nothing else. The frame does not keep the address. It keeps only the fact that there was one, and on the way back the machine writes the present choice point into this place.

**`catch/3`.** The environment behind the goal of a `catch/3` has the address of the choice point that stands for its recovery. If a goal waits inside of a `catch/3` and comes back later, an error in it should still be caught there. So for this environment there is no frame. The list gets the catcher and the recovery instead, which are still in the choice point at this moment. On the way back the library calls `catch/3` with everything in front of this entry as its goal, and `catch/3` makes a new choice point as always.

**`findall/3`.** Its environment has the address of the list to which the answers go. This list is made of *all* answers of a goal. If a part of the goal ran later, after the list is finished, there would be no right place for its answer. There is no rule that repairs that, so it is an error to take a goal out of a `findall/3`.

The compiler has to recognize these words. In the clauses of a program there is only one, the address for a cut, and its position is known. The library is more difficult, because it passes such addresses on as arguments, from one predicate to the next. In programs without tables they look like integers. The garbage collector has no use for integers and passes over them. In a frame that would be a mistake: the address would be stored as a number and come back as an address that leads nowhere. Programs with tables therefore use a kind of cell that had been free. A test walks through all clauses of the library and reports each one that keeps an address behind a call and has no rule of its own.

## 4. Finding a question

`path(a, Q)` and `path(a, Z)` are the same question. `path(X, Y)` and `path(X, X)` are not. Two goals ask the same if they are equal up to the names of their variables. A comparison with this meaning needs a list of pairs, which variable here belongs to which variable there, and a hash function needs a rule for variables, too.

There is a way without either. Before the search, each variable of the goal gets a number as its value: #0 for the first one from left to right, #1 for the second. Now the goal is an ordinary term with constants in it:

```text
path(a, Q)      ->  path(a, #0)
path(X, Y)      ->  path(#0, #1)
path(X, X)      ->  path(#0, #0)
```

The hash function goes over the cells. The comparison is the one that `==/2` uses. The function that copies terms makes the question for the new table, and none of the three knows that there are variables. After the search the variables lose their values again, with the same mechanism that takes values back when a goal fails. This mechanism has a list of the variables that got a value, and so the list V falls out of it without a second walk through the goal.

Rows are found in the same way. In most programs all values of a row are constants. Then its hash is computed in one loop, and the row is a block of 24 bytes for one variable. Up to 8 rows are compared one after the other. A hash table is made for the ninth.

## 5. Tables that ask each other

### 5.1 Groups

With the other form of the rule, one question leads to others:

```prolog
path(X, Y) :- edge(X, Y).
path(X, Y) :- edge(X, Z), path(Z, Y).
```

On the circle a, b, c, the question for a asks the one for b, that asks the one for c, and that asks the one for a, which is open. So a goal of c waits for a, a goal of b for c, and a goal of a for b. When the clauses of c are done, c has the row a and nothing else. It is not complete, because the goal that waits for a would find more. But a is not complete either before c is. None of the three can be completed first.

The three are completed together. All open tables are on a list, in the order in which they were made. The list is divided into **groups** of neighbours, and the oldest table of a group is its **leader**.

- A new table is a group of its own.
- If a goal asks for an open table, then all groups younger than that table become one group with it. All these tables were made while that one was at work, and may wait for it now.
- A table whose clauses are done and that does not lead has nothing more to do. The goal that asked for it waits, like any other.
- A leader whose clauses are done hands rows to the waiting goals of its whole group, until none of them is behind. Then all tables of the group are complete.

This is the whole work on the circle, in the order in which it happens. Each line is a row that a waiting goal has got, with the tables as they are just before the goal gives its answer:

```text
goal of  gets                 table a    table b    table c
   a     b's row c            b          c          a
   b     c's row a            b c        c          a
   a     b's row a            b c        c a        a
   c     a's row b            b c a      c a        a
   c     a's row c            b c a      c a        a b
   c     a's row a            b c a      c a        a b c
   b     c's row b            b c a      c a        a b c
   b     c's row c            b c a      c a b      a b c
   a     b's row b            b c a      c a b      a b c
```

Three goals with three rows each make nine lines. The last one gives nothing new, no goal is behind, and a completes all three tables.

Why is nothing missing then? All clauses of every table in the group have run up to their end or up to a goal that waits. Every goal that waits has run with every row of its table. And none of these tables waits for one outside of the group: an older table would belong to the group, and a younger one is complete. So no clause of the group can give a row that is not there.

### 5.2 A leader that stops leading

The design had these rules in its first version, and the loop of the leader was written like this:

```text
close(T):                              (wrong)
    if T does not lead:  the goal that asked for T waits
    otherwise:
        while a goal of the group is behind:  bring it back, hand it its rows
        complete the group
```

It asks whether T leads, and then it does a lot of work, and then it completes. The work consists of goals of the program, which can ask any question. This program does:

```prolog
:- table a/1, b/1.
a(X) :- b(X).
a(1).
b(X) :- b(_), a(X).
b(2).

?- a(Q).
```

The question for a is made first, and its first clause asks b. The first clause of b waits for b itself, and the second one gives the row 2. Then the clauses of b are done. No goal has asked for a, so b leads a group of its own, and it hands the row 2 to its waiting goal. That goal goes on with `a(X)`. The table of a is older and open, so the groups become one, and b no longer leads. The goal waits for a. No goal of b is behind at this moment, and the loop above completes b with the single row 2. But a has a second clause, which gives 1 later, and `b(1)` follows from it. The answer would be missing, now and for every later question.

The coordinating agent found this when it read the guide, before the code was written. The rule is now that the question "does T lead?" is asked at each step of the loop, and once more directly before the group is completed. If T has stopped leading, it is in the same position as a table that never led.

```prolog
'$close'(T, _) :- '$behind'(W, T), '$bring'(W).            % has no answers
'$close'(T, V) :- '$more'(T), !, '$close'(T, V).
'$close'(T, V) :- '$leads'(T), !, '$complete'(T), '$rows'(T, V).
'$close'(T, V) :- '$join'(T), '$wait'(T, V).               % T does not lead, or leads no more
```

The guide had a table with every word in a stored record, what it states, and when this ends. "T leads" is not stored in a word of T. It follows from the list of leaders, so it had no line in the table, and nobody had asked when it ends.

## 6. Negation, cuts and errors

A caller gets rows only from a complete table. The price is that a caller who wants one answer waits for all of them. What it buys is that nobody outside of the evaluation ever sees a table that is still growing. A cut behind `path(a, Q)` cannot stop an evaluation in the middle, because at the time of the cut the evaluation is over.

**Negation** needs this rule, too. `\+ path(X, Y)` succeeds if there is no answer. That can be said when the table is complete, and after a call that comes back, it is. One case remains. In the program

```prolog
:- table win/1.
win(X) :- move(X, Y), \+ win(Y).
move(a, b).  move(b, a).
```

a position is won if some move leads to a position that is not won. The question `win(a)` needs to know that `win(b)` has no answer, and for this `win(b)` needs `win(a)`. The table of `win(a)` is open, so the goal would have to wait. But `\+ G` is compiled to two clauses, `G, !, fail` and an empty one behind it, and the cut is meant for a choice point that is gone when the goal comes back. So the machine looks at the frames of a goal before it stores them. If one of them has a cut that is still to come, or belongs to a `findall/3`, the program gets an error with both questions:

```text
?- win(a).
uncaught error: incomplete_table(win(a),win(b))
```

This refusal can be stricter than necessary, and it never gives a wrong answer. To accept such programs, a third truth value besides true and false would be needed.

**An error** ends goals, up to the `catch/3` that takes it. If an evaluation runs inside of this `catch/3`, it will never be finished. Its table must not stay open, because every later goal with the same question would wait for ever. It must not be marked as complete, because rows are missing. So the tables of all evaluations that end are given up, with all younger ones, and also the goals of older tables that worked for them. The next goal with this question begins again.

It is not enough to compare addresses for that. Each table notes which choice point was the newest at its beginning, and if the one of the `catch/3` is not older, the evaluation began inside. But the table of an evaluation that is over keeps this address although it says nothing any more. So the evaluations that still run are on a list of their own, and only those are compared.

## 7. Is there room?

Terms in tables can be large, and the heap has an end. The compiled program looks at the free room of the heap only at the beginning of a predicate, and calls the garbage collector there if there is too little. Between two such places a clause can write 128 KB at most. A question, a row or a waiting goal can be larger than that, so whatever brings one back into the heap has to ask for its size first.

The first plan was to look before each of these steps. For the waiting goal a planted mistake removed the look, and all tests passed.

The reason was not a missing test. This step cannot fail. A waiting goal was made during the evaluation of its table's leader. Everything that it holds was built above the point that the heap had reached when this evaluation began, since the clauses run with their own copy of the question, and nothing of the caller is in it. The goal is brought back by the same leader, at the same point of the heap. So there was room for it once, and there is room now. This is the second effect of the copy in Section 2.3. As long as the clauses ran with the caller's goal, a waiting goal could hold large terms from below this point, and then the look was necessary.

What can fail is the goal *together with* the next row. The row was made by somebody else, at another time, and the two have never been in the heap at once. The code now asks for the sum of both. There are four such looks now, at a goal with its first row, at each further row, at a row of a complete table, and at the copy of the question. If one of them is left out, a test with rows of several hundred kilobytes fails.

## 8. What the tests could see

### 8.1 Two other systems and all words

Three kinds of tests carry the evidence.

- **Graphs, beside another engine.** The repository has a compiler for Datalog, a language of rules without structures, which computes all rows of a predicate at once. `path` in four forms gives the same rows there, on random graphs, for each start node and for all pairs.
- **Random programs, beside a textbook.** The logic textbook in the same repository has a small Prolog machine with tables in JavaScript. Random programs with up to four predicates, negation, cuts, conditions, `catch/3` and `findall/3` have the same sets of answers. The last run of one minute had 100 programs with 1,528 questions and 5,683 rows. 117 questions were refused, all of them by both machines.
- **All words of all tables.** After each answer the test reads the store. It checks that the rows are in the buckets of their hash, that each cursor is at a row or at the end, that only the first table of each group is on the list of leaders, and that every block in use belongs to exactly one table or clause.

### 8.2 Four mistakes that nobody noticed

To find out what these tests can see, a script leaves out one part of the implementation at a time and runs them. In the first round there were 18 such mistakes, and four of them went unnoticed.

| Mistake | Why the answers were right |
|---|---|
| A leader also brings back goals of older tables | The rows are right in any order. But the goal of the older table then runs inside of a `catch/3` that belongs to the younger one, and its error is caught in the wrong place |
| After an error, older tables keep the goals that worked for a table that is given up | No program had a goal that waits for an *older* table when an error ends its evaluation |
| `abolish_all_tables/0` gives back a table while a call reads its rows | The memory was overwritten, but the next question was the same one and wrote the same rows into the same blocks |
| No look at the heap before a goal comes back | It cannot fail (Section 7) |

The first three got a test program each. The third one shows how a test can hide what it was built for. Overwriting freed memory is supposed to make a late reader visible. Here the next evaluation repaired the damage exactly, because it was the same evaluation. Another question in between is enough.

Two more mistakes had been noticed suspiciously fast, by the first test, in one second. They contained a mistake of their own, and the changed app could not compile any program. A test that fails for this reason says nothing. The script now compiles and runs a small program first, and only then counts a failing test. The last complete round had 21 mistakes, and each of them makes a test fail.

### 8.3 A checker with an assumption

The memory contents in Section 2.2 come from a small script that uses the same checker as the tests. The checker refused its first program: a word that should have been 0 was 2,097,152. The program was right. Predicates that can change have a table of their own, with one entry for each name that the program can look up at run time. The test programs all look up names, because they call goals that come as terms. The example in Section 2 does not, so the compiler had left this table out, and the checker read the beginning of the store instead. No test had contained a program like this one.

### 8.4 A kind of cell with several meanings

The last mistake was found when everything was finished and all tests passed. The coordinating agent read the code and wrote this program:

```prolog
:- table t/1.
p.  p.
q(N) :- G = ( shift(b), p, write(N), !, nl, p ; write(else), nl ), call(G), write(end), nl.
t(R) :- reset(q(3), b, R).

?- t(R), call(R).
```

A row of `t/1` is the rest of a goal, and this rest has a cut that is still to come. Without the table the program works. With the table the run ended with `null function or function signature mismatch`.

Section 3.2 says that a program with tables uses a free kind of cell for addresses of choice points. Section 4 gives numbers to variables, and these numbers are cells of the same kind. The two cannot be confused in memory, because their values lie in different ranges, and the design guide has a table of these ranges. In a frame, a cut that is still to come is the constant with the value 0. The variables #0, #1 and so on are stored as 1, 2 and so on. The function that brings a row from the store into the heap has to replace each number by a new variable. It asked for the kind of the cell and not for its range. So it took the cut for a variable in front of #0, and calculated the address of a variable that is not there.

No random program could have found that. The generator has tables, and it has cuts, but it does not know `reset/3`. The tests of `reset/3` have no tables, because they were written first. Each half was tested well, and the mistake needs both. The same search found two more places that asked for the kind only: `call(C)`, where C is this constant itself, took it for the name with the number 0.

The functions that test for a range are now next to each other in one file, and no other function of the compiled program tests for this kind. There is a test with such a rest in a row, in a question, and in a goal that waits.

## 9. What it costs

### 9.1 Copies

A waiting goal is copied once when it begins to wait. It is brought back once for each time that the leader finds it behind, and then gets all rows that are there. The machine counts this. On a circle of 64 nodes, with one question `path(0, _)`:

| Recursive rule | Tables | Goals that waited | Rows handed over | Goals brought back | Goals looked at |
|---|---:|---:|---:|---:|---:|
| `path(X, Z), edge(Z, Y)` | 1 | 1 | 64 | 1 | 2 |
| `edge(X, Z), path(Z, Y)` | 64 | 64 | 4,096 | 2,080 | 4,160 |
| `path(X, Z), path(Z, Y)` | 64 | 4,160 | 266,240 | 6,240 | 143,394 |

The three rules have the same answers, 64 of them. The difference between the first and the last one is a factor of 4,160 in the number of rows that are handed to goals. The directive makes all three end. It does not make them equally good. The first form asks one question, and the others ask one for every node that can be reached.

The last column is a search that could have been expensive. A new row puts its table on a list, and the leader goes through the goals that wait for it until it finds one that is behind. With 4,160 waiting goals this might have cost more than the rows. It costs about half a step for each row, and this share falls as the circle grows: 0.65 at 16 nodes, 0.58 at 32, 0.54 at 64.

### 9.2 Times

All paths in random graphs with twice as many edges as nodes, in milliseconds, on a CPU that is reserved for measurements (AMD Ryzen 9 3950X, Node 24, the best of 7 runs). The Datalog compiler of the same repository gets the same rules and edges and computes the relation at once. Prolog is asked in two ways: with one question for all pairs, `path(_, _)`, and with one question for each node, `node(X), path(X, _)`. The times were measured a few commits earlier, at `9d94516`; the correction of Section 8.4 came later.

| Recursive rule | Nodes | Paths | Datalog, Wasm | One question, Wasm | One for each node, Wasm | The same, machine code | The same, Wasm, with `:- table edge/2` |
|---|---:|---:|---:|---:|---:|---:|---:|
| `path(X, Y), edge(Y, Z)` | 400 | 105,376 | 20.6 | 31.2 | 26.3 | 24.0 | 25.5 |
| `edge(X, Y), path(Y, Z)` | 400 | 105,376 | 15.4 | 26.3 | 14.2 | 10.1 | 14.6 |
| `path(X, Y), edge(Y, Z)` | 1,000 | 671,577 | 62.9 | 485 | 360 | 226 | 149 |
| `edge(X, Y), path(Y, Z)` | 1,000 | 671,577 | 53.4 | 215 | 92.8 | 66.7 | 99.4 |
| `path(X, Y), path(Y, Z)` | 200 | 23,417 | 23.8 | 233 | 130 | 96.1 | 142 |

On the graph with 400 nodes the two systems are close, and in one case Prolog is faster. On the one with 1,000 nodes it takes between 1.7 and 7.7 times as long. The last rule is the worst case, 5.5 and 9.8 times: for its 23,417 paths, 2.3 million rows are handed to goals. A Datalog compiler knows all rules when it plans its loops. The rows of a relation lie one behind the other, and its columns are numbers of constants. A table in Prolog can hold any term, and each row is a block of its own with a header, a hash and two links.

Two details in this table were not expected.

- **One question for all pairs is slower than a thousand questions.** The rows are the same. With one question they are in one hash table with 671,577 entries. I have not measured where the difference comes from.
- **In the third line more than half of the time is not in the tables at all.** `edge(Y, Z)` is called once for each row. The compiler finds the clauses for a known first argument by comparing it with one constant after the other, and here there are up to 1,000. With `:- table edge/2` each node's edges are found by a hash, and 360 ms become 149. In the fourth line `edge/2` is called only once for each node, and the additional table gains nothing.

### 9.3 Programs without tables

A program without the directive should not pay for it. Seven programs were compiled with the branch that this work was merged with last, and with the result of the merge. Two of them, `nrev` and `zebra`, are the same WebAssembly to the last byte. The other five are 5 bytes shorter. The difference is in the function that copies terms, in which a constant is made earlier now.

The times agree with that. On the reserved CPU the seven programs take between 0.970 and 1.029 of the time that they took before, as machine code and as WebAssembly. The older version in this comparison is from before the store, so it contains the effect of clauses that change, too. The differences go in both directions, and none is larger than 3%.

## 10. Limits, and what comes next

- **Best answers.** `:- table path(_, _, min)` would keep only the shortest path. A better row then takes the place of another one, and goals that have seen the old one must see the new one. The compiler refuses this form with its place in the text. It is the most useful next step.
- **Tables do not follow changes.** A table that was made before an `assertz/1` keeps its rows. `abolish_all_tables/0` forgets them.
- **Goals that wait for a value** come with the next package. The evaluation is ready for them (Section 2.3). What is missing is a rule for the question: two calls that differ only in such a goal should share a table, and each of them has to check the rows itself.
- **A special question does not use the table of a general one.** `path(a, b)` gets a table of its own although `path(a, _)` is complete.
- **Facts are found one after the other.** The compiler selects a clause by its first argument with a chain of comparisons. Section 9.2 shows what this costs for a graph with 1,000 nodes. A better selection would help every program with many facts, with or without tables.

## 11. What to keep in mind

- If a goal has to wait, its rest has to become data. A compiler with an exact garbage collector already knows which words that are.
- Terms can be moved in time. Addresses cannot. The work was in finding each address and in deciding what it should mean later.
- "Complete" is a statement about goals that wait. It holds when none of them is behind, and only for all tables together that may wait for each other.
- A fact that is computed from several words has an end like a stored one. It belongs into the same list, with the question who ends it. Between a check and the step that relies on it, no program code may run.
- A test that compares answers does not see work that is done in the wrong place or memory that is given back too early. For these there have to be programs in which the place or the time makes a difference.
- If one kind of value has several meanings, then the question for the meaning belongs into one function. A table in a design guide does not stop anybody from asking only for the kind.

## Source and experiment guide

In [`apps/prolog/src`](https://github.com/go-go-golems/compiler-toolkit/tree/ctk/prolog-004/apps/prolog/src) on the branch `ctk/prolog-004`:

| File | Subject | Section here |
|---|---|---|
| `tables.ts` | questions, rows, waiting goals, groups, completion, errors | 2, 4, 5, 6 |
| `capture.ts` | frames: how they are made and put back; `reset/3` and `shift/1` | 3 |
| `library.ts` | `'$asked'`, `'$close'`, `'$hand'` and the others in Prolog | 2.3, 5.2 |
| `link.ts` | the clause that takes the place of a predicate with a table | 2.3 |
| `walk.ts` | numbers for variables, and the hash of a term | 4 |
| `store.ts` | the blocks of memory | 1.2 |

In `apps/prolog/test`, `tables.test.ts` has the tests, `tables.ts` the check of all words and the generator of random programs, and `reset.test.ts` the tests of Section 3.

The ticket `ttmp/2026/12/24/CTK-PROLOG-004--prolog-tables-of-answers` has the design guide with all stored words, invariants and rejected alternatives in `design-doc/`, the diary in `log/`, and these experiments:

| Script | Output in `sources/` | Used in |
|---|---|---|
| `01-random.ts` | `01-random.txt` | 8.1 |
| `02-planted-mistakes.ts` | `02-planted-mistakes.txt` | 8.2 |
| `03-programs-without-tables.ts` | `03-programs-without-tables.txt` | 9.3 |
| `04-speed.ts` | `prolog-004-speed.md` | 9.2, 9.3 |
| `05-report-values.ts` | `05-report-values.txt` | 2.2, 5.1, 6, 9.1 |

The method of Sections 2 and 3 comes from B. Desouter, M. van Dooren and T. Schrijvers, *Tabling as a Library with Delimited Control*, 2015. Groups that are completed together come from W. Chen and D. S. Warren, *Tabled evaluation with delaying for general logic programs*, 1996.
