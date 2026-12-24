---
title: "What a Prolog compiler needs when a goal can be a term"
aliases:
  - CTK-PROLOG-001 report
  - Goals as terms in a compiled Prolog
tags: [project, project-report, compiler-toolkit, compilers, prolog, logic-programming, webassembly, testing]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/logic-002
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/141
tickets: [CTK-PROLOG-001, CTK-LOGIC-002]
revision: "904e07a2ad2980b4fdfb0a53741ad91797815bd5"
---

# What a Prolog compiler needs when a goal can be a term

A Prolog program contains the call `likes(bob, X)`. The compiler reads the name `likes`, counts two arguments, and emits a jump to the function that it has made for `likes` with two arguments. Another program contains `call(G, X)`. When that line runs, the variable `G` holds the value `likes(bob)`, and the program wants the same call as before. This time the line itself says nothing about which function to enter or how many arguments it takes. The value could contain several calls. It could contain the operator that discards alternatives. It could be the number 7, which cannot be called at all.

The Prolog compiler in [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) used to refuse the second program. It now runs it on an interpreter, as WebAssembly, as x86-64 machine code, and as RISC-V code on an emulator, with the same answers in the same order. On a laptop, one step of a loop that calls `p(N)` directly takes 4.7 ns as WebAssembly. If the step builds the value `p(N)` and calls that, it takes 20.9 ns. The seven benchmark programs, which never do this, became 5 to 12 bytes longer.

This report explains what has to exist between a value and the call that it describes. It also describes a mistake in the design that more than 2,000 randomly generated test programs did not show, and an experiment that explains why.

> [!summary] The argument in four steps
> - Every call, return and failure of a compiled Prolog program is a jump that leaves nothing on the host's stack. All state is in linear memory. A position in the search is therefore an address, and an address can be passed to other code as a value.
> - A goal that arrives as a value is checked and converted as a whole, at the moment of the call and before any part of it runs. What its variables contain at that moment decides what it means.
> - A table in memory leads from a name to a function. The names that occur in the program decide which functions have to exist.
> - Random tests only find what their generator produces. With the mistake put back, today's generator exposes it in 49 of 1,986 programs. The generator from before the mistake was known exposes it in none of 1,988.

The report covers ticket `CTK-PROLOG-001`, part of [compiler-toolkit #141](https://github.com/go-go-golems/compiler-toolkit/pull/141), at [revision 904e07a](https://github.com/go-go-golems/compiler-toolkit/tree/904e07a2ad2980b4fdfb0a53741ad91797815bd5). You need to be able to read program code. Prolog, and the repository's intermediate language Mid, are introduced where they are needed. All addresses, traces and memory contents of the example were printed by [a script that runs the finished code](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/scripts/15-report-values.ts), and [its output](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/sources/07-report-values.txt) is committed. Times come from two machines, and the text says which: the laptop has an Intel Core i7-1165G7 and was in use, and the timing machine has an AMD Ryzen 9 3950X with one CPU reserved for the measurement.

## 1. What a goal means

One program serves as the example throughout.

```prolog
:- op(700, xfx, likes).
ann likes tea.
bob likes milk.
bob likes tea.
first(G, X) :- ( call(G, X), ! ; X = none ).
```

### 1.1 Terms and clauses

Prolog has one kind of data, the **term**. A term is a constant, a variable or a structure. `bob` and `7` are constants, and a constant that is a name is called an **atom**. A word with a capital letter, such as `X`, is a **variable**: a place for a term that is not known yet. A **structure** has a name and arguments, as in `likes(bob, tea)`. The number of arguments belongs to its identity, so one writes `likes/2` for the name `likes` with two arguments. `likes/1` is something else.

The first line of the program declares `likes` as an operator. From then on `ann likes tea` is another way to write the structure `likes(ann, tea)`. The comma, the semicolon, `=` and `:-` are operators too, and they are declared from the start. Without operators the last line reads

```text
first(G,X) :- ;(','(call(G,X),!),=(X,none)).
```

and is made of the same three kinds of terms as everything else. This is the property that the report is about. Code and data have the same form, so a piece of code can be the value of a variable.

Each of the last four lines is a **clause**. The first three are facts. The fourth is a rule: the part before `:-`, its **head**, holds if the part behind it, its **body**, holds. The parts of a body are called **goals**. All clauses for the same name and number of arguments form a **predicate**. The program defines two, `likes/2` and `first/2`.

### 1.2 Queries and backtracking

A program runs when somebody asks a **query**, which is a body without a head. `Who likes tea` asks for values of `Who` that make the goal hold. The machine takes the clauses of `likes/2` in the order of the text and tries to make their heads equal to the goal. It may give values to variables for that. This operation is **unification**, and giving a value to a variable is **binding** it.

| Step | Clause | What unification does | Result |
|---|---|---|---|
| 1 | `ann likes tea` | binds `Who` to `ann`; `tea` equals `tea` | answer `Who = ann`, two clauses are left |
| 2 | `bob likes milk` | binds `Who` to `bob`; `milk` differs from `tea` | failure, one clause is left |
| 3 | `bob likes tea` | binds `Who` to `bob`; `tea` equals `tea` | answer `Who = bob`, no clause is left |
| 4 | | | no more answers |

Between step 1 and step 2, and again between steps 2 and 3, the variable `Who` has to become unbound again. The record that makes this possible is a **choice point**. It is made when a predicate is entered with more than one clause to try, and it says which clauses are left and what the state was. When a goal **fails**, the machine goes back to the newest choice point, undoes all bindings that were made since, and continues with the next clause. This is **backtracking**. Step 2 begins in the same way as step 3: a user who asks for another answer makes the finished run fail.

### 1.3 The cut

`first(G, X)` runs the goal `G` with `X` as one more argument and keeps the first answer. If there is none, `X` becomes `none`. The semicolon separates two alternatives. `first(likes(bob), X)` calls `likes(bob, X)`, which binds `X` to `milk`. At this point two things are still open: the clause `bob likes tea`, and the alternative `X = none`. Without the `!`, the query would have three answers:

```text
X = milk ; X = tea ; X = none
```

The `!` is the **cut**. It removes every choice point that was made since the clause around it was entered. Here that is the one of `likes/2`, the one of the semicolon, and one for further clauses of `first/2` if there were any. The choice points that existed before `first/2` was called stay. The newest of those is the **barrier** of the clause. A cut makes the barrier the newest choice point again, and the query has the single answer `X = milk`.

The words "the clause around it" need an addition for goals that arrive as values. The value of `G` may contain a cut as well, for example `( likes(bob, X), ! )`. The ISO standard says that such a cut is local: it removes choice points made since the `call` began, and nothing outside of it. Otherwise the caller could not know what its call of an unknown value does to its own alternatives.

## 2. State without a stack

### 2.1 Why a return cannot be a return

In most compiled languages a call creates an activation on the machine's stack, and the return removes it. Prolog breaks this pattern. When `likes/2` has found `X = milk`, it is done from the viewpoint of `first/2`, which goes on with the goal behind the call. A later failure has to continue inside the same execution of `likes/2`, with its third clause. An activation that was removed at the return would be missing then.

The compiler avoids the problem by not using the stack for Prolog calls. It translates to **Mid**, an intermediate language shared by all compilers of the repository. A Mid program consists of functions over 32-bit and 64-bit numbers, a linear memory, global variables and a table of functions. This is the vocabulary of WebAssembly. Mid also has a **tail call**: a jump to another function that gives up the activation of the current one. In a compiled Prolog program every transfer is of this kind.

| Event | Implementation |
|---|---|
| Call a predicate | Tail call to its function, with the arguments as parameters |
| Return from a predicate | Tail call to the function whose table number is in the global `cp`, the **continuation** |
| Fail | Tail call to the function whose table number is in the newest choice point |
| Report an answer | An ordinary return of the number 1 |

The last line follows from the others. Because no activation of an earlier goal exists, an ordinary `return` goes straight to the host that started the run, from any place in the program. Section 6 uses the same property for errors.

```mermaid
flowchart LR
  H["host: start() or redo()"]
  P["entry of a predicate"]
  K["rest of a clause behind a call"]
  R["clauses that are left for a choice point"]
  A["back to the host: 1 for an answer"]
  H -->|start| P
  P -->|"call"| P
  P -->|"return, through cp"| K
  K -->|"call"| P
  P -->|"failure"| R
  K -->|"failure"| R
  R -->|"call"| P
  K -->|"nothing left to do"| A
  H -->|"redo: make the run fail"| R
```

The boxes in the middle are the three kinds of functions that the compiler makes from clauses. A predicate has one **entry**. A clause has one function for the code behind each of its calls. A choice point has a function that tries the clauses that are left. The three clauses of `likes/2` become four functions, because the compiler looks at the first argument at entry and prepares the lists of clauses that can be left:

```text
likes/2              the entry
likes/2 or 2,3 #0    clauses 2 and 3 are left; the call had an unbound first argument
likes/2 or 3 #1      clause 3 is left; the call had bob as its first argument
likes/2 or 3 #2      clause 3 is left; the call had an unbound first argument
```

### 2.2 Cells

A term is stored in 32-bit words called **cells**. The two lowest bits of a cell, its tag, say what it is.

| Low bits | Name | Contents |
|---|---|---|
| `00` | REF | The address of another cell. An unbound variable contains its own address. |
| `01` | STR | The address of a structure: a cell for name and number of arguments, then the arguments. |
| `10` | LIS | The address of the two cells of a list element. |
| `11` | constant | Two more bits distinguish an atom, an integer of 28 bits, and the first cell of a structure. |

Names are numbered when the program is compiled. In the query `first(likes(bob), X)`, the atom `bob` has number 1 and the cell `1 << 4 | 0011`, which is 19. A structure's first cell contains the number of the name with its number of arguments, and that number of arguments once more. `likes/2` has number 28 here, and its cell is `(28 << 8 | 2) << 4 | 1011`, which is 114,731. The numbers belong to one compiled query. In another query `bob` may have another one.

### 2.3 Areas

Linear memory is divided into areas with fixed beginnings. For the query `first(likes(bob), X)` and the default sizes they are:

| Area | Begins at | Contents |
|---|---:|---|
| first page | 0 | a few words at fixed addresses, such as the term of an error at 16 |
| symbol table | 65,536 | one row for each name with a number of arguments (Section 5) |
| heap | 1,114,112 | terms |
| environments | 68,222,976 | variables of clauses that are still needed after a call |
| choice points | 85,000,192 | choice points |
| trail | 101,777,408 | addresses of variables to reset |
| end | 110,166,016 | |

The machine has a few registers, which are Mid globals: `b` is the newest choice point, `e` the newest environment, `cp` the continuation, `tr` the top of the trail. The top of the heap is a register too, but it travels as the first argument from function to function.

An **environment** is a record for one use of a clause. It has the variables that are still needed after a call, the address of the environment before it, and the continuation with which the clause was entered, because the calls in the clause change `cp`. A clause that ends with its first call needs none.

The **trail** makes undoing possible. If a variable is bound that is older than the newest choice point, its address is written to the trail. A failure resets the variables that were noted since the choice point was made. Younger variables need no note, because the part of the heap in which they lie is given up as a whole.

### 2.4 The first query in memory

The compiler can make every function note itself and the registers when it is entered. This is the trace of `Who likes tea`, with both answers. E, B and the heap are in words from the beginning of their areas, and the trail is its length.

| Function | E | CP | B | Trail | Heap |
|---|---:|---|---:|---:|---:|
| `$query/1` | 0 | `$answer` | 0 | 0 | 1 |
| `likes/2` | 0 | `$answer` | 0 | 0 | 1 |
| *the host receives `Who = ann` and asks for another answer* | | | | | |
| `likes/2 or 2,3 #0` | 0 | `$answer` | 8 | 1 | 1 |
| `likes/2 or 3 #2` | 0 | `$answer` | 8 | 1 | 1 |
| *the host receives `Who = bob`* | | | | | |

`$query/1` is the query itself, compiled as a clause whose arguments are the query's variables. The continuation `$answer` is a function that returns 1. The heap has one word at the beginning, the variable `Who`.

On entry, `likes/2` finds that its first argument is unbound, so all three clauses are possible. It writes a choice point. Word 0 of the area already has one, which the start of the run has put there and which stands for "no more answers". The new one is at word 8, behind its two arguments. A function is stored as its number in the function table:

| Word | Contents | Meaning |
|---:|---|---|
| 6 | atom `tea` | second argument |
| 7 | REF to word 0 of the heap | first argument, `Who` |
| 8 | number of `likes/2 or 2,3 #0` | the function that goes on |
| 9 | word 0 of the environments | E |
| 10 | number of `$answer` | CP |
| 11 | word 0 of the trail | length of the trail |
| 12 | word 1 of the heap | top of the heap |
| 13 | word 2 of the environments | the first free word of that area |

Then the first clause binds `Who`. The variable is at word 0 of the heap and the choice point says that everything below word 1 is older, so the address goes to the trail. The program returns 1, and the host reads word 0 of the heap: `ann`.

To get another answer the host calls `redo`, which jumps to the function in word 8. That function resets `Who`, loads the arguments from words 6 and 7, notes that clause 3 is left, and tries clause 2. `milk` differs from `tea`, so it jumps to the function that is now in word 8. This one tries the last clause. Because nothing is left after it, it first gives up the choice point, and B is 0 again when the second answer arrives. The next `redo` finds the choice point at word 0, whose function returns 0.

## 3. A cut needs a target

A clause without a semicolon can keep its barrier in a local value. The entry reads the register `b` before it makes a choice point of its own, and a cut writes that value back. In `first/2` this is not enough. The two sides of the semicolon are alternatives, and alternatives are what predicates with several clauses are for. So the compiler turns the semicolon into a predicate with two clauses:

```text
first(G,X)   :- '$barrier'(B), '$or1'(G,X,B).
'$or1'(G,X,B) :- call(G,X), '$cut'(B).
'$or1'(G,X,B) :- X = none.
```

The cut has moved into another predicate, and the barrier of `$or1` is in general not the one it needs. If `first/2` had a second clause, or a goal in front of the semicolon, their choice points would exist before `$or1` is entered. A cut to the barrier of `$or1` would leave them in place, and the cut in the text has to remove them. (In the example the two barriers are the same choice point, since `first/2` has neither.) So the barrier of `first/2` has to travel from `first/2` to the cut, and on its way it has to survive the call of an unknown goal, with any number of failures inside.

Arguments of a predicate have exactly this property. They are stored in the environment if a clause needs them after a call, and in the choice point if another clause may need them. So the barrier becomes an argument. `'$barrier'(B)` gives `B` the barrier of the clause, and `'$cut'(B)` cuts back to `B`. Names that begin with `$` are refused in programs, so only the compiler can write these goals.

An argument must be a cell, and an address of a choice point is not one. It is a multiple of 4, so its two lowest bits are 0 and it would look like a REF. The compiler therefore stores it as an integer. The areas together are smaller than 2^30 bytes, so an address divided by 4 fits into the 28 bits of an integer cell:

```text
boxed(address)  = address << 2 | 0111          0111 is the tag of an integer
unboxed(cell)   = (cell >> 2) & ~3
```

When `first/2` is entered in the example, the newest choice point is the one at the beginning of the area, at address 85,000,192. The cell for it is 85,000,192 · 4 + 7 = 340,000,775. This number is found twice in memory after the run. It is in word 6 of the choice points, as the third argument of `$or1/3`, and in word 2 of the environments, because the first clause of `$or1/3` needs it after its call.

To the rest of the machine a barrier is an ordinary integer. This will matter when a garbage collector is added. A collector moves terms and corrects all addresses of terms, and it leaves integers alone.

**Is it safe to jump back to an address that was noted earlier?** `$cut` tests nothing. It is correct because the choice point at `B` cannot disappear while the clause that noted it is still running. A failure removes it only after everything newer has failed, and the clause is newer. Another cut cannot remove it either. Every cut that runs inside the clause, or inside anything that the clause calls, has a barrier that was noted at the same time or later, so it stops at the same address or above.

Some cuts in the text of a clause do not reach the clause. In the if-then-else `( likes(bob, X), ! -> … ; … )` the goals in front of the arrow are the condition, and the cut belongs to it. The compiler begins such a condition with `'$newest'(B)`, which notes the choice point that is the newest at that moment, and gives this `B` to the cuts of the condition.

## 4. The call through a value, step by step

Here is the trace of `first(likes(bob), X)` up to its answer.

| | Function | E | CP | B | Trail | Heap |
|---:|---|---:|---|---:|---:|---:|
| 1 | `$query/1` | 0 | `$answer` | 0 | 0 | 1 |
| 2 | `first/2` | 0 | `$answer` | 0 | 0 | 3 |
| 3 | `$or1/3` | 0 | `$answer` | 0 | 0 | 3 |
| 4 | `call/2` | 3 | `$or1/3 1.1` | 9 | 0 | 3 |
| 5 | `call/1` | 3 | `$or1/3 1.1` | 9 | 0 | 6 |
| 6 | `$goal/2` | 3 | `$or1/3 1.1` | 9 | 0 | 9 |
| 7 | `likes/2` | 3 | `$or1/3 1.1` | 9 | 0 | 9 |
| 8 | `$or1/3 1.1` | 3 | `$or1/3 1.1` | 17 | 1 | 9 |

Lines 1 to 3 follow from the previous section. The query builds the value `likes(bob)` in two words of the heap. `first/2` notes its barrier and enters `$or1/3`. That predicate has two clauses, so it writes a choice point at word 9, behind three arguments. Its first clause needs `B` after the call, so it makes an environment, which is at words 2 to 4 of its area: the barrier, the environment before it, and the continuation `$answer`. E is 3, the second of these words. Then it sets the continuation to `$or1/3 1.1`, the code behind the first call of its first clause.

Lines 4 to 6 are three predicates of a small library that is compiled together with the program. `call/2` adds the argument, `call/1` checks the goal, and `$goal/2` runs it. The next section explains them. On line 7 the machine is in `likes/2`, with `bob` and `X` as its arguments and with the same registers that a direct call would have had. What remains of the indirect way is six words on the heap.

`likes/2` finds `bob` in its first argument, so clauses 2 and 3 are possible, and it writes a choice point at word 17. Clause 2 binds `X` to `milk`. Line 8 is the return. The code behind the call takes `B` from the environment and executes `$cut`, which sets the register `b` from word 17 to word 0. Both choice points are gone, although nothing was erased. The run returns 1, and when the host asks for another answer the result is 0.

## 5. From a value to a call

`call(likes(bob), X)` takes four steps. The value gets its additional argument. The resulting goal is checked and converted. If it consists of several goals, they are run in order. At last each single goal has to find its function.

```mermaid
flowchart TD
  C2["call/2: add X to likes(bob)"] --> C1["call/1: note the barrier"]
  C1 --> B["$body: check and convert the whole goal"]
  B -->|"a number in the place of a goal"| E["type error with the whole goal"]
  B -->|"converted goal"| G{"$goal: which functor?"}
  G -->|"comma, semicolon, arrow"| G2["$goal for the parts, with the same barrier"]
  G2 --> G
  G -->|"!"| CUT["cut back to the barrier of call/1"]
  G -->|"anything else"| R["$run: row of the name, function in that row"]
  R --> S["likes/2 *: load the arguments"]
  S --> L["likes/2"]
```

### 5.1 The table of names

The first and the last step both need a way from a name to something else. The compiler writes a table into memory with one row for each name and number of arguments that occurs. A row has 16 bytes. Four of the 47 rows of the example follow. The functions with a star are explained below.

| Row | Name | Address | Function | Next row with this name | Cell |
|---:|---|---:|---|---|---:|
| 1 | `bob/0` | 65,552 | `$none/1 *` | | 19 |
| 29 | `likes/0` | 66,000 | `$none/1 *` | row 0 | 467 |
| 0 | `likes/1` | 65,536 | `$none/1 *` | row 28 | 27 |
| 28 | `likes/2` | 65,984 | `likes/2 *` | | 114,731 |

The number of the row is a part of the cell. For the cell 114,731 the address of the row is computed by a shift, a multiplication by 16 and an addition. No search is needed.

**Adding an argument** uses the chain of rows. `call/2` has the value `likes(bob)`, whose first cell is 27. Its row leads to the row of the plain name, `likes/0`, where the chain of `likes` begins. The chain is followed until a row with 1 + 1 = 2 arguments is found. Row 28 is it, and its cell 114,731 becomes the first cell of the new structure. The old arguments are copied behind it, and then the new ones are written.

If the chain has no such row, the name does not occur with this number of arguments anywhere in the program. Then no such predicate can exist, and the result is a marked term that will raise the right error.

After the run, the heap contains this:

| Word | Cell | Meaning |
|---:|---:|---|
| 0 | 275 | atom `milk`: the variable `X` of the query, now bound |
| 1 | 27 | `likes/1`: the value that the query passes |
| 2 | 19 | atom `bob` |
| 3 | 114,731 | `likes/2`: made by `call/2` |
| 4 | 19 | atom `bob`, copied |
| 5 | 1,114,112 | REF to word 0: `X` |
| 6 | 1,114,125 | STR of word 3: the goal after its check |
| 7, 8 | | taken for the case of an error, never written |

**Finding the function** uses the first word of the row. All functions with a star have the same parameter, the top of the heap. `likes/2 *` loads the two arguments out of the structure and jumps to `likes/2`. One indirect jump reaches any predicate in this way, whatever its number of arguments is.

A name that has no predicate gets the function `$none/1 *`, which raises the error "this procedure does not exist". So the call does not have to ask first whether there is a predicate. The question is answered by the table.

### 5.2 The whole goal is checked before any of it runs

A goal that arrives as a value may be a conjunction, such as `(likes(bob, X), fail, 1)`. The number 1 cannot be a goal. `fail` always fails, so an implementation that takes one goal after the other would never reach the 1 and would answer "no". The standard asks for a type error that contains the whole goal. The finished code gives

```text
error: type_error(callable,(bob likes _A,fail,1))
```

The name `_A` stands for an unbound variable. `X` has no value in the error, which shows that `likes(bob, X)` did not run either.

The check is the function `$body`. It walks through the value and looks into three structures, the comma, the semicolon and the arrow `->` of if-then-else. These are the ones that the standard converts part by part. Everything else is a single goal.

```text
body(x):
  follow references from x
  an unbound variable    ->  the goal call(x)
  a number               ->  not a goal: the whole call is a type error
  A , B    A ; B    A -> B
                         ->  a new structure of the same kind, with body(A) and body(B)
  anything else          ->  x
```

It checks and converts in the same walk. The conversion concerns variables, and they are the subject of the next section.

### 5.3 The moment at which a variable is decided

Put a cut into a variable and use the variable as a goal. There are several ways to write this, and they do not mean the same. All outcomes in the table are those of the finished code on all four engines, and of the independent implementation that serves as the reference.

| | Query | Outcome |
|---:|---|---|
| 1 | `C = !, call((likes(bob, X), C))` | `X = milk` |
| 2 | `call((likes(bob, X), C = !, C))` | `X = milk`, then `X = tea` |
| 3 | `likes(bob, X), C = !, C` | `X = milk`, then `X = tea` |
| 4 | `C = 1, call((likes(bob, X), C))` | type error with the goal `(bob likes _A, 1)` |
| 5 | `call((likes(bob, X), C))` | instantiation error |
| 6 | `call((fail, C))` | no |

The rule behind the table has two parts. A value becomes a goal at one moment, and what its variables contain at this moment is a part of the goal. A variable that is unbound at this moment becomes `call` of the variable.

In line 1 the variable contains the cut when `call` begins. The converted goal is `likes(bob, X), !`. The cut stands in the same goal as `likes(bob, X)`, and it removes the choice point of `likes/2`.

In line 2 the variable is unbound when `call` begins, so the converted goal is `likes(bob, X), C = !, call(C)`. When the third part runs, `C` contains a cut, but now the cut is inside a `call` of its own. It is local to that call and removes nothing of `likes/2`. Both answers arrive.

Line 3 has the same outcome for a related reason. The body of a clause or a query becomes a goal when the program is read, and at that time the variable `C` is unbound. Its last goal is `call(C)`, whatever `C` contains later.

Lines 4 to 6 show the same rule at work for errors. In line 4 the number is there at the moment of the check, so nothing runs. In line 5 the variable is legal at the check and becomes `call(C)`. `likes(bob, X)` runs, and then `call(C)` finds no value. In line 6 `call(C)` is never reached.

This rule restricts the compiler. Suppose the program itself contains `call((likes(bob, X), C))`. The structure of the argument is known, and it is tempting to compile it as `likes(bob, X), call(C)`, without building a term. That is right if `C` is unbound at that time or contains an ordinary goal. It is wrong if `C` contains a cut or a number: line 1 would get the two answers of line 3. The same is true for `once`, which keeps the first answer of its goal, and for `\+`, which succeeds if its goal has no answer. A goal inside `call`, `once` or `\+` may be expanded only if it is **closed**, which means that no variable stands in the place of a goal. The first design did not have this condition. Section 9 returns to it.

The condition of an if-then-else has the opposite rule. In `( likes(bob, X), C -> … ; … )` the parts of the condition belong to the text of the clause, so a variable among them is `call(C)` for good. Two cases that look alike have to be treated differently.

### 5.4 Running the converted goal

The walk through the converted goal is written in Prolog and compiled with the program. This is the main part of [the library](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/library.ts):

```prolog
call(G) :- nonvar(G), !, '$barrier'(B), '$body'(H, G), '$goal'(H, B).
call(_) :- throw(error(instantiation_error, _)).

'$goal'(!, B) :- !, '$cut'(B).
'$goal'((X , Y), B) :- !, '$goal'(X, B), '$goal'(Y, B).
'$goal'((X ; Y), B) :- !, '$or'(X, Y, B).
'$goal'((C -> T), B) :- !, '$once'(C), '$goal'(T, B).
'$goal'('$unknown'(I), _) :- !, throw(error(existence_error(procedure, I), _)).
'$goal'('$wrong'(G), _) :- !, throw(error(type_error(callable, G), _)).
'$goal'(G, _) :- '$run'(G).

'$once'(C) :- '$barrier'(B), '$goal'(C, B), !.
```

`nonvar(G)` succeeds if `G` has a value. The predicate `$or`, which is not shown, has one clause for each side of a semicolon and a special one for if-then-else.

Barriers as values make this short. `call/1` notes its own barrier and passes it down. A cut anywhere in the goal receives this `B` and goes back to the state in which `call/1` was entered, so it is local to the call. The condition of an arrow gets a new barrier from `$once`, because its cuts are local to the condition.

`$goal/2` has seven clauses, and a call to it leaves no choice point. The entry of a predicate looks at the first argument before it makes one. For `likes(bob, X)` only the last clause is possible, and for a comma only the second one and the last one, where the cut stands directly behind the head. The compiler carries out a cut in this position without writing a choice point first.

The check in `$body` could have been written in Prolog as well, and the first version of a prototype did that. Moving the check into a function written directly in Mid reduced the time for a call of a conjunction with two goals from 120.8 to 78.4 ns as WebAssembly, and what the library adds to a small program from 12.2 to 5.3 KB. These two pairs were measured with the prototype on the laptop under load. They serve to compare the two versions, and Section 10 has the times of the finished code.

## 6. An error leaves through a return

`first(hates(bob), X)` calls a predicate that does not exist. The trace begins as before and ends differently:

| Function | E | CP | B | Trail | Heap |
|---|---:|---|---:|---:|---:|
| `call/2` | 3 | `$or1/3 1.1` | 9 | 0 | 3 |
| `call/1` | 3 | `$or1/3 1.1` | 9 | 0 | 8 |
| `$goal/2` | 3 | `$or1/3 1.1` | 9 | 0 | 11 |
| `throw/1` | 3 | `$or1/3 1.1` | 9 | 0 | 17 |

`call/2` follows the chain of the name `hates` and finds no row with two arguments. It makes the term `'$unknown'(hates/2)` instead of a goal. `$goal/2` has a clause for it, which calls `throw/1` with an error term.

In a language with a stack, an exception has to remove the activations between the place of the error and the handler. Here there are none. `throw/1` ends the run like this:

```text
write the cell of the error term to address 16
save the top of the heap
set b to the choice point at the beginning of its area
return 2
```

The number goes to the host, which already receives 1 for an answer and 0 for the end. For 2 it reads the word at address 16. In the example that word is 1,114,157, a STR of word 11 of the heap, and the term there is `error(existence_error(procedure,hates/2),_A)`. The host throws a JavaScript exception that has the term, and the answers that were found before the error.

Setting `b` gives a defined meaning to the next call. After an error, `redo` finds the choice point that stands for "no more answers" and returns 0. `start` sets all registers and begins again. In the example the results are 2, then 0, then 2 after a new start.

Because the search is interrupted at one definite place, everything in front of it has happened. The query `X = 1 ; throw(done) ; X = 2` gives the answer `X = 1`, then the error `done`. The third alternative is never tried.

A call in the program to a predicate that does not exist is treated in the same way. The program compiles, and the call raises the error when it is reached, because the standard makes this an error of the run. The compiler reports the names of such predicates, so that a tool can warn.

## 7. Names decide what is compiled

A library costs space if it is always there, and a goal that is known only at run time could name any predicate. The compiler has to decide which functions a query needs.

It begins with the query and follows the calls. Each predicate that is reached is compiled, and its calls are followed in turn. For `Who likes tea` this gives two predicates, the query itself and `likes/2`. The result is 14 functions with 2,540 bytes of WebAssembly. `first/2` is not among them, and neither is any part of the library.

When the walk reaches `$run`, calls are no longer enough, since `$run` can call whatever a term names. The first solution was to compile every predicate of the program and the library from this point on. In the prototype this gave 215 functions and 59,813 bytes for a text with all seven benchmark programs, although the query used one of them.

A better criterion follows from a property of the system as it is today: nothing creates a new name at run time. A term that `$run` receives consists of names that occur in some term of the compiled clauses. So a predicate can be reached through a term only if its name occurs there as data. Its number of arguments may differ from the number in the text, since `call/2` to `call/8` add some. The program contains `likes(bob)` with one argument and calls `likes/2`. The criterion is therefore the name without the number.

| Query | Predicates | Callable through a term | Functions | WebAssembly |
|---|---:|---|---:|---:|
| `Who likes tea` | 2 | none | 14 | 2,540 bytes |
| `first(likes(bob), X)` | 12 | `likes/2`, `call/1`, `$none/1` | 41 | 8,459 bytes |

`first/2` is compiled for the second query, since the query calls it, but it cannot be called through a term, because `first` never occurs as data. For the text with seven programs, names as the criterion reduced the prototype's result from 215 functions to 51, and moving the check into Mid reduced it to 37. The finished code has 37 functions as well, with 9,039 bytes.

Names that begin with `$` are never offered. The cell of a term `'$cut'(5)` can exist, because a quoted atom may contain any characters. Calling it raises the error for an unknown procedure. Without this rule, a program could set the register `b` to an arbitrary address.

The criterion depends on its premise. Many Prolog systems have a predicate such as `atom_codes/2`, which makes a name out of characters. When it is added here, a program can compute the name of a predicate that occurs nowhere as data. A program that uses it will then need all predicates.

## 8. Text in, four engines out

### 8.1 Reading and writing

The example needs a reader that can change while it reads. The first line declares an operator, and the second line cannot be read without it. So the reader works clause by clause. It splits a clause into tokens, 22 for the last line with its period, applies the operators that are known at this point, and executes directives such as `op` before it reads on.

An operator has a priority between 1 and 1200, and a larger number binds less tightly. In the last line `:-` has 1200, the semicolon 1100, the comma 1000 and `=` 700. That is why the body is a semicolon whose left side is a comma. Each clause keeps its line and column, and an error in the text is reported with its position.

The writer is the inverse, and it has to know the same operators. It prints `bob likes milk` for `likes(bob, milk)`, puts brackets where the priorities ask for them and quotes where a name needs them. The text of an answer can be read as a goal again. In the program this is one call for each direction:

```ts
import { prolog } from '@go-go-golems/ctk-prolog';

const program = prolog.open(text);
for (const answer of program.query('Who likes tea')) console.log(String(answer));
// Who = ann
// Who = bob
```

`query` compiles the program when the first answer is asked for, and each further answer is searched when it is asked for.

### 8.2 One program, four ways to run it

A compiled program is a Mid program. An engine makes it runnable, and all engines have the same few functions: `start` and `redo`, which return 0, 1 or 2, and access to the memory in which the answer stands.

| Engine | Runs the program as | Purpose |
|---|---|---|
| `mid` | Mid, in an interpreter | to find out whether the program or a backend is wrong |
| `wasm` | WebAssembly in Node | the default |
| `native` | machine code | speed |
| `rv32` | RISC-V code on an emulator | testing the code for the ESP32-P4, a small processor |

The trace of the example is the same on `mid`, `wasm` and `native`, with and without Mid's optimizer. A test compares it line by line. Sixteen queries on the example program, among them all of Section 5.3, have the same outcomes on all four engines.

### 8.3 Nine arguments for eight registers

The first test of a goal as a term on RISC-V did not compile:

```text
call/8 *: a tail call on RV32 passes its arguments in registers, and these do not fit
```

The calling convention of this backend passes eight arguments in registers. An ordinary call puts further arguments on the stack, into the activation of the caller. A tail call gives this activation up, so there is no place for them. `call/8` has eight arguments, and the top of the heap makes nine. `call/8` is compiled as soon as a program uses the name `call` inside a value, so such programs were refused. So was every program with a predicate of eight or more arguments, which nobody had tried.

Three solutions were considered. The top of the heap could move from the arguments to a global on RISC-V. That solves the case of eight arguments and no other. The backend could learn tail calls with arguments on the stack, which needs a new calling convention. The third solution was built: the caller writes the arguments behind the seventh to fixed words of the first page of memory, and the entry of the predicate loads them.

Fixed words look dangerous, because the next call will overwrite them. They are safe because nothing can happen between the two sides. The caller stores and jumps, and the entry loads before it does anything else, including the test for the end of the heap at which a garbage collection will be possible later. After that the arguments are ordinary values again, and a clause that needs one after a call keeps it in its environment like any other.

All engines use this path, so that one form of the code is tested everywhere. On the laptop, one step of a loop with 6 to 12 arguments took 3.8 to 4.2 ns as WebAssembly before the change and 4.2 to 4.5 ns after it. The same difference appeared for 6 arguments, where the code did not change, so these measurements show no cost.

The emulator can count cycles with a model of the ESP32-P4's processor. The query `first(likes(bob), X)` takes 9,716 cycles to its answer in the first run, when the caches of the model are empty, and 702 in each of the next two. Its code has 17,344 bytes. These numbers come from the model. The program was not run on a board.

## 9. Testing, and what a generator does not produce

### 9.1 What the tests compare

The repository contains [a textbook on logic engines](https://github.com/go-go-golems/compiler-toolkit/tree/904e07a2ad2980b4fdfb0a53741ad91797815bd5/logic/textbook) with its own implementations of Prolog, written in JavaScript for clarity. One of them is a complete small system, which serves as the reference. It interprets clauses, and it shares no code with the compiler described here. The compiler's reader and writer are an exception to the independence: they follow those of the textbook. For them the table of questions below is the better evidence, because its outcomes come from the standard.

| Evidence | Result |
|---|---|
| The app's own tests, with the toolkit's internal checks off and on | 82 of 82 in both modes, on the laptop |
| The checks on the RISC-V emulator, among them 50 random programs with goals as terms | 11 of 11 |
| Random programs with goals as terms against the reference | 2,843 of 2,850 agree; the other seven cannot be compared |
| The textbook's table of questions with outcomes from the standard | 114 of 210 |
| Goals written by hand from the standard for the review, on `mid`, `wasm` and `native` | 54 goals with a stated outcome, no difference |

Of the 2,850 random programs, 2,100 ran before the last changes to the compiler and 750 on the final code. A program cannot be compared if the reference finds no end within its limit, or if an answer contains itself, as `X` does after `X = f(X)`. The random programs contain cuts in every position, goals in variables, `call` with additional arguments, unknown predicates and `throw`. The comparison covers all answers in their order, up to 30, and the error at the end.

The table with 210 questions covers the whole language. Of the 96 that are not answered as expected yet, 17 need the handling of errors inside a program or `findall/3`, 56 need more built-in predicates, 14 need floating-point numbers and 9 need modules. The test lists them by name and also fails if one of them is answered correctly and still on the list.

The 54 goals written by hand are in [the script](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/05-iso-goals.mjs). It has four more, whose outcomes are printed for a person to judge. Two goals with long loops do not run on the interpreter.

### 9.2 A mistake that more than 2,000 programs did not show

The first design expanded `call(G)`, `once(G)` and `\+ G` whenever the structure of `G` was known in the text, even with a variable in the place of a goal. Section 5.3 explains why this is wrong. At the time it was not known to be wrong. A prototype was compared with a reference on more than 2,000 random programs, on three engines and with several seeds, and there was no difference. Then program 355 of another seed gave a different error than the reference.

Twelve goals written for this one case then showed the size of the mistake: 7 of them had a wrong outcome. `X = !, call((q(Y), X))` gave two answers instead of one. The design was corrected before the real implementation began.

There was a second finding. After the correction the prototype still differed from the reference for `G = 1, once((fail, G))`, and here the reference was wrong. At that time the reference was another implementation from the textbook, a machine that compiles clauses. It treats `once` and `\+` without the check of the whole goal. Two implementations with nearly the same gap had agreed with each other. Since then the comparison uses the textbook's complete system.

### 9.3 Putting the mistake back

How likely was it that random programs would show this mistake? [An experiment](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/scripts/16-what-a-generator-shows.ts) answers the question with the finished code. It copies the compiler, changes one line so that the mistake is back, runs random programs on the interpreter, and counts those that show it. It uses two generators. The first one is today's. In the second one the additions are removed that were made after the mistake was found. It is a reconstruction and not the original file.

| Generator | Seed | Compared | Differ from the complete system | First one | Differ from the earlier reference |
|---|---:|---:|---:|---:|---:|
| before | 91 | 993 | 0 | | 0 |
| before | 92 | 995 | 0 | | 0 |
| today | 91 | 992 | 24 | number 84 | 13 |
| today | 92 | 994 | 25 | number 31 | 11 |

With today's generator 49 of 1,986 programs show the mistake, about one in forty. With the older one, none of 1,988 does. If the programs are treated as independent samples, zero in 1,988 means with 95 percent confidence that fewer than one program in 660 shows it. The program that did show it, after more than 2,000 others, is consistent with that.

The older generator was not careless about this subject. It produced goals in variables, cuts, `call` and `once` in large numbers. What it almost never produced was their combination in the right order: first a variable receives a cut or a number, and then the same variable is a part of a larger goal inside `call`, `once` or `\+`. For a cut, the larger goal must also contain a call that leaves a choice point, or the cut has nothing to remove. Each piece was frequent. Only the combination distinguishes the wrong design from the right one.

The last column shows the influence of the reference. Compared with the earlier one, the same mistake appears in 24 programs instead of 49, since the two make a part of the mistake together. The two references differ from each other on 25 of the 1,986 programs of today's generator, and on none of the 1,988 of the older one. The generator that could not show the mistake in the compiler could not show the gap in the reference either.

### 9.4 What follows for generators

- **The number of programs that pass does not say what was tested.** More runs with the same distribution repeat what is frequent in it. A useful number is the share of programs in which a specific mistake would be visible.
- **This share can be measured by planting the mistake.** Two more mistakes were planted in the same way during the work, and each was searched for with 300 programs. A condition whose cuts reach the clause was found at program 4, but not in 300 programs of an earlier version of the generator, in which a cut in a condition was seldom followed by a failure. A compiler that forgets to keep the barrier in the environment was found at program 10.
- **A new construct needs its own alternatives in the generator.** Two lines were enough here: bind a variable to `!`, `1`, `fail` or a small conjunction, and use it inside `call`, `once` or `\+`.
- **The experiment looks backwards.** Today's generator was extended because this mistake was known. Its rate of one in forty says nothing about mistakes that nobody has thought of. The goals written by hand from the standard cover a part of this gap, because they begin with the rules and not with the program's structure.

A program that fails is made smaller automatically before it is printed. The mistake of Section 9.2 arrived as one clause, `p3(2) :- G = 1, \+ (G, H = X)`, apart from the names of its variables. In that form the cause can be read off.

## 10. Sizes and speeds

### 10.1 Programs without goals as terms

Seven classic programs were compiled before and after the ticket. nrev reverses a list, tak is a recursion with arithmetic, qsort sorts, queens finds all solutions for eight queens, deriv differentiates expressions, zebra solves a puzzle by unifying large terms, and primes filters a list of numbers. Sizes are bytes of WebAssembly. Times are microseconds for one run on the timing machine. Each is the middle of three builds, and the ratio is the time now divided by the time before, computed before rounding.

| Program | Size before | Now | WebAssembly before | Now | Ratio | Native before | Now | Ratio |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| nrev | 3,543 | 3,548 | 1.72 | 1.72 | 0.997 | 1.61 | 1.59 | 0.988 |
| tak | 1,980 | 1,985 | 705 | 702 | 0.996 | 513 | 532 | 1.036 |
| qsort | 5,550 | 5,555 | 3.93 | 3.94 | 1.002 | 3.02 | 3.04 | 1.006 |
| queens | 5,779 | 5,784 | 474 | 473 | 1.000 | 357 | 362 | 1.012 |
| deriv | 19,740 | 19,745 | 0.780 | 0.777 | 0.996 | 0.652 | 0.655 | 1.004 |
| zebra | 6,280 | 6,292 | 620 | 625 | 1.009 | 516 | 516 | 0.999 |
| primes | 4,713 | 4,718 | 8.57 | 8.54 | 0.996 | 5.55 | 5.56 | 1.002 |

None of the seven uses a goal as a term, so none contains any part of the library. Five of the additional bytes are the new global variable that `$run` uses. Apart from that, the WebAssembly code of the two versions has the same length in six programs and 7 more bytes in zebra. The functions stand in a different order, because the compiler now lists predicates as it reaches them. With the old order restored, the code of five programs is identical byte for byte.

One number stands out. As machine code, tak is 3.6 percent slower. The three builds before took 513, 513 and 522 µs, and the three builds now 531, 532 and 533, so this is no accident of one build. The cause is not known.

A text that contains all seven programs, with a query for one of them, became smaller. It had 39,557 bytes and has 3,012, because only what the query reaches is compiled.

### 10.2 Programs with goals as terms

If a goal can be a term, a program grows by 5.3 to 5.8 KB and by 24 or 25 functions: the library, the functions for checking and finding goals, and the functions with a star. In addition the symbol table takes 1 MB of address space by default.

The next table shows the time for one step of a loop. The step runs the goal, subtracts 1 from `N` and calls the loop again. The best of 40 runs of 300,000 steps on the laptop is shown, in nanoseconds.

| Goal in the loop | WebAssembly | Native |
|---|---:|---:|
| `true` | 2.4 | 2.3 |
| `p(N)` | 4.7 | 6.2 |
| `call(p(N))` | 4.5 | 6.1 |
| `G = p(N), call(G)` | 20.9 | 11.5 |
| `G = p, call(G, N)` | 28.7 | 20.2 |
| `G = (p(N), p(N)), call(G)` | 38.6 | 21.1 |
| `G = (p(N) -> true ; fail), call(G)` | 44.9 | 31.4 |

The third line costs the same as the second, because `p(N)` is closed and the compiler expands the `call`. In the fourth line the goal is a value. The time includes building it on the heap, checking it, and passing through `call/1`, `$goal/2` and `p/1 *`.

### 10.3 What the numbers do not show

- The seven programs do not call goals as terms, so their times say nothing about programs that do. The second table measures the call of a predicate that does no work. In a real program the same additional nanoseconds are a smaller part of the time.
- The laptop was in use. Two runs of the script a few minutes apart differed by up to 20 percent in a line. The order of magnitude of the differences is reliable, a difference of one or two nanoseconds is not.
- No other Prolog system was measured for this ticket. A comparison would also have to say what the other system does in addition.
- The native engine was run on x86-64. The code for AArch64 is generated by the same steps. No time was measured for it, but the test server runs all 82 tests of the app on an AArch64 machine, where the native engine is AArch64 code. (Corrected on 2026-12-24: the first version of this report said that it had not been run.)

## 11. Limits, and what the next packages change

The compiler now runs programs that use goals as values, and it is still a small part of a Prolog system. These limits are the ones that a user will meet first.

- **Long loops fill the trail.** A cut that removes a choice point leaves the entries on the trail that were made for it. A loop whose step contains such a cut leaves one word in each step. With 64 KB for the trail it runs 16,384 steps and stops in the next one. With the default of 8 MB, the same count gives about two million steps.
- **Only a failure gives memory of the heap back.** A long computation that succeeds step after step uses more and more of it. The default size is 64 MB.
- **Integers have 28 bits.** There are no floating-point numbers and no strings.
- **Arithmetic without a value stops the run** with an error of the engine and not with a Prolog error. `X is Y + 1` with an unbound `Y` is such a case.
- **An error cannot be handled inside the program.** `throw/1` exists and `catch/3` does not.

The roadmap calls the next two packages P7 and P4, and the mechanisms of this report were chosen with them in mind.

**P7 adds garbage collection.** A collector has to find every cell that is still in use. Because nothing is on the host's stack, the places to look are the arguments of the current predicate, the environments, the choice points and the trail. The entry of each predicate already tests once whether the heap is nearly full, and a collection can begin there. Three decisions of this ticket have to stay valid for that:

- The arguments behind the seventh are loaded before the test, so no cell is only in the first page when a collection begins.
- Barriers are integers, so the collector does not take them for addresses of terms.
- The check of a goal takes two words of the heap that are never written, words 7 and 8 of the example. A collector may therefore only follow cells and must not read the heap from one end to the other.

A collection can also remove entries from the trail that no choice point needs any more, which is the remedy for the first limit.

**P4 adds `catch/3`.** A `catch` will leave a choice point with a mark. `throw/1` will then walk from the newest choice point to older ones, look for a marked one whose pattern matches the error, and go on there. If there is none, it does what Section 6 describes and returns 2. The new code stands in front of the old and changes neither the number nor the host. Arithmetic errors become terms in the same package.

A later package adds predicates that make names at run time, and Section 7 explains what that changes: the names in the text no longer tell which predicates can be called.

## 12. What to keep in mind

- A search that can resume inside a finished call cannot keep its state on the host's stack. Once the state is in memory, a position in the search is an address. Cuts, errors and goals as values all build on that.
- A cut is defined by the state to which it returns. As soon as this state is a value, a cut can stand in another predicate, or in a term that arrives at run time.
- A term becomes a goal at one moment. Its whole structure is checked then, and its variables are decided then. A compiler may do this work earlier only for goals in which no variable stands in the place of a goal.
- A test that compares with a reference has two blind spots: what the generator does not produce, and what the reference gets wrong in the same way. Planting a known mistake measures the first. An independent second reference reduces the second.

## Source and experiment guide

Source files are in [`apps/prolog/src`](https://github.com/go-go-golems/compiler-toolkit/tree/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src):

| File | Subject | Section here |
|---|---|---|
| [`cells.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/cells.ts) | terms, cells, reading a term back from memory | 2.2 |
| [`machine.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/machine.ts) | areas, registers, unification, barriers as integers | 2, 3 |
| [`clauses.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/clauses.ts) | `plain`: clauses without semicolons; `closed` and `alone` | 3, 5.3 |
| [`compile.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/compile.ts) | functions for predicates, continuations and choice points; `given` and `entry` for more than seven arguments | 2, 8.3 |
| [`library.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/library.ts) | `call`, `once`, `\+`, `throw` in Prolog | 5.4 |
| [`goals.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/goals.ts) | `$body`, adding arguments, the table of names | 5.1, 5.2 |
| [`link.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/link.ts) | which predicates are compiled | 7 |
| [`reader.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/reader.ts), [`writer.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/writer.ts), [`prolog.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/prolog.ts) | text to terms, terms to text, the interface | 8.1 |
| [`engines.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/engines.ts), [`rv32.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/rv32.ts) | the four engines | 8.2 |
| [`trace.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/src/trace.ts) | the trace | 2.4, 4 |

The tests are in [`apps/prolog/test`](https://github.com/go-go-golems/compiler-toolkit/tree/904e07a2ad2980b4fdfb0a53741ad91797815bd5/apps/prolog/test). `goals.test.ts` has the goals of Section 5 and their relatives, `trace.test.ts` the trace of Section 4, `random.ts` the generator, `smaller.ts` the program that makes a failing program small, and `conform.test.ts` the 210 questions.

These commands run in the root of the repository, after `npm install`:

```sh
npm test -w apps/prolog                             # all tests, twice: a few minutes
npm run -s fuzz -w apps/prolog -- wasm 7 2000       # 2,000 random programs, seed 7
npm run -s rv32 -w apps/prolog                      # the RISC-V emulator, about two minutes

cd apps/prolog                                      # one query from a file, on one engine
node --conditions=ctk-source --stack-size=4000 bin/prolog.mjs FILE 'first(likes(bob), X)' --engine native
```

The ticket [`CTK-PROLOG-001`](https://github.com/go-go-golems/compiler-toolkit/tree/904e07a2ad2980b4fdfb0a53741ad91797815bd5/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine) has the design guide with all decisions and rejected alternatives, two diaries, and the experiments. Of its scripts, `15-report-values.ts` prints the values of the example, `16-what-a-generator-shows.ts` plants the mistake of Section 9, `17-costs-of-a-call.ts` measures the loop of Section 10.2 and the length of the trail, `13-before-and-after.ts` compares sizes and speeds, and `14-same-code.ts` compares the WebAssembly of both versions. Their outputs are in the folder `sources`. The times of Section 10.1 are in `sources/prolog-001-speed.md`.
