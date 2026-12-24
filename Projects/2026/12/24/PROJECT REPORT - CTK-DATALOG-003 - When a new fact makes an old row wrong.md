---
title: "When a new fact makes an old row wrong"
aliases:
  - CTK-DATALOG-003 report
  - Negation and best values in a Datalog compiler
tags: [project, project-report, compiler-toolkit, compilers, datalog, databases, incremental-computation, negation, shortest-paths, webassembly]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/datalog-003
tickets: [CTK-DATALOG-003, CTK-LOGIC-002]
revision: "db622b1b01ea333055dfb180bcd0e07860d23212"
---

# When a new fact makes an old row wrong

A Datalog program has computed the shortest distance from a to each node of a graph, and a list of the nodes that cannot be reached. Now one edge is added. The distance of d falls from 4 to 1, so the row `dist(d,4)` is wrong. Another edge leads to e for the first time, so e has to leave the list. Both batches only *add* a fact, and both take a row away.

The Datalog compiler in [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) could not express such programs until now. Its speed rests on the opposite property: a row that was derived once stays derived. The compiled version stores rows one after another in linear memory and never moves, changes or removes one. This report explains how `not`, `min` and `max` were added without giving that up. It also describes two mistakes made on the way. One refused programs that were correct, and passed two independent checks. The other made every program slower, also those that use none of the new features, and passed a comparison that counted all the work.

> [!summary] The argument in four steps
> - Rows are still only appended. What is new is a second number for each row, the number of the row that took its place. A version of a relation is then a range of row numbers and a rule for skipping.
> - Whether a row counts depends on who asks. A round that is still running, the finished version and an old snapshot give different answers for the same row, and one comparison of integers decides all three.
> - A program with `min` may improve its values without end. A row knows which row its value was made from. If the same key occurs twice in such a line, the program has no end. This is true only if each value in the line really was made from the next.
> - Equal results do not show that such a statement holds, and equal counts do not show that the work costs the same. Both needed a test of their own.

The report covers ticket `CTK-DATALOG-003` at [revision db622b1](https://github.com/go-go-golems/compiler-toolkit/commit/db622b1b01ea333055dfb180bcd0e07860d23212). It continues [[PROJECT REPORT - CTK-DATALOG-002 - What decides the cost of one new fact in a Datalog database|the report on CTK-DATALOG-002]], and repeats what is needed from it. You need to be able to read TypeScript. The rows, row numbers and marks of the example were [printed by the code](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/10-example.txt).

## 1. A program whose results can become wrong

This is the program for most of the report.

```text
node(a). node(b). node(c). node(d). node(e).
edge(a,b,7). edge(a,c,1). edge(c,b,2). edge(b,d,1). source(a,0).

dist(X, min(C))     :- source(X, C).
dist(Y, min(C + W)) :- dist(X, C), edge(X, Y, W).
reach(X)            :- dist(X, C).
alone(X)            :- node(X), not reach(X).
```

The first two lines are **facts**. `edge` is a **relation**, a set of rows, and (a, b, 7) is one of its **rows**. The other lines are **rules**. In the third rule, the part before `:-` is the **head** and `dist(X, C)` is a **goal**: if there is a row in `dist` for X, then X is in `reach`. A **match** is one way to satisfy all goals of a rule at once.

Two things are new. `min(C)` in a head says that the relation keeps **one row for each key**, the one with the smallest last column. The key is made of all other columns. The rules for `dist` propose distances, and the smallest proposal for each node wins. We call `dist` a **best relation**. And `not reach(X)` holds if the row is absent.

The program is evaluated in **groups**. Relations that need each other form a group, and a group starts when all groups that it reads are finished. Here there are three groups with one relation each: `dist`, then `reach`, then `alone`. `dist` reads itself, so it is computed in **rounds**. Each round uses the rows that the last round has found, the **delta**, and the rounds stop when one finds nothing.

| Round | New or better rows of `dist` | Matches |
|---:|---|---:|
| start | a 0 | 1 |
| 1 | c 1, b 7 | 2 |
| 2 | d 8, b 3 | 2 |
| 3 | d 4 | 1 |
| 4 | none | 0 |

The result is a 0, c 1, b 3, d 4. All four nodes are in `reach`, and `alone` has the row e.

A **batch** adds facts to a finished result. The evaluation continues with these facts as the delta, so it only makes matches that use something new. Here are two batches.

| Batch | `dist` | `reach` | `alone` |
|---|---|---|---|
| `edge(a,d,1)` | d 1 replaces d 4 | the same rows | the same row |
| `edge(d,e,3)` | gains e 4 | gains e | loses e |

Until now, three statements were true for every program, and the whole design used them:

1. A row that was derived stays.
2. Whoever reads a relation only needs to know its new rows.
3. The rounds end, because no rule can make a constant that did not occur before.

The first batch breaks the first statement. The second batch breaks the second one: `alone` gives up a row because a relation that it reads has *gained* one, and the new row leads to no match of its rule. And C + W makes new constants, so the third statement is gone as well. The next section shows what the language has to forbid so that such programs mean something at all. The sections after it replace the three statements, one by one.

## 2. What the compiler accepts

### Asking for absence

`not reach(e)` is a clear question when `reach` is finished. During the rounds of `reach` it would only mean "not found yet", and the answer would depend on the order of the work. So a negated relation must belong to an *earlier* group. A rule like `win(X) :- move(X, Y), not win(Y)` puts `win` and its negation into the same group, and the compiler refuses it: `win depends on its own negation, through not win`.

There is a second condition. `p(X) :- not f(X)` asks for everything that is not in `f`, and nothing says what "everything" is. Each variable of a negated goal must also occur in an ordinary goal, which gives it a value. With both conditions, a negated goal becomes a test between two loops. It never supplies new rows, and it changes nothing about how the other goals are looked up.

### Using a value that is not final

In round 2 of the example, the engine takes the distance 7 for b, which is not the shortest, and derives d 8 from it. In the same round it finds b 3. In round 3 it derives d 4, which replaces d 8. The premature use did no harm.

This works because of one property of the rule: *if the value that goes in gets better, the value that comes out gets better or stays*. A smaller C gives a smaller C + W. So a match with a value that is not final can only produce a row that will be replaced later. It cannot produce a wrong row that stays.

A rule can break the property. If a relation `far` keeps a maximum and a rule in the same group takes `min(C)` of its values, then a larger, better value of `far` makes a worse result. So inside its own group, a value that can still change may be used in two ways only. It may be ignored, as in `reach(X) :- dist(X, C)`, because the existence of a key never becomes wrong. Or it may be passed on into the same kind of best value, with something added or not. The compiler checks this rule by rule and names what it refuses: `a rule of p takes the min of the value, while the max of far can still change`. In a later group the value is final, and any use of it is allowed.

### Two questions that look alike

Suppose b has the distance 3. Is the row (b, 5) in `dist`?

A rule that has just proposed (b, 5) asks because it wants to know whether it has found something new. It has not, since 3 is better. A goal `not dist(b, 5)` asks something else: whether exactly this row is there. It is not, so the goal holds.

| Question | Asked by | (b, 5) when b has 3 |
|---|---|---|
| `covers`: is this row or a better one there? | a rule, about its result | yes |
| `has`: is exactly this row there? | a negated goal | no |

For an ordinary relation the two questions have the same answer. An earlier trial of these features used one function for both. In its database, `not dist(b, 5)` did not hold, although the row is absent. The new code has two functions, and a directed test for each of the three cases (b, 2), (b, 3) and (b, 5).

## 3. The statement that can stay

There are two engines. The *database* interprets the program over JavaScript objects, and also accepts removals. The *linear database* compiles the program to a module in **Mid**, the intermediate language of this repository, and runs it as WebAssembly. Its rows lie in one array of bytes with 32-bit addresses, and it accepts insertions only. The database can replace a row in a map. The difficult half is linear memory, and the next four sections are about it.

Each relation has room for a fixed number of rows. A new row is written behind the last one. Its position is its **row number**. A hash table called `slots` leads from the content of a row to its number, and for each index that a plan needs, a chain leads from a key to its newest row and on to older ones. Row numbers fall along a chain. Four global variables, the **marks**, divide the row numbers into parts.

```text
row number   0 .......... start .......... lo .......... hi .......... n
             |  before the  |   earlier    |    last     |   found,    |
             |    batch     |   rounds     |    round    |   not yet   |
             |              |              |             |   visible   |
```

A rule reads a **view** of a relation: the *delta* from `lo` to `hi`, or the *current* rows up to `hi`, or the *old* ones up to `lo`. For a rule in a later group, the delta is everything since `start`. A row that was just found lies behind `hi`, where no view sees it, and becomes visible when the round is over.

This design has four consequences that the new features threaten.

| Until now | Now |
|---|---|
| The rows below n are the version | Some of them do not hold any more |
| The changes of a batch are the rows from `start` to n | Rows are lost, too |
| If `slots` leads to a row, the row is known | It may be out of date, or worse than the new one |
| Copying the rows below n copies the version | It would bring wrong rows back |

One statement remains, and everything in this report is built on it: **a row that a version contains never moves and is never overwritten.** It is what makes a snapshot cheap, because a snapshot is a few numbers and a reference to the memory. It also makes a failed batch harmless, because the rows of the last version are still there. The new parts only write *beside* the rows.

## 4. Starting again without clearing anything

When `reach` gains the row e, every row of `alone` that relied on its absence is wrong. The plans say nothing about such matches, because a delta leads to new results and not to lost ones. The simple answer is to compute the group again. A group starts again if

- a relation that it reads has *lost* a row, or
- a relation that it negates has lost or gained one.

Computing again must begin with empty relations. Clearing them would destroy the rows of the last version and of every snapshot, and clearing the hash table takes time in proportion to the room, not to the rows. So nothing is cleared. A fifth mark, `base`, says where the valid rows begin, and a group starts again by moving it:

```text
base = start          now base, start, lo, hi and n are equal, and every view is empty
```

This is one store for each relation. The old rows are still in the array, in `slots` and in the chains, and two places have to deal with them. A loop over a chain stops at the first number below `base`. Because numbers fall along a chain, it never walks through the old part. And `insert` may find an old row in `slots`. The row then counts as unknown. It is appended once more, and the slot gets the new number.

The rules need no second version for this case. Each rule already has a function that starts from the new rows of an input. If the marks of all inputs are moved for a moment, so that their whole content looks new, these functions compute the group from the start. The first evaluation of a program is the same thing. All inputs are new, and the relations are empty in any case.

### Has anything changed?

In the first batch, `dist` loses d 4. `reach` reads `dist`, so it starts again, and it finds the same four nodes. If `alone` now started again as well, and every reader behind it, one shorter distance would compute the rest of the program anew. So the engine has to notice that the rows are the same, although they now have other numbers.

`insert` prepares this. When it finds an old row and appends it again, it stores the new number at the old row. We call the new row the **heir** of the old one. `heirs` is an additional array with one word for each row.

![Two arrays of rows after the batch edge(a,d,1). In dist, the rows b 7, d 8 and d 4 are dead, and arrows lead to the rows that replaced them. In reach, four old rows lead to the same four rows behind base 4.](_assets/ctk-datalog-003-rows-and-heirs.png)

*The two relations after `edge(a,d,1)`. `was` is where the valid rows began before the batch. In `reach`, the four rows before `base` are those of the last version, and each has an heir. `dist` will be the subject of the next section.*

When the group is finished, a generated function `settle` goes through the rows that were valid before the batch.

```text
settle r:
    for each row that was valid before the batch:
        if it has no heir, or its last heir has another value:   lost(r) = 1;  return
    if there are as many valid rows as before:                   start(r) = n
```

If every old row has an heir with the same value, and the number of rows is the same, then the rows are the same. `settle` moves `start` to n. The delta that later groups see is then empty, nothing is marked as lost, and `alone` does not run. In the second batch, `alone` starts again and finds nothing. Its old row e has no heir, so it is lost, and whoever reads `alone` would start again.

This comparison pays for itself. In the random programs that were used to test the design, a group that already had rows started again 2,059 times, and 1,514 times it found exactly the rows that it had before.

There is a third outcome. If nothing is lost and there are *more* rows, the new ones are mixed with the old ones behind `base`, and a range cannot separate them. The readers then get the whole relation as their delta. The result is right, because they find their known rows again, but they make more matches than necessary. It is the only case in which the two engines do a different amount of work.

## 5. A better value takes a row's place

A better distance is the same situation on a smaller scale. One row does not hold any more, and another one has taken its place. `insert` for a best relation searches `slots` with the key columns only. If there is a valid row and the new value is better, it appends a row, lets the slot lead to it, and stores its number at the old row as the heir. These are the rows of `dist` after the first evaluation:

```text
row number    0      1      2      3      4      5
              a 0    c 1    b 7    d 8    b 3    d 4
heir          -      -      4      5      -      -
```

A row is **dead** if it does not belong to a version any more, either because it lies before `base` or because it has an heir. Rows 2 and 3 are dead. The batch `edge(a,d,1)` appends d 1 as row 6, and row 5 gets the heir 6. If the replaced row is from before the batch, `insert` also marks the relation as having lost a row, so that later groups start again.

### Dead for whom?

It is tempting to define "dead" as "has an heir". Look at round 2 again. The delta contains b 7 and c 1. The round reads it from the newest row to the oldest. It takes b 7 first and finds d 8. Then it takes c 1 and finds b 3. Now b 7 has an heir, but the round is not over, and no rule is allowed to see b 3 yet.

If the delta were read in the other order, b 7 would already have an heir when its turn comes. With the simple definition, the round would skip it, and it would not find d 8. The result would be the same in the end. But the work of a round would depend on the order of its rows, and the two engines, which store rows in different orders, would make different numbers of matches. Then the numbers of matches could not be compared, and that comparison is the most sensitive test that we have. In the earlier trial, which used the simple definition, the two engines disagreed about the matches for 163 of 300 random graphs.

So the question is whether a row has an heir *that this view contains*:

```text
a view that ends at row number m contains row r, if
    base <= r < m    and    ( r has no heir    or    heir(r) >= m )
```

For a round, m is `hi`. In round 2, `hi` is 3, and the heir of b 7 is row 4, so b 7 is still alive. In round 3 it is dead.

The same condition describes a finished version, with m = n at the end of the batch. And it describes a snapshot taken many batches ago, because an heir that came later has a number above the snapshot's end and does not count. A version of a relation is therefore three numbers: `base`, the end, and how many rows are valid between them. The rows of an old snapshot can be read at any time later, from the same memory that has since received more batches.

In the memory an heir is stored as its number plus one, so that zero means "none". This turns the second half of the condition into one comparison of unsigned integers, because 0 − 1 is the largest one:

```text
skip row r    if    heirs[r] - 1  <  m        (unsigned)
```

The test costs one load for each row that a loop looks at. It is generated for best relations only.

### Several proposals in one round

One round may find 9 for a key and then 7. Nobody has seen the row with 9, because it lies behind `hi`. No version contains it either. So `insert` writes 7 over it. This is the only place where a row is changed.

```text
insert r (key, value, origin):
    look the key up in slots; let old be the row that it leads to
    if there is none:                     append (key, value)
    if old is before base:                append, and old gets the new row as its heir
    if old's value is as good or better:  return 0
    if old is not visible yet:            write value and origin over it;            return 1
    otherwise:                            append, old gets an heir, count it as dead
```

Writing over such a row saves memory in every program, and time where one round has many proposals for a key. For the distances between all pairs of 150 nodes, computed with a rule that joins two distances, it leaves 17,434 dead rows instead of 68,805 and takes 105 ms instead of 182.

The parameter `origin` belongs to the next section. An earlier version wrote only the value over a row that is not visible yet, and kept the old origin. Section 7 is about the consequences.

### Integers in 32 bits

Until now a constant was a number that was given out in the order of arrival. Two equal constants had equal numbers, and nothing else was promised. For `min`, the numbers must have an order, and for C + W they must be added. The lowest bit now tells the two kinds apart. An integer *n* from −2<sup>30</sup> to 2<sup>30</sup> − 1 is stored as the odd number 2*n* + 1. Everything else gets an even number, which is an entry in a table. Odd words have the order of their integers, and the word of a sum is the sum of the words, less one for each addition.

An integer outside of this range is stored like a name. It can be compared for equality, looked up and negated, so programs that use large numbers as identifiers keep working. If a rule adds one, or if a sum leaves the range, the batch fails with a message. Each sum is computed with 64 bits and then compared with its lower half, so a wrong result is not possible. The database computes with integers of any size. Apart from removals, which linear memory does not accept, this is the only difference between the two engines that an author can see.

## 6. Programs without an end

The third lost statement was that rounds end. Consider two edges.

```text
source(a,0).   edge(a,b,1).   edge(b,a,-2).
```

The distance of a is 0, that of b is 1, then that of a is −1, that of b is 0, and so on. There is no smallest distance. Negative weights as such are allowed, and useful: the length of a longest path with `max`, or gains and losses along a route. The program is only wrong if some circle improves the value each time around. The compiler cannot see this, because the weights arrive in batches. So the engine has to notice at run time, and it must not stop a program that would have ended.

A limit on the number of rounds does not work. A line of 20,000 edges needs 20,001 rounds and has a perfectly good result. For the distances between all pairs of 400 nodes, the safe limit would be 160,000 rounds.

### The row that a value was made from

The value of a new row is often a sum that contains the value of another row of the same group. We call that row its **origin**. In the example, d 4 was made from b 3, b 3 from c 1, and c 1 from a 0. If each row remembers its origin, then following the origins gives a line of rows. The check looks for a key that occurs twice in it. It rests on two statements, and they are proved differently.

**If a key occurs twice in the line, the program has no end.** Take the line a −1 ← b 1 ← a 0 from the program above. Each value is the value of its origin plus what the rule has added. Going from a 0 to a −1, the rules have added 1 and −2, together −1. These rules can be applied once more, starting from a −1. The other rows that they used are still there or have been replaced by better ones. By the property of Section 2, the result is at least as good as −1 − 1. This can be repeated without end, and the value improves by at least 1 each time.

**If the program has no end, then after some time every new row has such a line behind it.** Some rows have no origin. Their values come from finished relations, or from rules that ignore the changing values. There are finitely many of them. A row can be the origin of new rows only in the round after it was found, so it is the origin of finitely many rows. It follows that, for each length, only finitely many rows have a line of at most that length behind them. An endless program finds new rows forever. At some point all new rows have a line that is longer than the number of keys, and then some key must occur twice.

The first statement says that no correct program is refused. The second says that every endless one is found. Together they allow the check to be made rarely. The engine follows the line behind the newest row of each relation after 64 rounds of a group, then after 128, 256, and so on. Following a line takes at most one step for each round so far, so all checks together cost less than two steps per round. The error names the circle, which is what an author needs to find the wrong weight:

```text
the min improves without end, each time around dist(b) -> dist(a) -> dist(b)
```

### Origins in memory

In linear memory the origin is one more word for each row, the address of the row that the value was made from. A rule function knows this address, because it is looking at that row. The generated module cannot follow the lines itself, since it has no table for the keys that it has seen. So `update` takes the number of rounds as an argument. When a group has run for that many rounds, `update` returns its number. The TypeScript code around the module, the **host**, reads the line out of the memory. If no key occurs twice, it calls `update` again with twice the number, and the group goes on where it stopped. A group in which no rule adds anything to a best value of the group cannot improve without end. It keeps no origins and is never stopped.

```mermaid
flowchart TD
    A["Host: begin, insert the rows of the batch"] --> B["update(64)"]
    B --> C{"Did an input lose a row, or did a<br/>negated relation change?"}
    C -->|yes| D["Start the group again:<br/>base = start, inputs look new"]
    C -->|no| E["Read only what is new"]
    D --> F["Rounds of the group"]
    E --> F
    F -->|"64 rounds are over"| H["Host follows the origins<br/>of the newest row"]
    H -->|"a key occurs twice"| X["Error. The last version stays"]
    H -->|"no key occurs twice"| Y["update(128), then 256, ..."]
    Y --> F
    F -->|"a round found nothing"| S["settle: same rows, more rows,<br/>or a lost row?"]
    S --> N["Next group, until all are done"]
    N --> C
```

Which row is the origin if a rule has two goals on best relations of its group? If both values go into the sum, either row would do, and the engine takes the one that supplied the delta. The case that needs care is a rule that *ignores* the value of its delta row and adds up the value of another goal. Then the other row is the origin if it is also from the last round, and otherwise there is none. A first prototype always answered "none" here. Two rules that improve each other in this way then ran forever, because the second statement above needs an origin wherever a line of improvements can continue.

## 7. The origin that was wrong

`insert` writes a better value over a row that nobody has seen yet. That row already has an origin, from the first proposal. Must the origin be replaced, too?

The design said no, the review agreed, and the prototype was built that way. The reasoning was this: the first proposal was made from a row of the last round, so its origin is a real row of the last round. The value that replaces it is better still. So a line through this row still leads back through one row of each round, and all that the check needs is a long enough line.

Every sentence of this argument is true except the last one. Let us look at what each half of Section 6 needs.

| Statement | What it needs from an origin |
|---|---|
| Every endless program is found | It is a row of the round before, so that lines get longer |
| No other program is refused | The value *is made from* the origin's value, so that the added amounts along the line add up to the difference between its ends |

The argument for keeping the old origin proves the first line and does not mention the second. The word "better" hides the gap. In the proof that a repeated key means "no end", it is not enough that each value is better than an earlier one. The difference between the two values of the key must come from the rules along the line, because only then can the same rules produce it again.

Here is a graph in which this matters. A line of edges with weight 0 leads from a to the node l61. From there one edge leads to k with weight 10, and one to o with weight 1. Edges of weight 1 lead from k to n, from o to n, and from n to k.

![The rows of rounds 61 to 64. l61 0 leads to k 10 and to o 1. k 10 leads to n 11. o 1 leads to n 2, which is written over n 11. n 2 leads to k 3. A dashed line leads from k 10 to n 2: the origin that stayed in memory.](_assets/ctk-datalog-003-one-origin.png)

In round 63 the engine takes k 10 first and proposes n 11. Then it takes o 1 and proposes n 2, which is written over n 11 in the same row. In round 64, n 2 leads to k 3. The program is nearly finished: k 3 proposes n 4, which is worse than n 2, and the rounds end. The circle between k and n has the weight 2, so going around it makes a distance worse.

These are the last rows in memory after 64 rounds, [printed](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/21-one-origin.txt) from a module without the line that stores the new origin, and from the finished one:

```text
              without the line            finished code
row 62        o 1    made from l61 0      o 1    made from l61 0
row 63        k 10   made from l61 0      k 10   made from l61 0
row 64        n 2    made from k 10       n 2    made from o 1
row 65        k 3    made from n 2        k 3    made from n 2
```

On the left, the line behind the newest row is k 3 ← n 2 ← k 10. The key k occurs twice, and its value fell from 10 to 3. The host concludes that the rules can take off 7 each time around, and refuses the program: `the min improves without end, each time around dist(n) -> dist(k) -> dist(n)`. But the two rules along this line have added 1 and 1. They did not make 3 out of 10.

The correction is one line in the generator. It stores the origin along with the value.

```ts
c.store(place, value);                                       // no view and no version contains the row yet
if (t.origins) c.store(c.word(t.origins, old), args[t.arity]);
```

The database never had this mistake. It creates a new row object for each better value, and the origin belongs to the object.

### Why two independent checks did not find it

The claim was not only believed, it was tested. Three pieces of evidence supported it, and all of them were weaker than they seemed.

**A comparison with an independent evaluator.** 3,000 random groups of rules, with weights of any sign, were compared with a naive evaluation that has a safe limit on the number of rounds. 722 had no end, and both engines refused exactly those. A second evaluator, written by the reviewer without sharing any code, went through 624 programs with 3,604 batches. It found no difference either.

Both looked at small random programs. In the 3,000 groups, those that end do so after at most 7 rounds. The check comes after 64. So for a program that ends, *the check never ran*. And for a program without an end the wrong origin does no harm, because the first statement in the table still holds. The two evaluators were independent of each other and of the code. Their inputs were not: both left out the same case.

**A deliberate mistake.** To see whether tests notice anything, mistakes are planted in the code one at a time. One of them was "the first origin is kept". No test failed. A planted mistake that nobody notices has two explanations: the tests are weak, or the line is unnecessary. The argument above suggested the second, and so the line was removed from the design. The experiment could not distinguish the two, and the argument that was used to decide was the one with the gap.

**Long programs.** The prototype was also run on 30 graphs that need more than 200 rounds, and passed. This was close to finding it. The check looks at one line only, that of the newest row, and only in rounds 64, 128 and so on. In the graph above, the wrong origin is in the memory whatever the length of the line that leads to k and o. Yet of all lengths from 40 to 139, only 61 and 125 give a wrong error, because only then is k 3 the newest row when the check comes. The mistake was found when the finished code ran 60 long graphs with each of three seeds. Two of the three runs failed, and the prototype fails for the same graphs.

### Testing the statement instead of the result

The result of a program depends on the origins only in rare moments. The statement that the proof needs can be checked for every row. A new test runs small random graphs, reads all rows of `dist` and their origins out of the memory, and requires for each one that an edge exists whose weight is the difference between the two values. In 40 of 60 graphs at least one origin is wrong without the correction. The graphs have 4 to 15 nodes, and the check for endless programs is switched off.

The review added a second kind of graph: a cheap line through all nodes in random order, dearer edges beside it, and up to three relations that take turns, so that values improve for several hundred rounds. Without the correction, 163 of 917 batches gave a wrong result. Such graphs are now part of the app's own tests, compared with Bellman and Ford's algorithm.

## 8. When a batch fails, and when memory fills up

Until now a batch could fail only before it had changed anything. Now a rule can meet a name where it needs an integer, a sum can leave its range, or a value can improve without end. All of this happens in the middle of the work.

For linear memory this is not a new situation. The rows of the last version have not moved, and the host still knows the three numbers of each relation. After an error it does not use the instance for updates any more. The next batch begins by copying the valid rows into a new instance of the same module, and nothing has to be compiled. The database has no such separation, since it changes its tables while it works. It now keeps a list of steps that undo what it has done, and runs the list backwards when something throws. In the earlier trial it stopped in the middle, and later batches gave wrong results without an error.

### Dead rows

Dead rows stay in memory. This costs room, and it costs time for every loop that reads the whole relation. If a relation is full and at most half of its room is needed for valid rows, the host moves the valid rows to a new instance and runs the batch again there. That solves the problem of room. A measurement shows that it does not solve the problem of time. A relation has 1,001 valid rows, and each batch improves nearly all of them:

![Time to read a relation with 1,001 valid rows, over 1,000 batches, on logarithmic axes. If dead rows stay, it grows from 4 to 796 microseconds. If they are left behind above 65,536, it stays at or below about 32 microseconds.](_assets/ctk-datalog-003-dead-rows.png)

*Medians of generated code on uu, measured after 1, 3, 10, 30, 100, 300 and 1,000 batches. Between these points the lower line rises and falls, each time that the dead rows are left behind.*

The default room is 1,048,576 rows, so a relation can collect about a million dead rows before it is full. After 1,000 batches there are that many, and reading the relation takes about 180 times as long as after the first one. Therefore the host moves the valid rows earlier: before a batch, if a relation has more dead rows than valid ones and more than 65,536 of them. In 1,000 batches this happened 17 times and took 30 ms each time. The rows that improve one after another do not get slower themselves, with or without the limit, because `slots` leads directly to the newest row of a key.

## 9. What it costs

All times are from uu, an AMD Ryzen 9 3950X at 3.8 GHz with Node 24.18, on a CPU that is kept free for measurements. "Linear memory" means the time in generated WebAssembly.

| Program | Database | Linear memory |
|---|---:|---:|
| Distances between all pairs of 400 nodes, 4,000 edges: 160,000 rows from 4,145,485 matches | 4,753 ms | 80 ms |
| The same, one more edge, median of 30 | 1.33 ms | 0.09 ms |
| Distances from one of 20,000 nodes, 100,000 edges | 644 ms | 20 ms |
| Nodes that can be reached without closed ones, 20,000 nodes | 168 ms | 6.0 ms |
| The same, one more closed node, median of 30 | 77 ms | 2.6 ms |
| Pairs of nodes without a path, 200 nodes, 400 edges | 124 ms | 4.5 ms |
| The same, one more edge, median of 30 | 35 ms | 0.43 ms |

The lines with one more fact show two different kinds of update. A new edge that improves some distances costs what it changes. A new row in a negated relation makes the group start again, and the cost is close to that of a first evaluation. This is a limit of the method, not of the implementation. The report of the database says for each batch which groups have started again.

Keeping origins has no measurable cost: the same program takes 85 ms with them and 84 ms without. A program that improves without end is refused after 109 ms for all pairs of 100 nodes, and the largest part of this is making the module.

## 10. What programs pay that use none of this

A program without `not`, `min` and `max` should be unaffected. The design had a test for this. It compared 303 such programs before and after the change: the plans, the rows and their order, the number of matches, and the generated functions. Apart from the numbering of global variables and constants, only two functions differed, `begin` and `update`, which had an additional argument.

Then the review timed first evaluations on uu, and the JavaScript database was slower for each program that was measured. These are medians of nine runs with the default order of the loops, and of three such measurements the middle one:

| First evaluation in the database | Before the ticket | First version | Finished code |
|---|---:|---:|---:|
| Paths, rule with two recursive goals, 200 nodes | 1,436 ms | 1,527 ms | 1,302 ms |
| Nodes of the same generation, 400 nodes | 692 ms | 785 ms | 526 ms |
| Paths, rule with one recursive goal, 400 nodes | 459 ms | 534 ms | 313 ms |

The number of matches was the same to the last digit. What had changed was the cost of one match that finds a new row.

The database keeps the rows of a relation in a map. The key of the map is a text that is built from all columns of the row. Building it creates several strings, and it is the most expensive step in handling a row. A new row goes into three relations: the rows of this round, the table, and the list of what the batch has added. Before the ticket this took four keys: one for the question whether the table has the row, and one for each `add`. The new `add` first asked `covers`, which builds a key, and then built it again in order to store the row. With the first question that makes seven.

```ts
add(row: Row): boolean {                     // first version
  if (this.covers(row)) return false;        // builds the key, inside `has`
  ...
  this.#rows.set(tupleKey(row), row);        // builds it again
```

Counting confirms it. For the paths in the last line of the table, the rules propose 211,485 rows, and 105,376 of them are new.

| | Before | First version | Finished code |
|---|---:|---:|---:|
| Text keys built | 644,952 | 961,880 | 317,661 |

The correction is not to go back to four keys. Relations of one evaluation agree about the key of a row, so the key can be built once and passed on. The finished code builds one for each proposal, one for each lookup in an index, and one for each fact: 211,485 + 105,376 + 800. This is why the three programs are now faster than before the ticket.

Best relations gained most. In the first version they had two maps, one from the whole row, and one from the key columns to the row that holds the key. If the map uses the key columns only, one map answers all questions. A row proposed by a rule finds its competitor directly, and "exactly this row" is a comparison of the last column. The distances between all pairs of 400 nodes had taken 13.1 s, and take 4.8 s now.

Two observations are worth keeping.

- **A count of matches is a measure of the plan, not of the program.** It is the same on every machine, and it notices a wrong view at once. It says nothing about the cost of a match. The comparison of 303 programs would have needed one more column, instructions or time, to support the claim that they pay nothing. The number of instructions can be measured on a busy machine: for the last program it was 2.84 billion before the ticket and 1.95 billion after the correction.
- **A single slow run is not yet a slowdown.** The same measurement had shown the compiled updates as slower, 4.19 ms for 30 edges instead of 3.95. Six more runs, with the two versions taking turns, gave values from 3.93 to 4.09 ms without an order. The rule functions, where nearly all of the time goes, had not changed, and the additional argument of `begin` and `update` does not show.

## 11. What each test can see

Correct rows are weak evidence. If a view is too large, or a group runs without need, the rows are still right. The tests therefore compare several things, and each comparison shares little code with what it tests.

| Under test | Compared with | What it can notice |
|---|---|---|
| The database | The evaluator of a textbook chapter in the repository, which knows `not`, `min` and `max` | Wrong rows |
| The database after a batch with insertions and removals | A new database with the same facts | A reader that was not told |
| Linear memory | The database after the same batch | Wrong rows and changes, and extra or missing matches |
| Snapshots | The rows that they had when they were taken | A dead row that was counted, or a row that was overwritten |
| "Improves without end" | A naive evaluation with a safe limit | A wrong refusal or a missing one, in short programs |
| Origins | The weights of the edges | A wrong origin, in every row |
| Hundreds of rounds | Bellman and Ford's algorithm | A wrong refusal or a missing one, in long programs |

On the finished code, the random programs of two runs went through 4,555 batches in the database and 4,490 in linear memory, with 107,620 snapshots that were read at the end. 300 long graphs added 1,081 batches, 348 of them with more than 64 rounds.

Planted mistakes measured the tests themselves. There are 72, each one a small change in the finished code. All of them are noticed, four only after new tests had been written. Together with the 45 that were planted in the prototype, and with the work on the text keys, they showed how a test can look convincing and see nothing:

- **The random programs were too uniform.** `settle` must run for a group if *some* relation of the group has moved its `base`. An early version looked at the first relation only. If that one had been empty before the batch, its `base` did not move, and the readers of the others kept wrong rows. More than 1,100 random programs did not show it. Nearly every group in them contained a negated goal, so nearly every group started again in any case. The generator now varies how much `not` a program contains, and some have none.
- **A test asked only one engine.** The test for endless programs opened both engines in the same function call and expected an error. The first engine threw, and the second one was never started. This became visible when the script began to list what the directed tests notice separately from what the random ones notice.
- **A helper changed its meaning.** The function that builds a text key got an optional second parameter during the work of Section 10. A test helper passes this function to `Array.from`, which calls it with the row *and its index*. So the helper now compared shortened keys. One test failed, for a reason that had nothing to do with the program that it reported, and the others passed. The parameter is gone, and the shortened key is a function of its own that no other file can call.

## 12. Limits, and what comes next

- **An update can cost as much as a first evaluation.** This happens when a batch changes a negated relation, directly or through other groups, or when a value improves that a later group reads. `reach` starts again for each better distance, although it does not look at the distance. A plan could see that the column is not used. This was left out, because it needs a second kind of "lost" in both engines.
- **The linear database accepts no removals.** Its derived rows can disappear now, and the parts for this, `base`, heirs and versions with dead rows, are what a removal would need as well. But the rules that find out which rows have lost their reason are not written. In the [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) this is D6, and D5 is a cheaper removal for the database.
- **Integers have 31 bits in linear memory.** A sum beyond that is an error there and a result in the database.
- **The compiler to SQLite refuses both features.** `apps/sqlite` reads the same plans. Before this ticket it would have ignored a negated goal in one of its outputs and inverted it in the other. Support for them would be work of its own.
- **A snapshot keeps its memory.** New instances are more frequent than before, because dead rows are left behind. A program that keeps many old snapshots keeps many memories.

At the beginning, `edge(a,d,1)` made the row d 4 wrong. Nothing was removed. A row was appended, and one word beside the old row says which one. Everybody who reads the relation decides with that word and the end of its own view whether the old row still counts: the running round, the next version, and a snapshot from before the batch. The rest of the work was to state precisely what that word and the one next to it, the origin, must mean, and to find tests that ask about the meaning and not only about the outcome.

## Source and experiment guide

The links point to revision `db622b1`.

- [`components.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/components.ts) puts the groups in order and contains the refusals of Section 2. [`plan.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/plan.ts) places the negated goals between the steps, and lists the goals that pass a best value on.
- [`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/mid.ts) generates the module: `insert`, `settle`, `update` and the rule functions. [`linear.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/linear.ts) is the host with versions, changes, failures and dead rows. [`constants.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/constants.ts) has the odd and even words.
- [`relation.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/relation.ts) and [`execute.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/execute.ts) are the tables and the rounds of the database, with the key that is built once. [`incremental.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/incremental.ts) has its batches and the list of steps to undo.
- [`origins.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/src/origins.ts) is the check for endless programs, for both engines.
- [`test/endless.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/test/endless.ts) has the naive evaluation, the test of the origins and the long graphs. [`test/updates.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/test/updates.ts) compares random batches. `npm run -s fuzz -w apps/datalog` runs more of them.
- The [README](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/README.md) describes the language and the interface. [`examples/distances.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/apps/datalog/examples/distances.ts) is the program of this report. The [design and implementation guide](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/design-doc/01-datalog-negation-and-best-values-design-and-implementation-guide.md) contains all messages, the alternatives and the module in full, and the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/log/01-diary.md) records what failed on the way.

| Numbers | Script | Output |
|---|---|---|
| The example | [`09-example.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/09-example.ts) | [`10-example.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/10-example.txt) |
| Random programs of the design, groups that start again | [`02-random.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/02-random.ts) | [`03-random.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/03-random.txt) |
| Defects of the earlier trial | [`01-trial-defects.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/01-trial-defects.ts) | [`02-trial-defects.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/02-trial-defects.txt) |
| 3,000 groups with weights of any sign | [`08-endless-random.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/08-endless-random.ts) | [`17-random-finished.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/17-random-finished.txt) |
| One wrong origin | [`21-one-origin.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/21-one-origin.ts) | [`21-one-origin.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/21-one-origin.txt) |
| Long lines of improvements, in the review | [`09-long-lines.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/09-long-lines.mjs) | [`22-random-final.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/22-random-final.txt) |
| Times of the new features on uu | [`15-with-the-finished-code.py`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/15-with-the-finished-code.py) | [`19-new-features-on-uu.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/19-new-features-on-uu.txt) |
| Programs without them: times, text keys, instructions | [`18-without-the-new-features.py`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/18-without-the-new-features.py), [`19-count-keys.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/19-count-keys.ts) | [`18-without-the-new-features.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/18-without-the-new-features.txt) |
| 303 programs, before and after | [`11-unchanged.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/11-unchanged.ts) | [`16-finished-code.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/16-finished-code.txt) |
| Planted mistakes | [`14-mistakes-in-the-app.py`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/scripts/14-mistakes-in-the-app.py) | [`15-mistakes-in-the-app.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/db622b1b01ea333055dfb180bcd0e07860d23212/ttmp/2026/12/24/CTK-DATALOG-003--datalog-negation-and-best-values/sources/15-mistakes-in-the-app.txt) |
