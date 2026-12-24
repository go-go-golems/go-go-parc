---
title: "Which calls can still read a clause that has been removed"
aliases:
  - CTK-PROLOG-003 part B report
  - assertz and retract in a compiled Prolog
tags: [project, project-report, compiler-toolkit, compilers, prolog, logic-programming, memory-management, webassembly, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/prolog-003-clauses
tickets: [CTK-PROLOG-003, CTK-LOGIC-002]
revision: "d2d9f6047cb53abfa3895a8a4417543e3f05a3c5"
---

# Which calls can still read a clause that has been removed

A Prolog program can add clauses to itself and remove them while it runs. This program has three facts and removes them all:

```prolog
:- dynamic(p/1).
p(1).  p(2).  p(3).

?- p(X), retractall(p(_)).
X = 1 ; X = 2 ; X = 3
```

`p(X)` finds the first fact, and `retractall/1` removes all three. When the user asks for the next answer, the run goes back into `p(X)`, and it still answers 2, and then 3. This is not an oversight. The standard asks for it: a call works with the clauses that were there when it began.

The second program is a counter:

```prolog
:- dynamic(count/1).
count(0).
next :- retract(count(M)), !, N is M + 1, assertz(count(N)).
```

A loop that calls `next` a million times adds a million clauses and removes a million. At each moment there is one. A program with such a loop should run for as long as it likes, in the memory of one clause.

The two examples ask for opposite things. In the first, a clause that has been removed must stay in memory. In the second, it must go, and at once. The difference is whether some call can still come back and read it. This report explains how the Prolog compiler of [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) finds that out at each removal, in a number of steps that hardly grows with the number of open calls.

> [!summary] The argument in five steps
> - Clauses that can change are not compiled. They are kept as copies of terms in an area of their own, and nothing in a copy leads out of it. So the garbage collector has nothing to do with them.
> - Two numbers in each clause and one in each call decide what the call sees.
> - A call can come back only through its choice point, and choice points vanish without notice. A second stack, with one entry for each call that can come back, makes this visible later, at the moment when it matters.
> - The calls that can read a removed clause are always the newest ones of its predicate, down to a certain one. The clause waits for that one, and goes with it. This is exact: no clause goes too early, and none waits for a call that never saw it.
> - The correctness depends on the order of a few steps. A mistake in this order leaves the answers right in most programs, so the tests have to make it visible on purpose.

The report covers part B of the ticket `CTK-PROLOG-003`, after the merge with part A, at [revision d2d9f60](https://github.com/go-go-golems/compiler-toolkit/tree/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5). It continues [[PROJECT REPORT - CTK-PROLOG-002 - What a Prolog program still needs when its memory is taken back]], but explains again what it needs. Part A is the subject of [[PROJECT REPORT - CTK-PROLOG-003 Part A - What a compiled Prolog program can still ask about its own terms]]. You should be able to read program code. The memory contents were printed by the finished code; the sources are listed at the end.

## 1. Clauses as data

### 1.1 What happens in a call

A Prolog program is a list of **clauses**. The clauses for one name and number of arguments form a **predicate**. A call such as `p(X)` tries the clauses of its predicate in order. If a clause fits and others are left, the machine makes a **choice point**: a record of the state at this moment, with the clauses that are left. When a later goal fails, or when the user asks for another answer, the run goes back to the newest choice point and tries the next clause. The **cut**, written `!`, removes choice points. After it, the run cannot go back to them.

The compiler translates each clause to a function. This is not possible for a clause that a program makes while it runs, at least not without a compiler in the running program. So the clauses of a predicate that can change are kept as terms, and the call `p(X)` becomes a call of one library predicate, `'$stored'(p(X))`. It does four things for each clause: find the next clause that the call can use, copy it into the heap, unify the copied head with the goal, and run the copied body as a goal. The last step existed already, since a Prolog goal can always be a term.

The same library predicate serves every predicate that can change, also one that did not exist when the program was compiled. `assertz(new(1))` adds the first clause of `new/1`, and from then on a call of `new(X)` finds it.

### 1.2 A copy that leads nowhere

`assertz(count(5))` must keep a copy of the term `count(5)`. The original lies in the heap, and the heap is taken back when the run goes back. The copy goes into the **store**, a separate area. Each clause is a record there:

| Part of the record | Content |
|---|---|
| Size, and the block to its left | The management of the memory (Section 6) |
| Next, previous | The neighbours in the list of the predicate |
| born, died | The numbers of the changes that added and removed it (Section 2) |
| key | What the first argument is (Section 7) |
| wait | The next clause that waits for the same call (Section 4) |
| Head, body | The copied term |

All addresses inside a copy lead into the same copy. A variable without a value becomes a cell of the copy. Two consequences follow. The garbage collector does not have to know the store: nothing in it leads into the heap, and the heap contains no addresses of the store, only record numbers in the form of integers. And bringing a clause back into the heap means copying its cells and adding one number to each address.

Adding a clause can fail, because an area may be full. Everything that can fail is done before the predicate is touched: the term is copied to the end of a working area, its size is then known, a block of this size is taken in the store, and the copy is moved there. Only then does the clause enter the list. So after an error the clause is either there completely or not at all.

## 2. What a call sees

A counter grows by one with each change, that is with each clause that is added or removed. A clause notes the number of the change that added it, `born`, and later the one that removed it, `died`. A call notes the counter when it begins. It sees a clause if

```text
born <= number of the call < died
```

This is the first example with a clause that is added in between:

| Event | Counter | What the call `p(X)` sees |
|---|---:|---|
| The clauses of the text, born 0 | 0 | |
| `p(X)` begins, and notes 0 | 0 | `p(1)`, `p(2)`, `p(3)` |
| `assertz(p(4))`, born 1 | 1 | the same, because 1 > 0 |
| `retract(p(2))`, died 2 | 2 | the same, because 0 < 2 |
| another `p(Y)` begins, and notes 2 | 2 | this one sees `p(1)`, `p(3)`, `p(4)` |

The numbers have 64 bits. A Prolog integer in this system has 28, and a counter of that size would be used up in less than half a minute by a fast loop. This is a reason to keep the number of a call outside of the cells of the program, and Section 4 has a place for it.

So the first half of the problem is simple. A removed clause stays in the list, and every call decides by itself what it sees. The second half is to find out when the clause can go.

## 3. Who can come back

### 3.1 One step ahead

A call can read a clause again only if it has left a choice point. The first step is therefore to leave as few as possible. The library looks for the next clause before it uses the present one:

```prolog
'$stored'(G) :- '$first'(G, R, T), !, '$barrier'(B), '$next'(R, T, G, N), '$run_clause'(N, R, T, G, B).

'$run_clause'(0, R, _, G, B) :- !, '$fetch'(R, G, Body), '$goal'(Body, B).
'$run_clause'(_, R, T, G, B) :- '$open'(T), '$fetch'(R, G, Body), '$goal'(Body, B).
'$run_clause'(R, _, T, G, B) :- '$next'(R, T, G, N), '$run_clause'(N, R, T, G, B).
```

`R` is the record that is used now, and `N` the next one that this call can use, or 0. If there is none, the first clause of `$run_clause` runs, and no choice point stays. The call is finished with the store as soon as `$fetch` has copied `R`. In the counter, `retract(count(M))` finds one clause and no second one. So nobody can come back, and the clause can go immediately.

If there is a next clause, the call notes with `$open` that it can come back for `N`.

### 3.2 The end that nobody announces

When does a call stop being able to come back? When its choice point is gone, and that happens in three ways. The call reaches its last clause. A cut removes the choice point, together with any number of others. Or an error goes past it to a handler. Only the first of the three passes through code that belongs to the call. A cut is one assignment: the address of the newest choice point is set to an older one. This is why it costs nothing, and it is also why nobody learns which calls have ended with it.

Three ways to deal with this were considered.

- **Count the open calls of each predicate.** A cut would have to count down for each choice point that it removes. It would no longer be one assignment, in every program.
- **Walk through all choice points** and see which of them are calls of `$run_clause`. This finds exactly the open calls. It costs time for every choice point of the program, so it can only be done from time to time, for example when a certain number of clauses has been removed. The textbook on which this system is based does it in this way. Between two walks, removed clauses stay in the lists, and every new call has to pass over them.
- **Keep a list of the open calls**, and find out later which of them have ended. This is what the system does.

## 4. The stack of readers

### 4.1 One entry for each call that can come back

`$open` writes an entry for the call into a second stack. I call such a call a **reader**.

| Word | Content |
|---|---|
| now | The number of the call, 64 bits |
| choice | The address of its choice point |
| alt | What this choice point contains in its first word: the number of the function that tries the rest |
| proc | The predicate that it reads |
| before | The next older reader of the same predicate |
| jump, depth | For searching (Section 4.4) |
| waiting | Removed clauses that go when this reader has ended |

An entry has ended if its choice point is gone, and this can be seen from the entry. Either `choice` lies above the newest choice point. Or something else stands at this address now, and its first word is not `alt`.

The two directions of this test are not equally good. If the call can still come back, its choice point is where it was, and the test always says so. That is the direction that has to be exact, because otherwise a clause would go too early. In the other direction there is one accident: another choice point can stand at the same address, and an argument in it can happen to have the same bits as `alt`. Then the entry stays a little longer than necessary.

Choice points vanish from the top of their stack, and entries are made in the same order as their choice points. So the entries that have ended always stand at the top. One loop finds them all, and each entry is removed once:

```text
settle:
    while the newest reader has ended:
        remove it
        give back every clause in its list `waiting`
```

This runs at the beginning of each call of a predicate that can change, and at each removal. A cut stays one assignment.

### 4.2 Where a removed clause waits

Which calls can read a clause that is being removed? All calls that are open now have begun before this moment, so their numbers are smaller than `died`. What remains of the condition in Section 2 is `born <= number of the call`: a call can read the clause if it began after the clause was added.

The numbers grow from old readers to new ones. So the readers that can see the clause are the newest ones of its predicate, down to some oldest one. Readers end from the top of the stack. So this oldest one ends last, and when it has ended, no other call can read the clause. Calls that begin later have larger numbers than `died` and never see it.

Therefore the clause is put into the list `waiting` of the oldest reader that can see it. If there is no such reader, its memory is given back at once.

### 4.3 An example

This query opens a call, adds a clause, opens another call and removes two clauses:

```prolog
?- p(X), assertz(p(4)), p(Y), retract(p(2)), retract(p(4)).
```

At its first answer the store and the readers look like this:

```text
 record   born   died          reader   predicate   began at   waiting for its end
 p(1)       0     -              0        p/1           0       p(2)
 p(2)       0     2              1        p/1           1       p(4)
 p(3)       0     -
 p(4)       1     3
```

`p(2)` was there from the beginning. Both calls can read it, and the older one is reader 0. `p(4)` was added after `p(X)` had begun. Only `p(Y)` can read it, so it waits for reader 1. If the run goes back to `p(X)`, reader 1 ends and `p(4)` goes, while `p(2)` stays.

With `once(p(Y))` in the place of `p(Y)`, the second call is cut off after its first answer. Nobody is told about it. But when `retract(p(2))` calls `settle`, reader 1 is found to have ended. After that `p(4)` has no reader, and its memory is free at once:

```text
 record   born   died          reader   predicate   began at   waiting for its end
 p(1)       0     -              0        p/1           0       p(2)
 p(2)       0     2
 p(3)       0     -
 free
```

A method that keeps a clause until every call that began before its removal has ended would keep `p(4)` here, because of reader 0. In a long loop inside of an open call this is the difference between the memory of one clause and the memory of a million.

### 4.4 Finding the oldest reader

The list `before` leads from the newest reader of a predicate to the older ones. Usually there are few. But this ordinary loop leaves one call open for each clause:

```prolog
empty :- retract(o(X)), use(X), empty.
empty.
```

With 100,000 clauses there are 100,000 readers, and walking through all of them at each removal would take a number of steps that grows with the square. So each entry has a second link, `jump`, which leads over many entries at once. It is chosen when the entry is made, from two older ones, and it never changes:

```text
b = the next older reader,  j = the jump of b
jump = the jump of j   if   depth(b) - depth(j) = depth(j) - depth(jump of j)
       b               otherwise
```

The search takes the jump if the reader there can still see the clause, and the single step otherwise. The method is by E. W. Myers (1983). The number of steps grows with the logarithm of the number of readers. In a model with a million open calls it was at most 55.

Before any code was written, the whole design of this section ran as a model of 100 lines of JavaScript next to a much simpler one, in which each call has a list of the clauses that it still has to read. In 2,000 random runs with 144,000 removals the two agreed on every step: which clauses a call reads, and which records are free.

## 5. The order of the steps

Three rules about the order of steps are not visible in the data structures.

**The next clause is found before the present one runs.** While a body runs, it can remove any clause. If the call looked for its next clause only when it comes back, it would start from the record `R`. But the call has noted that it can come back, so what protects `R` and `N` is its entry in the readers. The rule that belongs to it is that `$open` runs before the body does. Without it, the body removes `N`, no reader is found, and the memory is used for another clause. The call comes back and reads that one.

**A call that comes back keeps its entry.** One could remove the entry when the run comes back, and make a new one for the next clause. In between, `settle` could run and see an entry that has ended. The clauses that wait for it would go, and one of them can be exactly the clause that the call is about to read. So the entry stays, and between the choice point and the copy of the clause nothing may call `settle`.

**A removal first asks whether the clause has been removed already.** This case looks impossible, since a call only finds clauses that are there. This query produces it:

```prolog
?- retract(p(X)), retract(p(3)), fail.
```

1. `retract(p(X))` removes `p(1)` and can come back, for `p(2)` and `p(3)`.
2. `retract(p(3))` removes `p(3)`. The first `retract/1` can read it, so it waits for that reader.
3. The run goes back. The first `retract/1` removes `p(2)`, and `retract(p(3))` fails now.
4. The run goes back again. The first `retract/1` arrives at `p(3)`, which it is allowed to see. It is the last one, so its choice point is gone, and its reader has ended.
5. It removes `p(3)`, for the second time.

Step 5 must do nothing except succeed. But if it began with `settle`, the reader would be found to have ended, the record would be given back, and the removal would go on with memory that belongs to nobody. So the first thing it does is to look at `died`.

I wrote the function in the right order, and its comment gives the reason. A reviewer then asked for a test that fails when the order is changed. There was none. Section 9 explains why, and what had to change.

## 6. The memory of removed clauses

Clauses have different sizes. A program that fills the store with small clauses, removes them and adds large ones needs the memory of many small ones as one piece. So the store is a sequence of **blocks** without gaps. Each block knows its size and the block to its left. A block that becomes free is joined with a free neighbour on each side, so two free blocks never stand next to each other.

Free blocks are kept in lists, one for each size class from a power of two to the next. A word contains one bit for each list that is not empty. To find a block, the store looks at the first one of the class, and then takes the first block of the next larger class with a bit, where each block is large enough. Both functions take a fixed number of steps. Only if the store is almost full does the search go through the rest of its own class, before it gives up.

One test fills a store of 64 KB with about a thousand small clauses until an error is thrown, catches the error, removes them all, and adds a clause with a list of 5,000 elements, which needs 40,000 bytes in one piece. A clause that is too large gives an error as well, the predicate has no part of it, and the program goes on.

## 7. The first argument

A call `app([1,2], L, R)` cannot use the clause `app([], L, L)`. The compiler of ordinary predicates has always looked at the first argument before trying clauses. For stored clauses, each record has a word with the kind of its first argument: the constant itself, the name and number of arguments of a structure, or a mark for a list. The call computes the same word for its own first argument and passes over records that cannot fit.

This saves the copying of a clause that would fail. It has a second effect, which is more important in a long run. If no other clause can fit, there is no next clause, no choice point and no reader. The memory of the heap can be collected, and removed clauses do not wait.

It does not save the walk. A predicate with 10,000 facts still has 10,000 records to look at. That needs a table from arguments to records, and a later package, which keeps tables of answers, needs the same.

## 8. What it costs

The times are from a reserved CPU of the timing machine, an AMD Ryzen 9 3950X. They were measured before the merge with the other half of the ticket. After it, the same script gives times that differ by up to 11% in both directions. One line differs more: with a call of *another* predicate open, a step takes 173 ns natively instead of 145. I did not examine this.

**A million changes.** One step is `retract/1` and `assertz/1` of a counter. The million is divided into ten pieces of 100,000 steps:

| ns for one step | Piece 1 | 2 | 3 | 5 | 7 | 9 | 10 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Native, no call is open | 162 | 158 | 158 | 158 | 158 | 157 | 157 |
| Native, a call of the same predicate is open | 160 | 154 | 151 | 153 | 154 | 155 | 156 |
| WebAssembly, no call is open | 417 | 187 | 186 | 186 | 186 | 186 | 187 |
| WebAssembly, a call of the same predicate is open | 450 | 215 | 215 | 215 | 215 | 215 | 216 |

The time does not grow. The first piece as WebAssembly contains the compilation by V8. A test runs such loops for 20,000 steps and looks at the memory afterwards. It finds fewer than ten clauses and less than 1,500 bytes in use.

**One open call for each removed clause.** Adding and removing one clause with the loop `empty` of Section 4.4 takes 202 ns for 1,000 clauses and 371 ns for 100,000, as machine code. The number of steps for each clause is the same, and the memory that is touched is a hundred times larger. So the caches of the processor are the likely reason. I did not examine this.

**Compiled and stored clauses.** Reversing a list of 30 elements takes 496 calls:

| µs | Native | WebAssembly |
|---|---:|---:|
| Compiled clauses | 1.9 | 2.2 |
| Stored clauses | 30.2 | 32.2 |
| Stored clauses, with the list as the second argument | 82.6 | 93.5 |

A stored clause is about 15 times slower than a compiled one: it is copied and unified in full, and its body is run as a term. The third line shows what the kind of the first argument is worth. In that version the first argument is always a variable, so it rules out nothing.

**Programs that change nothing.** The compiler first links a program as if it had no store. Only if that program can reach a goal that changes or reads clauses does it link again. So a program without such goals contains nothing of all this. This was compared before the merge: of the seven benchmark programs, two are the same as without this work, byte for byte. Five have seven bytes more, because the function that copies a term has a second parameter now.

## 9. What the tests could see

### 9.1 Three kinds of evidence

- **A reference.** The machine of the textbook's chapter on this subject has the same predicates, and it is written in a completely different way. 95 fixed goals and all random programs are compared with it: every answer in order, the error, and at the end the list of all clauses. Where the reference decides something differently from the standard, or has no `abolish/1`, the outcome is written out in the test.
- **A look at the memory.** After each answer, a function in TypeScript reads the store. It follows the blocks from one end to the other, all lists of free blocks, the clauses of each predicate and the readers, and it checks every rule that the design states. For example, each removed clause is in exactly one list `waiting`, and its reader is the oldest one that can see it.
- **Planted mistakes.** A script changes one thing in a copy of the compiler and reports which tests notice it. There are 25 such changes.

The random programs add, remove and read clauses inside of `findall/3`, `catch/3`, alternatives and cuts, up to two levels deep, and the added clauses have bodies that do the same.

### 9.2 A call that had no answer

The most serious mistake of the first version was found by the first fixed goals, and not by some 550 random programs before them:

```prolog
?- p(X), retractall(p(_)).
```

It had no answer at all. The reason has nothing to do with removing clauses. A fact in the store has the body `true`, and `$goal` runs this body like any other goal. To do so, it needs the predicate `true/0`. The compiler only compiles what a program can call, and it finds that out by collecting all names that occur in its terms. The body `true` of a fact is not in the text, so `true/0` was not counted. In a program that mentions it nowhere else, the call of `true` failed.

Why had the random programs not shown it? Each of them ended with a query of the same form, `catch(Goal, Error, true)`. The generator put this frame around the interesting part so that errors would not hide the other answers. The frame contained the word `true`, in every program.

A generator has two parts: what it varies, and what it always adds. The second part is never tested, because no program is without it.

### 9.3 The rule that no test could see

Section 5 has three rules about order. Two of them were easy to break in a visible way. When the call finds its next clause only after the body has run, or notes too late that it can come back, the 34th or 47th random program is wrong, and so are three fixed tests.

The third one was not. With `settle` in front of the question whether the clause has been removed already, all fixed tests passed, and the random programs, too. The record was given back, and then the machine read the word `died` in it. Nothing had overwritten it yet, so `died` still said that the clause had been removed. The answer was right, and the memory was in order.

This is a mistake that waits for a later change. If the store one day writes something into the free blocks, or allocates between the two steps, the same line destroys the store.

The garbage collector of this system has a test mode in which it collects at every call and overwrites everything that it gives up. The store does the same now in this mode: each block that is given back, and each reader that has ended, is filled with ones. In the word `died`, this means "never removed". With the mistake planted, the sixth random program fails, and so do two new fixed goals that go through the five steps of Section 5.

### 9.4 What a planted mistake proves

These are the changes that concern what a call sees and when a clause goes:

| Change | First random program of 200 that shows it | Fixed tests that fail |
|---|---:|---:|
| `$erase` calls `settle` before it looks at `died` | none; 6 with a collection at every call | 1 |
| `$next` looks for `N` only when the call comes back | 47* | 3 |
| `$open` runs only when the call comes back | 34 | 3 |
| A call sees what was added after it began | 34* | 2 |
| A call sees the change after it | 34* | 1 |
| A call does not see what is removed while it runs | 47 | 1 |
| `asserta/1` puts a clause behind the first one | 2 | 1 |
| A variable as first argument of a clause is compared with the call's argument | 7 | 2 |
| A removed clause goes at once, whoever reads | 47* | 2 |
| A removed clause waits for the newest reader instead of the oldest | 13 | 1 |
| The search for the oldest reader takes `jump` without a look | none | 1 |
| A call that began directly after the clause was added is not counted | 43* | 2 |
| A reader has ended as soon as its choice point is the newest one | 47* | 2 |
| Only the address of the choice point is compared | none | 1 |
| The first clause of a predicate stays a removed one | none | 1 |

\* The program did not end in time. The unchanged compiler needed less than a third of the limit at the same moment.

The table is from before the last change of the tests, which Section 9.5 mentions. They ask the same questions since then, but the changes were not planted again.

The first version of this table was wrong in several rows, and all of them looked like good news.

- Three changes did not compile. Every test "noticed" them.
- Three were counted because something was stopped: two random programs after ten seconds without output, and one fixed test. One of these programs needs 19 seconds even with the correct code, when a collection runs at every call. The others had only met a busy computer.
- One test ran on a copy of the compiler that was made while I was editing the tests.

A row says something only if the unchanged compiler passes the same test under the same conditions. The script now takes the compiler from a commit, runs it without a mistake first, and when it stops something, it runs the unchanged compiler again at that moment.

Two rows of the first version were bad news, and more useful. For the change "only the address of the choice point is compared", nothing failed. The answers stay right, and a clause merely waits too long, so a comparison of answers cannot see it. There is a test now in which other choice points stand where the one of a cut call was, and it looks at the memory.

The other one is a test for clauses that are large. Before a clause is copied into the heap, the library has to ask for room, so that the collector can run first. The test had a clause of 240 KB in a heap of 1 MB, and it passed without that question, because there was room for one more copy. I made the heap smaller, and believed that this was enough. The repaired script showed that it was not. After a collection the heap may grow to twice of what is alive, and the clause had exactly the size of all that was alive. So each copy filled this space, and the next one began behind a collection, whether anybody asked or not. Now the clause is a little smaller than what is alive. A second copy follows the first one without a collection in between, and it goes over the end of the heap if nobody asks.

One more change was noticed by nothing, and it turned out to be correct. When a call went on with its next clause, `$open` removed the newer readers itself. Leaving this out changes no answer and no rule, because those readers have ended, and the next `settle` finds them. The loop is gone.

### 9.5 Two halves that are both right

The built-in predicates for terms, names and output were built at the same time by somebody else, on another branch. Each half passed its tests. Three mistakes would have been possible only in the program that has both.

**Names that a run makes.** With `atom_concat/3` and `=..` a program can make the name of a predicate that its text does not contain:

```prolog
atom_concat(foo_, '1', N), G =.. [N, a], assertz(G)
```

A new name gets a new row in the symbol table, and the store has an entry for each row, which says whether the predicate exists. Rows are never given back, because terms refer to them by number. When the same compiled program runs a second time, the row of `foo_1/1` is still there. Its entry must not be: at the beginning of a run, `foo_1/1` does not exist. The first half has no entries, and in the second half no row appears while a program runs. So neither had a reason to write zeros there. In the merged code `start` does it.

**Functions that only a stored clause mentions.** The routine for arithmetic contains the functions that occur in the program, and no others. In

```prolog
:- dynamic(f/1).
f(max(1, 2)).

?- f(E), X is E, retractall(p(0)).
```

the only `max` is in a clause that is not compiled. The first plan wrote the clauses into the store as the last step of the compilation. By then the routine was finished, and `X is E` would have been a `type_error`. Now the store is written first.

**Two predicates of one name.** Both halves had a helper predicate `'$atom'/1` and one called `'$name'/2`, with different meanings. The version control reported no conflict, since they stood in different lines.

For each of the first two there is a test now that asks for the answer that the standard gives. For the second one the test was wrong at first. Its query was `f(E), X is E`, and it passed also with the store written last. The query changes nothing, so this program has no store, and `f/1` is compiled like any other predicate. The planted mistake showed it. I added `retractall(p(0))`, and the test still passed: another clause of the same test program used `=..`, and a program that can build terms from parts gets all functions. Only in a program of its own does the mistake give the `type_error`.

The first of the three came back in the tests themselves. Compiling takes much longer than most questions run, so one compiled program now answers all questions of a test, each in a run of its own. Between two questions the test puts the tables of names back as the compiler wrote them, and with them the number of the next free row. `start` uses this number to find the entries that it has to clear. With the number put back it finds none, and the entries of the last question stay, in an area that lies elsewhere in memory. I put four questions of this kind to one program. The first one had the right answer, and the other three had none. The machine code was right each time, because a test cannot write into its memory, so its rows stay and `start` clears them. The test now puts the entries back together with the names.

None of the random programs could have found any of this: the generator for programs that change themselves has no goals that make names, and the reference that it is compared with does not know such goals.

## 10. Limits, and what comes next

- **Each run has a database of its own.** It begins with the clauses of the text, and it is gone when the query is closed. In most Prolog systems `assertz/1` changes the program for later queries. Here a program is a value, and the same query gives the same answers.
- **A call with a known first argument looks at all records.** Section 7 names the package that needs a table.
- **Stored clauses are slow** in comparison with compiled ones. A planned package gives them an instruction set of their own, if a program needs it.
- **The store does not grow.** Its size is an option, and a full store is an error that a program can catch.
- **A program that makes names and runs terms as goals has a store in any case**, and the whole library with it, because it can put together the name of `assertz/1`.

The next packages of the roadmap build tables on this store: the answers of a goal are kept as records, and a call that is asked again reads them. They need two things that are missing here, a way to find a record by its content and a call that does see what is added while it runs.

## 11. What to keep in mind

- Removing something has two parts. New readers must not find it, and that is simple. Old readers must be able to finish, and the difficulty is to learn when they have.
- If an end is not announced, it can be checked later, at the moment when somebody needs to know. The check has to be exact in one direction only. It is worth deciding which one, and saying so.
- "Everybody who began before this moment" is a larger set than "everybody who can read this". The difference decides whether a long run needs constant memory.
- A structure that grows and shrinks at one end gives an order for free. Here it makes the last reader of a clause a single entry, and not a set.
- When memory is given back, its content stays readable until somebody writes to it. A test that is supposed to find a use after that has to overwrite it.

## Source and experiment guide

Source files are in [`apps/prolog/src`](https://github.com/go-go-golems/compiler-toolkit/tree/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/apps/prolog/src):

| File | Subject | Section here |
|---|---|---|
| [`store.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/apps/prolog/src/store.ts) | records, readers, blocks, and the clauses of the text at the start of a run | 1.2, 2, 4, 5, 6 |
| [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/apps/prolog/src/library.ts) | `$stored`, `clause/2`, `assertz/1`, `retract/1` and the others in Prolog, with their errors | 1.1, 3.1, 5 |
| [`link.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/apps/prolog/src/link.ts) | whether a program has a store, and what stored clauses can call | 8, 9 |
| [`compile.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/apps/prolog/src/compile.ts) | the goals of the library that are machine code: `$first`, `$next`, `$fetch` | 3.1 |

In [`apps/prolog/test`](https://github.com/go-go-golems/compiler-toolkit/tree/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/apps/prolog/test), `store.test.ts` has the fixed programs, `store.ts` the check of the memory, `random.ts` the generator (`compareChanges`), and `together.ts` puts many questions into one program.

The ticket [`CTK-PROLOG-003`](https://github.com/go-go-golems/compiler-toolkit/tree/d2d9f6047cb53abfa3895a8a4417543e3f05a3c5/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change) has the design guide `design-doc/02-…` with all invariants, errors and rejected alternatives, the diary `log/02-…`, and these experiments:

| Script | Output | Used in |
|---|---|---|
| `30-reader-stack.mjs` | `30-reader-stack.txt` | 4.4 |
| `35-report-values.ts` | `35-report-values.txt` | 2, 4.3 |
| `32-speed.ts` | `prolog-003-clauses.md`, after the merge `prolog-003-merged.md` | 8 |
| `33-programs-without-changes.ts` | `33-programs-without-changes.txt` | 8 |
| `34-planted-mistakes.ts` | `34-planted-mistakes.txt` | 9 |
