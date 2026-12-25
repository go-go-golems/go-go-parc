---
title: "What a compiled Prolog program can still ask about its own terms"
aliases:
  - CTK-PROLOG-003 part A report
  - Built-in predicates in a compiled Prolog
tags: [project, project-report, compiler-toolkit, compilers, prolog, logic-programming, symbol-tables, webassembly, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/prolog-003-builtins
tickets: [CTK-PROLOG-003, CTK-LOGIC-002]
revision: "b216989fc2bbb745f275293f9a8d225abbacabc9"
---

# What a compiled Prolog program can still ask about its own terms

Here is a Prolog program of two facts, and a question about it:

```prolog
word(tea, 1).
word(bob, 2).

?- atom_chars(P, [w, o, r, d]), call(P, X, 2).
```

The first goal puts four characters together and makes the name `word`. The second one calls a predicate with that name. The answer is `P = word, X = bob`. In a Prolog system that keeps its program as data, this is an ordinary step. In a compiled program it is not. The compiler had replaced the name `word` by a number and thrown its characters away. Two calls of `word/2` in the text of the program would have become jumps to a known function. Nothing in the finished code connected the four characters with that function.

A compiler removes what a program does not need. The names of atoms, the age of variables, the depth of a term and the place where text goes are details that it is free to choose, as long as nobody asks. The built-in predicates of Prolog are the goals that ask. `atom_length/2` asks for the characters of a name. `sort/2` asks which of two variables is older. `write/1` asks for a text, in the right order with everything else that the user sees. This report describes what the Prolog compiler of [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) had to put back for each of these questions, and how a program that never asks avoids paying for it.

> [!summary] The argument in six steps
> - Most built-in predicates are Prolog clauses. They need a few small functions below them that see how terms are stored. Each such function answers one question about the representation.
> - A name that is made at run time must be the same name as everywhere else. So there is one row for each name, found by its characters, and a comparison of names stays a comparison of two numbers.
> - A name that is made at run time can also be called. A program that does both needs every predicate that exists, and that costs about a second of compile time. No other program pays for it.
> - Walks through terms must not use the stack of the host, because its size is unknown and its overflow is no error that a program can catch. The free part of an area that is there anyway is enough.
> - Output is a pause of the run. The whole state is in memory at every call, so the program can return to the host, let it write, and go on.
> - Of the 210 questions in the reference's conformance table, 187 have the right outcome now, 132 before. All of the other 23 need floating-point numbers or modules.

The report covers part A of the ticket `CTK-PROLOG-003` at [revision b216989](https://github.com/go-go-golems/compiler-toolkit/tree/b216989fc2bbb745f275293f9a8d225abbacabc9). The times and sizes were measured a few commits earlier, at `33a2b47`; since then one test that a walk through a term does not need was taken out of the code. Part B, clauses that change while the program runs, is separate work. The two earlier reports are [[PROJECT REPORT - CTK-PROLOG-001 - What a Prolog compiler needs when a goal can be a term]] and [[PROJECT REPORT - CTK-PROLOG-002 - What a Prolog program still needs when its memory is taken back]]. This one explains again what it needs from them. You should be able to read program code.

## 1. The machine in one page

### 1.1 Terms as words

A Prolog **term** is a constant such as `tea` or `7`, a variable such as `X`, or a structure such as `f(X, 7)`. A constant that is a name is called an **atom**. A structure has a name and a number of arguments, together its **functor**, written `f/2`. A list `[a, b]` is a structure as well: its functor is `'.'/2`, and its arguments are the first element and the rest.

In memory a term consists of 32-bit words, called **cells**. The lowest bits of a cell say what it is:

| Cell | The other bits | Example |
|---|---|---|
| reference | the address of another cell; an unbound variable refers to itself | `X` |
| structure | the address of a functor cell, with the arguments behind it | `f(X, 7)` |
| list | the address of two cells, the first element and the rest | `[a, b]` |
| atom | a number | `tea` |
| integer | 28 bits of the value | `7` |

The program runs in four areas of linear memory. Terms are on the **heap**. Two other areas hold what a clause still has to do, and the alternatives that are left. The fourth is the **trail**. It lists the variables that have to lose their value when the run goes back to an alternative.

Three facts about this machine matter for the rest of the report.

- **Every call is a jump.** No function waits for another one, so at the moment of a call the complete state of the run is in those four areas.
- **A higher address is younger.** Cells are written upwards. The garbage collector slides the cells that are still needed to the bottom of the heap and never changes their order.
- **The heap is tested at the entry of a predicate.** Between two tests a program may write a limited amount, 128 KB at most. The compiler refuses a clause that could write more than 60 KB.

### 1.2 Clauses and functions

A built-in predicate can be written in Prolog, or as a function in the compiler's intermediate language. Prolog is better for nearly everything here. A clause works with the collector, with errors, with alternatives, and on each of the four targets (WebAssembly, x86-64, RISC-V, and the interpreter of the intermediate language) without any further thought. So the rule was: **a predicate is a clause, and a function exists only for what a clause cannot see.** The following is all of `copy_term/2`, which makes a copy of a term with new variables:

```prolog
copy_term(T, C) :- '$side'(S), '$push'(T, S), '$ask'(S), '$copied'(C, S).
```

The names with `$` are goals that the compiler translates in line. The first three existed already, for the predicate `findall/3`. Of the 94 predicates that a program can call, 90 are clauses of this kind. Below them are 22 functions that look into a term, a name or the order of terms. A table says for each one which goal calls it, whether it writes on the heap, and whether it reads the table of names. The compiler reads this table and leaves out of a program whatever its goals do not need.

## 2. Names

### 2.1 What was there

The compiler gives each name of a program a number. An atom cell contains that number, so asking whether two atoms are the same is a comparison of two words. The previous version of the compiler had a symbol table in memory, one **row** of four words for each number. It was only used to run a goal that arrives as a term, and it was complete when the program began, because nothing could make a new name.

`atom_chars/2`, `atom_codes/2`, `atom_concat/3`, `sub_atom/5` and `functor/3` change this. They take names apart, and they make names. Two questions follow. Where are the characters? And how does a name that is made become the same number as a name that is already there?

### 2.2 Rows and texts

The table has two parts now, and both can grow.

```text
 row (16 bytes)                              text
 +0   slot: the function that runs a         +0    the next text in the same bucket
      goal with this name                    +4    the atom's cell
 +4   the atom of the name                   +8    the number of characters
 +8   the next row with the same name        +12   one word for each character
      and another number of arguments
 +12  the functor's cell, or the address
      of the text if this is an atom
```

To make an atom, the program writes its characters into the free space behind the last text, one after the other. Then it computes a hash of them, which selects one of 16,384 **buckets**, a list of all texts with that hash. If one of them has the same characters, its atom is the result, and the new characters are given up by simply not moving the end of the area. Only a name that does not exist gets a new row, and its text stays where it was written.

The following listing was printed by the finished program. The query is `atom_chars(X, [n, e, w]), atom_concat(n, ew, Y), X == Y, functor(T, X, 2)`.

```text
before: 76 rows, 1612 bytes of text
 row 75   name row 75   next row 47   text at 1536: evaluation_error

answer: X = new, Y = new, T = new(_,_)

behind it: 78 rows, 1636 bytes of text
 row 76   name row 76   next row 77   text at 1612: new
 row 77   name row 76   next -        functor new/2
```

`atom_chars/2` made row 76. `atom_concat/3` wrote the characters `n e w` a second time, found the text of row 76, and gave that atom. Therefore `X == Y` holds by comparing two numbers. `functor/3` added row 77 for the functor `new/2` and linked it to the row of the atom.

This property is the only one that everything else relies on: **one name, one row.** The function that makes two terms equal and the switch at the beginning of a predicate were written when names could not be made. Both compare numbers, and both are still right.

### 2.3 Names of the program, and who pays

The names in the program's text have to be found as well. `atom_chars(P, [w, o, r, d])` must give the atom that stands in `word(tea, 1)`. Their rows and texts are data of the compiled program. They are put into the buckets when the program makes its first name, and not at the start.

Whether a program contains texts is decided when it is compiled. A program that only asks whether two atoms are the same has neither rows nor texts. One that runs goals as terms has rows. Only a program with a goal that reads or makes characters has texts. Comparing atoms with `@<` or sorting them also needs texts, because the order of names is the order of their characters.

### 2.4 A full table

Rows and texts are never given back. The collector would have to know all cells that contain a name, those in the program's code included. A program that makes new names without end therefore fills the table. That is an error of the standard, `resource_error(memory)`, and the program can catch it.

The first version had a defect at this point. The characters are written before anybody knows whether the name exists. In a full area there was no place to write them, so `atom_codes(X, L)` gave the error even for the name `tea`, which was in the table. The correction is a rule about the last 4 KB of the area. New names cannot take them, and they serve only to write down characters for the search. A program whose table is full can go on working with the names it has.

## 3. A name that is made can be called

The example at the beginning also needs the second half: from the name `word` and two arguments to the function of `word/2`. The rows already give this. The functors of a name form a chain, `call/3` walks along it to `word/2`, and the first word of that row is the function. A name that was made at run time has a row like every other. If no predicate has this name, the first word leads to a function that throws the standard's error for a missing predicate.

The cost is in another place. Normally the compiler translates only the predicates that the program can reach. If a goal can be a term, those are the predicates whose names occur somewhere in the program. This set is exact because no other name can appear. As soon as a program makes names, that argument is gone. `P` in `call(P, X, 2)` can be any name, `sort` for example, and then `sort/2` with all of its helpers has to be there. Leaving it out would give the error "there is no such predicate" for a predicate that exists.

So a program that can both make names and call terms contains the whole library:

| Query on a program of two facts | Functions | Bytes of WebAssembly | Until the first answer |
|---|---:|---:|---:|
| `G = word(X, 2), G` | 49 | 11,479 | 0.2 s |
| `atom_codes(A, [0'a])` | 61 | 13,672 | 0.2 s |
| `atom_codes(A, …), call(A, X, 2)` | 570 | 139,617 | 1.3 s |

The time is spent on compiling, before the program runs. It was measured on a laptop that did other work at the same time. One second is acceptable for a program that runs for a while. It is too much for somebody who asks many small questions. The remedy is a library that is compiled once and linked to each program, and the compiler cannot do that today. The report lists it under open work.

## 4. Order

`compare/3`, `@<` and `sort/2` need an order in which any two terms have a place. The standard defines it: variables, then integers, then atoms, then structures. Structures are ordered by the number of arguments, then by name, then by their arguments from left to right. The finished system sorts one example like this:

```prolog
?- msort([b, 2, f(a), X, "a", 1, g(a, b), a], L).
L = [X,1,2,a,b,f(a),[a],g(a,b)]
```

The text `"a"` is a list of one character, `[a]`, and stands between `f(a)` and `g(a,b)`. Its functor has two arguments and the name `.`, which is less than `g`.

For two variables the standard only asks for some order that does not change while a list is sorted. The natural choice is their age, and the age is the address. This works because of a decision in the previous ticket. A collector that copies terms to a new heap is shorter, but it changes the order of the cells. A list of variables could be sorted before a collection and no longer be sorted after it. The collector here slides cells and keeps the order. It was built that way for the trail and for the memory that is taken back on failure. `sort/2` is the third user of the same property.

`sort/2` itself is a merge sort in Prolog. It counts the elements, sorts the first half and the second half, and merges them. The merging step never moves an element past an equal one, which the standard requires for `keysort/2`. Sorting 100,000 integers in WebAssembly takes about 0.2 seconds, and a test sorts 50,000 in a heap of 4 MB.

## 5. Terms that are nested deeply

Making two terms equal, comparing them, copying them, collecting their variables: all of these walk through a term. The shortest form of such a function calls itself for each argument. The old function for making terms equal did that for each argument but the last, so a long list was no problem. A term that is nested in its *first* argument was one: `f(f(f(…, a), a), a)` with 100,000 levels ended a WebAssembly program with an overflow of the host's stack, and a native program with a segmentation fault. Neither is an error that Prolog's `catch/3` can take. The limit also depends on the host, so the same program worked in one place and stopped in another.

All of these walks keep a stack of their own now, in linear memory. It needs no new area.

```text
 begin of the area                                              end of the area
 | trail: variables to reset | free                | work stack |
                              grows ->     <- grows
```

The trail's area is large, because in the worst case the trail has an entry for every cell of the heap. In a normal program it is nearly empty. The **work stack** begins at the other end and grows towards the trail. An entry says where the next arguments are and how many are left. This is the walk through two terms, reduced to its structure:

```text
pair(x, y):       if the cells are the same: next
                  two structures with the same functor: arguments(their first arguments, n - 1)
                  anything else: decide, and go to next or end
arguments(p, q, k):
                  if k > 0: push (p + 4, q + 4, k - 1)
                  pair(cell at p, cell at q)
next:             if the stack is empty: everything was equal
                  else pop (p, q, k) and go to arguments(p, q, k)
```

The last argument pushes nothing. So a list of a million elements needs one entry at a time, and nothing got slower for the common case. Making terms equal, `==` and `compare/3` are the same walk with another rule for "decide", and the code generator has it once.

Every push compares the two ends and keeps a small distance between them. If they would meet, the program gets `resource_error(memory)`. So there is still a limit, but it is a fixed number of bytes, it is the same on every target, and it is an error that a program can catch. The tests make terms that are nested a million deep, in the first and in the last argument, and run every one of the walks on them.

The same change was made in two more places: the evaluation of arithmetic that arrives as a term, and the function on the host that writes a term as text.

## 6. Room for a result

The heap is tested at the entry of a predicate, and between two tests a program may write only a limited amount. A built-in predicate whose result can be large must not break this promise. In the previous ticket a gap in the promise had led to a program that silently gave a wrong answer. There are three cases.

| The result | Example | How it gets its room |
|---|---|---|
| has a fixed greatest size | `functor(T, f, 3)`: at most 255 arguments, 1 KB | it is part of what the clause may write |
| is a list, of any length | `atom_chars/2`, `sort/2`, `number_codes/2` | one call for each element, so the test at the entry of the predicate happens for each element |
| is as large as a term | `copy_term/2`, `term_variables/2` | first the size is computed, then the room is asked for, then it is written |

The second row is the reason why these predicates are clauses and not functions. A function that writes a list of 100,000 characters would have to stop in the middle, let the collector run, and find its place again. A recursive clause does that anyway:

```prolog
'$chars'(I, N, _, L) :- I >= N, !, L = [].
'$chars'(I, N, A, L) :- '$char'(C, A, I), J is I + 1, L = [C|K], '$chars'(J, N, A, K).
```

In the third row, the size has to be known before anything is written. `copy_term/2` first copies the term out of the heap into another area, and the size of that copy is the room that is needed. `term_variables/2` counts the variables in one walk and writes the list in a second one.

## 7. Output

### 7.1 A pause

`write/1` has to turn a term into text. That needs the names of atoms, the table of operators, quotation marks and brackets. The host has a complete function for this, because it writes the answers of a query. A second one inside the program would have to agree with the first in each detail. So the host writes. The question is how the term gets there.

Every call is a jump, and at a call everything is in memory. So the program can return to the host at a call and continue later. That is already how an answer is delivered: the function `start` returns 1, the host reads the variables, and `redo` looks for the next answer. Output uses the same mechanism with another number. This is a program and its complete exchange with the host, as printed by a script:

```prolog
t(X) :- write(a), ( X = 1 ; X = 2 ), write(f(X)), X > 1, nl, X > 5.
```

```text
 start  -> 3   write "a"
 resume -> 3   write "f(1)"
 resume -> 3   write "f(2)"
 resume -> 3   write "\n"
 resume -> 0
```

3 means that the program wants to write, and 0 that there is no answer. After `f(1)` the goal `X > 1` fails, the run goes back to `X = 2`, and `f(2)` is written. What has been written stays written, as the standard demands.

A pause has consequences that a buffer would not have. Text, answers and errors reach the user in exactly their order. A program that writes without end needs no memory for it. The collector does not have to know about output, because the pause is at a call, and for a call the compiler has written down which words are still read. And it works on every target. A function of the host that WebAssembly calls would be faster, but the machine code of the native target runs in another process, which can only answer when a call returns.

If the host does not want to continue, it does not call `resume`. Nothing has to be cleaned up on a stack.

### 7.2 What it costs

The first version was correct and useless on the native target. A test with 40,000 goals that write did not end within 100 seconds. The host reads the memory of the other process through a pipe, in pages of 64 KB, and each pause made all pages invalid. A term of a few cells cost a page of 64 KB, sent as text. With pages of 4 KB and one buffer for the whole run, the same test takes 3.2 seconds, 81 µs for each goal that writes. In WebAssembly it is 7 µs.

## 8. What belongs to the program

The standard has no `append/3`, no `member/2` and no `length/2`. Nearly every program uses them, and many programs therefore contain their own definition. A system that refuses such a program is annoying, and one that silently uses its own version is wrong. The rule here has two parts. A predicate of the standard cannot be defined again. For 24 others, the definition in the program takes the place of the one in the library, for the whole program and without a message.

This has a consequence inside the library. `bagof/3` collects solutions and could use `append/3`. But then a program with a different `append/3` would get wrong results from `bagof/3`. So a clause of the library may only call goals of the standard and helpers whose names begin with `$`, which a program cannot define. A test reads all clauses of the library and checks it.

`bagof/3` was the largest of these predicates. Like `findall/3` it collects the values of a term for all solutions of a goal. In addition it gives a separate list for each value of the variables that occur only in the goal:

```prolog
word(tea, 1).  word(bob, 2).  word(milk, 1).

?- bagof(X, word(X, N), L).
N = 1, L = [tea,milk] ;
N = 2, L = [bob]
```

It is built from predicates that existed by then. `term_variables/2` finds the variables, `findall/3` collects pairs of their values and the solution, `keysort/2` brings equal values together, and a loop over the result makes the groups. It needed no function of its own.

## 9. How it was checked, and what the checks could not see

### 9.1 Four sources of truth

- **A table of questions.** The reference for this compiler is an executable textbook on logic programming. It has a table of 210 questions with the outcome that the standard demands. 187 are right now. 14 of the others need floating-point numbers, and 9 need modules.
- **A second system.** Random programs run here and in the textbook's own machine, and all answers, the output and the error have to be the same. They contain the new predicates now. In the last round 146 programs were compared on WebAssembly without a difference. For four more the reference did not reach an end.
- **A collection at every call.** In this mode the collector runs at each call and overwrites everything that it gives up. A cell that a built-in predicate still needs and the collector does not know about is wrong at once.
- **Planted mistakes.** Eleven mistakes were put into a copy of the compiler, one at a time, and the tests ran on the copy. Section 9.2 has the result.

### 9.2 Eleven planted mistakes

The mistakes were planted where the argument for the code is subtle: room, names and order. At the first attempt the tests saw five of the eleven. A sixth never ran: the compiler's own check of its intermediate code refused the copy. Planted in a form that compiles, it is seen by a question that was already there. The other five are more instructive.

| Planted mistake | Why no test saw it |
|---|---|
| `term_variables/2` does not ask for room | The largest list of variables in a test had 255 elements, and that fits into what a clause may write anyway. |
| A new functor is not entered into the chain of its name | A test made one functor from a new name, but never the same one twice. The second one would have been different from the first. |
| The row of a new atom has no function | A test called a new name with an argument. That uses the row of the functor, not the one of the atom. |
| A list is less than every structure | In all comparisons of a list with a structure, the list happened to be the smaller one. |
| The second test of the distance between trail and work stack is left out | Nothing can go wrong. The test at each push is sufficient, because a walk makes at most one entry on the trail before it takes a larger entry from the work stack. |

The first four needed one or two more questions each, and the tests see them now. For the first one, two attempts were necessary: with 40,000 variables the lists still happened to fit between two collections, with 50,000 they do not. The last one is a test that the program does not need. It was taken out afterwards, and the argument stands in the code.

The tests had executed all five places. That a line runs in a test does not say that the test would notice a mistake in it.

### 9.3 Both had the same mistake

While this work was going on, a review of the previous pull request found that the reader changed a name. The text `'a""b'` was read as the name `a"b`. In a quoted name, two quotation marks stand for one only if they are the kind that surrounds the name. The reader treated both kinds alike.

There was a test that compares this reader with the reader of the textbook, on 4000 texts with random changes. It could not see this. The reader had been written after the model of the textbook's reader, and the textbook had the same mistake. A comparison with the original finds where a port differs. It says nothing about what both have in common. The new test does not use the textbook. It writes all 341 names of up to four characters from `'`, `"`, `\` and `a`, reads each one again, and expects the same name.

The same test of 4000 texts found another mistake at the end, this time in the textbook alone. For `0'\q`, an invalid escape in a character, the textbook reported a missing value instead of a mistake in the text. Nobody had looked for it. A changed table had shifted the random numbers, and one of the new texts had this form.

### 9.4 Slower, and still the same code

A program that uses no built-in predicate should not become slower. Seven classic programs were measured on a reserved processor, before and after this ticket. Five of them are within 3% on both targets, or faster. Two are not:

| Program | Native | WebAssembly |
|---|---:|---:|
| `tak`, a recursion with subtractions | 1.08 | 1.20 |
| symbolic derivatives | 0.97 | 1.13 |

`tak` took 20% longer on WebAssembly. Its predicate was compared in the compiler's intermediate language, before and after: 392 lines, and the only difference is the number of another function. For the derivatives it is the same. The processor's counter also shows no additional work:

| Program | Instructions, native | Instructions, WebAssembly |
|---|---:|---:|
| `tak` | 0.970 | 0.985 |
| symbolic derivatives | 0.969 | 0.954 |

Both programs execute fewer instructions than before and need more time. What did change is the order of the functions in the module, because the functions behind them were written anew. My explanation is that their place in memory is less favourable now. The previous report has an experiment in which the place of a function alone changed the time of native code by 3%. For a difference of 20% this is a guess, and I have not tested it. The two tables together say something that is certain: the program does not do more work. So this time is no argument for or against the design of the built-in predicates.

### 9.5 A mark of the library that a program could write

*Added after the merge.* The review of [pull request #144](https://github.com/go-go-golems/compiler-toolkit/pull/144) found a mistake in `bagof/3` that all four sources of truth had missed. Here two facts have different keys. In the first key, the first argument is unknown and the second is the term `'$v'(0)`. In the second key, both arguments are the same unknown value:

```prolog
key(1, f(_, '$v'(0))).
key(2, f(A, A)).

?- bagof(X, key(X, K), L).
```

```text
before:  K = f('$v'(0),'$v'(0)), L = [1,2]
after:   K = f(_A,'$v'(0)), L = [1] ; K = f(_A,_A), L = [2]
```

The old answer put both facts into one group, with a key that no fact has. If the program writes `v(0)` in place of `'$v'(0)`, the old code gives two groups, as it should.

Two solutions belong to the same group if their keys are equal up to the names of their variables. To find that out, the library gave the variables of both keys marks, in the order in which they occur: `'$v'(0)`, `'$v'(1)` and so on. If the marked keys were equal, the keys were the same. This is right as long as nobody else uses these marks. The first key became `f('$v'(0), '$v'(0))`, because its variable got a mark that already stood beside it. The second became the same.

By Section 8, the helpers of the library have names that begin with `$`, and a program cannot define them. That rule protects the names of predicates. The marks are data, and data comes from the program. A quoted name may contain any character.

The correction needs no marks. It binds the variables of one key to those of the other, in pairs, and then asks whether the keys are identical:

```prolog
'$renamed'(U, V) :- term_variables(U, X), term_variables(V, Y), X = Y, U == V.
```

If the lists of variables have different lengths, `X = Y` fails, and the keys are different. The binding is undone afterwards, because the call stands under a double negation. This works only because the two keys never share a variable, and `findall/3` guarantees that, since it copies every solution by itself.

The random programs could not find the mistake. They never contained `'$v'`, because their generator knew nothing about the inside of the library. The general question is worth asking for every value with a special meaning: **can the user's data contain it?** The new test has five keys, three of them with the old mark.

## 10. What is missing

- **Floating-point numbers and modules** are 23 rows of the table and separate packages. The directive `:- use_module(library(lists)).`, with which many programs begin, is refused as well, although the predicates on lists are there without it. Accepting it for the libraries that exist would be a small step.
- **A library that is compiled once** would take the second from programs that make names and call them.
- **`read/1` and files.** The pause of Section 7 works in the other direction as well: the program could ask the host for a term.
- **`op/3` as a goal** has no effect that a running program could use, because the program has been read completely by then. It is missing.
- **Names are never given back.** A program that makes millions of different names needs a larger table, which is an option.
- **Clauses that change**, `assertz/1` and `retract/1`, are part B of the ticket. The first word of a row, the function that runs a goal with this name, is where a predicate that begins to exist at run time can be entered.

## 11. Sources

- The design guide, with the interfaces and the rejected alternatives: [01-built-in-predicates-of-prolog-design-and-implementation-guide.md](https://github.com/go-go-golems/compiler-toolkit/blob/b216989fc2bbb745f275293f9a8d225abbacabc9/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/design-doc/01-built-in-predicates-of-prolog-design-and-implementation-guide.md)
- The library: [library.ts](https://github.com/go-go-golems/compiler-toolkit/blob/b216989fc2bbb745f275293f9a8d225abbacabc9/apps/prolog/src/library.ts). Names: [names.ts](https://github.com/go-go-golems/compiler-toolkit/blob/b216989fc2bbb745f275293f9a8d225abbacabc9/apps/prolog/src/names.ts). Walks through terms: [walk.ts](https://github.com/go-go-golems/compiler-toolkit/blob/b216989fc2bbb745f275293f9a8d225abbacabc9/apps/prolog/src/walk.ts). The table of goals in line: [direct.ts](https://github.com/go-go-golems/compiler-toolkit/blob/b216989fc2bbb745f275293f9a8d225abbacabc9/apps/prolog/src/direct.ts). The host's side of a run: [run.ts](https://github.com/go-go-golems/compiler-toolkit/blob/b216989fc2bbb745f275293f9a8d225abbacabc9/apps/prolog/src/run.ts).
- The scripts of the ticket, in [scripts/](https://github.com/go-go-golems/compiler-toolkit/tree/b216989fc2bbb745f275293f9a8d225abbacabc9/ttmp/2026/12/24/CTK-PROLOG-003--prolog-built-in-predicates-and-clauses-that-change/scripts): the listings and answers come from `06-report-values.mjs`, the sizes of Section 3 from `03-sizes.mjs`, the planted mistakes from `04-planted-mistakes.mjs`, times and instructions from `05-speed.ts`.
- Section 9.5: [a script](_assets/ctk-prolog-003-groups.mjs) runs both programs on the compiler before and after [7bd9e46](https://github.com/go-go-golems/compiler-toolkit/commit/7bd9e4601ae1ed3b55b5b37cd5e196720a9d4bca), and [its output](_assets/ctk-prolog-003-groups.txt) is stored beside it.
- The measured times: `sources/prolog-003-speed.md` and `sources/05-instructions.txt` in the ticket.
