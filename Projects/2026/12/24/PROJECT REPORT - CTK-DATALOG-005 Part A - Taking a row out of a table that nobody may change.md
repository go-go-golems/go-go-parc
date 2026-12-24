---
title: "Taking a row out of a table that nobody may change"
aliases:
  - CTK-DATALOG-005 part A report
  - Removals in a compiled Datalog database
tags: [project, project-report, compiler-toolkit, compilers, datalog, databases, incremental-computation, webassembly, persistent-data]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/datalog-005
tickets: [CTK-DATALOG-005, CTK-LOGIC-002]
revision: "24dfcc279895cdf06d8990c596003e2746240bcf"
---

# Taking a row out of a table that nobody may change

The Datalog compiler in [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) has two databases for the same program. One keeps its rows in JavaScript maps. The other keeps them in one array of bytes, and generated WebAssembly code does the joins. The second one is about 15 to 60 times as fast, and until now it could only gain facts.

The reason lies in its design. It never overwrites a row that a finished version contains. Because of that, a snapshot of an old version costs nothing, and a batch of changes that fails in the middle has destroyed nothing. But a fact that is removed has to disappear, and so has every row that followed from it alone.

This report explains how rows can go although nobody touches them. A row gets one additional word, which says from which version on it is dead. The first half shows how much depends on choosing the number in this word well. The second half is about the generated code around it, about the point at which a repair should give up, and about mistakes in this code that a comparison of rows does not notice.

> [!summary] The argument in five steps
> - A version of the database is a range of row numbers. One word per row, compared with the end of the range, says whether the row belongs to the version.
> - To take a row out, the database uses up one row number that no row gets. With that number in the word, the row is alive for all old versions and dead for all later ones.
> - So giving up a repair and failing in a batch need no steps to undo anything. The old words are right for the old version, whatever has happened since.
> - The number of a row is also its height, which a repair needs to exclude circular reasons. It is there without being stored.
> - A repair that will fail should be recognized early. It helps to count work as soon as it is certain, and not when it is done.

The report covers part A of ticket `CTK-DATALOG-005` at [revision 24dfcc2](https://github.com/go-go-golems/compiler-toolkit/commit/24dfcc279895cdf06d8990c596003e2746240bcf). It builds on the report on [[PROJECT REPORT - CTK-DATALOG-004 - Which rows lose their reason when a fact is removed|removals in the JavaScript database]] and repeats what it needs from it. You need to be able to read pseudocode. Times are medians on one CPU of an AMD Ryzen 9 3950X that was reserved for the measurement, unless something else is said.

## 1. What a repair has to do

This program is the example for the whole report.

```text
edge(a,b).  edge(b,c).  edge(c,b).  edge(a,c).

path(X,Y) :- edge(X,Y).
path(X,Z) :- path(X,Y), edge(Y,Z).
```

`edge` and `path` are **relations**, sets of **rows**. A **match** of a rule is one choice of a row for each goal behind `:-` that agrees on all variables, and it gives the row in front of `:-`. The database computes `path` in **rounds**: each round looks for matches that use a row of the round before.

Remove `edge(a,b)`. The row `path(a,b)` has lost the match of the first rule. It has another one: `path(a,c)` and `edge(c,b)`. Whether that one counts depends on where `path(a,c)` comes from. If it came from `path(a,b)`, the two rows would only support each other. To exclude that, each row has a **height**, and some match gives it from rows that are lower. A row that has lost a match stays if there is still a match from lower rows. The repair goes through the rows in doubt from the lowest height to the highest:

```text
while there are rows in doubt, take the lowest one:
    if some match gives it from lower rows that are not out:   it stays
    else:  it is out, and higher rows whose matches used it are in doubt, too
for each row that is out: if any match gives it from rows that are not out, it comes back
```

The previous report proves that this leaves exactly the right rows. The proof needs no particular heights. Any numbering will do in which the rows of the match that found a row have smaller numbers.

In linear memory, such a numbering is free. A relation is an array, and a new row goes to its end. The rows that led to it were there before, so **the number of a row is its height**. The JavaScript database has to build a map from rows to numbers at the first removal. Here there is nothing to build. (If two relations need each other, their row numbers cannot be compared. Then each row stores the number of the round that found it.)

What is missing is a way to say that a row is out.

## 2. One word per row

### When is a row dead?

A finished version of a relation contains the rows from some number `base` to some number `end`. A snapshot consists of these two numbers. The rows that a batch adds have higher numbers, so the snapshot does not see them.

A row can also die while the ones around it stay. Give each row a word, its **fate**. It is 0 as long as the row lives. Otherwise the row is dead for every version that ends at this number or behind it:

```text
dead(r, end)  =  fate[r] is not 0, and fate[r] <= end
```

This is not one property of the row, but a different one for each version. The row can be dead for the present version and alive in a snapshot, and both read the same word.

The database used such a word already for rules that keep the least value for each key. When a better value is found, its row gets the next free number *k*, and the old row gets the fate *k* + 1. Every version that contains the new row ends at *k* + 1 or behind it, so it sees the old row as dead. Every version before does not.

### A row without a successor

A row that a repair takes out has no better row that takes its place. Which number should its fate be?

The version before the batch ends at 6 in the example, because there are six paths. The row must be alive for it, so the fate has to be greater than 6. It must be dead for the repair, at once, because the next search must not find it. The repair sees all rows up to the end of the old version, so its view ends at 6 as well. Both views end at the same number, and one of them must see the row while the other must not. No fate can do that.

The solution is to make the views different. **The first row that goes out of a relation in a batch uses up a row number.** Number 6 is given to nobody. From then on, the view of the repair ends at 7. The fate 7 now says what is needed: alive for the old version, which ends at 6, and dead for everybody else.

![](_assets/ctk-datalog-005-words.png)

*The six paths after `edge(a,b)` has been removed, as read from the memory of the database. Row 0 went out, row 6 was used up, and row 7 is `path(a,b)` again, which came back through another match.*

The place with number 6 has the fate 7 itself. So every view that could contain it sees a dead row.

### Nothing to undo

Suppose that the repair turns out to be too expensive and gives up. The database computes `path` again and puts the new rows behind the old ones, with a new `base`. The fates of the old rows do not matter any more, since no view of the new version begins before `base`.

Suppose that the batch fails, for example because a rule adds up something that is not a number. The database goes back to the version that ends at 6. In it, all fates of 7 and more mean that the row is alive. So the rows that the repair took out are there, although nobody has put them back.

In the JavaScript database, both situations need care. It keeps a list of steps that undo a batch, and its repair changes no table until everything is known, so that it can give up. In linear memory a row goes out as soon as that is decided, and there is no list.

### Rows in doubt

A row must enter the queue only once, however many matches it loses. So the repair marks it. The mark stands in the same word: the number of the batch, with the two highest bits set. Read as a fate, it is larger than any row number, so the row lives. Row 3 in the figure has such a mark. It was in doubt and stayed. A mark from an earlier batch has another number and means nothing, so marks are never cleared.

## 3. Rows that are the same and yet new

`path(a,b)` went out as row 0 and came back as row 7. For the user of the database, nothing has happened to it. The groups that read `path` must see it in the same way. If they took row 7 for a new path, they would do work for nothing. If they took row 0 for a lost one, they would put rows in doubt that are not.

So each new row has a second word, its **link**: the number of the newest row with the same columns from before the batch. Row 7 links to row 0. (The word is 1, because 0 means that there is none.) A row behind the end of the old version is **new** if its link does not lead to a row that was valid there. For relations that keep a best value, the values must be equal, too.

This has a consequence that was not planned. A link says the same thing whether the relation was repaired or computed again from the start. In an earlier design, a group that was computed again forced all groups behind it to do the same, because its rows were all new objects. Now the next group sees which of them are really new. A small group can start again, and a large one behind it is repaired.

### Decide at the end

When a group is finished, one more question is open: which of the rows that went out are really lost? The first design noted this on the way. A row that came back got another fate, 8 instead of 7.

The review of the design found two cases in which this is wrong. In the first, a batch only inserts, and nothing goes out. No number is used up, and the second new row may well be a better value with the number 7. The row that it replaces gets the fate 8, and is taken for one that came back. In the second case, a best value of 10 goes out, comes back with 10 through another match, and is improved to 5 one round later. The note was true when it was written, and then it was not.

The rule now is to note nothing. At the end, the database looks up each row that went out in the hash table. If a valid row with the same columns and the same value is there, the row is not lost. Everything that can happen in between is contained in that state.

## 4. The generated code

For each rule and each way in which it can find something new, the compiler writes one function. With repairs there are three more kinds of questions about a rule:

| Function | Starts from | Finds |
|---|---|---|
| `rule` | the new rows of one goal | matches that are new |
| `lost` | one row that is gone | the matches of the old version in which it was the first to go |
| `check` | a row in doubt, with its height | a match for it from lower rows |
| `allowed` | a row that a negated goal has lost | matches that are possible now |

All four are the same nested loops. They differ in which rows a goal may read, which tests a negated goal has to pass, and what happens with a match. So one function of the compiler, `join`, writes all of them, and gets these three things as arguments.

The subtle part is the first of them. If two rows of one match are removed in a batch, the match must be found once and not twice, because the database keeps count of its matches. So the goals in front of the removed row read only what the batch has left alone, and the goals behind it read the whole old version. Both of these views can be computed from `fate` and `link`, although the memory already contains the next version.

### Two modules

A program that never removes a fact should not pay for this. Its code would have to look at a fate for each row that it reads. The compiler therefore writes the larger module only when it is needed. The first `remove` makes it, computes the last version there once more, and goes on.

| Module, for the paths in a graph with 1,000 nodes and 2,000 edges | Functions | Bytes | First evaluation | 200 new edges, one by one |
|---|---:|---:|---:|---:|
| before this ticket | 21 | 2,702 | 49 ms | 12.8 ms |
| without repairs | 21 | 2,742 | 46 ms | 12.5 ms |
| with repairs | 48 | 8,369 | 62 ms | 15.5 ms |

The first removal takes 358 ms in this example. It would be faster to copy the 671,577 paths than to compute them again. But a copy would have no counts of matches, and each group would need a special case for its first repair. An option makes the larger module from the beginning.

## 5. When to give up

A repair can cost more than computing the relation again. If all edges go, there is nothing to compute, and a repair would look at each path before it takes it out. So the work is counted, in units of one row that is read, and compared with an estimate of the restart. At a share of 0.6 the repair gives up.

The previous report ended with a case where this works badly. If half of the edges go in one batch, the attempt cost eight times as much as the restart, and with all edges fifteen times. The estimate describes the version before the batch, because the next one is not known.

Four rules were compared. Two of them try to look ahead: they divide the work so far by the share of the lost facts that has been handled. That sounds right, and it fails. **The consequences of lost facts overlap.** The first facts put thousands of rows in doubt, and later facts find most of these rows already in the queue. So a projection from the first ones is much too high. In 25 batches of five edges each, one of these rules gave up 19 repairs instead of 7, and the batches took 8.4 seconds instead of 5.8.

What helped was simpler. The repair has two phases. First it follows the removed facts and collects the rows in doubt. Then it searches for each of them. The old rule counted a search when it happened, in the second phase. When half of the edges go, the first phase alone collects tens of thousands of rows, and nothing had been counted for them yet. The new rule counts the search as soon as the row is in doubt. It is certain to come, because every row in the queue is searched for. A row that goes out will be looked up once more at the end, and that is counted at once, too.

The new rule gives up in exactly the same cases as the old one. It only does so earlier. With half of the edges, a batch in the JavaScript database now takes 2.0 times as long as a restart instead of 8, and with all edges 2.1 times instead of 15.

| One batch | JavaScript, starting again | with the limit | Linear memory, starting again | with the limit |
|---|---:|---:|---:|---:|
| 1,000 nodes: 1 % of 2,000 edges | 3,002 ms | 0.27 × | 91 ms | 0.35 × |
| 10 % | 2,601 ms | 1.26 × | 88 ms | 1.40 × |
| half | 418 ms | 1.97 × | 22 ms | 2.66 × |
| 300 nodes: half of 600 edges | 33 ms | 2.01 × | 1.4 ms | 4.62 × |
| all | 31 ms | 2.06 × | 1.3 ms | 5.14 × |

*The factors for JavaScript are for a database that has seen a removal before. For the first removal they are up to 2.6.*

In linear memory, small graphs still pay a factor of 3 to 5. The first phase costs about twice as much per unit there as the rest. These are batches of a few milliseconds, and the rule was not refined further for them.

## 6. What it saves

![](_assets/ctk-datalog-005-one-edge-less.png)

*One edge less, median of ten different edges. The scale is logarithmic. The times contain the call of the database, not only the generated code.*

The aim of the ticket was that one edge less costs less than a tenth of the first evaluation. In the graph with 1,000 nodes the generated code needs 0.66 ms, where starting again takes 99.5 ms. The figure shows 194 ms for that, because it contains more. Each restart leaves 671,000 dead rows behind, so most batches begin with a copy of the live rows into an empty memory.

Medians hide the expensive edges. The mean of the ten batches is 2.3 ms and the longest took 11.3 ms.

## 7. Mistakes that rows do not show

A database can have the right rows and a wrong height. Nothing happens until a later repair trusts the height, and then two rows support each other. So after each batch, the tests also read the heights and the counts of matches from linear memory, and compare them with a search that tries every combination of rows.

How good are such tests? The question can be answered by an experiment: change the finished code in one place, and see whether they fail. This was done with 47 small mistakes. At first nine of them were not noticed, and the nine were more instructive than the others.

**Two of them broke the queue.** It returned some row instead of the lowest one. About 220 random programs found nothing wrong, because each of them had only a handful of rows in doubt. A heap with three entries is nearly always in order. A test with larger graphs, in which more than 1,000 rows go out, notices both.

**One was in the case that a repair gives up in its last phase.** Rows that have come back are already in the table then. The restart has to leave them behind, too. If it does not, the rows are still right, and the count of matches is not. The new test runs the same batch with thirty limits that differ by less than one search, so that the repair is cut at every point near its end.

**Two caused only additional work.** All rows and counts were right, and a repair ran where an insertion was enough, or a row was searched for in vain. The report of the database shows such things, and the tests now look at it.

**The other four changed nothing at all**, because the code that they broke was not needed. One example is the lookup at the end of Section 3. It also tested that the link of the row in the hash table led to the lost row. But a lost row was the newest one with its columns, so a valid row that is found there now can only have come after it. Two conditions covered the same case, and removing either one had no effect. Three pieces of code were removed for this reason. In the fourth place, a comparison had protected against a case that cannot occur since then.

So a mistake that no test notices has two possible explanations, and both are useful. Either a test is missing, or the code says something that is already true.

### The experiment needs a control, too

With the tests improved and the needless code gone, 44 mistakes were planted once more. The first six results all read `noticed: it does not end`. That looked like success, and it was none. The script had started late, had copied the source in the middle of the work on the next feature, and that mixture failed without any planted mistake. The script also took every run over its time limit for a noticed mistake. The six lines were suspicious only because no earlier run had contained even one like them.

Now the script takes the source from a commit and tests it once without a mistake. If that fails, there is no experiment. The time that this run takes gives the limit for the others.

The repeated run then found two mistakes unnoticed that had been noticed before. In between, a correction in the test program had changed which random programs a seed gives. Each of the two mistakes had been found by a single one of 224 programs, and those programs did not come up any more. One of the mistakes was serious. If `path(a,b)` goes out and comes back, a new row in the same batch does not find it, and rows are missing in the result. Both cases have a small test with a name now, which does not depend on a seed. Of the 44 mistakes, 13 are still caught by random programs only.

The last run of random programs went through 3,723 batches with removals in linear memory, beside the JavaScript database and a new database for each batch, without a difference.

## 8. Limits, and what comes next

- **The first removal is slow**, 0.15 to 0.4 seconds, because a module is compiled and the facts are loaded again.
- **The larger module needs more memory**, 124 instead of 72 MB in the example. This is address space for the rows that would fit, and most of it is never touched.
- **Dead rows stay in the lists that the joins follow** until the database copies the live rows. It does so when more than 65,536 rows of a relation are dead and more than half.
- **Some groups are still computed again.** A group with a rule that ignores a best value of its own always is, as in the other database.

The second part of the ticket is about rules that count and add up. A count changes when a row is lost, and the change is exactly one. For this, finding each lost match once, and not twice, is no longer only a matter of a good estimate.

At the beginning, the design seemed to exclude removals, because no row may be changed. It turned out that only one number per row was needed, and that the number has to be read together with the end of a version. Then the same word can say two things to two readers, and both are right.

## Source and experiment guide

The links point to revision `24dfcc2`.

- [`mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/apps/datalog/src/mid.ts) writes the module. The comment at its top shows the marks between rows. [`linear.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/apps/datalog/src/linear.ts) is the database around it, with versions, growth and the change to the larger module. [`repair.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/apps/datalog/src/repair.ts) has the same repair in JavaScript, and the weights that both use.
- [`test/removals.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/apps/datalog/test/removals.test.ts) has the cases by name, [`test/heights.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/apps/datalog/test/heights.ts) the naive search.
- The [design and implementation guide](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/design-doc/01-datalog-removals-in-linear-memory-design-and-implementation-guide.md) has the tables of words and views, and the alternatives. The [diary](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/log/01-diary.md) records what failed on the way.

| Numbers | Script | Output |
|---|---|---|
| The words of the example | [`07-example.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/07-example.ts) | [`07-example.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/sources/07-example.txt) |
| Modules, one edge less, large batches | [`06-on-uu.sh`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/06-on-uu.sh) with [`03`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/03-modules.ts) and [`05`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/05-removals.ts) | [`06-uu-removals-modules-weights.md`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/sources/06-uu-removals-modules-weights.md) |
| Four rules for giving up (laptop) | [`01-when-to-give-up.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/01-when-to-give-up.ts) | `sources/02` to `05` |
| Planted mistakes | [`04-mistakes.py`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/scripts/04-mistakes.py) | [`08-planted-mistakes.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/24dfcc279895cdf06d8990c596003e2746240bcf/ttmp/2026/12/24/CTK-DATALOG-005--datalog-removals-in-linear-memory-count-and-sum/sources/08-planted-mistakes.txt) |
