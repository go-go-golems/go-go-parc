---
title: "Counting every match exactly once"
aliases:
  - CTK-DATALOG-005 part B report
  - Count and sum in an incremental Datalog database
tags: [project, project-report, compiler-toolkit, compilers, datalog, databases, incremental-computation, aggregation, webassembly]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/datalog-005
tickets: [CTK-DATALOG-005, CTK-LOGIC-002]
revision: "845da9edd6a66f5e0fbc01af9a7127c2b3127222"
---

# Counting every match exactly once

The Datalog compiler in [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) can now count and add up:

```text
degree(X, count(Y)) :- road(X, Y, W).
total(X, sum(W))    :- road(X, Y, W).
```

`degree` has one row for each place X, with the number of roads that leave it. `total` has the sum of their lengths. When a road is added or removed, both values change, and no other road should be read for that. In a graph with 100,000 edges the generated code needs 3.3 microseconds for one more edge and 0.4 for one less.

The arithmetic behind this is one addition or one subtraction. The difficulty lies in front of it. A database of this kind finds the consequences of a change by searching for matches of its rules, and until now it did not matter if it found one of them twice. A set does not change when the same row is added again. A sum does.

> [!summary] The argument in five steps
> - A sum is taken over the matches of a rule, and not over the different values. Two roads of length 5 add 10.
> - An integer can be subtracted again. So a sum can follow a change without a look at the matches that stay. A minimum cannot.
> - The sum alone is not enough. The database also has to keep the number of matches, because a sum of 0 and a key without any match are different things.
> - Each new and each lost match must be found exactly once. The compiler had a way to do that already, but it was only used for estimates. A mistake in it used to cost time, and now it makes a wrong result.
> - A row must not be judged while its matches are still coming in. It gets its value, or disappears, when all of them are known.

The report covers part B of ticket `CTK-DATALOG-005` at [revision 845da9e](https://github.com/go-go-golems/compiler-toolkit/commit/845da9edd6a66f5e0fbc01af9a7127c2b3127222). It continues [[PROJECT REPORT - CTK-DATALOG-005 Part A - Taking a row out of a table that nobody may change|the report on part A]], which explains how linear memory takes rows out. What is needed from it is repeated here. Times are medians on one CPU of an AMD Ryzen 9 3950X that was reserved for the measurement.

## 1. What is counted?

A rule has **goals** behind `:-`. A **match** is one choice of a row for each goal, so that all variables agree. A row with a sum has a **key**, which is all of its columns but the last. The value is the sum over all matches of all rules that give this key.

Take four roads: `road(a,b,5)`, `road(a,c,5)`, `road(a,c,7)` and `road(b,c,1)`. There are two parallel roads from a to c.

| Rule | Value for a | Reason |
|---|---:|---|
| `total(X, sum(W)) :- road(X,Y,W).` | 17 | three matches, 5 + 5 + 7 |
| `degree(X, count(Y)) :- road(X,Y,W).` | 3 | three matches, although Y has only two values |
| `to(X,Y) :- road(X,Y,W).` with `next(X, count(Y)) :- to(X,Y).` | 2 | `to` is a set and has two rows for a |

Another reading is possible: collect the different values of W, then add them. It gives 12 for `total`, because 5 occurs only once in a set. Nobody who adds up lengths wants that. And when `sum` counts each match, `count` has to do the same, so that `count(Y)` and `sum(1)` are two ways to write one thing. In the compiler they are one thing. Whoever wants different values writes the additional relation, as in the third line.

This reading has a consequence that surprises people. **A join multiplies.** Suppose that places have tags, and a rule counts the roads that lead to places with a tag:

```text
tagged(X, count(Y)) :- road(X, Y, W), tag(Y, T).
```

If b and c have three tags each, two roads from a give 6. There is one match for each pair of a road and a tag. The pairs of X and Y have to be collected in a relation first, and that relation counted.

### Zero is not the same as nothing

A key without a match has no row. The rule for `degree` cannot give a row for a place without roads, because no choice of rows mentions the place. If a program has a list of all places, a second rule adds 0 for each of them:

```text
degree(X, sum(0))   :- node(X).
degree(X, count(Y)) :- road(X, Y, W).
```

Now a place without roads has the row with 0. So the database cannot take a sum of 0 as a sign that the row should go. Roads of length 5 and -5 also add up to 0, and they are two matches. **For each key, the database keeps the sum and the number of matches.** The row exists as long as the number is not 0.

## 2. Why a sum can follow a change

Let *S* be the sum of a key and *N* its number of matches. A batch of changes makes some matches impossible and others possible. What a match adds depends only on its own variables, so it never changes. All other matches stay as they are:

```text
S after = S before - (what the lost matches added) + (what the new matches add)
N after = N before - (how many are lost)           + (how many are new)
```

The matches that stay do not occur in this. A key with a million matches costs as much as one with two.

For `min` there is no such formula. When the least value is lost, the new minimum is one of the values that stay, and nothing says which. The database has to search for it. The two earlier reports are about doing that with little work. A sum needs no search at all, so the second half of a repair does not exist for it.

A sum pays for this in another place. In a recursive rule, a minimum may be used before it is final. If a better value is found later, it replaces the first one, and everything that was concluded still holds or is improved as well. One more match does not make a sum better. It makes it a different number, and all that was concluded from the old one is wrong. So a relation with a sum must not depend on itself, and the compiler refuses it with the path that leads back:

```text
cost(T, sum(C)) :- price(T, C).
cost(T, sum(C)) :- needs(T, P), cost(P, C).

cost depends on its own sum, through cost
```

It follows that everything a sum reads is finished before the sum begins.

## 3. Exactly once

### Why the same match is found twice

Suppose that a batch adds the row `f(v)` and the row `p(d)`, and there is this rule:

```text
q(X, Y) :- p(X), f(Y).
```

To find the new matches, the database starts from each new row. From `p(d)` it finds the match of `p(d)` and `f(v)`. From `f(v)` it finds the same match again. For the set `q` this is harmless, because the row (d,v) is simply there already.

The usual remedy gives each match to **the first of its new rows**, in the order of the goals. If the search starts from a new row of the second goal, the first goal may only use old rows:

| Search starts from | First goal reads | Second goal reads |
|---|---|---|
| a new row of `p` | that row | all rows of `f` |
| a new row of `f` | only old rows of `p` | that row |

The same division works for lost matches, over the version before the batch. The goals in front of the lost row read only rows that the batch has left alone.

### Negated goals

A rule can also gain a match because a row disappears. In

```text
open(X, count(Y)) :- not closed(Y), road(X, Y, W).
```

each road to v becomes a match when `closed(v)` is removed. If the same batch adds a road to v, there are again two ways to find one match: from the new road, and from the lost row of `closed`. The rule about the first goal covers this, too. `closed` stands in front. So a search that starts from the new road has to demand that v was open **before** the batch as well. Otherwise it leaves the match to the other search.

### Old rows with new numbers

The third case comes from the design of linear memory. A row there has a number, and new rows have higher numbers than old ones. So "only old rows" could be a comparison of two numbers.

It is not, because a row can go out in the middle of a batch and come back through another match. It then stands at the end, behind rows that are really new. Or a whole relation has been computed again, and all of its rows stand there. For the reader, these rows are old. Part A gave each row a **link** to the row with the same columns from before the batch, and with it the question can be answered for each row.

### From an estimate to a result

All of this was in the compiler before this ticket. It was built for another purpose: a repair estimates its cost from the number of matches, and for that it counts them. If the count was too high by some matches, a repair gave up a little too late.

The tests nevertheless compared these counts with a search that tries all combinations of rows. That is why sums could be built on this part without a change to it. What has changed is the meaning of a mistake. A negated goal that is only looked at after the batch, and not before it, left every row in part A correct. In a relation with a sum, the same mistake adds a road twice.

## 4. Rows that wait for their value

In linear memory, a row that a finished version contains is never overwritten. A sum that changes is therefore a new row, and the old one gets a **fate**, a word that says from which version on it is dead. This is what part A did for rows that go out.

Two more words belong to each row of a relation with a sum. They have 64 bits.

| Word | Says | True |
|---|---|---|
| `number` | how many matches are in the sum | from the end of the computation, for good |
| `total` | the sum so far | only during the computation |

Each new or lost match calls one function with its key, its value, and +1 or -1:

```text
tally(key, value, by):
    find the newest row with this key
    none, or it is dead:          new row, number = by, total = value
    the row is from this batch:   add `by` to its number and `value` to its total
    otherwise:                    new row, number = old number + by, total = old sum + value
                                  the old row is dead from here on
```

When all matches are known, a second function goes through the new rows:

```text
finish:
    number is 0:   the row is dead, too
    otherwise:     write the total into the last column
```

The two steps are separate for a reason. In one batch, a key can lose its only match and gain another. In between, its number is 0. A database that removes the row at that moment, and adds one a moment later, tells everybody who reads it about two changes. The state in between depends on the order of the search and has no meaning. Part A had come to the same conclusion about rows that go out and come back: it decides at the end, from the state that is there.

These are the words of `total` after three batches, as read from the memory of the database:

```text
first            b: 1        a: 5 + 5 + 7
- road(a,c,7)    + road(a,d,2)
- road(b,c,1)
- road(a,b,5)    + road(a,b,2)    + road(a,e,3)

number       0     1     2     3     4
row        b 1  a 17  a 12   b -  a 12
fate         4     3     5     4     0
link         0     0     2     1     3
matches      1     3     3     0     4
          dead  dead  dead  dead
```

*A link is the number of the older row plus 1. Row 3 is the last trace of b. It has no matches, so it never got a value.*

The last batch replaced one road of length 5 by two of 2 and 3. Row 4 is new and has four matches instead of three, but the sum is 12 as before. Its link leads to row 2 with the same value. So for all relations behind it, `total` has not changed, and they do not run.

As in part A, there is nothing to undo. If the batch fails, or if the database gives up and adds up everything again, the old rows with their old numbers of matches are still there.

### Large sums

A column has 32 bits, one of which is needed to tell integers from names. A sum that does not fit is an error. But which sum? Take 1,073,741,823, the largest integer that fits, and add 5 and -10. The result fits, and the sum after the first two does not. If that were an error, it would depend on the order of the search whether a batch succeeds. With 64 bits for `total`, only the result counts. The total itself cannot overflow, because that would take 2^33 matches.

## 5. The smaller module

The compiler writes two versions of its code. The smaller one cannot take rows out, and a program that never removes a fact pays nothing for the larger one. The smaller module does not search for lost matches, so a sum has to be computed again when a relation that it reads has lost a row.

There is a second case, and it is easy to miss. In this module, a relation that is computed again has all of its rows at the end, and nobody looks at their links there. For a set, the next relation does some work twice, and that was accepted. A sum would add all of these rows once more. So in the smaller module, a sum starts again as soon as a relation that it reads has changed in any way, if that relation is one that can lose rows. Relations that can only grow do not have this problem, and for them the sum adds the new matches.

## 6. What it costs

![](_assets/ctk-datalog-005-sums.png)

*One edge less. For JavaScript the times contain the whole call, for linear memory only the generated code. The first three programs run on 20,000 nodes and 100,000 edges.*

| Rule, in linear memory | First evaluation | One edge more | One edge less |
|---|---:|---:|---:|
| edges at each node | 15.0 ms | 3.3 µs | 0.4 µs |
| all edges, one key | 1.58 ms | 0.3 µs | 0.3 µs |
| ways of two edges from each node | 40.6 ms | 1.7 µs | 0.6 µs |
| nodes reachable from each node | 90.4 ms | 99 µs | 1.21 ms |

The second line shows the point of the method best. All 100,000 edges belong to one key. Counting them again takes 435 µs, and the difference is found in less than one.

The last line has a recursive relation in front of the sum. Without the sum, it takes 88.5 ms, 101 µs and 1.26 ms. So the time is spent on the paths, and counting them adds little.

Four programs without sums were measured before and after the change, twice each. The times agree within the difference between two equal runs.

## 7. How it was checked

After each batch, the tests add up every match of every rule again, with one loop for each goal, and compare the sum and the number of matches of each key. The numbers of matches are important. A wrong number stays invisible until the last match of a key goes, and then a row is there that should not be, or one is missing.

Random programs combine sums with negated goals, best values and recursion, and run in both databases with six limits for giving up. The evaluator of a logic textbook in the same repository, which shares no code with them, computes the same programs.

The tests were then tested themselves, as in part A: 27 small mistakes were planted in the finished code, one at a time. All were noticed, but six of them only by random programs. Part A had shown how little that means, because another seed may not contain the program that finds a mistake.

One of the six was the case of Section 5, a sum over a relation that has been computed again in the smaller module. There was a test for it, and it did not test it. Its batch also removed a fact. So the database had already changed to the larger module, and the smaller one was never asked. The test now does without a removal, and it asks the database which module it uses.

Five of the six can make a result wrong, and each of them is noticed by a test with a name now. The sixth only makes later groups work for nothing.

The last run of random programs went through 1,318 batches with removals in linear memory, 431 of them with sums, without a difference.

## 8. Limits, and what comes next

- **There is no average.** It is a sum and a count, and rules have no division.
- **A question does not make a sum cheaper.** The compiler can restrict a program to what a question needs. For a sum it computes all keys. The known part of the key could be passed on, but then the relation that says what is asked for might depend on the sum itself.
- **`count` of different values needs a relation of its own.** This costs memory for the pairs, and it is visible in the program.

With this, the Datalog half of the fourth phase of the [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) is built. Both databases take the same programs and the same changes. The one difference that remains is the range of integers, which has 31 bits in linear memory and no limit in JavaScript.

The work of an update consists of finding matches, and that part did not change at all for sums. What changed is how much depends on its precision. It paid off that the counts had been compared with an independent search when they were only estimates. At that time, no wrong result would have shown a mistake in them.

## Source and experiment guide

The links point to revision `845da9e`.

- [`execute.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/apps/datalog/src/execute.ts) has `Tally`, which collects the changes of a batch in JavaScript. [`repair.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/apps/datalog/src/repair.ts) finds the lost matches.
- [`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/apps/datalog/src/mid.ts) writes `tally` and `finish` for linear memory. [`components.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/apps/datalog/src/components.ts) refuses a sum that depends on itself.
- [`test/sums.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/apps/datalog/test/sums.test.ts) has the cases by name, [`test/heights.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/apps/datalog/test/heights.ts) the search that adds everything up again.
- The [design and implementation guide](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/design-doc/02-datalog-count-and-sum-design-and-implementation-guide.md) has the alternatives and what other systems count. The [diary](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/log/01-diary.md) records what failed on the way.

| Numbers | Script | Output |
|---|---|---|
| The words of the example | [`11-example-sums.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/11-example-sums.ts) | [`10-example-sums.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/sources/10-example-sums.txt) |
| Times with sums, and without them before and after | [`10-sums.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/10-sums.ts) | [`11-uu-sums.md`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/sources/11-uu-sums.md) |
| Planted mistakes | [`09-mistakes-sums.py`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/09-mistakes-sums.py) | [`12-planted-mistakes-sums.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/845da9edd6a66f5e0fbc01af9a7127c2b3127222/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/sources/12-planted-mistakes-sums.txt) |
