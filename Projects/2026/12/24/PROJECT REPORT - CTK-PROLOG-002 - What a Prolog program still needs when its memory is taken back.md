---
title: "What a Prolog program still needs when its memory is taken back"
aliases:
  - CTK-PROLOG-002 report
  - Garbage collection and catch/3 in a compiled Prolog
tags: [project, project-report, compiler-toolkit, compilers, prolog, logic-programming, garbage-collection, webassembly, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/prolog-002
tickets: [CTK-PROLOG-002, CTK-LOGIC-002]
revision: "3952b8eb9955982d71294ca5ce586f4d9c60bec1"
---

# What a Prolog program still needs when its memory is taken back

This Prolog query collects all values that `X` can have:

```prolog
?- findall(X, catch((X = 1 ; X = 2 ; throw(a)), a, X = 3), L).
```

The goal inside has two answers, 1 and 2. Then it throws the term `a`. The `catch/3` around it takes that error and gives a third answer. So `L` is `[1,2,3]`. An earlier version of the compiler described here answered `L = [3]`. Its 100 tests passed, and 2,100 random programs had shown no difference to a reference system. The first two answers were stored in memory that the error handling took back, because it had decided too early which memory belonged to the failed goal.

A Prolog system takes memory back on three occasions. When a goal fails, everything that was built since the last open alternative goes. When the memory is full, a garbage collector removes what nobody can read any more. When an error is thrown, everything between the error and its handler goes. Each time the system has to know exactly what somebody can still read. This report follows that one question through all three cases, in the Prolog compiler of [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit).

> [!summary] The argument in five steps
> - A failure takes memory back by moving one address. This only works because the order of cells in memory is the order in which they were made.
> - A garbage collector must keep that order, and it must know who can read a cell: the code that goes on, the alternatives that are still open, and the host. The compiler writes down for each place in the code which words are still read there.
> - A collector is only as safe as the promise about when it runs. The old promise had a gap, and a recursion of 40,000 steps answered `no` instead of `yes`, without any error.
> - An error has to know which `catch/3` is still running, and which `findall/3`. Both answers come from data that is correct for as long as it can be used, not from data noted at the beginning.
> - Three of the defects were found by reading and not by tests. For each of them there is a concrete reason why the tests could not see it.

The report covers the ticket `CTK-PROLOG-002` at [revision 3952b8e](https://github.com/go-go-golems/compiler-toolkit/tree/3952b8eb9955982d71294ca5ce586f4d9c60bec1). It continues [[PROJECT REPORT - CTK-PROLOG-001 - What a Prolog compiler needs when a goal can be a term]], but explains again what it needs. You should be able to read program code. The memory contents were printed by the finished code; their sources are listed at the end.

## 1. What is in memory

### 1.1 Terms, clauses, alternatives

A Prolog program works with **terms**: constants such as `a` or `7`, variables such as `X`, and structures such as `p(1, 2)`. A program is a list of **clauses**. All clauses for one name and number of arguments form a **predicate**. This one is the example for the first half of the report:

```prolog
go(Z) :- swap(p(1, 2), X), swap(X, Y), pick(Y, _, Z).
swap(p(A, B), p(B, A)).
pick(Y, K, Z) :- K = tried(Y), Z = r(V), step, end(Y, V).
pick(_, K, Z) :- K = none, Z = K.
step.
end(Y, Y).
```

`go(Z)` exchanges the parts of a pair twice and calls `pick/3`. That predicate has two clauses. The machine tries the first one and remembers that the second one is left. The record of such an open alternative is a **choice point**. If a goal fails later, or if the user asks for another answer, the machine goes back to the newest choice point, takes back every value that a variable has received since, and tries the next clause. The query `go(Z)` therefore has two answers, `Z = r(p(1,2))` and `Z = none`.

### 1.2 Four areas

The compiler translates Prolog to functions of an intermediate language, and from there to WebAssembly, x86-64 or RISC-V. No function waits for another one: a call, a return and a failure are all jumps. Whatever the program has to remember is in linear memory, in four areas.

| Area | What it holds | When something is added |
|---|---|---|
| Heap | Terms, as 32-bit words called **cells** | A clause builds a term |
| Environments | The variables of a clause that are needed behind its next call, and where the run goes on afterwards | A clause calls something and has more to do |
| Choice points | Arguments of a call with clauses left, and the state at that moment | A predicate begins with more than one clause to try |
| Trail | Addresses of variables that have to lose their value when the run goes back | An older variable receives a value |

The two lowest bits of a cell say what it is: a reference to another cell (REF), a structure (STR), a list element (LIS), or a constant. An unbound variable is a reference to itself.

## 2. Failure: memory that goes with one assignment

A choice point contains `H`, the address of the first free heap cell at the moment when it was made. Everything above `H` was built later. When the run goes back to the choice point, nobody can have a use for those cells, so the machine sets the top of the heap to `H`, and they are gone. No cell is read for this.

The trail completes the operation. Cells below `H` stay, but some of them are variables that received a value after the choice point was made. Their addresses are on the trail, and the machine makes them unbound again. A variable above `H` needs no entry, because it disappears anyway. This is a comparison of two addresses at each binding: `address < H of the newest choice point`.

Both operations depend on one property. **A cell with a higher address is younger.** Section 4 comes back to this.

Failure does nothing for a program that succeeds. A loop that counts to a million and builds one small term in each step never goes back. Before this ticket such a program ran until its 64 MB were full, and stopped with `unreachable`, the instruction with which WebAssembly gives up. A loop with a cut in each step also filled the trail. These were the first limits a user would meet.

## 3. Who can still read a cell

### 3.1 The example at one moment

The next listing is the memory of the example when `step` is called in the first clause of `pick/3`. "heap 12" is the twelfth word of the heap, counted from 0.

```text
 heap   holds                       heap   holds
   0    STR heap 15    Z              9    p/2
   1    p/2                          10    1
   2    1                            11    2
   3    2                            12    STR heap 13   K
   4    STR heap 5     X             13    tried/1
   5    p/2                          14    REF heap 8
   6    2                            15    r/1
   7    1                            16    REF heap 16   V, unbound
   8    STR heap 9     Y
```

17 cells are in use. Which of them does the program still need? There are three readers.

- **The code that goes on.** Behind `step` stands `end(Y, V)`. It reads `Y` and `V`.
- **The alternatives.** The second clause of `pick/3` may run later. It reads `K` and `Z`, with the values they had before the first clause began. It does not read its first argument, which is written `_`.
- **The host.** When there is an answer, the host reads `Z`.

```mermaid
flowchart LR
  R["running code"] --> A["arguments of the call"]
  R --> E["environments, from the newest outwards"]
  C["open alternatives"] --> P["arguments in choice points"]
  C --> F["environments of each choice point"]
  H["host"] --> Q["variables of the query"]
  A --> M["cells of the heap"]
  E --> M
  P --> M
  F --> M
  Q --> M
```

Cells 1 to 7 hold the first pair and the first result of `swap/2`. None of the three readers can reach them. Cells 13 and 14 hold `tried(Y)`, the value of `K`, and they are a more interesting case. The second clause does read `K`. But when it runs, the machine has gone back, and `K` has lost this value. So the value is garbage although a variable that is still needed leads to it.

### 3.2 A table instead of a guess

A collector has to find the starting points of all this reading, its **roots**. The arguments of the current call are roots, and so are the variables of the query. Environments and choice points contain roots as well, but not every word in them is one.

- A word may have no value yet. It still contains what an earlier environment left there, and that number may look like the address of a cell. A collector that follows it reads and writes at random places.
- A word may have a value that nobody will read again. Following it is harmless for the result, but it keeps memory. A loop can hold its first list for a million steps in this way.

The compiler knows the answer, since it has the text of every clause. A word of an environment is **live** at a place in the code if its variable has occurred before that place and occurs again behind it. A word of a choice point is live if at least one of the remaining clauses uses that argument. The compiler writes these facts into a table. Each function that can wait in memory has a number, and the table leads from the number to the distances of the live words:

```text
 waiting code                       live words
 pick/3, behind step                E - 4 (Y)     E - 8 (V)
 pick/3, clause 2 is left           B - 8 (K)     B - 12 (Z)      not B - 4 (Y)
 go/1, behind the first swap        E - 4 (Z)     E - 8 (X)
```

`E` and `B` are the addresses of the environment and of the choice point. The tables of the seven benchmark programs have between 96 and 256 bytes.

The table is the most fragile part of the collector. If it lists a word too few, a cell that is needed is overwritten. If it lists a word that has no value yet, the collector follows a number that is no address. Section 8 describes how both are made visible.

## 4. One collection

### 4.1 The steps

The method is called **mark and slide**. It needs one bit for each heap word and a small table of counts, and no second heap.

1. **Mark** what the running code can reach, beginning with the arguments and the live words of the environments.
2. **Go through the choice points**, from the newest to the oldest. For each one, first look at the variables that received a value after it was made. If such a variable is not marked, nobody younger reads it. The value would be taken back before anybody older reads it. So the collector takes it back now, and removes the entry from the trail. Then it marks what the remaining clauses can read.
3. **Count** the marked cells in front of each group of 32.
4. **Correct** every address: on the trail, in environments and in choice points.
5. **Slide** the marked cells down, and correct the addresses in them on the way.

The number of marked cells in front of an address is its new place. The collector gets it by adding a count from the table and the number of one-bits in a part of one word. WebAssembly has an instruction for the second.

In the example, step 2 is what frees `tried(Y)`. When the collector arrives at the choice point of `pick/3`, `K` is not marked, because the code behind `step` does not read it. So `K` becomes unbound again at once, and cells 13 and 14 have no reader left. This is called **early reset**. It is also the reason why a loop with a cut in each step has a short trail now: an entry whose variable nobody needs does not survive a collection.

After the collection the example has 8 cells instead of 17:

```text
 heap   before   holds
   0      0      STR heap 6     Z
   1      8      STR heap 2     Y
   2      9      p/2
   3     10      1
   4     11      2
   5     12      REF heap 5     K, unbound again
   6     15      r/1
   7     16      REF heap 7     V
```

The program then goes on and gives its first answer. When it goes back for the second one, it finds `K` as a variable without a value, and answers `none`.

### 4.2 Why the cells slide and are not copied

A shorter collector copies the cells that it reaches into a new heap, in the order in which it reaches them. For most languages this is a good choice. Here it would give wrong answers, because Section 2 needs the order.

- `H` in a choice point divides the heap into cells that stay and cells that go. After a copy in another order there is no such address.
- The comparison `address < H` decides whether a binding is noted on the trail. If an old variable moves above `H`, its next binding is not noted, and it keeps its value after a failure.

Sliding keeps the order of the cells. The new `H` is the number of marked cells below the old one, computed in the same way as the address of a cell.

### 4.3 A stack of known size

Marking follows references, and a term can be deep: a list of a million elements, or a structure nested a million times in its first argument. A function that calls itself for each level would need a stack of that depth. The collector keeps its own stack in the free part of the trail's area, and its size can be bounded.

A structure or list element is marked completely before it goes onto the stack, so it goes there once at most. An entry stands for a block of at least two marked cells that no other entry shares. The worst case is a structure with many arguments that are all lists. Counting the cells of such terms gives a limit: for every entry there are three marked cells, apart from a constant. So the stack never needs more than a third of the heap's cells. The trail needs at most one entry for each cell. Together this is 4/3 of the size of the heap, and the area is made that large. An earlier trial implementation had room for a quarter of the cells and overran it with a list of 100,000 elements.

With these pieces, a program that builds a list of a million elements and then 20,000 lists of 100 elements that nobody keeps runs in a heap of 64 MB. It has 9 collections and takes 125 ms on the laptop. A loop of a million steps with a cut runs in a heap of 1 MB, with 122 collections.

## 5. When may a collection run

### 5.1 The promise

Testing for free memory at each written cell would be expensive. The machine tests once at the entry of each predicate, and compares the top of the heap with a limit that lies below the true end. The distance between the two is the promise: **between two tests, a program writes less than this.** The compiler enforces its half and refuses a clause that could write too much.

The entry is also a convenient place for the collector. The arguments of the call are the only values in registers. The slow path stores them, collects, and calls the same predicate again from its beginning, with the corrected arguments. So no register has to be described to the collector.

### 5.2 The gap

The promise had been in the code for a while, and it was wrong. I found this when I had to write down what the distance guarantees.

```prolog
f(0, a) :- !.
f(N, X) :- M is N - 1, f(M, Y), X = g(Y, N, N, N, N, N).
```

On the way down, each call of `f/2` passes a test. Nothing is written there except small things. When `f(0, a)` succeeds, all waiting clauses end, one after the other. Each builds a structure of seven cells, and none of them calls anything. So there is no test until the last one has ended. This is the result in a heap of 1 MB:

| `N` | Before | Now |
|---:|---|---|
| 28,000 | yes | yes |
| 31,000 | stops with `unreachable` | `resource_error(memory)` |
| 40,000 | **no** | `resource_error(memory)` |
| 60,000 | stops with `memory access out of bounds` | `resource_error(memory)` |

The third line is the serious one. The terms ran past the end of the heap into the environments, and overwrote variables of clauses that were still waiting. The program went on with wrong values, and said that there is no answer.

The correction is one more test: a clause that has written cells behind its last call tests the heap before it returns. At that moment the state is the one of a call without arguments, so the collector can run there without any new kind of root. The defect was older than this ticket. None of the random test programs had shown it, because none of them is deep.

## 6. Errors: which handler is still running

### 6.1 The question

`catch(Goal, Pattern, Recovery)` runs `Goal`. If something inside of it calls `throw(Term)`, and `Term` can be made equal to `Pattern`, the run goes back to the state in which the `catch/3` began, and `Recovery` runs. Going back is what choice points are for. So `catch/3` leaves one, with `Recovery` as its second clause, and `throw/1` has to find the right one.

The obvious method is to walk from the newest choice point to older ones until one belongs to a `catch/3`. The [[PROJECT REPORT - CTK-PROLOG-001 - What a Prolog compiler needs when a goal can be a term|previous report]] announced it in this form. It is wrong, and this program shows why:

```prolog
m(1).  m(2).
late(X) :- X > 1, throw(late).

?- catch(m(X), E, true), late(X).
```

`m(X)` answers `X = 1` and has a second answer left. The `catch/3` has been left at this point, and `late(X)` runs outside of it. But its choice point has to stay, because the run may go back into `m(X)` later. An error in `late/1` at this moment must not be caught. The choice point is there, and the `catch/3` is not running.

### 6.2 The chain of continuations

A second structure has the information. Each environment contains the address of the code that runs when the current clause is done, and the environment in which it runs. These pairs form a **chain of continuations** from the running goal to the end of the query. A piece of code is in the chain exactly as long as the run is going to return to it. So a `catch/3` is running if and only if the code behind its goal is in the chain.

| State | Its choice point | In the chain | May catch |
|---|---|---|---|
| The goal runs | there | yes | yes |
| The goal has given an answer and has others | there | no | no |
| The goal has given its last answer | removed | no | no |
| The run went back into the goal | there | yes, again | yes |

`throw/1` walks along the chain until it finds the code behind the goal of a `catch/3`. The environment there contains the address of the choice point. The machine makes that one the newest and fails, and everything else is the ordinary way back from Section 2. If no handler is in the chain, the oldest choice point receives the failure and reports the error to the host.

The third line of the table needs an action. When the goal has given its last answer, the code behind it removes the choice point, if it is still the newest one. A loop with a `catch/3` in each step would otherwise leave one choice point per step, and each of them would keep its part of the heap alive. With this, a million such steps run in a heap of 1 MB.

## 7. Terms that must survive the way back

### 7.1 The side area

When the machine goes back to a `catch/3`, it gives up the heap above `H`. The thrown term was built there. It has to survive, and so do the answers that `findall/3` collects, since it obtains each new answer by failing. Both are copied into a **side area** outside of the heap, and copied back later.

The copy goes through the term level by level, without a stack, and leaves a note in each cell that it has copied. A term that occurs twice is copied once, and a term that contains itself becomes a copy that contains itself. A copied term refers only to itself. So the collector does not look at the side area at all, and copying back means adding one number to each address.

The side area is used by one `findall/3` inside of another in a strict order. The inner one begins later, and it has taken its answers away before the outer one receives its next answer. So the area is a stack, and its end is one address.

### 7.2 The error that took too much

An error interrupts this order: a `findall/3` between the error and the handler never comes to its end. Its answers have to be removed by somebody else. In my first design, `catch/3` noted the end of the side area when it began. If it caught an error, it set the end back to that address. This looks correct, since everything that its goal has put there lies behind it.

It is correct for a `findall/3` **inside** of the `catch/3`. The query at the beginning of this report has it **outside**:

```prolog
findall(X, catch((X = 1 ; X = 2 ; throw(a)), a, X = 3), L)
```

The goal of the `catch/3` answers `X = 1`. The run leaves the `catch/3`, and `findall/3` stores the answer in the side area, behind the noted address. Then it fails, and the run goes back into the goal. The same happens with 2. Then the goal throws. The handler sets the end back to the noted address, in front of both answers. The next answer, 3, is written over the first one. This is the area in the wrong version, printed after the run:

```text
 word   before the error        after the third answer
   0    list ends at word 5     list ends at word 3
   1    LIS word 2              LIS word 2
   2    1                       3                    written over the 1
   3    LIS word 4              []
   4    2                       2                    nothing leads here any more
   5    []                      LIS word 2
```

The list in word 1 is `[3]`. With a longer third answer, the result could contain itself.

The mistake has the same form as the one in Section 6.1. Something was noted when the `catch/3` began, and used at a time when it was no longer true. A `catch/3` can be left and entered again as long as its choice point exists, and other goals use the side area in between.

### 7.3 Whose memory it is

What stays the same for as long as the `catch/3` can be entered again? Not an address in the area, but **the `findall/3` that it runs in**. That one is still running whenever the `catch/3` is. So each running `findall/3` has a header of four words in front of its answers:

| Word | Meaning |
|---|---|
| around | The `findall/3` in whose goal this one runs |
| end | The end of its answers, updated with each one |
| last | Where the end of the list has to be written |
| list | The list of its answers |

One global word contains the innermost running `findall/3`. `catch/3` notes this word. When it catches an error, it sets the end of the area to the `end` in the header that it noted, as it is **now**. Answers that came later are in front of that end and stay. Everything behind it belongs to a `findall/3` that the error has ended, or is the thrown term itself. This is the same query with the corrected code, at the moment of the error:

```text
 word                                    word
   0  -                                    6  1             first answer
   1  word 2     the end, for the program  7  LIS word 8
   2  word 0     around: the program       8  2             second answer
   3  word 10    end of the answers        9  []
   4  word 9     the list ends here       10  a             the thrown term
   5  LIS word 6 the list                 11  []
```

The area is cut at word 10, the answer 3 is written there, and the list is `[1,2,3]`. In `catch(findall(X, (X = 1 ; X = 2 ; throw(a)), _), a, true)` the same words stand in memory. But the `catch/3` runs in no `findall/3`, so it has noted word 0, and the area is cut at word 2.

## 8. When nothing can be freed

A program can need more memory than there is. It then receives an error like any other, `resource_error(memory)`, which it can catch. This is true for all areas, and not only for the heap.

The error is a term and needs memory itself. 64 bytes at the end of the side area are always kept free for it, and it takes 28. I had assumed that this is enough, because the error is thrown once. But a `catch/3` may have no room to take the error back into the heap. Then this is again an error for full memory, thrown to the next handler outside. If 100 of them stand inside each other, 101 errors were written one behind the other, into the areas behind. An error for full memory now takes the place of the one that is being thrown.

My first three programs for this defect showed nothing, because they compared answers, and the answers were right. The test that shows it looks at the end of the side area after the run.

## 9. What it costs

Seven classic programs were measured before and after the ticket, on a reserved CPU of the timing machine, an AMD Ryzen 9 3950X. None of them needs a collection or catches an error. So the table shows what a program pays for possibilities that it does not use. Times are microseconds for one run. The version was the one before the last correction, which only changed `findall/3`.

| Program | Native before | Now | | WebAssembly before | Now | |
|---|---:|---:|---:|---:|---:|---:|
| nrev | 1.59 | 1.66 | +4.4% | 1.72 | 2.08 | +21.1% |
| tak | 536 | 544 | +1.5% | 706 | 750 | +6.2% |
| qsort | 3.00 | 3.24 | +8.1% | 3.92 | 4.11 | +4.7% |
| queens | 361 | 368 | +1.8% | 473 | 540 | +14.3% |
| deriv | 0.653 | 0.652 | -0.1% | 0.780 | 0.784 | +0.5% |
| zebra | 521 | 532 | +2.2% | 624 | 632 | +1.2% |
| primes | 5.57 | 5.89 | +5.8% | 8.58 | 9.25 | +7.8% |

Three causes are known, and two lines are not explained with certainty.

**The limit is a variable now.** Each call compares the top of the heap with a global instead of a constant. For machine code this and the rest of the collector is at most 3% of the instructions.

**Arithmetic can fail in a way that the program sees.** `X is Y + 1` had its tests before, but a failed test stopped the engine. Now the code goes on behind a call to a slow function. The values that live across this call need registers that every function has to save at its beginning, although the call almost never happens. `primes` executes 5.8% more instructions as machine code, which is its whole difference in time.

**V8 inlines a function up to 500 bytes.** nrev spends its time in the predicate `app/3`. As WebAssembly it had 499 bytes. The test of the heap made it 513. V8 used to copy it into its callers, one of which is `app/3` itself, and stopped doing so. This can be shown with an option of V8. With a limit of 400 bytes, both versions are slow, and with a limit of 2,000 both are fast. In both cases they differ by less than 2% in the number of instructions. So the new code itself costs little, and the way out is not to make it smaller, but to emit a loop for a predicate that ends with a call of itself. That is work for another ticket.

The +14% of queens as WebAssembly is probably the same effect, because the program executes only 2.7% more instructions when V8 works without its first tier. The +8% of qsort as machine code contains 3% of instructions. The rest may come from the places of the functions in memory, which alone made 3% for another program. Neither was tested further.

A program also becomes larger. The collector has about 3 KB of WebAssembly, and the errors of arithmetic bring a table of names and a function that evaluates terms. nrev, which does not compute, grew from 3.5 to 7.1 KB, and tak from 2.0 to 8.0 KB.

## 10. What the tests could see

### 10.1 How a collector is tested

A missing root does not show when it is missing. The cell is overwritten later, and the wrong answer comes later still, or never. Four measures bring the moment of the mistake close to its cause.

- **A collection at every call.** In this mode, a cell without a root is lost at once, in every program, and not in one of a million.
- **Overwriting.** Every word that the collector gives up, and every word that the table of Section 3.2 calls dead, is filled with a value that is no valid cell.
- **A second collector.** The tests contain the collector once more, as a simple walk in TypeScript with sets and maps. It gets a copy of the memory before each collection, and compares the marked cells, the trail and every address afterwards. 4,954 collections of random programs were compared this way.
- **Planted mistakes.** A script leaves out one part of the collector at a time, for example the arguments in choice points, and reports which tests fail. With the finished code this was done for 22 of 34 mistakes, before I ended the run to save time.

The last measure tests the tests. In two cases, no test failed at first. One example is a call that finds no room for its goal, and has to begin again after a collection. The test for this case collected earlier for another reason, so the goal always had room. Both cases have a program now that fails with the planted mistake.

### 10.2 What was found by what

| Defect | Found by | Why the tests had not shown it |
|---|---|---|
| Terms run past the heap when a recursion ends (Section 5.2) | Writing down the promise | No random program is deep |
| Errors for full memory pile up (Section 8) | Reading the code again | The answers are right |
| An error removes the answers of an outer `findall/3` (Section 7.2) | A reviewer who read the code | See below |
| Three mistakes in the reference system | Random programs | - |
| The comparison skipped programs that ended with `out of bounds` | Reading the comparison, after another problem | It was the test itself |

The random programs found mistakes in the textbook system with which they are compared. For example, its `findall/3` hid every `catch/3` around it from an error inside. Two of the three appeared as differences, and the third as a comparison that ran without an end.

The last line of the table is about the comparison itself. It left out programs that end with certain messages, because the reference cannot handle some terms. One of the messages was `out of bounds`, and that is also what a program says when it reads an overwritten cell. In the run that I examined, no program was hidden by it. But the comparison would have been silent about the mistakes for which it had been built. It now counts each program that it leaves out, with the reason.

### 10.3 Two constructs are not a combination

The generator of random programs produced `findall/3` and `catch/3` in large numbers, also one inside of the other. Why did 2,100 programs not show the defect of Section 7.2?

Three things have to come together. The goal of a `catch/3` has to give an answer first and throw afterwards. A `findall/3` has to stand around it. And the list has to reach an answer of the whole program, or nobody sees it. I added the first two at the place where the generator makes a `findall/3`, and ran 400 programs with the defective compiler. There was no difference. The third condition was still rare: most lists were compared with something and disappeared.

Then I gave every program one predicate whose only purpose is this combination, and made its list an answer of the program. With the defective compiler, each of ten runs with 40 programs found a difference. With the corrected one, none of five did.

A generator is a set of claims about which situations matter. If two constructs share state, as these two share the side area, their combination has to be one of the claims, together with a way for the result to be seen.

## 11. Limits, and what comes next

- **Unification still calls itself.** Two terms that are nested 30,000 deep in their first argument exceed the stack of WebAssembly. The marking stack's area could be used for this, since a collection never runs at that time.
- **Each collection looks at the whole heap in use.** A program that keeps much and writes much spends time on the same cells again. The limit after a collection allows the heap to double, which bounds the time per written cell.
- **An area does not grow.** Its size is an option, and full memory is an error.
- **Integers still have 28 bits.** A result with more is now an error that can be caught, `evaluation_error(int_overflow)`.

Of 210 questions with outcomes from the standard, 132 are answered correctly, and 114 were before. The others mostly need built-in predicates, floating-point numbers and modules. The next packages add the built-in predicates, and clauses that a program changes while it runs. Both bring new places in which a cell can wait. For each of them, the question of this report has to be answered again: who can still read it?

## 12. What to keep in mind

- Memory can be taken back when nobody can read it, and "nobody" has to be a complete list. Here it is the code that goes on, the open alternatives and the host. Each has a different view of the same cell.
- A value that a cell has now can be garbage even if the cell is needed, when every remaining reader runs after the value has been taken back.
- What a construct notes when it begins must stay true for as long as it can be entered again. In Prolog that is longer than it runs.
- A limit with a margin is a promise about all code between two tests. It has to be checked from the side of the promise, by asking which code runs without a test, and not from the side of the tests that exist.
- A test suite says something about a mistake only if a test has been seen to fail because of it.

## Source and experiment guide

Source files are in [`apps/prolog/src`](https://github.com/go-go-golems/compiler-toolkit/tree/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/src):

| File | Subject | Section here |
|---|---|---|
| [`machine.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/src/machine.ts) | areas, registers, the margin, the header of a `findall/3` | 1, 5, 7.3 |
| [`compile.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/src/compile.ts) | `alive`: live words; `test`: the test of the heap; `number`: arithmetic with a slow path | 3.2, 5, 9 |
| [`collect.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/src/collect.ts) | the collector, and the table of live words in memory | 3, 4 |
| [`side.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/src/side.ts) | copies, `throw/1`, the search for the handler, full memory | 6, 7, 8 |
| [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/src/library.ts) | `catch/3` and `findall/3` in Prolog | 6, 7 |

In [`apps/prolog/test`](https://github.com/go-go-golems/compiler-toolkit/tree/3952b8eb9955982d71294ca5ce586f4d9c60bec1/apps/prolog/test), `collector.ts` is the second collector, `collect.test.ts` and `errors.test.ts` have the fixed programs, and `random.ts` is the generator.

The ticket [`CTK-PROLOG-002`](https://github.com/go-go-golems/compiler-toolkit/tree/3952b8eb9955982d71294ca5ce586f4d9c60bec1/ttmp/2026/12/24/CTK-PROLOG-002--prolog-garbage-collection-and-errors-that-a-program-can-catch) has the design guide with all phases, invariants and rejected alternatives, the diary, and these experiments:

| Script | Output | Used in |
|---|---|---|
| `08-example.ts` | `04-example.txt` | 3, 4, 6 |
| `11-returns.ts` | `05-returns.txt` | 5.2 |
| `04-limits.ts` | `07-limits-wasm.txt` | 4.3, 6.2 |
| `18-report-values.ts` | `19-report-values.txt` | 7 |
| `16-before-and-after.ts` | `prolog-002-speed.md`, `16-cost.txt` | 9 |
| `06-random.ts` | `12-random.txt` | 10 |
| `15-planted-in-the-app.ts` | `17-planted-in-the-app.txt` | 10.1 |

`npm test -w apps/prolog` runs all tests twice, the second time with a collection at every call. It takes a few minutes.
