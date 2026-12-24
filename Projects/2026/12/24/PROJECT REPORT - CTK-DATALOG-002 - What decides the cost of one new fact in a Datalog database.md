---
title: "What decides the cost of one new fact in a Datalog database"
aliases:
  - CTK-DATALOG-002 report
  - Incremental Datalog in linear memory
tags: [project, project-report, compiler-toolkit, compilers, datalog, databases, incremental-computation, webassembly]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/logic-002
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/141
tickets: [CTK-DATALOG-002, CTK-LOGIC-002]
revision: "b0fb39534f75e20848b64891077188109fb05515"
---

# What decides the cost of one new fact in a Datalog database

A graph has 1,000 nodes and 2,000 edges. A Datalog program has derived which node can be reached from which, and holds 671,577 such pairs. Now one edge is added. How much work is it to correct the result?

Before the work described here, the Datalog compiler in [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) had two ways to answer. Its database in JavaScript looked at 693,165 rows for the median new edge, more than there are pairs. The version compiled to WebAssembly was much faster at computing a result, but it could compute one only once, so a new edge meant compiling and evaluating everything again. Now the database looks at 827 rows. The compiled version accepts new facts too, and on a quiet x86-64 machine it takes 30 single edges in a median of 3.95 ms together.

Neither change makes a loop faster. The first one swaps two nested loops. The second one keeps rows in an order that makes "new since the last batch" a pair of numbers. This report explains why these two decisions determine the cost, how they can be shown to leave the result alone, and which mistakes in them a comparison of results cannot detect.

> [!summary] The argument in four steps
> - A result that is already complete only changes through matches that use a new row. Each such match has to be made once. Three views of a relation, *old*, *delta* and *current*, guarantee this.
> - The views fix *which* matches are made. The order of the loops fixes how many rows are read to find them. An update is cheap if the outer loop reads the new rows.
> - If rows are only ever appended, all three views are ranges of row numbers. Four numbers per relation then replace all sets of new rows.
> - A view that is too large makes extra matches and leaves the result right. Such a mistake is found by counting matches, not by comparing rows.

The report covers ticket `CTK-DATALOG-002`, part of [compiler-toolkit #141](https://github.com/go-go-golems/compiler-toolkit/pull/141), at [revision b0fb395](https://github.com/go-go-golems/compiler-toolkit/tree/b0fb39534f75e20848b64891077188109fb05515). You need to be able to read TypeScript. Datalog, and the repository's intermediate language Mid, are introduced where they are needed. The values of the small example were printed by [a script that runs the finished code](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/19-walkthrough.ts), and its output is [committed](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/22-walkthrough.txt).

## 1. What a rule means

Here is the program that serves as the example throughout.

```text
edge(a,b). edge(b,c). edge(c,a). edge(c,d).

path(X,Y) :- edge(X,Y).
path(X,Z) :- path(X,Y), edge(Y,Z).
```

The first line states four **facts**. Each says that an edge leads from one node to another. `edge` is a **relation**, a set of rows, and (a, b) is one of its **rows**. The names a, b, c and d are constants.

The other two lines are **rules**. A name with a capital letter is a variable, `:-` reads as "if", and a comma reads as "and". The second rule says: for all X, Y and Z, if there is a path from X to Y and an edge from Y to Z, then there is a path from X to Z. The part before `:-` is the **head**. The conditions behind it are the **goals**.

A **match** of a rule is one way to satisfy all its goals at once. The rows (a, b) of `path` and (b, c) of `edge` agree on Y = b, so together they are a match of the second rule, and it yields the row (a, c). The match is the unit of work in this report. The methods below differ in how many matches they make, and in how many rows they read to find them.

The program denotes the smallest set of rows that contains the facts and satisfies the rules. For our four edges, `path` has 12 rows. Nodes a, b and c lie on a cycle and each reach all four nodes. Node d has no outgoing edge and reaches nothing.

This set always exists and is finite. No rule can create a constant that did not occur before, so with four constants there are at most 16 possible rows of `path`. One more property matters for the rest of the report: adding a fact never makes an existing row wrong. The rules contain no "not". A row that was derived stays derived, whatever is added later.

`edge` receives its rows from outside and is called an **input** relation. `path` receives its rows from rules and is **derived**. In this language a relation is one or the other.

## 2. Repeated work, and how a delta avoids it

The obvious way to compute the smallest set is to apply all rules to everything that is known, add what is new, and repeat until nothing is new. On the example this takes four rounds. In the table, ab stands for the row (a, b) of `path`.

| Round | Matches | New rows |
|---:|---:|---|
| 1 | 4 | ab, bc, ca, cd |
| 2 | 8 | ac, ba, bd, cb |
| 3 | 12 | aa, ad, bb, cc |
| 4 | 16 | none |

There are 40 matches for 12 rows. The last round alone makes 16, and these are all matches that exist, because after round 3 every row is known. So the 24 matches of the earlier rounds were all made again.

Which matches of a round are new? If all rows used by a match were known one round earlier, then that earlier round made this match already. So a match can be new only if it uses at least one row that the previous round found. The set of these rows is called the **delta** of the round. Restricting each round to matches with a row from the delta is known as **semi-naive evaluation**.

| Step | Reads as the delta | Matches | New rows |
|---|---|---:|---|
| First rule | the four edges | 4 | ab, bc, ca, cd |
| Round 1 | ab, bc, ca, cd | 4 | ac, ba, bd, cb |
| Round 2 | ac, ba, bd, cb | 4 | aa, ad, bb, cc |
| Round 3 | aa, ad, bb, cc | 4 | none |

Now 16 matches suffice, each made once. In a graph with 400 nodes and 800 random edges, repeated evaluation makes 2,859,948 matches in 21 rounds, and evaluation with deltas makes 211,485, to derive 105,376 rows. With 1,000 nodes and 2,000 edges the numbers are 22,848,036 and 1,348,127.

### A new fact is a delta from outside

The observation says nothing about where the delta comes from. The database is meant to stay open: a caller hands it more facts from time to time, and it corrects the result. One such delivery is a **batch**. It can contain one fact or many, and it takes effect as a whole.

```ts
db.apply(b => b.insert('edge', 'd', 'e'));    // one batch
db.changes('path').added;                     // the rows of path that it added
```

Suppose the result is complete, and this batch adds `edge(d,e)`. Every match among the rows that were there before has been made, because otherwise the evaluation would not have stopped. So only matches with a new row can add something, and at first the only new row is the edge itself.

The first rule turns the edge into the path de. The second rule finds the three paths that end at d, which are ad, bd and cd, and extends them to ae, be and ce. These four rows are the delta of the next round, which finds nothing, because no edge leaves e. The update took 4 matches for 4 new rows, and only three of the 12 existing paths took part.

The number of matches is therefore the least work that this method can do for an update. It is not the number of new rows. In a random graph with 400 nodes and 800 edges, the median new edge makes 327 matches and adds *no* path: 326 paths end where the edge starts, and the nodes that they come from could all reach the end of the edge already. The update has to make the matches to find this out. But 327 is far from the 105,376 rows of the relation.

The JavaScript database made no unnecessary matches before this work either. Nevertheless it read all paths for each new edge. To see why, we have to look at how matches are found.

## 3. Each match once: old, delta and current

With one recursive goal, "at least one row from the delta" is easy to arrange: read that goal from the delta. Two recursive goals need more care. Here is another way to define the same paths.

```text
path(X,Z) :- path(X,Y), path(Y,Z).
```

The new row can stand at the first goal, at the second, or at both. The planner produces one **variant** of the rule for each place. If the first variant reads the delta at its first goal and all rows at the second, and the second variant does the opposite, then a match of two new rows is made by both. To prevent this, each goal of a variant reads one of three **views** of its relation:

- the **delta** holds the rows that count as new,
- the **old** view holds the rows without the delta,
- the **current** view holds both.

| Variant | `path(X,Y)` reads | `path(Y,Z)` reads |
|---|---|---|
| 1 | delta | current |
| 2 | old | delta |

A match of two new rows belongs to variant 1. Variant 2 cannot make it, because its first goal sees old rows only. In general, the variant whose delta stands at goal *k* reads the old view at every earlier goal and the current view at every later one. Take any match that contains at least one new row, and look at the *first* goal where a new row stands. All goals before it hold old rows. So exactly one variant can make the match: the one whose delta is at that goal. "First" refers to the order of the text. It does not matter in which order the goals are looked up later.

The rule also covers the whole evaluation. Give each row the number of the round that found it. A match becomes possible in the round after its latest row was found. In that round its latest rows are the delta, and one variant makes it. In all later rounds none of its rows is in the delta, so no variant makes it again.

What does the old view save? We can replace it by the current view and count. For the four edges and the rule with two recursive goals, the first evaluation makes 40 matches. With the wrong view it makes 52. In each of the three rounds there are four matches in which both rows are new, and each of them is made twice. **The 12 rows of `path` are the same in both cases**, because adding a known row to a set changes nothing. We will come back to this in Section 9.

### Two meanings of "new"

A program with several derived relations is evaluated in groups. Relations that depend on each other form one group and are computed together, in rounds. A group starts when all groups that it reads are finished. For `path`, the group consists of `path` alone, and it reads `edge` from outside.

During an update, "new" means different things to different variants:

- An **insert variant** has its delta at a goal *outside* the group. It runs once per update, and its delta is everything that the *whole batch* has added to that relation.
- A **round variant** has its delta at a goal of the group itself. It runs in every round, and its delta is what the *last round* has added.

The two kinds do not overlap. An insert variant sees the group's own relations as they were before the update, so it makes the matches whose new rows all come from outside. A match that contains a new row of the group itself is made in a round. Our second rule has one variant of each kind.

```text
insert   path(X,Y) current,  edge(Y,Z) delta
round    path(X,Y) delta,    edge(Y,Z) current
```

This distinction is the reason why the version in linear memory needs four numbers per relation instead of three.

## 4. The order of the loops decides what an update costs

The variants say which views to read. They do not say which goal to read first. A plan turns a variant into nested loops, one per goal. For the insert variant there are two choices.

```text
A   for each row (X,Y) of path, current           B   for each row (Y,Z) of edge, delta
        for each row (Y,Z) of edge, delta,                for each row (X,Y) of path, current,
                with this Y                                       with this Y
            add path (X,Z)                                    add path (X,Z)
```

The inner loop uses an **index**, a structure that leads from the values of some columns to the rows that have them. The columns whose values are known when a loop starts are its **key**. In A the inner loop looks edges up by their first column. In B it looks paths up by their second column. An outer loop has no key here and reads its whole view.

Both orders find the same matches. The planner is the stage of the compiler that chooses between them, and until now it chose A. It preferred the goal with the most known columns, and at the start no column of either goal is known, so the first goal in the text won. For `edge(d,e)`, the database reports how many rows its loops looked at in total. The lines of the table divide this total according to the plans.

| Rows visited for `edge(d,e)` | Order A | Order B |
|---|---:|---:|
| First rule reads the new edge | 1 | 1 |
| Insert variant, outer loop | 12 paths | 1 edge |
| Insert variant, inner loop | 3 | 3 |
| Round, outer loop reads the four new paths | 4 | 4 |
| **Total** | **20** | **9** |

The matches are the same four. The difference is one line, and that line grows with the relation. In the graph with 400 nodes and 800 edges, the median over 15 new edges is 106,357 visited rows with order A and 328 with order B. Both make 327 matches. Order B reads one row more than it has matches, the edge itself, and order A reads the whole relation.

The new default strategy follows from the views. Of the three, only the delta is limited by the size of the change. The old and the current view contain the whole relation. So the goal that reads the delta comes first, in every variant. In the planner this is a scoring function. It is asked about each remaining goal, and the highest score goes next.

```ts
delta: new Strategy('delta', ({ atom, view, key }) => view === 'delta' ? Infinity
  : key.length + (key.length && atom.predicate.input ? .5 : 0))
```

After the delta, the goal with the most known columns comes first, as before. The added half breaks ties in favor of input relations. Take the rule `hit(X,Z) :- ask(X,Z), path(X,Y), edge(Y,Z)`. Once `ask` has supplied X and Z, one column of `path` and one of `edge` is known. In the graph with 400 nodes, starting with the edges into Z answers such a question with 4 visited rows, and starting with the paths from X with 325. The score cannot see these sizes. It relies on the assumption that a derived relation is usually larger than the inputs it comes from.

### What the new order costs elsewhere

The argument "the delta is small" holds after an insertion. In a first evaluation, every row of the result passes through the delta once, and the order that is best for updates need not be best there. Counted rows show this without any noise from a clock. The graphs are random and have twice as many edges as nodes. The "old order" is that of the previous default, which is still available as `strategies.indexed`. For our rule it is order A.

| Program | First evaluation, old order | First evaluation, new order | One edge, old order | One edge, new order |
|---|---:|---:|---:|---:|
| `path`, one recursive goal, 400 nodes | 316,861 | 316,861 | 106,357 | 328 |
| `path`, two recursive goals, 200 nodes | 2,859,431 | 4,032,869 | 66,684 | 17,561 |
| Same generation, 400 nodes | 639,023 | 734,741 | 215,907 | 1,972 |
| `path` to a marked node, 400 nodes | 823 | 3,246 | 13 | 5 |

"Same generation" is a standard example that relates nodes at equal distance from a common ancestor. The last program adds a goal `mark(Z,red)` that only one node in a hundred satisfies. There the old order starts with the constant `red` and reads very little. The new order starts with the delta and checks the mark last, so a first evaluation visits almost four times as many rows. An author who sees this in the report can select the old order with one line, `graph.set('strategy', datalog.strategies.indexed)`.

The program with two recursive goals still visits 17,561 rows for one edge. This is not a defect of the order: 17,271 of these visits lead to a match. That rule extends paths by paths, so a single row takes part in many combinations. The order of the loops can only avoid reading that leads to no match. How many matches there are is a property of the rules, and the author can change it by writing the rule with one recursive goal.

Another application in the repository gained without a change. An allocator in `apps/hm` opens an empty database and inserts all its facts as one batch. For the largest example that we measured, the visited rows went from [268,137](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/14-other-apps-before.txt) to [126,170](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/15-other-apps-after.txt).

Section 11 returns to the second line of the table, because its time grew by more than its visits.

## 5. A relation in linear memory

The JavaScript database keeps each relation as a map from text keys to arrays, and interprets its plans. The compiled version turns each variant into a function in **Mid**, the intermediate language of this repository. Shared packages interpret Mid, optimize it, or translate it to WebAssembly. A Mid program has functions, global variables, and one **linear memory**: an array of bytes with 32-bit addresses. There are no objects and no garbage collector, so the program decides what lies where.

The generated program is a **module**. To run it, TypeScript code loads the module into an **instance**, which has its own memory and its own global variables, and calls its exported functions. This surrounding code is the **host**. The host and the instance together form a second kind of open database, called the *linear database* below. It is used with the same words as the JavaScript database: `apply`, `relation`, `changes`.

Constants become numbers, called **words**: a is 0, b is 1, c is 2, d is 3. Equal constants have equal words, so comparing two words answers whether two constants are equal. A row of `edge` is two words, or eight bytes.

Each relation has room for a fixed number of rows, a power of two, and owns these arrays:

- **`rows`** holds the rows one after another. A new row is written behind the last one. It never moves and never changes. Its position is its **row number**.
- **`slots`** answers "is this row known?". It is a hash table with two entries for each place in `rows`. An entry is a row number plus one, so that zero, the initial content of memory, means empty. If the entry belongs to another row, the search continues at the next entry.
- **`heads`** and **`next`** form an index. There is one such pair for each set of key columns that a plan uses. `heads[h]` leads to the newest row whose key has the hash value *h*, and `next[r]` leads from row *r* to the next older row with the same hash value. Both store row numbers plus one, and zero ends the chain.

This is the memory with room for 16 rows per relation, after `edge(d,e)`. The first 65,536 bytes are not used.

| Address | Array | Content |
|---:|---|---|
| 65,536 | `rows` of `edge` | ab bc ca cd de |
| 65,664 | `slots` of `edge` | 32 entries, 5 in use |
| 65,792 | `rows` of `path` | cd ca bc ab ac bd ba cb cc bb ad aa de ae be ce |
| 65,920 | `slots` of `path` | 32 entries, 16 in use |
| 66,048 | `heads`, `next` of `edge`, by column 0 | 16 + 16 entries |
| 66,176 | `heads`, `next` of `path`, by column 1 | 16 + 16 entries |
| 66,304 | end | |

Now look up the paths that end at d. The word of d is 3, its hash value is 15, and the chain for 15 contains three rows.

```text
row number   0  1  2  3  4  5  6  7  8  9 10 11 12 13 14 15
path        cd ca bc ab ac bd ba cb cc bb ad aa de ae be ce

heads[15] = 11  ->  row 10 (ad)  ->  row 5 (bd)  ->  row 0 (cd)  ->  end
heads[4]  = 16  ->  row 15 (ce)  ->  row 14 (be)  ->  row 13 (ae)  ->  row 12 (de)  ->  end
```

Two properties of a chain matter below. Different keys can have the same hash value, so a loop over a chain has to compare the key of each row. And row numbers fall along a chain, because every row enters at the front, in the order of the row numbers.

## 6. Four marks instead of three sets

The JavaScript database keeps a delta as a set of its own. In linear memory this would mean copying rows, or maintaining a second table. Appending makes both unnecessary. If rows are only ever added at the end, then the rows found before some moment are exactly the rows with smaller numbers. "Old", "new" and "all" become ranges.

Four global variables per relation mark the borders.

```text
row number   0 .......... start .......... lo .......... hi .......... n
             |  before the  |   earlier    |    last     |   found,    |
             |    batch     |   rounds     |    round    |   not yet   |
             |              |              |             |   visible   |

insert variants     old = [0, start)     delta = [start, hi)     current = [0, hi)
round variants      old = [0, lo)        delta = [lo, hi)        current = [0, hi)
```

Here the two meanings of "new" from Section 3 need different marks. A variant of a later group needs everything that the batch has added. It runs when the rounds of the earlier group are over, and by then that group's last round was empty, so `lo` equals `hi`. So it reads from `start`. The generator knows the kind of each variant, so the choice is made when the module is generated and costs nothing when it runs.

```ts
const since = ({ phase }: Plan) => phase === 'round' ? lo : start;
```

The fourth mark, `n`, separates rows that were *found* from rows that are *visible*. A rule for `path` reads `path` while it adds to `path`. Without the distinction, a loop could meet rows that it has just added, and a round would no longer have a fixed input. A found row is written behind `hi` and stays outside every view until the current step is over.

### Marks during an update

The host processes a batch with three kinds of calls. `begin` declares all present rows old and visible, so all four marks of a relation are equal. Then `insert edge` is called for each row of the batch. Finally `update` derives everything that follows.

Here are the marks while `edge(d,e)` is processed. Each group of four numbers is `start lo hi n`.

| Moment | `edge` | `path` |
|---|---|---|
| `begin` | 4 4 4 4 | 12 12 12 12 |
| the host has inserted (d, e) | 4 4 4 **5** | 12 12 12 12 |
| the edge becomes visible | 4 4 **5** 5 | 12 12 12 12 |
| the first rule has found de | 4 4 5 5 | 12 12 12 **13** |
| the insert variant has found ae, be, ce | 4 4 5 5 | 12 12 12 **16** |
| the four paths become visible | 4 4 5 5 | 12 12 **16** 16 |
| round 1 has found nothing | 4 4 5 5 | 12 12 16 16 |
| the empty delta ends the rounds | 4 4 5 5 | 12 **16** 16 16 |

In the fifth line the array of `path` already contains row 12, the path de. The insert variant, which reads all current paths that end at d, must not consider it, because `hi` is still 12. A match of a new path with an edge belongs to the rounds, and would otherwise be made twice.

At the end, rows 12 to 15 of `path` are what the batch has added. The host needs no list of changes. It reads the rows from the old size to the new one.

### When a row enters an index

The step from "found" to "visible" is one generated function per relation, `advance`.

```text
advance r:
    lo(r) = hi(r)
    hi(r) = n(r)
    for each row number k from lo(r) to hi(r) - 1:
        for each index of r:
            h = hash of the key columns of row k
            next[k] = heads[h]
            heads[h] = k + 1
```

The rows enter the indexes at the same moment as they become visible. So whenever a rule runs, an index contains exactly the visible rows. A loop over the current view follows a chain to its end and needs no test of row numbers. A loop over the delta follows the chain and stops at the first row below the mark, which is correct because the numbers fall. A loop over the old view skips the rows from the mark on, which all stand at the beginning.

The first evaluation needs no code of its own. Start with empty relations, insert the facts of the program, and call the result the first batch. All marks begin at zero, so the delta of `edge` is the whole relation. The module has one entry point, `update`, for the first result and for every later one.

## 7. The generated code of one rule

A rule function is the plan, written as nested loops over ranges and chains. The generator in [`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/mid.ts) walks through the steps of a plan with a recursive TypeScript function. For each step it emits one loop, and inside the loop it continues with the next step. The recursion happens while the module is built. The generated function contains only loops and a call.

These declarations in the generator turn a view into a range. `c.get` emits an instruction that reads a mark, and `c.i` one that produces a constant.

```ts
const from = view === 'delta' ? c.get(mark(t.id)) : c.i(0),
      to = c.get(view === 'old' ? mark(t.id) : hi(t.id));
```

Here is the function for the insert variant in order B, `edge(Y,Z)` delta, then `path(X,Y)` current. The names and values are those of the real output. It is shortened: address arithmetic and the hash function are summarized, and constants are written where they are used.

```text
fn rule 1 insert 1() {
  entry:
    %0  = global.get 0                   start of edge
    %1  = global.get 2                   hi of edge
    jump row1(%1)
  row1:
    %2  = arg                            row number of edge, counted from 1
    %4  = i32.add %2, -1                 the same, counted from 0
    %5  = i32.le_u %2, %0
    br %5, done2(), ok4()                below start: no new edge is left
  ok4:
    %12 = i32.load 65536 + 8 * %4        Y
    %15 = i32.load 65536 + 8 * %4 + 4    Z
    %30 = hash of %12, from 0 to 15
    %35 = i32.load 66176 + 4 * %30       heads of path, by column 1
    jump row5(%35)
  row5:
    %18 = arg                            row number of path, counted from 1
    %37 = i32.add %18, -1
    %38 = i32.le_u %18, 0
    br %38, done6(), ok8()               zero: the chain ends
  ok8:
    %45 = i32.load 65792 + 8 * %37       X
    %48 = i32.load 65792 + 8 * %37 + 4
    %49 = i32.ne %48, %12
    br %49, next7(), ok9()               another key with the same hash
  ok9:
    %50 = call insert path(%45, %15)     the match gives (X, Z)
    jump next7()
  next7:
    %55 = i32.load 66240 + 4 * %37       next of path, by column 1
    jump row5(%55)
  done6:
    jump row1(%4)                        (through a block next3)
  done2:
    ret
}
```

Read `jump row1(%1)` as "continue at block `row1` and give its argument the value `%1`". Each `%n` receives a value once per visit of its block. A loop is a jump back with another argument.

The outer loop goes from the newest edge down to the first new one. The addresses 65,536 and 65,792 are the ones from the memory table in Section 5, fixed in the code. So is the hash range from 0 to 15. This makes the loops short, and it is why more room requires another module, as Section 8 explains.

### Following the second update

Add one more edge, `edge(e,a)`. It closes a cycle through all five nodes, so `path` has to grow from 16 rows to all 25 pairs. Assume for now that there is enough room.

The outer loop runs once, with Y = e and Z = a. The word of e is 4, and the chain at `heads[4]` was shown above: ce, be, ae, de. The function calls `insert path` with (c, a), (b, a), (a, a) and (d, a). The first three rows are known, and `insert` returns without a change. Only da is new. The first rule has already found ea. The rounds continue from these two rows.

| Step | Delta of `path` | Matches | New rows |
|---|---|---:|---|
| First rule | | 1 | ea |
| Insert variant | | 4 | da |
| Round 1 | ea, da | 2 | db, eb |
| Round 2 | db, eb | 2 | ec, dc |
| Round 3 | ec, dc | 4 | dd, ed |
| Round 4 | dd, ed | 2 | ee |
| Round 5 | ee | 1 | none |

These are 16 matches and 9 new rows, in the order in which they stand in memory. The database reports the same numbers. With order A it visits 41 rows for this update, and with order B 26.

The function `update` calls the variants in this order. Before each call it compares marks. If the delta of a variant is empty, or an old view that it reads is empty, the variant cannot have a match and is skipped.

```mermaid
flowchart TD
    A["Host: begin, then insert the rows of the batch"] --> B["advance every input relation"]
    B --> G["Take the next group"]
    G --> I["Run its insert variants:<br/>delta = start to hi"]
    I --> V["advance the relations of the group"]
    V --> Q{"Is lo = hi for all of them?"}
    Q -->|no| R["Run its round variants:<br/>delta = lo to hi"]
    R --> V
    Q -->|yes| M{"Is a group left?"}
    M -->|yes| G
    M -->|no| E["The rows from start to n are the additions"]
```

### Why the result is right

The argument needs few statements, and each builds on the ones before.

1. A row never moves and never changes. Only `insert` writes to `rows`, and only at position `n`.
2. The rows of a relation differ from each other, because `insert` searches before it writes.
3. An index contains exactly the rows below `hi`, with falling numbers along each chain. Only `advance` writes to it.
4. When a group runs, every relation that it reads from outside is finished.
5. So the ranges are the views of Section 3, and each match with a new row is made exactly once.
6. The rounds end only when the last one found nothing. Then no match is left that could add a row.

Statement 1 also makes it safe that a loop reads `path` while its body inserts into `path`. The rows and chains that the loop follows do not change before the next `advance`.

## 8. When a relation is full

Nobody can tell before a batch how many rows it will derive. In the example both relations have room for 16 rows, and after `edge(d,e)` there are 16 paths. The batch `edge(e,a)` needs 25. The first rule finds ea, and `insert path` has no place for it.

The generated code then executes `unreachable`. This stops the run, and the host receives an exception. At that moment the instance is in no useful state. The new edge has been written, some marks have moved, and in a longer batch some derived rows would be there and others not.

Statement 1 says what is still good. Rows never move and never change. So the rows below the *old* sizes, 5 edges and 16 paths, are exactly the last complete version. The host knows these sizes, because it reads them after every batch.

The host therefore builds a module with twice the room for the full relation, copies the rows of the last version into it, and runs the *whole batch* again.

```mermaid
flowchart TD
    A["apply records and checks the rows"] --> B["Run the batch:<br/>begin, insert, update"]
    B -->|completes| C["Replace instance and sizes together.<br/>This is the next version"]
    B -->|stops| D{"Is the size of a relation<br/>equal to its room?"}
    D -->|no| T["Throw. The version stays"]
    D -->|yes| E["Generate the module again<br/>with twice the room"]
    E -->|above the limit| T
    E --> F["New instance: copy the rows<br/>of the last version and restore"]
    F --> B
    T --> N["The next batch first restores<br/>a new instance from the same rows"]
```

After the copy, the rows are in place, but `slots` and `n` of the new instance still say that it is empty. The generated function `restore` goes through the copied rows and calls `insert` with each. At each call `n` equals the number of the row, so `insert` writes the row onto itself and enters its number into `slots`. The indexes follow when `begin` advances the relation.

For our example, the host reports one restart, and `path` has 25 rows and room for 32. The rows, the reported additions, and even the order of the rows equal those of a database that had room for 64 from the beginning. There is a reason for the equal order. Another room changes the hash values, so other rows may share a chain. But a chain still leads to the rows with the right key from new to old, so the rules call `insert` with the same rows in the same order.

### What stays valid when a batch fails

A growth can be refused. Linear memory ends at 4 GB, and the caller can set a lower limit. The interface makes one promise: **`apply` completes the batch or throws, and after a throw the database is at the version before the batch.**

| What goes wrong | What has happened to the database |
|---|---|
| The callback throws, or a row names an unknown relation, or has the wrong number or kind of values | Nothing. The callback only records rows. Generated code runs after it has returned |
| A relation is full | A growth. The caller sees a slower batch and `report.restarts` |
| The larger program exceeds the limit, or the host refuses the memory | The instance is used up. Its rows below the old sizes are the last version |
| Generated code stops for another reason | The same. This would be an error in the generator, and it is passed on |

In the last two cases the host marks the instance as not clean. Queries still work, since they read rows below the old sizes. The next batch first builds an instance of the same room from these rows, with the code that a growth uses.

The implementation rests on one rule. The instance, the module and the sizes are replaced together, and only after the batch is complete. If a second relation fills up during the repetition, the copy still starts from the last complete version.

A snapshot, which `relation(name)` returns, benefits from the same property. It remembers a memory and a size, and decodes its rows when they are first asked for. Later batches append behind them. After a growth, it still reads the old memory, which stays alive as long as the snapshot does.

### Why copy, and why run the batch again

It would be simpler to load the input rows into the larger module and evaluate from the start. The [parent guide](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/01-logic-engines-on-mid-implementation-guide.md) proposed this. But the new instance would derive old and new rows together, and the marks could no longer say which rows the batch has added. It was slower as well: in the prototype, 128 ms against 46 ms for copying 671,577 paths.

Memory in WebAssembly can also grow in place. Then every base address and every hash range would be a variable that each access has to read, and all programs would pay for this in their inner loops. We did not measure that alternative.

## 9. Tests that see more than the result

The obvious test for an update compares it with a new database. Generate a random program and random batches. After each batch, evaluate all facts from the start, and compare the rows and the reported additions. This finds many mistakes. It cannot find the ones that this work is most exposed to.

Recall Section 3. With the current view in the place of the old one, the evaluation makes 52 matches instead of 40, and the 12 rows are the same. The marks offer a stronger example. If `begin` forgets to move `start`, every update takes the whole relation as its delta. For `edge(d,e)` this gives 20 matches instead of 4, and the same 16 rows. With a large graph, each update would cost about as much as a new evaluation, and a test of the results would pass.

So the test counts. On Mid's interpreter, every call of a generated function passes through one method, and the test replaces it to count the calls of `insert` during `update`. That is the number of matches. The JavaScript database reports the same quantity for the same batch. Both run the same plans, so the numbers have to be equal, not just close.

The marks have another consequence for testing. A view that is too *small* loses matches, and then rows are missing. The comparison of rows finds this. Only the opposite mistake is invisible to it, and that is the mistake that makes an update slow.

### Mistakes made on purpose

Whether tests can notice a mistake can be tested, too. A [script](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/15-mutations.py) plants 19 mistakes in a copy of the finished code, one at a time, and runs the tests of the linear database. To see what the obvious test contributes, the script ran a second time without the comparison of matches. Thirteen mistakes are found by comparing rows, or by a test of a single property such as the limit. The other six are these.

| Mistake | What notices it |
|---|---|
| A round variant reads the whole batch as its delta | the number of matches |
| `begin` does not move `start` | the number of matches |
| An old view contains the delta, too | the number of matches |
| An old view on an index chain is not cut off | the number of matches |
| The host never considers its instance clean | the number of modules built |
| Databases of one compiled program share their table of constants | nothing |

The first four make an update more expensive and change no row.

The fifth does the same on another level. If the host rebuilds its module for every batch, all rows and match counts are right, and each batch takes tens of milliseconds longer. The first complete version of the tests passed with this mistake. Now one test counts how often a module is built: once at first, once for each growth, and once after a batch that failed.

The sixth corrected the design rather than the tests. The guide had claimed that a shared table of constants does harm. It does not change any result, because a word still means one constant. It only keeps the constants of all databases in memory. The databases have separate tables for that reason, and the guide now says so.

One of the thirteen deserves a remark for anybody who copies the method. If a relation takes one row too many, the program never ends. So such a script needs a time limit, and it has to stop the test's child processes as well.

### What each comparison shares with the code

A reference finds only mistakes that it does not share. The two databases of the app have the parser, the planner and the strategy in common. If the planner assigned a wrong view, both would make the same wrong number of matches. Tests of their own check the views in the planner's output.

| Comparison | Independent of | Shares |
|---|---|---|
| Linear database with a new JavaScript database, rows and additions | marks, memory, generated code | parser, planner |
| Linear database with an updated JavaScript database, number of matches | marks, generated code | parser, planner, views |
| Small room with large room, order of rows | sizes, growth | everything else |
| Both databases with a naive evaluator | all code of the app | only the definition of the language |

The last one was written in the review, independently of this code. The evaluator applies every rule to everything until nothing changes, as in the first table of Section 2. It also reads snapshots again after later batches, and throws inside some callbacks. A run for this report compared 2,364 random programs with 9,456 batches, 2,356 growths and 2,372 callbacks that threw, and found no difference. The review itself had run 1,901 programs, also without a difference.

The test suite itself contains 120 random batches, and a separate command runs 1,000. In the latter, the linear database with room for four rows had to grow 415 times.

## 10. Measurements

The numbers come from two machines. **uu** has an AMD Ryzen 9 3950X. It runs timed commands on a reserved processor at 3.8 GHz. The other processors of the same cache group were idle during the runs. The **laptop** has an Intel i7-1165G7 and was doing other work at the same time, with a load between 4 and 7. Both ran the code on Node, so WebAssembly means V8. Times from the laptop are given only for what was not measured on uu.

### Thirty insertions on uu

The ticket required that 30 single insertions into the graph with 1,000 nodes and 2,000 edges take less than 10 ms together, in linear memory.

| 45 runs on uu | Median | Fastest | Slowest |
|---|---:|---:|---:|
| 30 calls of `apply` | 3.95 ms | 3.73 ms | 11.56 ms |
| of it in generated code | 3.69 ms | 3.51 ms | 4.65 ms |

In 44 of 45 runs the total is below 10 ms. The slow run lost its time outside of the generated code, which never took more than 4.65 ms. The script did not record the order of the runs, so we cannot say more about it.

The 30 edges bring the relation from 671,577 to 699,019 paths. The increase of 27,442 rows is very uneven. One edge adds 9,142 paths, and 19 of the 30 add none. All of them make matches, 74,214 together. That is about 50 nanoseconds of generated code per match, which includes finding it, looking the derived row up, and in one case of three writing the row and entering it into an index.

### Before and after, on the laptop

"Before" is the app without this work, "after" the merged code. Both ran in one process, in turns. Each value is a median over five runs, or three for the database with 1,000 nodes. Each run adds 15 single edges.

| Program | Quantity | Before | After |
|---|---|---:|---:|
| `path`, 400 nodes | database, one edge | 49 ms | 0.38 ms |
| | compiled, one edge | 31 ms | 0.04 ms |
| | compiled, first evaluation | 14 ms | 17 ms |
| `path`, 1,000 nodes | database, one edge | 340 ms | 1.90 ms |
| | compiled, one edge | 92 ms | 0.14 ms |
| | compiled, first evaluation | 88 ms | 116 ms |
| `path`, two recursive goals, 200 nodes | database, one edge | 45 ms | 7.90 ms |
| | compiled, one edge | 43 ms | 0.10 ms |
| | compiled, first evaluation | 24 ms | 26 ms |
| Same generation, 400 nodes | database, one edge | 94 ms | 1.39 ms |
| | compiled, one edge | 35 ms | 0.06 ms |
| | compiled, first evaluation | 20 ms | 19 ms |

For the compiled version, "one edge" before this work means parsing, planning, generating, building and evaluating everything again, since there were no updates. The first evaluation in generated code took longer than before in three of the four programs. For `path` it fills one more index than before, because order B looks paths up by their second column. Opening a compiled program, which includes building the module, took 63, 139, 44 and 43 ms after the change, and 27, 195, 34 and 36 ms before it. So the ability to accept updates has a price at the start, which these runs do not determine exactly.

A growth in the middle of a batch was measured with 60 edges that add 25,793 paths to 499,279. With room for them the batch takes 4.1 ms. If the relation is full halfway and grows from 2^19 to 2^20 rows, it takes 47.6 ms (medians of nine runs). The difference pays for a new module, for copying 501,027 rows, and for the part of the batch that is done twice.

### What these numbers do not show

- **The graphs are random, with two edges per node.** Nodes with many edges, long chains or real data may behave differently. In a chain, a single edge in the middle connects half of all pairs, and no order of loops makes that cheap.
- **Only one insertion pattern is timed.** The edges arrive one at a time. Batches of many thousand rows are limited by the calls from JavaScript, one for each row, and were not optimized.
- **The app is compared with its own previous version only,** and not with other Datalog systems.
- **Counted rows are exact, and times are not.** On the laptop, one measurement could take more than twice as long in one run as in another. The factors for one edge are far larger than this. The differences between first evaluations are not.
- **All times are from x86-64 and V8.** The interpreter was used for tests only.

## 11. A cost that the counts did not explain

The database reports its work as visited rows. For the first evaluation with two recursive goals, the new order visits 41% more rows than the old one, 4,032,869 against 2,859,431. If a visit had a fixed cost, the evaluation would take at most 41% longer.

The measured times did not settle on such a value. An experiment during the design had given between 23% and 49% on the laptop. After the implementation, the medians of four runs were 43%, 46%, 88% and 107% higher. Other processes of ours had disturbed three of these runs, so part of the spread came from the machine. But 107% is far from 41%, and all four medians were above it. That raised the question whether a visit has a fixed cost at all.

A visit is not one operation. Look at what the loop does with a row, in the version before the correction.

```ts
const source = view === 'delta' ? delta.get(id)! : current[id];
const except = view === 'old' ? delta.get(id) : undefined;
…
for (const row of candidates) {
  work.visited++;
  if (except?.has(row)) continue;
```

The JavaScript database has no row numbers. It realizes the old view as "a current row that is not in the delta". `has` is a lookup in a map whose keys are texts, so it first builds a text from all columns of the row. A visit in an old view costs such a text. A visit in another view does not.

The two orders differ in how often this happens. The old order reads the old view in the *outer* loop, so it goes through the relation once per round. The new order reads the delta in the outer loop and the old view in the *inner* one, so it checks every candidate that the index supplies.

| First evaluation, two recursive goals, 200 nodes | Old order | New order |
|---|---:|---:|
| Matches | 2,786,259 | 2,786,259 |
| Rows visited | 2,859,431 | 4,032,869 |
| Candidates looked up in a delta | 49,755 | 1,983,057 |

The visits grow by 41%, and the lookups by a factor of 40. The total that the report printed was a sum of cheap and expensive visits, and the change had moved almost two million of them from one kind to the other.

A profile by function name does not say this. The function `has` takes 42% of the samples with the old order and 50% with the new one. But `has` is also called once for each match, to test whether the derived row is known, and these calls are necessary. Only the separate count shows which of the two callers grew.

The correction uses a fact about the data. A row that enters a delta is the *same object* as the row in its table, not a copy. So the loop can ask a set of objects, and no text is needed.

```ts
const recent = new Map<number, ReadonlySet<Row>>();
for (const { atom, view } of plan.steps)
  if (view === 'old') recent.set(atom.predicate.id, new Set(delta.get(atom.predicate.id)?.rows()));
```

To separate the two causes, all four combinations of order and lookup were run in turns, seven times each.

| Laptop, median (fastest) of 7 runs | Text key | Identity |
|---|---:|---:|
| Old order | 3,120 ms (1,643) | 3,359 ms (1,751) |
| New order | 4,647 ms (2,419) | 3,417 ms (1,711) |

The machine was busy, and the slowest runs took more than twice as long as the fastest. The pattern is still the same in both statistics. With text keys the new order costs about half as much again. With identity the two orders are equal within the noise. For the old order the lookup hardly matters, since it makes only 49,755 of them. The review had found the same with a prototype on this laptop: 1,716 ms for the old order, 2,450 ms for the new one, and 1,764 ms for the new one with identity. Its [output](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/04-first-evaluation-three-ways.txt) has five runs of each version.

On uu the two orders were compared again, both with the corrected lookup. There the slowest of nine runs took at most 5% longer than the fastest for the first program.

| First evaluation in the database, uu, median of 9 | Old order | New order | Time | Rows visited |
|---|---:|---:|---:|---:|
| `path`, two recursive goals, 200 nodes | 1,376 ms | 1,443 ms | +4.9% | +41% |
| Same generation, 400 nodes | 665 ms | 679 ms | +2.1% | +15% |
| `path`, one recursive goal, 400 nodes | 460 ms | 461 ms | +0.2% | 0% |

So the new default costs up to 5% in the first evaluation of these programs. The 41% additional visits are real. After the correction most of them end at a cheap test, while each of the 2,786,259 matches still builds a row and a text key.

A counter is a good model of time only if the things it counts cost about the same. If a time grows faster than its counter, the question is which *kind* of work has grown, and here a second counter answered it. The remainder was worth an explanation although the total had looked acceptable: the design had already been approved with "a quarter to a third more time" as its price.

The correction depends on a rule that the types do not express: a delta must share its row objects with the tables. The review planted a mistake that copies the rows into the delta, and two tests failed. A later package that attaches information to rows will have to keep this in mind.

## 12. Limits, and what comes next

The compiled database only grows. It has no `remove`, and a call from untyped code is refused with a message. This limit is the price of the ranges in Section 6. The JavaScript database can remove rows, but it then computes the whole group of affected relations again.

The [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) lists four packages that build on this one. Each of them has to replace one of the assumptions of this report.

| Package | What it adds | Which assumption it touches |
|---|---|---|
| D3, negation | `not path(X,Y)` | *A new fact never makes a row wrong.* A new path removes rows from a relation that negates `path`. The planned answer is to finish the negated relation first, and to compute its readers again when it changes |
| D4, best values | `dist(Y, min(C + W))` | *A row never changes.* A shorter distance replaces a longer one. In linear memory, the better row is appended and the old one is marked as dead |
| D5, removal in the JavaScript database | Taking a fact away at a cost close to what it changes | *A derived row stays derived.* Each derived row gets a height, one more than the highest row it was derived from. A row may stay if a match of lower rows supports it |
| D6, removal in linear memory | The same for the compiled version | *The first rows are the last version.* With dead rows, a size no longer describes a snapshot, and a growth has to copy the living rows only |

Rows that are marked as dead still have a number, so the views can remain ranges, with one more test per row. Nobody has built D6 yet, and this expectation is not verified. For D3, D4 and D5 there are trials by the author of the parent guide. The order that this work chose already serves D5. To ask whether a row still has a match, a rule is entered with its head known, and then the tie between `path` and `edge` makes the difference between 4 and 325 visited rows that Section 4 mentioned.

Two more limits concern the present state:

- **A growth holds two instances at once.** If all relations double, it needs three times the memory of the old one for a moment. So a growth can fail although the new instance alone would fit.
- **The default order is chosen before the data is known.** It is good when the delta is small. A plan that compared the sizes at run time could avoid the loss for the program with marked nodes, and would need two functions for such a variant. This was not tried.

At the beginning, the median new edge in a graph with 671,577 paths made the database read 693,165 rows. It took part in 826 matches, then as now. An update cannot do with less by this method, and in a denser graph the number would be larger. What has changed is that the loops begin with the new rows, so that they read little else, and that "what is new" is a range between two numbers.

## Source and experiment guide

The links point to revision `b0fb395`.

- [`plan.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/plan.ts) contains the strategies, the views and the variants of Sections 3 and 4. [`execute.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/execute.ts) runs a plan in the JavaScript database, and its function `join` contains the lookup of Section 11. [`incremental.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/incremental.ts) is that database.
- [`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/mid.ts) generates the module: memory layout, marks, `insert`, `advance`, `restore`, the rule functions and `update`. [`linear.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/linear.ts) is the open database with growth and recovery. [`batch.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/batch.ts) records and checks batches for both databases, and [`constants.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/src/constants.ts) assigns words.
- [`test/updates.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/test/updates.ts) compares and counts matches, and [`test/linear.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/test/linear.test.ts) contains the example, the growths and the failing batches. `npm run -s fuzz -w apps/datalog` runs 1,000 random batches.
- The [README](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/apps/datalog/README.md) shows how to use `withMid` and `open`. The [design and implementation guide](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/design-doc/01-datalog-updates-in-linear-memory-design-and-implementation-guide.md) discusses more alternatives, and the [diary](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/log/01-diary.md) records what failed on the way.

| Numbers | Script | Output |
|---|---|---|
| The example, repeated evaluation, wrong views | [`19-walkthrough.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/19-walkthrough.ts) | [`22-walkthrough.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/22-walkthrough.txt) |
| Visited rows by strategy | [`01-strategies.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/01-strategies.ts) | [`02-strategies-database.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/02-strategies-database.txt) |
| Planted mistakes, with and without counting | [`15-mutations.py`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/15-mutations.py) | [`16-mutations-built.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/16-mutations-built.txt), [`26-mutations-rows-alone.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/26-mutations-rows-alone.txt) |
| Naive evaluator | [`03-naive-check.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/03-naive-check.mjs) | [`27-naive-check.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/27-naive-check.txt) |
| Times on uu | [`17-thirty.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/17-thirty.ts), [`18-first-evaluation.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/18-first-evaluation.ts) | [`logic-datalog-1.md`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/timing/logic-datalog-1.md) |
| Before and after, laptop | [`16-before-after.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/16-before-after.ts) | [`24-before-after-merged.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/24-before-after-merged.txt) |
| Growth, laptop | [`21-growth.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/21-growth.ts), prototype: [`08-growth.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/08-growth.ts) | [`25-growth-built.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/25-growth-built.txt), [`08-growth.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/08-growth.txt) |
| Order and text keys, laptop | [`20-text-keys.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/20-text-keys.ts) | [`23-text-keys.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/b0fb39534f75e20848b64891077188109fb05515/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/23-text-keys.txt) |
