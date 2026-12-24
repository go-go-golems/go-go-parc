---
title: "Which rows lose their reason when a fact is removed"
aliases:
  - CTK-DATALOG-004 report
  - Removing facts by height in a Datalog database
tags: [project, project-report, compiler-toolkit, compilers, datalog, databases, incremental-computation, recursion, truth-maintenance]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/datalog-004
tickets: [CTK-DATALOG-004, CTK-LOGIC-002]
revision: "2bea4a247a59822dd15e609881ca7489de74eb3b"
---

# Which rows lose their reason when a fact is removed

A graph has 1,000 nodes and 2,000 edges, and a Datalog program has computed which node can be reached from which: 663,000 pairs. Now one edge is removed. On average, about 1,300 pairs become wrong. The database has to find these and leave the others alone.

For new facts, the corresponding problem is easy. A new edge gives new pairs, these give more pairs, and the work is proportional to what appears. For a removed fact, following the consequences is not enough. A pair that used the edge may have another path, and then it has to stay. Worse, two pairs may each be derivable from the other and from nothing else, and then both have to go, although each of them seems to have a reason.

Until now, the Datalog database in [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) avoided the question. When a relation lost a row, everything recursive that reads it was computed again, 3.1 seconds in the example. This report explains how the database now finds the wrong rows, and takes 49 milliseconds for it. The method needs one number for each row. The first half of the report shows what this number must guarantee, and why the database can usually read it from the order in which its rows are stored. The second half is about the decision to give up, because some removals are cheaper to answer by starting again.

> [!summary] The argument in five steps
> - A row may stay if a rule still gives it from other rows. In a recursive relation this test is too weak, because rows can derive each other in a cycle.
> - Give each row a height, so that some rule gives it from lower rows only. If only such derivations count, no cycle can support itself.
> - The order in which the rows were found is such a numbering, and the tables keep that order anyway. So a program that never removes anything stores nothing for it.
> - A repair can cost more than a new computation. It counts its work and gives up at a limit. This is safe at any moment, because it changes no table until it knows all rows that have to go.
> - The limit compares with the version before the batch. A batch that removes half of all facts makes the new version so small that starting again would have been much faster, and such batches are slower than they were.

The report covers ticket `CTK-DATALOG-004` at [revision 2bea4a2](https://github.com/go-go-golems/compiler-toolkit/commit/2bea4a247a59822dd15e609881ca7489de74eb3b). It repeats what it needs from the reports on [[PROJECT REPORT - CTK-DATALOG-002 - What decides the cost of one new fact in a Datalog database|insertions]] and on [[PROJECT REPORT - CTK-DATALOG-003 - When a new fact makes an old row wrong|negation and best values]]. You need to be able to read TypeScript. Times are medians on one CPU of an AMD Ryzen 9 3950X that was reserved for the measurement, unless something else is said.

## 1. Two rows that derive each other

This is the program for most of the report.

```text
edge(a,b).  edge(b,c).  edge(c,b).  edge(a,c).

path(X,Y) :- edge(X,Y).
path(X,Z) :- path(X,Y), edge(Y,Z).
```

`edge` is a **relation**, a set of **rows**, and the first line gives four of them as **facts**. The other lines are **rules**. The part before `:-` is the **head**, and the parts behind it are **goals**. A **match** of a rule is one choice of a row for each goal that agrees on all variables. For example, `path(a,b)` and `edge(b,c)` are a match of the second rule, and it gives `path(a,c)`.

A row can have several matches. `path(a,c)` also comes from `edge(a,c)` through the first rule. The relation contains the row once, whatever the number of its matches.

The database computes `path` in **rounds**. The first round applies the first rule to all edges. Each later round looks for matches that use at least one row of the round before, so that it does not find old matches again. A round without new rows ends the computation.

### Counting is not enough

A first idea for removals is to store with each row how many matches it has. A removed fact destroys some matches, their rows count down, and a row at zero goes. Then the matches that used this row are destroyed as well, and so on.

Remove `edge(a,b)` and `edge(a,c)`. No edge leads out of `a` any more, so no path does. But look at the two rows `path(a,b)` and `path(a,c)`:

```text
path(a,c)  is given by  path(a,b), edge(b,c)
path(a,b)  is given by  path(a,c), edge(c,b)
```

Both edges in these matches are still there. Each of the two rows has lost one match and still has one. Neither count reaches zero, and both rows are wrong.

A match is a reason only if the rows in it have reasons of their own. That condition refers to itself, and in a cycle the reference never ends. Any correct method must therefore exclude circular reasons. Computing the relation again does so by beginning with nothing: a row enters only if all rows of its match are there already.

### Taking everything out is too much

A second idea is correct, and known as DRed, for *delete and rederive*. Take out every row that depends on the removed fact in any way, without asking for other matches. Then look for rows that still have a match from the remaining ones, and put them back by ordinary insertion rounds. Circular reasons are excluded, because all rows of a cycle are out at the same time.

The cost depends on how much is connected. In the graph with 1,000 nodes, one removed edge takes out 500,793 of the 663,000 rows on average, and nearly all of them come back. This took 8.3 seconds on average, where starting again took 3.2.

The rows that are in doubt have to be examined one at a time, before their consequences are followed. For that, one has to know which reasons are circular.

## 2. Heights

Number the rows of `path` in the order in which the rounds found them, and call the number of a row its **height**.

![](_assets/ctk-datalog-004-heights.png)

*The six rows of `path` in the order in which they were found. A blue line leads from a row to one that it gives, together with the edge beside it. The first three rows also come from an edge alone, and so does (a,c).*

When a round finds a row, it does so through a match, and the rows of this match were in the table before. So each row has a match in which all rows of the same relation are lower. This is the only property that the method uses:

> **H.** Each row of a recursive group has a match in which all rows of the group have smaller heights.

A **group** is a set of relations whose rules read each other. Here it is `path` alone. Rows of other relations, like `edge` here, need no heights, because groups are computed one after another and everything that `path` reads is finished before it begins.

The rule for removals follows directly: **a row in doubt stays if it has a match from lower rows that stay.** The red line in the figure is a match from a higher row, so it does not count. Two rows can no longer support each other, since one of them would have to be lower than itself.

### Following one removal

Here is what the database reports when `edge(a,b)` is removed. The numbers before the rows are heights, printed in this form by [a script](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/14-example.ts) that asks the database. The limit of Section 6 is turned off here, because six rows are cheaper to compute again than to repair.

```text
at first        path  1:(a,b)  2:(b,c)  3:(c,b)  4:(a,c)  5:(b,b)  6:(c,c)
- edge(a,b)     path  2:(b,c)  3:(c,b)  4:(a,c)  5:(b,b)  6:(c,c)  7:(a,b)
                mode repair {"matches":2,"searches":3,"searched":9,"out":1,"back":1}
```

1. The removed edge gave `path(a,b)`, with height 1. That match is lost, and the row is in doubt. Is there a match from rows below 1? `path(a,c), edge(c,b)` uses a row of height 4, so it does not count. The row goes out.
2. The row that has gone out was used by `path(a,b), edge(b,c)`, which gave `path(a,c)` with height 4. This second lost match puts `path(a,c)` in doubt. Is there a match from rows below 4? `edge(a,c)` alone gives the row, and uses no row of the group. The row stays, and nothing that depends on it has to be examined.
3. `path(a,b)` went out because its remaining match was not from lower rows. Now that all decisions are made, the database asks again without regard to heights. `path(a,c)` has stayed, so `path(a,c), edge(c,b)` is a good reason. The row comes back with a new height, 7.

That explains the report: two lost matches, three searches, one row out, one row back. For the user of the database nothing has happened. A row that goes out and comes back is not in the list of changes.

Now remove `edge(a,c)`, too:

```text
- edge(a,c)     path  2:(b,c)  3:(c,b)  5:(b,b)  6:(c,c)
                mode repair {"matches":3,"searches":4,"searched":14,"out":2,"back":0}
```

`path(a,c)` has height 4, and its only other match uses `path(a,b)`, which has height 7. It goes out. Then `path(a,b)` loses its last match and goes out as well. For both, the final question finds nothing. This is the case in which counting fails.

Step 3 also shows that heights are not the truth about a row, but a sufficient condition for keeping it. A row can fail the test and still belong to the result. The question at the end corrects this. It is safe there, because the rows that remain all have reasons that are not circular.

## 3. Where the heights come from

A trial of this method existed in the project. It stored a height for each row from the beginning, in a map beside the tables. This costs something in every program, also in those that never remove a fact. In five programs, storing the number of the round with each row made the first evaluation 3 to 9 % slower, and took 35 to 77 bytes per row, where the row itself takes about 180 to 290.

These numbers are already there. The rows of a relation are in a JavaScript `Map`, and a `Map` keeps its entries in the order in which they were inserted. A row is inserted after all rows of the match that found it. **So the position of a row in its table is a height.** Nothing has to be stored until the first removal. At that time the database reads the order once and makes a map from rows to numbers, and from then on it adds each new row to it.

This argument has conditions, and each of them had to be examined.

**The table must not have been reordered.** Rows enter at the end and leave in the middle. Neither changes the order of the others. There is one exception. When a batch fails, the rows that it has taken out are put back, and they arrive at the end, behind rows that were made from them. The database then marks the order as unusable, and the next removal computes the group again.

**The group must have only one relation.** In a group of two relations, position 5 in one table and position 7 in the other say nothing about which row came first. For such groups the database writes down the sizes of all tables after each round. A row whose position is within the size after round 3, and not within the size after round 2, was found in round 3. The number of the round is a height as well: the rows of a match were found in earlier rounds. This list has two numbers per round in a group of two relations, and it is all that a program without removals pays.

**A better value must not disturb the order.** A rule like `dist(Y, min(C + W)) :- dist(X, C), edge(X, Y, W)` keeps the least value for each node. A better value replaces the row, and the new row goes to the end of the table. Then it stands behind rows that were made from the old one. But those rows improve, too, because the rule passes the difference on, and each improved row goes to the end in its turn. When the group is finished, the order is right again.

That last argument is only as good as the words "the rule passes the difference on". A program may contain a rule that reads a best value and does not use it:

```text
last(X, min(C)) :- start(X, C).
last(Y, min(D)) :- last(X, C), way(X, Y, D).
```

If the row of X improves, the row of Y stays as it is, at its old place. The row that it came from now stands behind it, and H is broken. A test with random programs found this. Its message said that a row had height 2, and that its lowest match had height 3. The database recognizes such groups when it plans the program, and computes them again as before. About one group in fifteen random programs with best values was of this kind.

**Heights grow.** A new row gets the number of the round that finds it, and the count of rounds goes on over all batches. Rows that come back get high numbers, so later removals put rows in doubt that a new numbering would not. This effect levels off. After 1,500 batches on a graph with 400 edges, a removal took out 283 rows. In a new database with the same facts it took out 220.

## 4. Finding what is lost

The repair is one function, [`retract`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/src/repair.ts). It works from the lowest height to the highest:

```text
put every row that has lost a match into a queue, ordered by height
while the queue is not empty:
  for each row at the lowest height h in the queue:
    look for a match from rows that are lower than h and not out
    if there is none, the row is out
  for each match that used a row that has just gone out:
    if the row that it gave is higher than h, put it into the queue
for each row that is out:
  look for a match from rows that are not out, whatever their height
  if there is one, the row comes back
```

**Why is the order important?** When a row at height *h* is examined, all rows below *h* are decided. Rows enter the queue only above the height that is being examined, so no later step can change the answer. Each row is searched for once, however many of its matches are lost. The trial searched again for each lost match, and in one case read 1.1 million rows for 218,000 lost matches.

**Why is the result right?** Take a row that is not out when the queue is empty, and assume that all lower rows have been decided correctly. By H, the row had a match from lower rows before the batch. If this match still holds, it is the reason. If it is lost, either a fact of it is gone or a lower row of it is out, and in both cases the row was put into the queue. Then it was examined, and since it is not out, another match from lower rows was found. By induction over the heights, no row stays without a reason that ends in facts.

This is also the proof that H holds again after the batch. A row that stays keeps its height, and the match that was found for it is from lower rows. Rows that come back or are new get higher numbers than all others.

### The version before the batch

To find the matches that a removed row has lost, the database joins the removed row with the other goals of the rule. But against which version of the other relations? If two rows of the same match are removed in one batch, the match exists neither in the new tables nor in a search that starts from one row and looks for the other among the present ones. It has to be searched for in the version from before the batch, and that version is no longer stored. The other groups have been updated already.

It can be put together. The rows of that time are the present ones, without those that the batch has added, and with those that it has removed. Which of these a goal reads depends on its place in the rule. A match with two removed rows would otherwise be found twice, once from each of them. So goals in front of the removed row read only the rows that have been kept, and goals behind it also read the removed ones. The match is then found from its first removed row and from no other.

Finding it twice would not make a row wrong, because each row is searched for once in any case. It would make a number wrong: the database keeps count of the matches of each group, and Section 6 shows what the count is needed for.

### Three ways to lose a match

A match disappears in three situations, and all of them are handled by the same function.

| What happens | Example | What starts the repair |
|---|---|---|
| A row is removed | an edge goes | the matches that used the row |
| A best value is replaced | the distance of a node improves, and another group reads it | the old row is gone, so this is the first case |
| A negated relation gains a row | `reach(Y) :- reach(X), edge(X,Y), not closed(Y)`, and a node is closed | the matches that needed the row to be absent |

The opposite of the third case is the end of a small inconsistency. When a node is opened again, rows are *possible* that were not before, and nothing is lost. The database used to compute the group again here as well. Now it is an insertion that begins with the removed row of `closed`, and for a graph of 20,000 nodes it takes 0.11 ms instead of 78.

Best values change the question for a row in doubt. `dist(b,3)` stays if a match from lower rows gives node b *the same value*. No match can give a better one, because the old version already had the best, and removals do not create matches. If the row goes out, the last loop does not stop at the first match, but takes the best value of all of them. In a graph with edges a→b of length 7, a→c of 1, c→b of 2 and b→d of 1, the edge from c to b is removed:

```text
at first        dist  1:(a,0)  2:(c,1)  3:(b,3)  4:(d,4)
- edge(c,b,2)   dist  1:(a,0)  2:(c,1)  5:(b,7)  6:(d,8)
                mode repair {"matches":2,"searches":4,"searched":13,"out":2,"back":1}
```

Two rows went out and one came back: b, with its next best value. The row of d followed from it in the next round, as in any insertion.

## 5. Nothing changes until everything is known

`retract` reads the tables and writes nothing into them. The rows that go are in a list, and the caller takes them out when the list is complete. An implementation that removes each row as soon as its fate is clear would be shorter, because every search could then use the tables as they are. Here, each search has to skip the rows that are out.

The longer version has two advantages. The first is the subject of the next section: a repair can give up at any point, and there is nothing to undo.

The second concerns errors. A batch can fail in the middle, for example when a rule adds up a value that is not a number, or when distances improve without end around a negative cycle. The database then promises that nothing has happened. The rows were already covered by a list of steps to undo. What a group *remembers* for its next repair was not, and it consists of four things: the heights, the count of matches, the list of table sizes after each round, and whether the order of the table can still be used.

Mistakes here have an unpleasant form. All rows are right after the failed batch, and also after the next ones. The damage appears when a later removal trusts a height that is wrong, and two rows support each other. Three rules came out of this:

- Heights of rows that go out are deleted only when the whole batch has succeeded. Until then the rows may have to come back.
- Heights of rows that the failed batch has found are deleted when it is undone. A row that is found again later must not inherit an old number.
- The list of table sizes is cut back to its old length.

## 6. When to give up

Some removals change most of a relation. Take a chain of 400 nodes, each with an edge to the next, and remove the edge in the middle. Half of all paths go through it, and none of them has a replacement. The repair examines 40,200 rows one by one and finds nothing for any of them. It takes 3.4 times as long as computing the smaller relation from the start. With a rule that has two recursive goals, `path(X,Z) :- path(X,Y), path(Y,Z)`, and 120 nodes, it is 6.8 times.

So a repair needs a limit. Measuring time would make the behaviour depend on the machine, and tests could not check it. Instead, both sides are counted in rows:

```text
cost of the repair   =  2 × (rows read + 8 × (searches + rows out))
cost of a restart    =  matches of the group + 8 × rows of the group + rows that the group reads
```

The weights come from measurements. Looking for a row, taking one out or storing one costs about as much as reading eight rows. The factor of 2 is there because each row that a repair reads is also looked up among the heights. The three terms of a restart are finding each match, storing each row, and reading the inputs.

Each term is there because something went wrong without it:

- **The count of matches must be kept up to date.** The plan for this ticket proposed the number from the last full computation. A relation that has grown by insertions would then be judged by its size of long ago. The database adds the matches of each insertion and subtracts those that a repair finds lost. Except in relations with best values, the count is exact at any time, and the tests compare it with a naive count.
- **The inputs count.** The prototype had only the first two terms. A group with a handful of rows that reads a relation of 20,000 then had a tiny estimate, and gave up in 12 of 16 batches, although a restart meant reading all of the 20,000 rows.
- **The limit must hold inside a search.** At first it was checked between two heights. If all edges are removed at once, all of the work is at the first height, and the batch took 11 times as long as starting again, although the limit was a tenth.

### Choosing the number

What share of a restart may a repair cost? There is an argument for the point where a repair takes *as long* as a restart. If it has not finished by then, the batch costs two restarts, and the better choice would have cost one. If it finishes earlier, it was the better choice. With this limit, a batch never costs more than twice the better of the two. A lower limit wastes less on hopeless repairs, but gives up on others that were nearly finished.

![](_assets/ctk-datalog-004-which-limit.png)

*Left: nine programs, each with 25 batches that remove an edge and 25 that add one, with different limits. In two of the programs it is five or ten edges at a time. Right: one batch whose repair gives up, compared with starting again at once. A value of 2 means that the attempt took as long as the restart after it. The left side and the limits up to 0.4 on the right were measured with the prototype.*

The counted cost and the time are not exactly proportional, so the point has to be found by measuring. At a share of 0.6 the right side is between 1.7 and 2.5, and the left side has most of what can be gained: 10.4 seconds, where starting again each time takes 43.5, and a limit of 1 takes 8.6. The default is 0.6. `datalog.open(program, { repair: 0.3 })` sets another one, 0 turns repairs off, and `Infinity` turns the limit off. The option changes only the time and never a result.

### Where the argument fails

The estimate for a restart describes the version *before* the batch, because this is the one that the database knows. Usually the two versions have about the same size. They do not if the batch removes a large part of the facts. A graph with 300 nodes and 600 edges shows the difference:

| Edges removed in one batch | Starting again | With a limit of 0.6 | |
|---|---:|---:|---:|
| 1 % | 234 ms | 131 ms | 0.56 × |
| 5 % | 237 ms | 356 ms | 1.5 × |
| 10 % | 181 ms | 331 ms | 1.8 × |
| half | 27.8 ms | 231 ms | 8.3 × |
| all | 16.3 ms | 240 ms | 14.7 × |

With half of the edges, few paths are left, and computing them takes 28 ms. The repair does not know that. It works until it has spent its share of the old cost, gives up, and then the 28 ms come in addition. So the attempt is bounded by about one computation of the *old* version, which took 234 ms in the first row of the table. But the whole batch takes eight times as long as before this change. The last two numbers are 9.6 and 17.7 if the batch is also the first removal, because the heights are made then.

This is a real loss, and it is not repaired. A program that often replaces most of its facts should open the database with `{ repair: 0 }`. A better rule would look at the share of the input that a batch removes, and start again at once when it is large. It needs another measured number, and such batches have not been measured in enough programs to choose one.

## 7. What it costs and what it saves

![](_assets/ctk-datalog-004-before-and-after.png)

*The same batches in the database before and after the change. The scale is logarithmic.*

| Batch | Before | After | The first such batch |
|---|---:|---:|---:|
| One edge less, 1,000 nodes, 2,000 edges | 3,059 ms | 48.7 ms | 457 ms |
| One edge less, two recursive goals, 150 nodes, 300 edges | 554 ms | 11.5 ms | 13.8 ms |
| One weighted edge less, all distances between 150 nodes | 465 ms | 0.84 ms | 13.1 ms |
| One weighted edge less, distances from one of 20,000 nodes | 334 ms | 0.14 ms | 4.6 ms |
| One node closed, 20,000 nodes, 60,000 edges | 77.1 ms | 0.20 ms | 20.9 ms |

Medians hide two things. The first removal is slower, because the heights and some indexes are made then. And single removals differ a lot. Among ten edges in the first row the median is 48.7 ms and the mean 98.9 ms, with the first removal in it. An edge that many paths use costs more than one that few paths use.

**Programs that never remove anything** should pay nothing. This was a requirement, and the previous ticket had shown how easily it is missed. Seven kinds of work were measured before and after, three times each and in turns: first evaluations of five programs, insertions, and planning. Time and memory per row were the same within the noise. One earlier version did not pass. It used the same search function for insertions and repairs, with a function call for each match. That added 1.7 % more instructions, where the noise was 0.2 %. The finished code has two loops that look alike.

## 8. Testing a property that nobody sees

The rows can be right while the heights are wrong, so comparing rows is not enough. After each random batch the tests check three things, and [the code for the second and third](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/test/heights.ts) shares nothing with the database except the parsed rules, the function that makes text keys, and the one that reads heights from the order.

| What is compared | With what |
|---|---|
| Rows, and what the batch says has changed | A new database with the same facts, and the evaluator of a textbook chapter in the repository |
| Heights and the count of matches | All matches of all rules, found by trying every combination of rows |
| The cost of a repair | The limit: not above it, and no giving up before it |

The second line found a mistake that the first could not see. While the code was being simplified, a search for one kind of match read a smaller set of rows than it should. The message was `matches of s: 51, not 48`. All rows were right.

At the end, one minute of random programs went through 9,180 batches in 2,336 programs. 20,567 repairs finished, and 11,956 gave up. There was no difference. The tests themselves were measured with planted mistakes: 18 small changes to the finished code, in the places where the argument is subtle. All of them are noticed.

The random programs alone would not have been enough. Three of the 18 mistakes are noticed only by a test that was written by hand, and all three are in the steps that undo a failed batch. To show the damage, a batch has to fail after it has found or replaced rows, and a later removal must depend on the heights of exactly these rows. Random batches do this too rarely.

## 9. Limits, and what comes next

- **Batches that remove most facts are slower than before**, up to 18 times when all are removed (Section 6). The option turns repairs off.
- **Some groups are still computed again.** Groups with a rule that ignores a best value of its own group always are. Groups of several relations with a best value among them are computed again once, at their first loss, because neither positions nor table sizes describe their order.
- **A cycle through the whole graph is the worst case for one edge.** In a ring of 80 nodes, each path that used the edge has no replacement. With two recursive goals the attempt and the restart take 2.5 times as long as the restart alone.
- **The compiled database does not have repairs yet.** The same plans also run as generated code over linear memory, where facts can only be added so far. Rows are never moved there, and their numbers grow with time, so the number of a row can be its height without any map. In the [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) this is package D6.

The question at the beginning was which rows lose their reason. A reason had to be defined first: a match counts if its rows came earlier. The first computation establishes that order without intending to, and the tables have kept it all the time. A repair reads the order, uses it to exclude circular reasons, and leaves behind an order for the next one.

## Source and experiment guide

The links point to revision `2bea4a2`.

- [`repair.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/src/repair.ts) has `rank`, which reads heights from the tables, and `retract`. [`incremental.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/src/incremental.ts) decides between insertion, repair and restart, and undoes failed batches.
- [`execute.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/src/execute.ts) has the rounds, and `Past`, what a group remembers. [`plan.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/src/plan.ts) makes the plans for the search for one row and for negated goals. [`components.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/src/components.ts) decides which groups can be repaired.
- [`test/repair.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/test/repair.test.ts) has the cases written by hand, and [`test/updates.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/test/updates.ts) the random batches. `npm run -s fuzz -w apps/datalog` runs more of them.
- The [README](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/apps/datalog/README.md) describes the option and the report. The [design and implementation guide](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/design-doc/01-datalog-removing-facts-by-height-design-and-implementation-guide.md) has the table of what each goal reads and the alternatives, and the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/log/01-diary.md) records what failed on the way.

| Numbers | Script | Output |
|---|---|---|
| The examples | [`14-example.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/14-example.ts) | [`10-example.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/10-example.txt) |
| Before and after, limits of 0.5 and 0.6, programs without removals | [`08-on-uu.sh`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/08-on-uu.sh) | [`07-uu-the-app-before-and-after.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/07-uu-the-app-before-and-after.md) |
| 25 batches in nine programs, lower limits, 1,500 batches | the same, with the prototype | [`06-uu-the-simplified-prototype.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/06-uu-the-simplified-prototype.md) |
| No heights, and heights from the start | the same, with the first prototype | [`03-uu-variants-of-heights.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/03-uu-variants-of-heights.md), [`04-uu-first-measurements.md`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/04-uu-first-measurements.md) |
| Planted mistakes | [`13-mistakes-in-the-app.py`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/scripts/13-mistakes-in-the-app.py) | [`09-mistakes-in-the-app.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/2bea4a247a59822dd15e609881ca7489de74eb3b/ttmp/2026/12/24/CTK-DATALOG-004--datalog-removing-facts-by-height/sources/09-mistakes-in-the-app.txt) |
