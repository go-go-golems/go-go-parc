---
title: "What two opposite languages can share in one compiler"
aliases:
  - CTK-LOGIC-002 phase 1 report
  - Datalog and Prolog on one intermediate language
tags: [project, project-report, compiler-toolkit, compilers, datalog, prolog, logic-programming, testing, webassembly]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/logic-002
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/141
tickets: [CTK-LOGIC-002, CTK-DATALOG-002, CTK-PROLOG-001]
revision: "86832aa9282c2ff84b40c150fb900b8f7b8dcc90"
---

# What two opposite languages can share in one compiler

Here is a text of six lines. The first four say which part of a system needs which other part. The last two say what it means that one part *uses* another, directly or through others.

```prolog
needs(app, web).
needs(app, log).
needs(web, http).
needs(log, http).
uses(X, Y) :- needs(X, Y).
uses(X, Z) :- needs(X, Y), uses(Y, Z).
```

Two languages accept this text without a change. Given to a Datalog compiler, it becomes a table with five rows: app uses web, log and http, and web and log use http. Given to a Prolog compiler and asked what app uses, it answers web, then log, then http, then http once more. Now add a seventh line, `needs(http, app)`. The Datalog table grows to 16 rows and is finished. The Prolog program answers web, log, http, app, and then the same four again, without an end.

Neither result is a mistake. The two languages agree on what the lines say and disagree on what a program does with them. One collects everything that follows. The other searches for one answer after another, in an order that the programmer can rely on. [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit) contains a compiler for each of them, and both produce the same intermediate language, Mid. From there on they share everything: the optimizer, WebAssembly, and machine code for three processors.

In December 2026 both compilers were extended together, as phase 1 of a roadmap. This report is about that phase as a whole, and it follows one question. How can two languages with opposite demands on memory and control use the same intermediate language, and what did it take to know that their results are right? The second half depends on the first. Mid can serve both languages because it knows nothing about either. So most of what makes a result right is a promise that one of the two compilers makes, and no shared layer checks it.

> [!summary] The argument in four steps
> - Mid offers functions, memory, and jumps that leave nothing on the stack. Datalog uses the first two for loops over arrays that only grow. Prolog uses all three for a search that takes memory back when it turns around.
> - The phase needed no new feature in Mid, its optimizer or its backends. What it added are rules of the two compilers, for instance which rows are new, or where the heap has to end.
> - Wrong answers were found by comparing with a second implementation. Mistakes planted on purpose showed which wrong programs still give right answers.
> - Four mistakes of other kinds passed all of this: a loop that was slower than it had to be, a false sentence in the documentation, a mistake that the reference made too, and a limit of memory that was tested from one side only.

The report covers [pull request #141](https://github.com/go-go-golems/compiler-toolkit/pull/141) at [revision 86832aa](https://github.com/go-go-golems/compiler-toolkit/tree/86832aa9282c2ff84b40c150fb900b8f7b8dcc90), merged as [55c61fb](https://github.com/go-go-golems/compiler-toolkit/commit/55c61fb5c28fee7b049af934d0affb599425fa15). Two older reports go into the depth of its two tickets: [[PROJECT REPORT - CTK-DATALOG-002 - What decides the cost of one new fact in a Datalog database|the one on CTK-DATALOG-002]] explains how a compiled database takes one more fact, and [[PROJECT REPORT - CTK-PROLOG-001 - What a Prolog compiler needs when a goal can be a term|the one on CTK-PROLOG-001]] explains how a value can be called. This one does not repeat them and can be read first. You need to be able to read TypeScript. All output of the example was printed for this report by [a script](_assets/ctk-logic-002-phase-1-example.mjs) that runs revision 86832aa, and [its output](_assets/ctk-logic-002-phase-1-example.txt) is stored beside it.

## 1. One text, two meanings

A line such as `needs(app, web).` is a **fact**. A line with `:-` is a **rule**: the part before the sign holds if the part behind it holds. A word with a capital letter is a **variable**, and within one rule the same variable means the same thing. So the last line says: X uses Z if X needs some Y, and that Y uses Z. The comma means "and".

**Datalog** computes the whole table. It applies the rules to the rows that are known, adds what is new, and repeats this until nothing new appears. A row is in the table or not, so the two ways from app to http make one row. A Datalog program cannot create new names, and with four names there are at most 16 pairs, so it always ends.

**Prolog** answers a question. For `uses(app, X)` it takes the first rule whose left side fits, then the first fact that fits, and reports the first X. If the caller wants another answer, it returns to the most recent place where another rule or fact was possible, undoes what it did since, and goes on from there. The second http is the way through log, after the way through web. With a cycle in the facts there is always one more way, so there is always one more answer.

A place to which the search can return is a **choice point**. Returning to it is called **backtracking**. What a rule asks for on its right side are its **goals**, and all rules and facts for one name form a **predicate**. One writes `uses/2` for the predicate `uses` with two arguments.

The two languages therefore make opposite demands on the code that a compiler generates.

| | Datalog | Prolog |
|---|---|---|
| Result | All rows that follow, each once | The next answer, on request |
| Order | Has no meaning | Is part of the result |
| What memory keeps | Every row that was ever derived | What the current attempt needs |
| Direction of memory | Rows are appended and stay | Memory is taken and given back with every return to a choice point |
| Control | Loops, and functions that return to their caller | A step continues with another step, or turns back to an older one |
| When a limit is reached | The table is full: the program around it makes a larger one and repeats the step | An area is full: the run stops |

## 2. What Mid offers, and what it leaves out

Mid describes a program as a list of functions. A function consists of blocks, and a block of operations. Each operation makes a value with a number, such as `%4`, that never changes afterwards. A block can have parameters, and a jump to the block supplies them. This is how a loop variable gets its next value. Five things in Mid matter for the two languages:

- **Functions** have parameters and results of simple types, here 32-bit integers.
- **Linear memory** is one array of bytes. `i32.load` and `i32.store` read and write a word at an address, which is an ordinary integer.
- **Globals** are a few numbered variables outside this memory.
- **A function table** gives functions numbers. A number can be stored in memory, and `call_indirect` calls the function that has it.
- **Tail transfers** are written `tail.call` and `tail.call_indirect`. They end the current function and start another one in its place. Nothing of the current function remains on the machine's stack, so a program can do this as often as it likes.

One Mid program can go to several engines. An engine is whatever executes it in the end.

```mermaid
flowchart LR
    D["Datalog text"] --> DC["Datalog compiler:<br/>loops over rows"]
    P["Prolog text"] --> PC["Prolog compiler:<br/>steps of a search"]
    DC --> M["Mid program"]
    PC --> M
    M --> O["Mid's optimizer"]
    O --> I["Interpreter"]
    O --> W["WebAssembly"]
    O --> N["x86-64 and AArch64"]
    O --> R["RV32"]
    style M fill:#e3effb,stroke:#257de0
```

| Engine | What happens to the Mid program | Which app uses it in phase 1 |
|---|---|---|
| Mid's interpreter | JavaScript executes the operations one by one | Both |
| WebAssembly | It is encoded as a Wasm module, which Node runs | Both |
| x86-64, AArch64 | It becomes assembly for the machine it runs on, and executes in a process of its own | Prolog |
| RV32 | It becomes code for a 32-bit RISC-V processor, which an emulator executes | Prolog, with a command of its own |

The compiled Datalog database only offers the first two engines. That is a choice of the app, not of Mid. For this report I gave the example's Datalog module to the x86-64 backend as well, and it derived the same five rows in the same order.

What Mid leaves out is as important. It has no notion of a row, a variable of Prolog, an answer or a choice point. It does not know that one part of memory is a table and another part a heap. A verifier checks the form of a program, for example that a value exists before it is used. While a program runs, an access outside the whole memory stops it. An access that hits the wrong place *inside* the memory is an ordinary access. Section 9.4 shows what follows from that.

## 3. A Datalog rule, down to machine code

The first rule of the example, `uses(X, Y) :- needs(X, Y)`, is the smallest complete case. A table of a Datalog program is called a **relation**. The compiler gives every relation three things in linear memory: an array of rows, a hash table that finds a row by its content, and indexes that find rows by one column. Names are replaced by numbers. In the example app is 0, web 1, log 2 and http 3, so a row is two words of 4 bytes. With room for 16 rows, the rows of `needs` begin at address 65,536 and those of `uses` at 65,792.

Rows are only ever appended. "Which rows are new" is therefore a range of row numbers, and four numbers for each relation describe all ranges that the rules need: `start`, where the current batch of facts began, `lo` and `hi`, between which lie the new rows of the last round, and `n`, the number of rows. They live in Mid's globals. Those of `needs` are globals 0 to 3.

After the facts are inserted, the first rule has to look at the rows of `needs` from `start` to `hi` and insert each of them into `uses`. This is the function in Mid, after the optimizer:

```text
fn rule 0 insert 0() {
  entry:
    %0 = global.get global=0, ty="i32"
    %1 = global.get global=2, ty="i32"
    jump row1(%1)
  row1:
    %2 = arg
    %3 = i32.const -1
    %4 = i32.add %2, %3
    %5 = i32.le_u %2, %0
    br %5, done2(), ok4()
  ok4:
    %17 = i32.const 3
    %18 = i32.shl %4, %17
    %8 = i32.const 65536
    %9 = i32.add %18, %8
    %12 = i32.load %9 align=4
    %19 = i32.const 65540
    %20 = i32.add %18, %19
    %15 = i32.load %20 align=4
    %16 = call insert uses(%12, %15)
    jump row1(%4)
  done2:
    ret
}
```

`%0` is `start` and `%1` is `hi`. The block `row1` has one parameter, `%2`, that counts down from `hi`. If it has reached `start`, the function returns. Otherwise the block `ok4` multiplies the row number by 8, loads the two words, and calls `insert uses`, which appends the row unless the hash table knows it already. Nothing here is specific to a database. It is a loop over an array.

The function's name says that it belongs to rule 0, the first one. The x86-64 backend makes this of it. `r15` holds the address of linear memory, and `__ctkw_ctx` is the place of the globals.

```text
  mov ebp, DWORD PTR [rip + __ctkw_ctx + 64]
  mov eax, DWORD PTR [rip + __ctkw_ctx + 80]
  jmp .L__ctkw_f6_2
  .p2align 4
.L__ctkw_f6_1:
  mov rax, rbx
  shl eax, 3
  lea ecx, [rax + 65536]
  mov edi, DWORD PTR [r15 + rcx]
  lea eax, [rax + 65540]
  mov esi, DWORD PTR [r15 + rax]
  call __ctkw_f1
  mov rax, rbx
.L__ctkw_f6_2:
  lea ebx, [rax - 1]
  cmp eax, ebp
  ja .L__ctkw_f6_1
```

The instructions before and after these save and restore the registers `rbx` and `rbp`, because the loop has to keep its counter while `insert uses` runs. The function calls, waits for the result, and goes on. This is where Prolog will differ.

The second rule becomes two functions of the same kind. `rule 1 insert 0` begins with new rows of `needs`, and `rule 1 round 1` begins with new rows of `uses`. The interpreter can report the four numbers after each function. This is the complete evaluation of the example:

```text
advance needs     needs 0 0 4 4 | uses 0 0 0 0
rule 0 insert 0   needs 0 0 4 4 | uses 0 0 0 4  log-http, web-http, app-log, app-web
rule 1 insert 0   needs 0 0 4 4 | uses 0 0 0 4
advance uses      needs 0 0 4 4 | uses 0 0 4 4
rule 1 round 1    needs 0 0 4 4 | uses 0 0 4 5  app-http, app-http (known)
advance uses      needs 0 0 4 4 | uses 0 4 5 5
rule 1 round 1    needs 0 0 4 4 | uses 0 4 5 5
advance uses      needs 0 0 4 4 | uses 0 5 5 5
```

`advance` makes the rows that a round has added visible to the next one. The rules found six **matches**, which are combinations of rows that satisfy a rule, and five rows. The sixth match is the second way from app to http, and the hash table rejects it. The last round finds nothing, so the evaluation ends. In the whole listing no number ever becomes smaller.

## 4. A Prolog clause, down to machine code

A rule or a fact of a Prolog program is called a **clause**. The second rule has two goals. While the first one is being answered, the program has to remember that `uses(Y, Z)` still has to follow, and with which Y and Z. In TypeScript the call stack does this, and it forgets a function as soon as the function returns. For Prolog that is too early. After an answer has been reported, the caller may ask for another one, and then a goal that finished long ago has to go on.

### 4.1 The state is in linear memory

The Prolog compiler therefore keeps all of its state in linear memory, in four areas.

| Area | What it holds | When it is given back |
|---|---|---|
| Heap | Variables and structured values | On a return to a choice point |
| Environments | For a clause between two goals: its variables, and where to continue after it | When the last goal begins, unless a choice point still needs it |
| Choice points | For each place with an alternative: which function continues there, the arguments, and how far the other areas were filled | When the last alternative is taken |
| Trail | The addresses of variables that received a value and may have to lose it again | On a return to a choice point |

A variable without a value is a word that contains its own address. To give it a value, the program overwrites the word. To take the value away, it writes the address back.

A few globals hold the newest environment (global 3), the newest choice point (4), the function to continue with (5) and the end of the trail (2). Every step of the search is a function that finishes with a tail transfer, so nothing waits on the machine's stack.

### 4.2 Going on: the rest of a clause

When the first goal of the second rule has succeeded, the function `uses/2 2.1` runs. Its name says: clause 2 of `uses/2`, behind its first goal. It has to call `uses(Y, Z)`. The environment is no longer needed after that, so it is given up first.

```text
fn uses/2 2.1(%0) {
  entry:
    %1 = global.get global=3, ty="i32"
    %3 = i32.const -4
    %4 = i32.add %1, %3
    %5 = i32.load %4 align=4
    %6 = i32.const -8
    %7 = i32.add %1, %6
    %8 = i32.load %7 align=4
    %10 = i32.load %1 offset=4 align=4
    global.set %10, 5
    %11 = i32.load %1 align=4
    global.set %11, 3
    tail.call %0, %8, %5, 4
    %12 = i32.const 0
    ret %12
}
```

`%1` is the newest environment. The two words in front of it are Z (`%5`) and Y (`%8`). The two words that it points to say where to continue afterwards and which environment is older. Both go back into the globals. Then follows the transfer to function 4, which is `uses/2`, with the end of the heap, Y and Z. The two lines behind it are never executed. They are there because Mid requires that a block ends with a jump or a return.

```text
  mov ecx, DWORD PTR [rip + __ctkw_ctx + 96]
  lea eax, [rcx - 4]
  mov edx, DWORD PTR [r15 + rax]
  lea eax, [rcx - 8]
  mov esi, DWORD PTR [r15 + rax]
  mov eax, DWORD PTR [r15 + rcx + 4]
  mov DWORD PTR [rip + __ctkw_ctx + 112], eax
  mov eax, DWORD PTR [r15 + rcx]
  mov DWORD PTR [rip + __ctkw_ctx + 96], eax
  jmp __ctkw_f4
```

These ten instructions are the whole function on x86-64. No register is saved, because nothing comes back here. The last instruction is `jmp`, where the Datalog rule had `call`. The end of the heap is passed on in the register `edi` and does not appear at all.

### 4.3 Going back: another clause

The other direction is the one that Datalog never takes. Here are the first functions that run for `uses(app, X)`, each with the state in which it was entered. The numbers count words from the beginning of each area. The last column names the function that continues when this goal has succeeded, and `$answer` is the one that reports to the caller.

```text
uses/2               heap 1  environment 0  choice point 0   trail 0  then $answer
needs/2              heap 1  environment 0  choice point 8   trail 0  then $answer
-- answer: X = web
needs/2 or 2 #1      heap 1  environment 0  choice point 16  trail 1  then $answer
-- answer: X = log
uses/2 or 2 #0       heap 1  environment 0  choice point 8   trail 1  then $answer
needs/2              heap 2  environment 4  choice point 0   trail 0  then uses/2 2.1
uses/2 2.1           heap 2  environment 4  choice point 8   trail 1  then uses/2 2.1
uses/2               heap 2  environment 0  choice point 8   trail 1  then $answer
```

After the answer log, the newest choice point is the one at word 8. It says that `uses/2` has one clause left, and that the function `uses/2 or 2 #0` continues there. This function begins as follows, before the optimizer. The comments behind the semicolons are mine.

```text
    %0 = global.get global=4, ty="i32"   ; the newest choice point
    %1 = i32.load %0 offset=16 align=4   ; how far the heap was filled
    %2 = i32.load %0 offset=4 align=4    ; the environment of that time
    global.set %2, 3
    %3 = i32.load %0 offset=8 align=4    ; where to continue after uses/2
    global.set %3, 5
    %4 = i32.load %0 offset=12 align=4   ; how long the trail was
    %5 = call $undo(%4)
```

`$undo` walks from the end of the trail back to the old length, and makes each variable on the way empty again. The optimizer copies this small function into its caller, and it becomes a loop of five instructions. `eax` is the position in the trail and `ecx` the address of the variable.

```text
.L__ctkw_f7_1:
  lea eax, [rax - 4]
  mov ecx, DWORD PTR [r15 + rax]
  mov DWORD PTR [r15 + rcx], ecx
.L__ctkw_f7_2:
  cmp eax, esi
  ja .L__ctkw_f7_1
```

In the example this loop runs once and takes the value log away from X. The rest of the function removes the choice point, because clause 2 is the last one, and starts clause 2. It makes a new variable Y, so the heap grows from 1 word to 2. It makes an environment for Y and Z at word 4. It stores the number of `uses/2 2.1` as the function to continue with, and jumps to `needs/2`. The line of `needs/2` in the listing shows exactly this state.

## 5. The same parts, used differently

The two modules of the example can now be compared by what they are made of. The script counted the operations before the optimizer, and the sizes after it. The code for RV32 was generated, but not executed.

| | Datalog | Prolog |
|---|---:|---:|
| Functions | 13 | 18 |
| Loops | 12 | 6 |
| Calls that return | 13 | 21 |
| Tail transfers to a fixed function | 0 | 4 |
| Tail transfers through the table | 0 | 17 |
| Loads and stores | 28 and 10 | 64 and 63 |
| Writes to a global | 8 | 47 |
| WebAssembly, bytes | 2,202 | 3,376 |
| x86-64, instructions | 579 | 1,100 |
| AArch64, instructions | 713 | 1,303 |
| RV32, bytes | 4,920 | 6,944 |

One small program cannot show typical sizes, but it shows the shape. Datalog works with loops and calls, and has no tail transfer. Prolog's calls that return go to three small helpers, such as `$undo`, or are made by the entry points for the **host**, the JavaScript program around the module. Every step of the search itself is a tail transfer, and 17 of the 21 go to a function whose number was read from memory or from a global. Prolog's code also has six times as many stores, since each change of state has to be recorded for the way back.

The next figure shows the same difference while the example runs.

![Left, Datalog: the rows of needs stay at 4, and the rows of uses go from 0 to 4 to 5. Right, Prolog: the heap, the newest environment, the newest choice point and the trail go up and down 27 function entries long. Dashed lines mark the answers web, log, http and http.](_assets/ctk-logic-002-phase-1-memory.png)

On the left are the rows of both relations after each of the eight functions. On the right is Prolog's state at each of its 27 function entries. Every step down on the right is a return, either of a clause that has finished or to a choice point.

Both compilers rest on the same few operations, and these were enough. Outside its documents, the phase changed 61 files, with 3,431 added and 437 removed lines. Two of these files lie in the shared `packages/`, and there two names were removed that nothing used. No operation, optimization or backend was added or changed for either language. The one feature that Prolog could not do without, tail transfers on RV32, had reached the backend shortly before the phase began.

The price is on the other side of the interface. "The new rows are those from `start` to `hi`" is a rule of the Datalog compiler. "The heap ends where the environments begin" is a rule of the Prolog compiler. Mid executes programs that break such rules just as well as those that keep them.

## 6. Where the phase began, and why its packages came in this order

Phase 1 did not start from nothing. The Datalog compiler had two ways to run a program. A database written in JavaScript could take new facts and remove old ones at any time. A version compiled to Mid had been merged about an hour before the phase began. By its README it was 36 to 66 times as fast, but it could only compute everything once, from the start. The Prolog compiler had arrived with the same merge, and its README called it an experiment. It could not read a program: the text went through the reader of the repository's [executable textbook](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/logic/textbook/README.md) on logic engines. Every goal had to be known when the program was compiled, and an error stopped the run without saying which.

The [roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/ROADMAP.md) divides the way from there to two usable languages into 17 packages, D1 to D7 for Datalog and P1 to P10 for Prolog. Phase 1 has five of them.

| Package | Before | After |
|---|---|---|
| D1 | One more edge in a graph with 1,000 nodes made the JavaScript database visit 693,165 rows | 827 rows. The loops begin with the new rows |
| D2 | The compiled version computes once | It is an open database. It takes batches of facts, and a relation that is full grows within the batch |
| P1 | The app had no connection to RV32 | An engine for RV32 code on the emulator |
| P2 | Programs came through the textbook's reader | `prolog.open(text).query(goal)`, with operators, and every mistake reported with its line and column. A writer prints terms so that they can be read again |
| P3 | A goal had to be written in the program | A value can be called as a goal, with `call/1` to `call/8`. Unknown predicates and `throw/1` give an error that names its reason |

The roadmap put tools before the packages: a table of 210 questions with answers from the Prolog standard, a program that makes a failing test program smaller, and a trace of all calls, which printed the listing in Section 4.3. Its reason is one sentence: "First build what every later package is tested with." The commits show another order. The table was connected as soon as there was a reader, and the trace and the shrinking arrived together with P3.

D1 comes before D2 because it only changes the *order* of loops. The old JavaScript database can show its effect alone, and the compiled version takes the order from the same planner, so it inherits the result. P3 comes early because it changes what a goal is, and the packages after it have to handle the new kind. It also had to bring something forward. A value that cannot be called needs an error, but catching errors is planned for phase 2. So P3 got errors that end the run, and phase 2 adds the search for a handler.

```mermaid
flowchart LR
    T["Test tools"] --> D1["D1<br/>order of loops"] --> D2["D2<br/>updates in Mid"]
    T --> P1["P1<br/>RV32"]
    T --> P2["P2<br/>text in, text out"]
    T --> P3["P3<br/>values as goals"]
    P3 --> P7["P7, phase 2<br/>garbage collection"] --> P4["P4, phase 2<br/>catching errors"] --> P5["P5, phase 3<br/>built-in predicates"]
    P2 --> P5
    classDef now fill:#e3effb,stroke:#257de0
    class T,D1,D2,P1,P2,P3 now
```

The diagram shows the plan, with phase 1 in blue. In phase 2 the garbage collector comes first. A collector that overlooks one live value does harm only if a collection happens at the wrong moment. If it exists early, every later package can be tested with a collection at every call.

Datalog and Prolog live in different folders, so both could be extended at the same time. The work was done by AI agents: one built D1 and D2, one P1 and P2, one P3, and a fourth coordinated, reviewed the designs and the code, and merged. The commits of the phase span 2 hours and 38 minutes, and the first full run of the repository's checks took 99 minutes.

## 7. A guide whose numbers are claims

The roadmap rests on an [implementation guide](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/01-logic-engines-on-mid-implementation-guide.md) by another author. It explains 17 packages and reports results: programs compared, times, numbers of rows. The roadmap's rule for them was: "Treat their results as claims until our own tests reproduce them." The guide's text was stored unchanged, and corrections went into the roadmap's own documents. When the author also sent the trial code, twenty of its scripts were run again on another machine, and all of them ended without an error.

| Claim of the guide for phase 1 | Rerun |
|---|---|
| D1: beginning with the new rows makes an insertion cheap (162.7 ms to 11.1 ms) | A new edge visits 654 rows in the trial's graph. A measurement of our own, through a public option and without new code: 423.04 ms to 1.47 ms |
| D2: 1,600 batches agree with a new database | 400 batches agree |
| P1: the emulator gives the same answers | Six programs and 59 of 60 random ones. The last one was skipped, since the reference could not run it |
| P3, with two later packages: 4,000 random programs agree | 199 of 200, and the last one was skipped for the same reason |
| P2 | There was no trial, so there was nothing to run |

The times are from different machines and graphs, so only their direction agrees. The guide's larger counts were not repeated.

A rerun shows whether the scripts print what the guide says. It does not show whether they ask the right questions. That was the work of the designs. Each of the two tickets began with a design document and a prototype, and both documents were reviewed before the first line of the app changed.

For Prolog, the design's author wrote 24 goals by hand and gave them to the trial and to the textbook's system. Three lines of [the output](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/sources/05-outputs.txt):

```text
map(size, [7, 50], L)              | book: L = [small,large] | trial: no
call((fail, 1))                    | book: error type_error(callable,(fail,1)) | trial: no
\+ 1                               | book: error type_error(callable,1) | trial: JS: no clauses for 1/0
```

The first goal applies a predicate to each element of a list. The other two try to call the number 1. The standard asks for an error that names the goal. The trial answered no to one and threw a JavaScript exception for the other. Its way to call a value had seven defects that its own notes did not list. The random programs of the rerun had not shown them, because they never contained such goals.

For Datalog, the design measured two proposals of the guide. If a relation is full, the guide wanted to insert all facts again into a larger module and to compute everything anew. With 671,577 rows this took 128.4 ms. Copying the finished rows took 45.7 ms, and only the copy still knows which rows the current batch has added. The guide also proposed to test an update by comparing its rows with those of a new database. The design planted six mistakes in its prototype, and three of them passed that test. Section 8.2 explains why.

The design had a gap too. It changed the default order of the loops and did not mention that two other apps of the repository use the Datalog planner. The review found them with a text search. One app names its own order, and the code that it generates for 450 random programs did not change. The other gained: its largest measured example visits 126,170 rows instead of 268,137.

## 8. Three ways to notice a wrong result

### 8.1 A second implementation

The main check of the phase runs random programs on the new code and on a **reference**, another implementation of the same language, and compares the results. How much this says depends on what the two have in common.

| New code | Reference | What both share |
|---|---|---|
| Compiled Datalog database | The JavaScript database | The reader and the planner. A wrong plan is wrong in both |
| Both Datalog databases | [A naive evaluator](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/03-naive-check.mjs), written for the review | No code. It has no notion of new rows and tries every rule on all rows until nothing changes |
| Compiled Prolog | Two systems of the textbook, written in plain JavaScript | No code in the engine. The new reader is a port of the textbook's reader |
| Compiled Prolog | [54 goals](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/05-iso-goals.mjs) with outcomes written by hand from the standard, for the review | The reviewer's understanding of the standard |

The naive evaluator is far too slow for use, but its rules fit into 20 lines, so a reader can judge them. In the review it saw 1,901 random programs with 7,604 batches of facts. In 1,952 cases a relation was full and had to grow, and 1,892 further batches failed on purpose in the middle. There was no difference. On the merged code a second run with 2,364 programs and 9,456 batches gave the same result.

For Prolog, 2,850 random programs with values as goals were compared during the build. In 2,843 of them both systems gave the same answers in the same order, or the same error. The other seven could not be compared. The [table of 210 questions](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/prolog/test/conform.test.ts) from the standard adds cases that no generator thought of. The compiler answers 114 of them correctly. The test contains the other 96 by name, sorted by the package that will bring them, and it fails if one of them starts to work and is not taken off the list.

### 8.2 Counting the work

A Datalog table is a set, and this makes its comparison weak in one respect. Suppose a rule by mistake looks at too many rows, at all rows instead of the new ones. It finds everything it should find, and some of it twice. The hash table drops the duplicates, and the result is right. The program only does more work than it has to, and avoiding this work is the purpose of the whole design.

So the tests also compare the number of matches, and it has to be equal in the compiled database and the JavaScript database. To see what this adds, a script planted 19 mistakes in the finished compiler, one at a time, and ran the tests on each.

| Tests | Mistakes noticed, of 19 |
|---|---:|
| Compare rows only | 14 |
| Compare rows and matches | 18 |

Four mistakes make a rule read too much, and only the count notices them. The one that no test noticed lets several databases share one table of names. All results stay right, and the table grows with every database. The naive evaluator of the review compares rows only, so it would have accepted the same four mistakes, no matter how many programs it had seen.

### 8.3 Mistakes on purpose

A comparison that never fails has two possible causes: the code is right, or the test programs never reach the place where it is wrong. Planting a mistake tells these apart. For Prolog, three mistakes were planted in copies of the app. The random programs exposed them at program 55, 4 and 10. An earlier version of the generator had not found the second one in 300 programs, and it was changed until it did.

One of the three had been a real one. The design itself had converted a certain kind of goal too early, and more than 2,000 random programs agreed with the reference before one did not. The report on CTK-PROLOG-001 examines this case. It shows that the number of programs says little on its own. What counts is how often the generator produces the situation in question.

## 9. What these checks did not see

The mistakes of the last section show in a small program, as a wrong result or a wrong count. Four others of this phase did not show, and each was found in a different way.

### 9.1 The right rows, and a slower loop

The new loop order of D1 makes updates cheap and a first evaluation somewhat dearer. For one program, whose rule asks for its own relation twice, the database visits 41% more rows. This was known, reported and accepted. The agent that built D1 also noted that the time had grown more than that, by 43% to 107% on a busy laptop, and suspected one place in the code.

The review followed this up. A visit was not always the same work. In some loops the code has to skip rows that are new in this round, and to recognize them it built a text from each candidate. With the old order this happened 49,755 times, and with the new order 1,983,057 times.

A row that is new *is the same JavaScript object* in both places, so a set of objects can answer the question without any text. [Commit e1483fe](https://github.com/go-go-golems/compiler-toolkit/commit/e1483fed58fe303c9032708316e769a9621e8b7c) changes seven lines. In the review's measurement the old order took 1,716 ms, the new order 2,450 ms, and the new order with the correction 1,764 ms.

No test had failed, and none could have. The rows were right, the matches were right, and even the count of visited rows was right. What showed the mistake was a time that did not fit its explanation.

### 9.2 A sentence in the documentation

The README, the help text of the new loop order and the work package all said that an update "costs what it adds". The sentence survived every test and the review of the code. [Commit b0fb395](https://github.com/go-go-golems/compiler-toolkit/commit/b0fb39534f75e20848b64891077188109fb05515) corrects it.

It was found while the report on that ticket was being written, because the report needed an example with numbers. In a random graph with 400 nodes, the median new edge takes part in 327 matches and adds no row at all, since both ends were already connected in some other way. The update costs those 327 matches. Of the 30 edges in the timed run, 19 add nothing. No test reads a sentence. What helped was to look for an example of it.

### 9.3 A mistake that the reference makes too

Names in Prolog can stand in single quotes, and then they may contain any character. In such a name `''` stands for one single quote. Two double quotes have no special meaning there. The new reader treats both pairs alike:

```text
the name has 4 characters; writeq gives 'a""b'
the app reads that text as 'a"b' with 3 characters
the textbook answers X = 'a"b'
```

A name with two double quotes changes when it is written and read again, although the writer promises the opposite. The reader had been compared with the textbook's reader on 4,000 texts. The third line shows why this could not help: the new reader is a port of that one, and the mistake came along.

An automatic review on the pull request pointed this out, about four hours before the merge. The comment got no reply, and the documents of the tickets do not mention it. I found it while collecting sources for this report and [reproduced it](_assets/ctk-logic-002-phase-1-reader.txt). At the time of writing the mistake is still there, and ticket CTK-PROLOG-003 now has the task of correcting it. It is small, but it shows two limits of checks. A reference says nothing about the parts that were copied from it. And a finding only helps if it reaches somebody who acts on it.

### 9.4 A limit that was tested from one side

The fourth mistake is the most serious one. It was in the Prolog compiler before phase 1, and it is still in the merged revision.

The heap and the environments are neighbours in linear memory, with the heap in front. If the heap grows too far, it runs into the environments. Section 2 said that Mid does not notice this, because the address lies inside the memory. So the compiler has to put a test in front. It does so at one place, the entry of each predicate: if less than 65,536 bytes of the heap are left, the run stops. A clause can only write a limited number of words, and the compiler refuses a clause that could write more than that margin. Behind this stands a promise, which the constant's comment states as "what may be written between two tests of an area".

Now consider a clause whose last goal builds a value *after* a recursive call. `M is N - 1` computes a number, and `g(…)` is a structured value with a name and six parts.

```prolog
f(0, a) :- !.
f(N, X) :- M is N - 1, f(M, Y), X = g(Y, N, N, N, N, N).
```

(The `!` in the first clause says that no other clause should be tried.) The recursion first goes down N levels, and each level writes one word, for its variable Y. Then all N levels finish, one after the other, and each one writes a term of 7 words. Finishing a clause does not enter a predicate. So between two tests the program writes not one term but N of them.

A second predicate `ok` checks the finished value against N, so the right answer is always yes. I ran this program with a heap of 1 MB and 24 depths. With 8 words for each level the heap is full at 32,768 levels.

![Outcomes of 24 runs, over the depth of the recursion. Up to 30,000 levels the answer is yes. At 32,500 the heap test stops the run. From 35,000 on, where the terms reach into the environments, eight runs stop with "out of bounds" and three, at 40,000, 47,500 and 55,000, answer no.](_assets/ctk-logic-002-phase-1-overrun.png)

Up to 30,000 levels everything is right. At 32,500 the terms still fit into the heap, but they reach into the margin, and the first call of `ok` stops the run as intended. Beyond that the terms overwrite the environments, which hold the addresses for going on. Eight of the runs then use a number that is no valid address or no valid function, and are stopped by an unrelated check. Three runs, at 40,000, 47,500 and 55,000 levels, end normally and answer **no**. With the default size of 64 MB the same happens at about 730,000 levels if each level writes 23 words. A run of the ticket's script with 700,000 levels answers yes, and one with 800,000 answers no.

There was a test for this limit. It is called "an area that is full stops the run and does not reach the next one", and it has one program each for the environments, the heap and the choice points. In all three, the area is filled by *calls*. This is the one for the heap, which calls itself with a longer list each time:

```ts
assert.throws(() => run('grow(L) :- grow([a|L]).', 'grow([])').wasm.start(), full);
```

The test shows that the check at the entry of a predicate works. The promise is wider. It speaks of everything that can happen *between* two such checks, and nobody had listed what that is. The random programs could not help either. They are built in layers so that every run ends, and are never deep.

The mistake was found about two hours after the last commit of the phase, by the agent that designed the garbage collector for phase 2. A collector needs to know exactly how much can be written before it gets control again. So the design had to write down what the margin promises, and in doing so it became clear that the promise did not hold. The [description of the pull request](https://github.com/go-go-golems/compiler-toolkit/pull/141) names the defect. The merge went ahead, because `main` had the same defect before.

One question remained. The function that compares random programs skips some of them, and it did not say why. Had it seen such runs and left them out? It was run again with a counter for the reasons. Of 3,150 programs 30 were skipped, each because the reference did not finish it. So the results of the phase stood, but until then nobody could have known.

### 9.5 What found what

| Mistake | Passed | Found by |
|---|---|---|
| A rule reads too many rows (planted) | Every comparison of rows | Counting matches |
| A goal is converted too early | More than 2,000 random programs | One more random program. The generator was then changed to produce such goals often |
| Two other apps use the planner too | The design | A text search through the repository |
| A text for each candidate row | All tests, and the count of visited rows | A time that grew more than its count |
| "An update costs what it adds" | All tests, and the review | Writing an example with numbers |
| `'a""b'` loses a character | 4,000 texts against the reference | An automatic review that read the code |
| Terms overwrite the environments | All tests, random programs and reviews of the phase, and the full verdict | Writing down what a constant promises |

The first two mistakes concern results and counts, and tests found them. The others were found by reading, or because somebody had to state something exactly.

## 10. The numbers of the phase

Times were measured on a machine reserved for this, with an AMD Ryzen 9 3950X at 3.8 GHz. Counts do not depend on the machine.

| Measurement | Before | After |
|---|---:|---:|
| Rows visited for one new edge, 1,000 nodes, JavaScript database | 693,165 | 827 |
| 30 single insertions, 1,000 nodes, compiled database, median of 45 runs | not possible | 3.95 ms |
| First evaluation in the JavaScript database, three programs, with the old and the new order of loops | 1,376, 665, 460 ms | 1,443, 679, 461 ms |
| Seven Prolog programs as WebAssembly, time relative to before | 1 | 0.996 to 1.009 |
| The same as x86-64 code | 1 | 0.988 to 1.036 |
| Wasm bytes for a text with all seven programs and one question | 39,557 | 3,012 |
| Standard's table of questions, answered correctly | no reader, not measured | 114 of 210 |
| Tests, Datalog and Prolog | 28 and 16 | 40 and 82 |

The 30 insertions had a condition from the roadmap, less than 10 ms. The median meets it, and 44 of 45 runs do. One took 11.56 ms. The seven Prolog programs use none of the new features, so their rows show what the features cost others. That is next to nothing, with one exception: `tak`, a small recursive calculation, was 3.6% slower as machine code in all three builds, and at the end of the phase nobody knew why.

Before the merge, the repository's own test server ran its full check for pull requests on two machines, one with an x86-64 and one with an AArch64 processor. This happened twice, because further commits with documents followed the first run.

| Request | Tree | Result |
|---|---|---|
| r12118 | commit b0fb395 | All 86,139 required items passed or are known failures. Six recommended items did not run within the time limit. The server's word for this is FAIL |
| r12294 | commit 86832aa | PASS after 26 minutes. 12,183 items ran and 73,963 were taken over from earlier runs. Of the required ones 79,598 passed and 6,541 are known failures, all in suites of other compilers. All seven recommended items passed |

Two of the six items that were left out the first time are the test suite of the textbook, which is the reference for Prolog, on each of the two machines. The second request ran them. GitHub's own checks passed on the same commit, and the merge commit has exactly the same files.

The verdicts also go beyond what the documentation says. The README of the Prolog app states that AArch64 code "is generated but was not run". But its tests include the native engine, this engine builds code for the processor that it runs on, and all 82 tests passed on the AArch64 machine. So the code did run there.

**What these numbers do not show.**

- *86,139 items* belong almost entirely to the other compilers of the repository, for C, JavaScript and more. They show that nothing else broke. The part of the two apps is 40 and 82 tests, with and without additional internal checks, on two machines.
- *3.95 ms* belongs to one random graph and one pair of rules. The time follows the matches, and other rules have more of them for a new fact.
- *114 of 210* is not the share of Prolog that works. It counts rows in one table, and 48 of the 114 concern only the reader and the writer.
- *No difference in 1,901 and 2,843 programs* is a statement about small programs of the shape that the generators produce. Section 9.4 is what lay outside this shape.
- RV32 is not part of either verdict. Its 11 checks passed on the emulator, in a run by hand, and no program of the phase ran on a real RISC-V processor.
- The compiled Datalog database was tested on the interpreter and as WebAssembly only. My run as x86-64 code is a single example.

## 11. What was open at the end

| Open at the end of phase 1 | What follows |
|---|---|
| Returns can overrun the heap | The first step of CTK-PROLOG-002: a clause that has written something after a call tests the heap before it goes on |
| Prolog gives memory back only when it turns around. A long computation that never does so fills the heap | P7, garbage collection, in the same ticket |
| An error ends the run, and the program cannot catch it. 17 rows of the standard's table wait for this | P4, `catch/3` and `findall/3` |
| Datalog can only say what follows, not what does *not* follow, and has no smallest or largest value | D3 and D4, [[PROJECT REPORT - CTK-DATALOG-003 - When a new fact makes an old row wrong\|ticket CTK-DATALOG-003]] |
| `tak` is 3.6% slower | The design of CTK-PROLOG-002 compared both versions: the instructions of `tak` are the same, and only their position in memory has changed. On a laptop, moving the code produces differences of this size. For the timing machine this is likely, but not shown |
| 14 rows of the table need numbers with a fraction | No package has them |
| `'a""b'` | In no list at the end of the phase. Now part of ticket CTK-PROLOG-003 |

The second line continues the argument of this report. When a search turns back, the choice point knows how far the heap was filled, and one assignment gives the memory back. A computation that only goes on has no such moment. A collector has to find out which words can still be reached, and for this it needs an exact list of all places where a value can be. That list is again a rule that Mid does not know.

## 12. What to keep in mind

Two languages with opposite demands can share an intermediate language if it commits to neither. Mid has no operation for a row and none for a choice point. It has memory that a program can organize as it likes, and a way to go on without coming back. Datalog builds arrays that only grow from the first and does not need the second. Prolog builds a search from both. Neither of them needed a change in the layers below.

The same property decides what has to be checked. A shared optimizer and shared backends are tested by every language that uses them. The rules *above* Mid belong to one compiler each, and only its own checks can see them. For results, a second implementation is a strong check if it shares no code and if planted mistakes have shown that the random programs reach the interesting cases. For the rest it helped to write things down exactly: a time next to its count, an example next to a sentence, and for each limit the full list of what may happen before the next test.

## Source and experiment guide

The links point to revision `86832aa`, unless they name another commit.

- [`packages/mid/README.md`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/packages/mid/README.md) describes Mid. The engines are in [`packages/run`](https://github.com/go-go-golems/compiler-toolkit/tree/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/packages/run) and [`packages/backend`](https://github.com/go-go-golems/compiler-toolkit/tree/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/packages/backend).
- [`apps/datalog/src/mid.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/datalog/src/mid.ts) generates the functions of Section 3, and [`linear.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/datalog/src/linear.ts) is the open database around them. [`execute.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/datalog/src/execute.ts) has the loop of Section 9.1.
- [`apps/prolog/src/compile.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/prolog/src/compile.ts) generates the functions of Section 4, and [`machine.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/prolog/src/machine.ts) has the areas and the margin of Section 9.4. The test of the limit is in [`programs.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/apps/prolog/test/programs.test.ts).
- The [diary of the roadmap](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/log/01-roadmap-diary.md) records the reviews. At this revision it ends with step 8. The verdicts, the heap and the merge are steps 9, 10 and 13 on the branch `ctk/logic-phase-2`. The [experiments page](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/reference/02-experiments.md) lists the reruns of the trials.
- To run the scripts of this report: a worktree at `86832aa` with its `node_modules`, then `node --conditions=ctk-source --stack-size=4000 _assets/ctk-logic-002-phase-1-example.mjs WORKTREE`.

| Numbers | Script | Output |
|---|---|---|
| The example, its functions, operations and sizes (Sections 1 to 5) | [`…-example.mjs`](_assets/ctk-logic-002-phase-1-example.mjs) | [`…-example.txt`](_assets/ctk-logic-002-phase-1-example.txt) |
| 24 depths of the recursion (9.4) | [`…-overrun.mjs`](_assets/ctk-logic-002-phase-1-overrun.mjs) | [`…-overrun.txt`](_assets/ctk-logic-002-phase-1-overrun.txt) |
| The quoted name (9.3) | [`…-reader.mjs`](_assets/ctk-logic-002-phase-1-reader.mjs) | [`…-reader.txt`](_assets/ctk-logic-002-phase-1-reader.txt) |
| Both figures | [`…-figures.py`](_assets/ctk-logic-002-phase-1-figures.py) | drawn from the first two outputs |
| 700,000 and 800,000 levels, and the same on `main` before the phase | `scripts/08-heap-overrun-by-returns.mjs` of CTK-LOGIC-002, on the branch `ctk/logic-phase-2` | `sources/07-heap-overrun-by-returns.txt` there. I ran the script again at 86832aa, with the same outcomes |
| Programs that the comparison skipped (9.4) | a copy of the test that counts the reasons, not stored | step 10 of the roadmap's diary, on the same branch |
| 693,165 and 827 rows, 423.04 and 1.47 ms | [`01-delta-first.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/01-delta-first.mjs) | [`02-delta-first.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/02-delta-first.txt) |
| Reruns of the trials (7) | [`02-run-trials.sh`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/02-run-trials.sh) | [experiments page](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/reference/02-experiments.md) |
| Growth: 128.4 and 45.7 ms | [`08-growth.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/08-growth.ts) | [`08-growth.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/08-growth.txt) |
| The two other users of the planner | [`14-other-apps.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/14-other-apps.ts) | [before](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/14-other-apps-before.txt), [after](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/15-other-apps-after.txt) |
| Naive evaluator | [`03-naive-check.mjs`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/scripts/03-naive-check.mjs) | [first run](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/03-naive-check.txt), [second run](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/27-naive-check.txt) |
| Planted mistakes, Datalog | [`15-mutations.py`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/15-mutations.py) | [with counts](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/16-mutations-built.txt), [rows alone](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/26-mutations-rows-alone.txt) |
| Random programs and planted mistakes, Prolog | `npm run -s fuzz -w apps/prolog` | [diary](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/log/01-diary.md) |
| 1,716, 2,450 and 1,764 ms | a prototype, not stored | [`04-first-evaluation-three-ways.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/04-first-evaluation-three-ways.txt) |
| Lookups by text | [`20-text-keys.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/20-text-keys.ts) | [`23-text-keys.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/23-text-keys.txt) |
| 327 matches, 19 of 30 edges | [`19-walkthrough.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/19-walkthrough.ts) | [`22-walkthrough.txt`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/sources/22-walkthrough.txt) |
| Times of Datalog on the reserved machine | [`17-thirty.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/17-thirty.ts), [`18-first-evaluation.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-DATALOG-002--datalog-updates-in-linear-memory/scripts/18-first-evaluation.ts) | [`logic-datalog-1.md`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-LOGIC-002--logic-engines-on-mid-roadmap/sources/timing/logic-datalog-1.md) |
| Times of Prolog on the same machine | [`13-before-and-after.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/scripts/13-before-and-after.ts) | [`prolog-001-speed.md`](https://github.com/go-go-golems/compiler-toolkit/blob/86832aa9282c2ff84b40c150fb900b8f7b8dcc90/ttmp/2026/12/23/CTK-PROLOG-001--prolog-from-text-with-call-n-on-every-engine/sources/prolog-001-speed.md) |
| Verdicts | the test server, requests r12118 and r12294 | its record, read again for this report. GitHub: [run 51536312768](https://github.com/go-go-golems/compiler-toolkit/actions/runs/51536312768) |
