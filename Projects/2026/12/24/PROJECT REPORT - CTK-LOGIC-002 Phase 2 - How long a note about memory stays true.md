---
title: "How long a note about memory stays true"
aliases:
  - CTK-LOGIC-002 phase 2 report
  - Invalidation in a Datalog and a Prolog engine
tags: [project, project-report, compiler-toolkit, compilers, datalog, prolog, memory-management, garbage-collection, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/logic-phase-2
tickets: [CTK-LOGIC-002, CTK-DATALOG-003, CTK-PROLOG-002]
revision: "8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce"
---

# How long a note about memory stays true

Four services call each other. `app` calls `web` and `log`, and both of them call `http`. Nobody knows what `http` calls, so asking for it is an error. This is the system as a Prolog program, with a question at the end:

```prolog
calls(app, web).  calls(app, log).  calls(web, http).  calls(log, http).
calls(http, _) :- throw(unknown(http)).
uses(X, Y) :- calls(X, Y).
uses(X, Z) :- calls(X, Y), uses(Y, Z).

?- findall(S, catch(uses(app, S), unknown(P), S = failed(P)), L).
```

The question asks for the list of all services that `app` uses, directly or through others. If the search meets the error, `failed(http)` goes into the list instead. The right answer is `L = [web,log,http,failed(http)]`. One version of the compiler in this report answered `L = [failed(http)]`. Three answers had been found, stored, and lost.

A Datalog program computes for the same services how long a request takes to arrive. An early version gave the right result, 5 milliseconds for `http`. But beside this value, memory contained the statement that it had been computed from the row for `web`. That is false. The way through `web` takes 10. In a longer computation, a false statement of this kind made the engine refuse a correct program.

The two mistakes have the same form. The engine had written down something about its memory, and it was true at that moment. Then memory changed. The statement stayed as it was, and somebody used it.

Both engines belong to [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit), and both were extended in phase 2 of a common roadmap. Datalog got negation, `min` and `max`. Prolog got garbage collection, `catch/3`, `findall/3`, and errors of arithmetic that a program can catch. These features seem unrelated, but each of them makes something invalid that is already in memory. So this report follows one question through both engines: **how does an engine know that something it has noted about its memory is still true?**

> [!summary] The argument in five steps
> - A note is true for a limited time. It becomes false when what it describes changes, and nothing in memory shows this.
> - Datalog never changes a finished row. It gives each invalid row a number that works as a date, and each reader compares the date with its own time. Prolog overwrites what is no longer needed, so one collector has to find and correct all notes.
> - Four defects that the phase found, and one gap in a test, were notes that somebody used too late. Two of the defects sat at the one place where the normal rule of their engine does not hold.
> - A test shows such a defect only if a note is written, becomes false, is used, and changes a visible result. For each defect that the random programs missed, one of these steps was missing.
> - Programs that use none of the new features pay in one engine and not in the other. The reason is how much the compiler can know before the program runs.

**Status.** Phase 2 is built and merged into the branch `ctk/logic-phase-2` at [8bd2c17](https://github.com/go-go-golems/compiler-toolkit/commit/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce). Since the evening of 2026-12-24 it is in `main`, together with phase 3, as [#144](https://github.com/go-go-golems/compiler-toolkit/pull/144) (merge [5ab0f24](https://github.com/go-go-golems/compiler-toolkit/commit/5ab0f243f31cbebd26aa480751e087f7f1b016f4)). All test suites that the two phases can affect have passed on the finished code: 153 items on two machines, one with x86-64 and one with AArch64. GitHub's own test job has passed, too. The long random runs found no difference either, 358 of them on x86-64 and 84 as machine code on AArch64. All these runs came after this report, whose other sections are as they were written then.

This is the sequel to the [[PROJECT REPORT - CTK-LOGIC-002 Phase 1 - What two opposite languages share in one compiler and what its checks could see|report on phase 1]]. The two tickets of the phase have reports of their own, on [[PROJECT REPORT - CTK-DATALOG-003 - When a new fact makes an old row wrong|negation and best values]] and on [[PROJECT REPORT - CTK-PROLOG-002 - What a Prolog program still needs when its memory is taken back|garbage collection and errors]]. They explain the algorithms, and this one compares them. It can be read first, by anybody who can read TypeScript. All output of the two examples was printed by [a script](_assets/ctk-logic-002-phase-2-example.mjs), and [its output](_assets/ctk-logic-002-phase-2-example.txt) is stored beside it.

## 1. Two engines and their memory

An **engine** here is the program that the compiler generates from a Datalog or Prolog text, as WebAssembly or machine code, together with some JavaScript around it, the **host**. Both engines keep their data in one array of 32-bit words, called linear memory. An address in it is an ordinary integer, and no type says which words are addresses.

### 1.1 Datalog: rows until nothing new appears

```prolog
service(app). service(web). service(log). service(http). service(old).
calls(app, web, 1). calls(app, log, 3). calls(web, http, 9). calls(log, http, 2).
start(app, 0).

time(X, min(T))     :- start(X, T).
time(Y, min(T + D)) :- time(X, T), calls(X, Y, D).
used(X)             :- time(X, T).
unused(X)           :- service(X), not used(X).
```

`calls(app, web, 1)` is a **fact**: `app` calls `web`, and the call takes 1 ms. All facts with one name form a **relation**, a table with **rows**. A line with `:-` is a **rule**, and the sign means "if". The second rule says: if X is reached after T, and X calls Y with the delay D, then Y is reached after T + D. `min` keeps only the smallest value for each Y. The last rule uses negation: a service is unused if `used` has no row for it.

The engine applies the rules in **rounds**. Each round starts from the rows that the round before has added, and proposes new ones. When a round adds nothing, the relation is complete. For `time` this gives:

| Round | Proposed | In the table afterwards |
|---|---|---|
| first | app 0 | app 0 |
| 1 | log 3, web 1 | app 0, log 3, web 1 |
| 2 | http 10 (through web), then http 5 (through log) | app 0, log 3, web 1, http 5 |
| 3 | nothing | the same |

The program can stay open. A **batch** adds more facts, and the engine derives what follows from them. The state after each batch is a **version**. Somebody who has asked for a relation in version 0 may still read the result when version 2 exists. Such a result is a **snapshot**.

### 1.2 Prolog: one answer after another

Prolog reads its rules, called **clauses**, as instructions for a search. For `uses(app, S)` it takes the first clause of `uses`, then the first clause of `calls` that fits, and reports `S = web`. If the caller wants another answer, or if something fails later, the search goes back to the most recent place where another clause was possible. Such a place is a **choice point**. Everything that happened after it is undone.

Lists and other terms are built in an area called the **heap**. New cells are added at its top. Other areas contain the choice points and the **environments**, the variables of clauses that wait for one of their calls to return.

Two predicates of phase 2 matter here. `findall(S, Goal, L)` searches for all answers of `Goal` and puts the value of S for each of them into the list L. `catch(Goal, Error, Recovery)` runs `Goal`. If the goal throws a term that fits `Error`, everything goes back to the state in which the `catch/3` began, and `Recovery` runs instead. (`catch/3` means: the predicate `catch` with three arguments.)

### 1.3 What was never invalid before

At the end of phase 1, the Datalog engine in linear memory only appended rows. A row that had been derived stayed right for ever, because more facts could only lead to more rows. In Prolog, a cell of the heap was given up only when the search went back to a choice point that was older than the cell. Then nothing could refer to it any more.

In both cases a note about memory could not become false while somebody was able to use it. (There is a second Datalog engine, a database in JavaScript that keeps rows as objects. It could already remove facts. Below, "Datalog" means the engine in linear memory, unless the database is named.)

Phase 2 ends this in four ways. A better value replaces a row. A new row in `used` makes a row in `unused` wrong. A collector takes cells away in the middle of a computation. An error ends goals that are still running.

## 2. Datalog: keep the old row and give it a date

Let us add two batches to the program: `calls(app, http, 4)`, a faster way to `http`, and then `calls(http, old, 1)`, the first way to `old`. These are the rows of `time` and `unused` after the second batch, read out of linear memory:

```text
time: base 0, end 6, valid 5
  row 0: app 0    made from -
  row 1: log 3    made from row 0
  row 2: web 1    made from row 0
  row 3: http 5   made from row 1  replaced by row 4
  row 4: http 4   made from -
  row 5: old 5    made from -
unused: base 1, end 1, valid 0
  row 0: old
```

Row 3 is still there with its old value. The better value has become a new row at the end, and a word beside row 3, its **heir**, contains the number of the new row. In `unused`, the only row is still there, too. This relation had to start again, because `used` had got a new row and `unused` depends on what is absent there. Starting again takes one assignment: `base` is set to the current end, and rows in front of `base` do not count any more.

Is row 3 valid? The question has no answer without a second one: for whom? A snapshot of version 0 has the end 4, so it contains rows 0 to 3. For this reader, the heir is a row that does not exist yet, and `http 5` is right. A snapshot of version 1 has the end 5. Its reader sees the heir and has to skip row 3. The rule in [`linear.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/datalog/src/linear.ts) is one comparison:

```ts
/** The numbers of the rows that belong to a version. An heir that came later does not count. */
function* valid(memory: DataView, { heirs }: Area, { base, end }: Extent, from = base): Generator<number> {
  for (let r = from; r < end; r++) {
    const heir = heirs === undefined ? 0 : word(memory, heirs, r);
    if (heir === 0 || heir > end) yield r;
  }
}
```

(The stored number is one higher than the row's, so that 0 can mean "no heir".) I took a snapshot of each version and read all three after the last batch, without any copy in between:

```text
version 0: time app 0, log 3, web 1, http 5 | unused old
version 1: time app 0, log 3, web 1, http 4 | unused old
version 2: time app 0, log 3, web 1, http 4, old 5 | unused -
```

This works because rows are only appended. A row with a higher number was found later, so **a row number is also a point in time**. The heir is a note with a date: "invalid since row 4". It is written once, and it does not become false. A reader that is older than the date ignores it, and nobody has to know which readers exist.

The invalid rows take room. If there are more of them than of the valid ones, and more than 65,536, the valid rows are copied into a new, empty instance of the module. Now every row has another number, and every note that contains a number would be false. The engine does not correct these notes but leaves them behind. The new instance starts without heirs, its indexes are built again, and old snapshots keep the old memory, in which their numbers are still right.

## 3. Prolog: overwrite the old cells and correct every note

Prolog cannot keep everything. A loop that runs a million times and builds a list in each step would fill any memory. The heap is given back when a search fails, and here, too, addresses are points in time. A choice point notes the top of the heap when it is made. Later cells get higher addresses. If the search returns to the choice point, everything above the noted address is younger, and one assignment removes it.

`catch/3` makes a choice point when it begins. In the example, this many cells of the heap are in use at the entry of three functions:

```text
heap in use at the entry of catch/3:            20 cells
heap in use at the entry of throw/1:            27 cells
heap in use at the entry of $catch/4 or 2 #0:   20 cells
```

The last function runs after the error. The 7 cells of the goal are gone.

But a loop that never fails never returns to a choice point. For this case there is now a garbage collector. It finds out which cells the program can still reach, and moves them together over the others. After that, almost every note in memory is wrong, because the cells have other addresses. So the collector has to correct all of them: references between cells, variables in environments, arguments that a choice point has saved, the noted tops of the heap, and the **trail**, a list of the variables that must be reset when the search goes back.

The two solutions are opposites.

| | Datalog, linear memory | Prolog |
|---|---|---|
| What becomes invalid | A row, by a better value or because its group starts again | Cells that nobody can reach, answers and terms of a goal that an error has ended |
| What happens to it | It stays where it is | It is overwritten |
| Who decides about validity | Each reader, by comparing two numbers | The collector, once for everybody |
| What has to be known | The time for which the reader asks | Every place that can contain an address |
| What happens to notes | They are never corrected. After a move they stay with the old memory | All are corrected in each collection |
| A forgotten case shows as | A row too many or too few in one view | A reference to something else, noticed later or never |

The second column needs a complete list of places, and the list is hard to get right. A word in an environment looks like an address, whether the clause will read it again or not. The compiler therefore writes a table that says, for each place where a clause waits for a call, which words it will read afterwards.

One statement cannot be corrected, and this decided the algorithm. The generated code compares a cell with a choice point each time a variable gets a value: is the cell older? Lower addresses mean older cells. A collector that copies the reachable cells into a new area is simpler, but it changes their order, and then this comparison would be wrong everywhere. So the collector slides the cells down and keeps the order.

## 4. Two notes that somebody used too late

Datalog's rule is that rows do not change. Prolog's rule is that whatever is younger than a choice point can be thrown away. Each engine has one place where its rule does not hold, and in each engine the most instructive mistake of the phase was at that place.

### 4.1 The row that is changed after all

In round 2 of the example, the engine proposes `http 10` and then `http 5`. No reader has seen the first of them, because a round's rows become visible only at its end. Appending a second row and an heir would be waste. So the engine writes 5 over the 10, in the same row. This is the only case in which a stored row gets another value.

Beside the row stands its **origin**, the word that the listing shows as "made from". It is needed for programs that never end. If a cycle of calls had a negative sum of delays, `min` would find a better value on each way around. The host looks for this after 64 rounds. It follows the origins backwards from the newest row, and if the same service occurs twice, a cycle has improved the value. (A dash means that the value was not made from a row of the round before. Only chains of consecutive rounds matter here.)

This is version 0 of the example in the finished code, and in the code before commit [9279e87](https://github.com/go-go-golems/compiler-toolkit/commit/9279e87):

```text
proposed: time(http, 10) from row 2
proposed: time(http, 5) from row 1

finished:         row 3: http 5   made from row 1        row 1 is log 3, and 3 + 2 = 5
before 9279e87:   row 3: http 5   made from row 2        row 2 is web 1, and 1 + 9 = 10
```

In the old code, the first proposal wrote a value and its origin, and the second one wrote only a value. From then on, two words that belong together came from two different proposals. In the example nobody asks, because the program ends after 3 rounds. In a program with more than 64 rounds, the host can meet a cycle that the rules never went through, and it then stops a correct program with the message `the min improves without end`. The Datalog report shows such a graph.

The correction writes both words in the same step ([`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/datalog/src/mid.ts)):

```ts
c.store(place, value);                                       // no view and no version contains the row yet
if (t.origins) c.store(c.word(t.origins, old), args[t.arity]);
```

The JavaScript database never had this mistake. There a better value is a new row object, and the origin is kept for the object. The two cannot separate, because nothing is overwritten.

### 4.2 The area that must survive the way back

When the search returns to a choice point, everything above the noted top of the heap disappears. `findall/3` could not work with this rule alone. It gets the next answer by letting the search go back, and the last answer would be gone. The thrown term of an error has the same problem. So both are copied into a separate **side area**, and copied back when they are needed.

An error also has to clean up this area. If a `findall/3` was running inside the goal that failed, nobody will collect its answers. In the first version, `catch/3` noted the end of the side area when it began, and an error set the end back to the noted address. A choice point does the same with the heap, and there it is right.

![The end of the side area at seven moments of the example, in two panels. Before the correction it rises from 2 to 12 words, and the handler sets it back to 2, below the three stored answers. In the finished code it rises from 6 to 16, and the handler sets it to 12, behind them.](_assets/ctk-logic-002-phase-2-side-area.png)

*The end of the side area while the example runs, before commit 8e57483 and in the finished code. An answer that is a name takes 2 words, and the term `failed(http)` takes 4. The finished code starts at 6 and not at 2, because each `findall/3` has a header of four words now.*

The order of events makes the difference. `uses(app, S)` gives the answer `web`, and with it the run *leaves* the `catch/3`. The `findall/3` around it stores `web` in the side area. Then the search goes back *into* the `catch/3` for the next answer. When the error comes, three answers stand behind the noted address, and none of them belongs to the goal that failed.

For the heap, "younger than this `catch/3`" and "not needed after its error" are the same cells. The side area exists for things that survive the way back, so there the two are different. A correct rule had been used outside of the area for which it is correct.

The correction does not search for a better address. It notes something else:

```prolog
catch(G, C, R) :- '$top'(S), '$catch'(G, C, R, S).            % before: S is the end of the side area
catch(G, C, R) :- '$in_findall'(S), '$catch'(G, C, R, S).     % now: S is the findall/3 around this catch/3
```

Which `findall/3` surrounds a `catch/3` cannot change while the `catch/3` can be entered again. Where the answers of that `findall/3` end does change, so this is not noted. It stands in the header, is updated with every answer, and is read when the error is caught. In the figure, this is the 12.

If the two predicates are exchanged, `catch(findall(S, uses(app, S), L), unknown(P), L = failed(P))`, both versions give the right answer, `L = failed(http)`. Here the answers belong to the goal that failed.

## 5. Notes that do not look like notes

The other cases are not addresses, and it is easier to overlook that they are statements with a limited time.

**The result of a test.** A Prolog clause writes cells without testing each time whether the heap has room. The test is made once, when a predicate is called, and it leaves a distance of 64 KB to the end. A clause cannot write more than that. A comment in the code described the distance as "what may be written between two tests of an area".

Consider a recursion that builds its result on the way back:

```prolog
f(0, a) :- !.
f(N, X) :- M is N - 1, f(M, Y), X = g(Y, N, N, N, N, N).
```

`f(40000, X)` makes 40,000 calls, and each passes the test. Only then do the 40,000 waiting clauses go on, one after another. Each writes a term of 7 cells, and none calls anything, so there is no further test. Every single test was right about its own clause: at that time there was room. But 40,000 clauses had been promised the same 64 KB.

![The top of the heap over the function entries of f(40000, X). It rises slowly to 40,000 cells during the calls and then steeply. Before phase 2 the line crosses the end of the heap at 262,144 cells and reaches 286,254, and the program answers no. The finished code stops at the limit of 229,376 cells with resource_error(memory).](_assets/ctk-logic-002-phase-2-heap.png)

*Measured [for this report](_assets/ctk-logic-002-phase-2-heap.txt) with the compiler of `main` and with the finished one, in a heap of 1 MB. The two lines are the same until the finished code stops.*

The old program wrote 24,110 cells into the environments, changed variables of waiting clauses, and answered `no`. There is an answer, but it does not fit into this heap. The finished code (commit [65794af](https://github.com/go-go-golems/compiler-toolkit/commit/65794af)) repeats the test before a clause returns, if it has written cells after a call, and reports `resource_error(memory)`.

This case fits the pattern only in part. The result of the test was used too late, as in Section 4. But the sentence in the comment did not become false, it had been false from the beginning. The defect was in `main` before both phases, and it was found when the design of the collector had to say exactly what the distance guarantees.

**A reserve.** If memory is full, that is an error, and the error is a term that needs memory. 64 bytes behind the side area are kept free for it, and it takes 28. The statement "there is room for this error" is true until the error is written. If the `catch/3` that takes it has no room either, a second such error follows, and a third. With 100 of them inside each other, 101 errors were written, 2,828 bytes. Now an error for full memory takes the place of the one that is being thrown ([4ded1b6](https://github.com/go-go-golems/compiler-toolkit/commit/4ded1b6)).

**A line in a test.** Random Prolog programs are compared with a reference, and programs that end with certain messages are left out. One of these messages was `out of bounds`. In phase 1 it meant that the area for the trail was full. Then came the collector. If it forgets a place, the program reads an overwritten cell, and the message for this is also `out of bounds`. So the comparison would have ignored the mistakes that it was meant to find. In the run that was examined it had hidden nothing. The line was found by reading, and removed.

## 6. The common form

| The note | True since | False since | Used |
|---|---|---|---|
| Origin of a row: "made from row 2" | The first proposal of a round | A better value is written over the row | When the host looks for a cycle, after 64 rounds or more |
| "Behind word 2 everything belongs to this `catch/3`" | The `catch/3` begins | A `findall/3` around it stores an answer | When an error is caught |
| "There is room for one clause" | The test at a call | Other clauses use the same room | When the clause goes on after its last call |
| "There is room for the error" | The run begins | The first such error is written | When the next one is thrown before the first is taken |
| "`out of bounds` means a full trail" | Phase 1 | The collector exists | In each comparison of random programs |

The notes stand in very different places: in two words of memory, in a jump that was not taken, in a constant, and in a regular expression. But in every line, writing and use are in different parts of the code, and the code between them does not look wrong. The `findall/3` stores its answer where it should. One has to know that a note exists somewhere else.

The correct parts of both engines keep their notes true in a small number of ways.

| Way | Datalog | Prolog |
|---|---|---|
| Write the note in the same step as the thing it describes | The origin, now | The table of words that a waiting clause reads is made while its code is generated |
| Give it a date, and let the reader compare | The heir | The noted top of the heap in a choice point |
| Note what cannot change, and read the state when it is needed | A snapshot keeps the numbers of its version, and reads the rows when somebody asks | `catch/3` notes its `findall/3`, and reads the end of the answers after the error |
| Make it true again before the next use | - | The collector corrects addresses. The heap is tested again before a clause returns |
| Leave it with the old memory | The move to a new instance | - |

The first way needs both things to change at the same place in the code. The second needs no list of readers, but works only while numbers follow the order of time. The third is easily overlooked: in Section 4.2, one can search for the right address, but no address stays right.

Not every defect of the phase has this form. Relations that depend on each other form a group and start again together. Then a function called `settle` finds out whether rows were lost, and an early version ran only if the *first* relation of the group had rows before. That is an incomplete condition. A relation with a best value and no other column produced an invalid module. The reference for Prolog had a `findall/3` that hid every `catch/3` around it. None of these was true at one time and false later.

## 7. The order of the work

The roadmap had fixed the order of the four packages before any of the code existed. The collector comes before `catch/3` and `findall/3`, and negation comes before `min` and `max`. In both cases the opposite order was possible.

### 7.1 The collector before the errors

The reason for this order was testing. The collector has a mode in which it runs at every call and overwrites everything that it gives up. A forgotten place shows at once in this mode, in every program that uses it. If the mode exists first, all tests of `catch/3` and `findall/3` run in it from the first day.

The packages could not be separated so well. The first commit for the collector, [29471f3](https://github.com/go-go-golems/compiler-toolkit/commit/29471f3), makes full memory an error that is thrown, so it already contains the side area and a first form of `throw/1`. The collector followed 38 minutes later, and `catch/3` and `findall/3` 20 minutes after that.

Did the order pay off? The evidence is mixed.

- **The collector's design found the defect of the heap** (Section 5), which was already in `main`. A design for `catch/3` alone would hardly have asked when the heap is tested.
- **The mode became part of the tests.** The second pass of `npm test` collects at every call, for every test that anybody adds. The next packages get this without any work.
- **The mode found neither of the two recorded defects in the error handling.** Both are in the side area, at which the collector does not look. A [script by the reviewer](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/10-catch-in-findall.mjs) tries nine goals of the kind of Section 4.2 in six ways, on three engines with and without the mode. The same eight goals were wrong in all six.

### 7.2 Negation before best values

Negation needs only the simpler half of invalidation: a whole relation starts again. Its commit for linear memory ([18aa3c6](https://github.com/go-go-golems/compiler-toolkit/commit/18aa3c6)) introduced `base`, the heirs, versions with a beginning and an end, and the comparison of old and new rows. The commit for best values ([917d8d9](https://github.com/go-go-golems/compiler-toolkit/commit/917d8d9)), 22 minutes later, used the same heirs for a second purpose. That no second mechanism was needed is the evidence for this order.

It had a disadvantage, too. A restart leaves one block of invalid rows in front of `base`, never a single one between valid rows. So part of the mechanism could not be tested before best values existed. One of the mistakes that were planted in the prototype, copying invalid rows along with the valid ones, can do no harm without them.

## 8. What the checks could see

Both tickets followed the same method. The author builds a prototype and writes a design, and a reviewer reads the design. Then the final code is written, compared with references, and tested with **planted mistakes**: single wrong changes, made on purpose, to see which tests notice them. At the end the reviewer reads the code and runs other programs.

### 8.1 A false statement on which everybody agreed

The first design of best values said that a row which is improved in place may keep its first origin. The reviewer agreed. The argument was that the first proposal also came from a row of the last round. So chains of origins still get longer with each round, and an endless program is still found.

All of this is true. But the origin has a second use. If a service occurs twice in the chain, the host concludes that the rules between the two have *made* the better value. For this, the values along the chain must really be made from each other. The argument did not mention this use, so the review could not see that something was missing. It would have helped to ask for each word in memory: what does it state, when does that change, and who reads it? Here two readers rely on two different statements, and only one was written down.

There was even an experiment, and it was misread. "Keep the first origin" had been one of the planted mistakes, and no test noticed it. So the line that stores the new origin was removed as unnecessary. The author's diary says afterwards: "A line of code that no test needs is either superfluous or untested. An argument has to decide which, and mine was wrong."

### 8.2 References that share no code

Nearly all results were compared with something that computes them in another way.

| Under test | Reference | Volume, with no difference at the end |
|---|---|---|
| Datalog, both engines | An evaluator from a textbook in the repository for the database, and the database for linear memory | 4,555 batches in the database, 4,490 in linear memory |
| Datalog, both engines | A second evaluator, written by the reviewer | 10,822 batches, and 5,379 on the final code |
| Datalog with hundreds of rounds | Bellman and Ford's algorithm for shortest paths | 4,008 batches, and 3,954 on the final code |
| Prolog | The textbook's Prolog, small and slow | 2,082 of 2,100 programs. The other 18 could not be compared, 16 of them because the reference gave up |
| Prolog's collector | A second collector in TypeScript, which sees the memory before and after | 4,954 collections |

These comparisons found mistakes throughout the work, among them three in the textbook's Prolog. But the defects of Section 4 passed them at first. The references were independent. The *programs* were the problem.

### 8.3 Four steps to a visible mistake

A note that is used too late gives a wrong result only if four things happen in one run. It is written. It becomes false. It is used. And the wrong use changes something that the comparison looks at. For each defect that random programs did not show at first, one can say which step was missing.

| Defect | Written and false | Used | Visible | What was changed |
|---|---|---|---|---|
| Origin | Often: in 40 of 60 small graphs | **Never.** Programs that end took at most 7 rounds, and the check starts at 64 | - | Graphs that improve for up to 433 rounds, and a test that reads every origin |
| Side area | Rarely: the goal must answer first and throw later, inside a `findall/3` | Rarely | **Almost never.** The list was compared with something and disappeared | A predicate in each program for this combination, whose list is an answer |
| Heap | In any deep recursion | **Never.** No random program is deep | - | Fixed programs with a small heap |
| Reserve | When two such errors meet | Yes | **Never.** All answers were right | A test that reads the end of the side area after the run |

For the side area, the author first made the generator combine the right constructs more often. 400 programs still showed no difference, because the last step was missing. With the list in the answer, each of ten runs with 40 programs found the defect.

In two of the four cases, the best test does not compare results. It reads the note and checks what it states. Is there a call whose delay is the difference between this row and its origin? Is the side area as long after the run as before? The first of these finds in graphs with 4 to 15 nodes what the comparison of results finds only if the graph has exactly the right length.

### 8.4 Planted mistakes

For Datalog there were 45 planted mistakes in the prototype and 72 in the finished code. All 72 are noticed, four of them only since new tests were written. For Prolog, all 26 in the prototype are noticed. In the finished code the recorded run covers 20 of 34, because it was stopped when the testing for this phase was shortened. (The Prolog report says 22 and includes two that were planted by hand.)

One of them repeats the defect of the heap. No random program notices it, and two of the fixed tests do. Planted mistakes measure tests in this way. As Section 8.1 shows, they do not say whether a line of code is needed.

### 8.5 What was found by reading

| Found | How |
|---|---|
| The heap has no test on the way back | By writing down what the 64 KB guarantee |
| An error removes answers of an outer `findall/3` | By the reviewer, reading the code of the side area |
| Errors for full memory pile up | By the author, reading the code again |
| `settle` asks only the first relation of a group | By describing the function around it in words, after more than 1,100 random programs had passed |

The wrong origin is the exception. Random graphs with hundreds of rounds found it, when two of three runs with the finished code failed.

The two methods look at different things. A comparison sees the states that its programs reach. A sentence such as "between two tests, at most this much is written" speaks about all states, and one can try to refute it without running anything.

## 9. What programs pay that use none of it

Programs without the new features should cost what they cost before. The two compilers were in different positions here.

A Datalog compiler sees all rules at once. It can decide for each relation whether its rows can ever become invalid: only if the relation has a best value, or depends on a negation or on another such relation. All others get no heirs and no `base`. For 303 random programs without the new features, the generated functions have the same operations as before, except for the two that manage a batch.

A Prolog compiler cannot decide whether a program will run long enough to need a collection, or whether an addition will overflow. So every program carries the new code. (An option leaves out the collector.)

![Two panels. Left, the change of the time of three Datalog programs in the database: the first version was 6, 13 and 16 percent slower than before the phase, the finished one is 9, 24 and 32 percent faster. Right, seven Prolog programs in the finished code: between -0.1 and +8.1 percent as machine code, and between +0.5 and +21.1 percent as WebAssembly.](_assets/ctk-logic-002-phase-2-cost.png)

*Change against the state before the phase, on a reserved CPU of an AMD Ryzen 9 3950X. Left: the middle one of three runs, each a median of 9. Right: the best of 12, for WebAssembly in the middle one of four processes.*

**The Datalog database became slower, and then faster than before.** The left panel is about the JavaScript database, not about generated code. It keeps rows in a map with a text as the key, and making the text is its most expensive step. The first version asked the new question "is there already a row that is as good?" in the general function that adds a row. The question made the key, and storing the row made it again. Four keys for each new row became seven. No comparison of results shows this, and the number of matches, which the tests compare, was the same. A timing run by the reviewer showed it. The finished version ([4bdf5a3](https://github.com/go-go-golems/compiler-toolkit/commit/4bdf5a3)) makes one key and passes it on. In the third program, 961,880 keys became 317,661.

**Prolog as WebAssembly is up to 21% slower.** For the worst case, `nrev`, which reverses a list, the cause is known. V8, the engine that runs WebAssembly in Node, copies functions of up to 500 bytes into their callers. The central function of `nrev` had 499 bytes, and with the test for the collector it has 513. If an option sets V8's limit to 400 or to 2,000, the old and the new version execute nearly the same number of instructions. So the new code is cheap, and passing the limit is expensive.

**Arithmetic can now fail visibly.** An overflow used to stop the engine. Now it calls a function, and the program can go on afterwards. Values that must survive this call have to be saved, also when the call never happens. This explains `primes`, 5.8% slower as machine code.

Two numbers have no confirmed explanation. `queens` is 14.3% slower as WebAssembly and executes only 2.7% more instructions. V8's limit is the likely cause and was not tested. `qsort` is 8.1% slower as machine code with 3.1% more instructions. The rest may come from the positions of functions in memory, which was not tested either.

Modules have become larger, too. `nrev` grew from 3.5 to 7.1 KB of WebAssembly, of which about 3 KB are the collector. `tak`, which also needs the errors of arithmetic, grew from 2.0 to 8.0 KB.

## 10. The numbers, and what they do not show

| | Before phase 2 | After |
|---|---:|---:|
| Questions with outcomes from the Prolog standard that are answered correctly, of 210 | 114 | 132 |
| Tests of the Datalog app | 40 | 75 |
| Tests of the Prolog app | 82 | 101 |
| Lines in the two apps, tests included | | +3,208 -542 |
| Changed files in `packages/`, the shared compiler | | 0 |

The last line repeats a result of phase 1: neither a collector nor negation needed anything new in the shared layers. The new features were timed on the same CPU.

| Program | Database | Linear memory |
|---|---:|---:|
| Shortest distances between all pairs of 400 nodes, 160,000 rows | 4,753 ms | 80 ms |
| The same, one more edge | 1.33 ms | 0.09 ms |
| Nodes that can be reached without passing a node marked as closed, 20,000 nodes | 168 ms | 6.0 ms |
| The same, one more closed node | 77 ms | 2.6 ms |

The second and fourth lines show two kinds of invalidation. A better value replaces only the rows that it improves. A new row in a negated relation makes everything that reads it start again, which costs nearly half of a first computation here.

For Prolog, the point is memory. A loop of a million steps runs in a heap of 1 MB with 122 collections, and with a `catch/3` in each step with 244.

These limits belong to the numbers:

- **The full check never ran for exactly this code.** The tests ran on a laptop with x86-64, with internal checks off and on. The check on both machines and GitHub's test job ran later, on phases 2 and 3 together, and passed (see Status at the beginning).
- **The Prolog times are those of commit 4609b34.** The one correction after it touches only `catch/3` in `findall/3`, and none of the seven programs uses them.
- **None of the seven programs needs a collection.** They show what the collector costs when it does not run. No large program has been timed with a collector at work.
- **132 of 210 leaves 78.** They mostly need built-in predicates, floating-point numbers and modules. Of the 18 new ones, 17 are about errors and `findall/3`, and one is about the operator `rem`.
- **"No difference" is a statement about the programs that were generated.** Section 8.3 lists what it can hide.

## 11. What leads to phase 3

- **Clauses that change** (package P6). Prolog programs will add and remove their own clauses while they run. A call must see the clauses that existed when it began. The plan gives each clause two dates, `born` and `died`, and lets each call note a counter. This is Datalog's solution, now in the Prolog engine. The new difficulty is to know when no running call has an old date any more, so that the memory of a removed clause can be used again.
- **Built-in predicates** (P5). Each of them can hold a cell while a collection runs. One exit condition of phase 3 is that 180 of the 210 questions are answered correctly.
- **Removing facts from the Datalog database** (D5) is already built, on the same branch. It uses the order of the rows once more as an order of time. It has [[PROJECT REPORT - CTK-DATALOG-004 - Which rows lose their reason when a fact is removed|its own report]]. Linear memory still accepts no removals.
- **Speed.** A predicate that calls itself at its end could become a loop, and would then not depend on V8's limit. This is not planned for phase 3.
- **The full check** of phases 2 and 3 together: long random runs, all planted mistakes, the RISC-V emulator, and both machines. The long runs, the emulator and both machines are done (see Status at the beginning). The planted mistakes were not all run again.

## 12. What to keep in mind

- A word in memory, a passed test, a reserve, and a line in a test script are statements about a moment. For each, write down when it becomes false and who reads it afterwards. Two readers may rely on two different statements.
- If data is only appended, positions are dates. Then invalid data can stay, and each reader decides for itself. If memory has to be used again, somebody needs the complete list of notes.
- Look at the exceptions first. Datalog overwrites a row in one place, and Prolog has one area that survives the way back. The mistakes were there.
- If no value of a note stays right, it may be a note about the wrong thing. Note what does not change, and read the rest when it is needed.
- For a random test, ask four questions about each note. Is it written, does it become false, is it used, and does the comparison see the result? A test that reads the note itself needs only the first two.

## Source and experiment guide

The links point to revision `8bd2c17`. It also contains CTK-DATALOG-004, which is not a subject of this report. The last state of the Datalog code without it is `a73b5b4`.

- Datalog: [`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/datalog/src/mid.ts) generates `insert`, with heirs and origins, and `settle`. [`linear.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/datalog/src/linear.ts) has versions, snapshots and the move to a new instance. [`origins.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/datalog/src/origins.ts) looks for cycles, and [`relation.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/datalog/src/relation.ts) is the table of the JavaScript database.
- Prolog: [`collect.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/prolog/src/collect.ts) is the collector, [`side.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/prolog/src/side.ts) the side area, [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/prolog/src/library.ts) has `catch/3` and `findall/3`, and [`machine.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/prolog/src/machine.ts) the areas and their limits.
- The plan is in the [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) and its [work packages](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/reference/01-work-packages.md). The reviews are steps 9 to 17 of the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/log/01-roadmap-diary.md). The designs are the guides on [negation and best values](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/design-doc/01-datalog-negation-and-best-values-design-and-implementation-guide.md) and on [collection and errors](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/design-doc/01-prolog-garbage-collection-and-catchable-errors-design-and-implementation-guide.md).
- To run the scripts of this report, make a worktree at `8bd2c17` with its `node_modules`, and then `node --conditions=ctk-source --stack-size=4000 _assets/ctk-logic-002-phase-2-example.mjs WORKTREE`. The script takes the older versions of the code out of the repository itself.

| Numbers | Script | Output |
|---|---|---|
| Both examples: rows, origins, snapshots, side area, heap (Sections 1 to 4) | [`…-example.mjs`](_assets/ctk-logic-002-phase-2-example.mjs) | [`…-example.txt`](_assets/ctk-logic-002-phase-2-example.txt) |
| The deep recursion (5) | [`…-heap.mjs`](_assets/ctk-logic-002-phase-2-heap.mjs) | [`…-heap.txt`](_assets/ctk-logic-002-phase-2-heap.txt) |
| The three figures | [`…-figures.py`](_assets/ctk-logic-002-phase-2-figures.py) | drawn from these outputs, and from the two files with times below |
| 101 errors, 2,828 bytes (5) | a test in [`errors.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/apps/prolog/test/errors.test.ts), without the correction | [diary](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/log/01-diary.md) of CTK-PROLOG-002 |
| Nine goals in six ways, 48 of 54 runs wrong (7.1) | [`10-catch-in-findall.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/10-catch-in-findall.mjs) | step 15 of the roadmap's diary. I ran it again on the old and the finished code, with 48 and 0 wrong runs |
| Random programs, Datalog (8.2) | `npm run fuzz -w apps/datalog`, [`06-naive-negation-best.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/06-naive-negation-best.mjs), [`09-long-lines.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/09-long-lines.mjs) | [the reviewer's runs](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/08-negation-best-finished.txt), [final code](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/22-random-final.txt) |
| Random programs, Prolog (8.2) | [`06-random.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/scripts/06-random.ts) | [`12-random.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/sources/12-random.txt). Its rows add up to 2,082 programs. The guide and the diary of the ticket say 2,087 |
| 40 of 60 graphs, 7 rounds (8.3) | [`21-one-origin.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/21-one-origin.ts) shows one graph | [diary](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/log/01-diary.md) of CTK-DATALOG-003, [one graph](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/21-one-origin.txt) |
| Planted mistakes (8.4) | [Datalog](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/14-mistakes-in-the-app.py), [Prolog](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/scripts/15-planted-in-the-app.ts) | [Datalog](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/15-mistakes-in-the-app.txt), [Prolog](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/sources/17-planted-in-the-app.txt) |
| 303 programs with the same functions (9) | [`11-unchanged.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/11-unchanged.ts) | [`12-unchanged.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/12-unchanged.txt) |
| Times and text keys of the database (9) | [`18-without-the-new-features.py`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/18-without-the-new-features.py) | [`18-without-the-new-features.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/18-without-the-new-features.txt) |
| Times of Prolog (9) | [`16-before-and-after.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/scripts/16-before-and-after.ts), request r12444 | [`prolog-002-speed.md`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/sources/prolog-002-speed.md) |
| Instructions, sizes, V8's limit (9) | [`05-cost.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/scripts/05-cost.ts), [`14-cost-wasm.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/scripts/14-cost-wasm.ts) | [`16-cost.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/sources/16-cost.txt) |
| Times of the new features (10) | [`20-speed-on-uu.sh`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/20-speed-on-uu.sh) | [`19-new-features-on-uu.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/19-new-features-on-uu.txt) |
| Loops in 1 MB (10) | [`04-limits.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/scripts/04-limits.ts) | [`07-limits-wasm.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/8bd2c17f6b94fe0892028ddbb7268fb3c8a938ce/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch/sources/07-limits-wasm.txt) |
| Tests, conformance rows (10) | `npm test -w apps/datalog`, `npm test -w apps/prolog` | the two diaries. I did not run the tests again |
| Lines (10) | `git diff --shortstat 55c61fb..a73b5b4 -- apps/datalog`, `git diff --shortstat 55c61fb..8bd2c17 -- apps/prolog` | counted for this report |
