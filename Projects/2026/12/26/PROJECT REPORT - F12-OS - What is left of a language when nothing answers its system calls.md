---
title: "F12-OS: What is left of a language when nothing answers its system calls"
aliases:
  - F12-SCHEME report
  - Scheme as a language for services on Glimmung
tags:
  - project
  - operating-systems
  - scheme
  - interpreters
  - porting
  - continuations
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What is left of a language when nothing answers its system calls

Glimmung is a small kernel for the Framework Laptop 12. Its services are programs that answer questions of each other: one reads the battery, one keeps a database, one draws. Until now a person could write one in JavaScript, C or Rust. This report describes how Scheme is being added, with two implementations that differ as much as two implementations of one language can: Chibi, 13,894 lines of C that interpret, and Chez Scheme, a compiler that writes machine code while it runs.

Both were written for Unix. They open files, look into the environment, load libraries by name and wait for descriptors. Glimmung has none of these. It has pages of memory, messages, a clock and a log. The usual answer would be a layer that imitates Unix. The rule of this project is the opposite: take the Unix out, and imitate it only if nothing else is possible. So the first question is what remains of such a program without it, and how one can know that nothing has been overlooked.

> [!summary]
> - What a program wants from a system need not be searched for in its source. The compiler writes it into every object file. For Chibi the list had 64 names before the work, and in the finished engine it has 49, of which 15 are our own and none belongs to an operating system.
> - A switch that leaves out something unwanted can also leave out something needed. With Chibi's threads its protection against endless loops disappeared, and only a test showed it.
> - When each service is a program of its own, the memory of an idle engine counts more than its speed. The engines measured here differ by a factor of 19 in speed and by a factor of 55 in idle memory.
> - A question to another service can look like an ordinary call and still hold nobody up. In Scheme a continuation is enough for that, in 100 lines that run unchanged in both engines.
> - An interpreter that may end when its memory does is a different program from one that must go on. Making the one into the other was more work than taking out the Unix.
> - A contract between two people who port two languages is finished when the second one has built something with it.

**Status.** 26 December 2026, afternoon. The port of Chibi is complete and ran on the laptop at the first try: a service in Scheme starts there in 42 to 49 milliseconds, waits with 1.7 MiB of memory, and answers a question in 43 microseconds. It passes the same test as services in JavaScript, in the simulator and on the laptop. For Chez, the description language and the waiting run under Linux; its port is in progress. Sections 9 to 12 were added with the finished port.

## 1. What the result has to look like

This is a whole service:

```scheme
#!chibi 32 asks clock.zone abi 1
(service greeter
  (doc "Greets by name.")
  (call greet
    (takes (name "string, of a person"))
    (returns "string")))

(define (greet name)
  (string-append "Good day, " name "."))
```

The first line is for the kernel. It names the program that runs this text, the memory that it may have, and the only question that it may ask. What follows describes the service and defines what it does. A service in JavaScript asks it with `await services.greeter.greet('Ada')` and cannot see in which language it is written.

Between the two lies one message each way. The kernel copies `{ASK, 4711, "greet", '["Ada"]'}` into the service and later `{ANSWER, 4711, ok, '"Good day, Ada."'}` out of it. It looks into neither. So a new language needs no part in the kernel. It needs a program, called the *engine* below, that reads such messages, calls a procedure, and sends back what the procedure gives.

## 2. How to know what a program wants

A program in C uses names that it does not define: `malloc`, `fopen`, `sin`. The compiler cannot know their addresses. It writes them into a table of the object file, the file that it makes of one C file, and the linker fills them in later. The command `nm -u` prints this table.

This is a better source than the program's text. A macro can hide a call; an `#ifdef` can remove one; a search finds both and neither correctly. The table contains exactly what the compiled code can reach. If `open` is in no table, no path through the program opens a file.

Chibi's eight files wanted 64 names. Sorted by purpose, with the number of calls in the source:

| For what | Names | Calls | What became of them |
|---|---:|---:|---|
| mathematics, and division with 128 bits | 19 | 59 | kept; it is calculation and needs no system |
| memory | 6 | 56 | replaced by an allocator over pages from our kernel |
| texts, `strlen` and so on | 7 | 54 | kept |
| numbers as texts, `snprintf` with 17 digits and `sscanf` to check | 2 | 34 | replaced by a function that gives the shortest digits |
| streams to read from | 8 | 33 | dropped; what Chibi reads lies in memory |
| streams to write to | 6 | 5 | replaced by our log |
| descriptors, `poll`, `select` | 7 | 17 | dropped |
| `stat` and `getenv`, to find its library | 2 | 5 | a table of texts in the program; dropped |
| `exit`, `usleep` | 2 | 2 | a sentence for whoever sent the text; dropped |
| kinds of characters, `errno`, an unused table | 5 | | replaced, kept, dropped |

Seen in this way, "without Unix" is less dramatic than it sounds. Three quarters of the calls are for mathematics, memory, texts and numbers. An interpreter calculates; the operating system is at its edges.

The decisions were carried out in three places, from the gentlest to the strongest. Chibi has switches of its own, because it was made for small machines. Then a header in front of each file gives a dropped name a meaning without an effect:

```c
#define fopen(name, how) ((FILE *)0)
```

Every caller already has a branch for "it did not open". The compiler sees that the other branch can never run and removes it, together with everything that only this branch needs. Only for what must *behave* differently is there a patch. For the core alone it had five places; what section 9 describes has made them 32. The published source stays unchanged beside it, with checksums, so the next version can be compared.

## 3. What the switch for threads also switched off

Chibi can run several threads of its own, and this part of its code calls `fcntl` and `poll`. We need no threads of Chibi's, so the first build had `SEXP_USE_GREEN_THREADS=0`. The list became shorter, and everything calculated correctly. Then a test evaluated

```scheme
(let loop () (loop))
```

and it never ended. The interpreter's loop counts instructions down, and at zero it lets another thread run. The same place is where an interruption from outside is noticed. Without threads there is no counter, and without the counter the loop looks at nothing but the next instruction.

A service must be interruptible. The kernel ends a program that calculates for 2 seconds without a pause. If the engine interrupts itself earlier, only the call that looped fails, and the service goes on with its state. So the threads are compiled in, although nobody uses them, and only their calls of Unix are gone. After each 500 instructions the counter reaches zero; the engine then compares its own processor time with the limit, and after 1.8 seconds it raises an ordinary error.

The names in the table said nothing about this. They show what a program asks for, and cannot show what it no longer does. For each part that is removed, a test is needed of something that must remain.

## 4. The numbers that decide

Five programs were written in Scheme and JavaScript with the same algorithms: recursive calls, floating-point numbers, a sieve in a vector, sorting a list of 100,000 numbers, and JSON written and read character by character. The rules stood in the script before the first number: all engines must give the same results, the median of seven runs counts, below a ratio of 1.25 two times are equal. Milliseconds on a Core i7-1165G7 under Linux:

| Engine | calls | floats | vectors | memory | characters | in all, QuickJS = 1 |
|---|---:|---:|---:|---:|---:|---:|
| QuickJS | 73.2 | 29.0 | 68.3 | 748.3 | 30.7 | 1.00 |
| Chibi | 75.3 | 253.1 | 139.4 | 395.8 | 181.5 | 2.25 |
| Chez, bytecode | 114.3 | 355.9 | 146.3 | 202.1 | 109.6 | 2.09 |
| Chez, machine code | 5.3 | 14.2 | 19.8 | 20.4 | 2.8 | 0.12 |
| V8 | 8.5 | 1.6 | 10.8 | 65.2 | 10.2 | 0.12 |

Chez's compiler, written over decades by a few people, is as fast as V8 in the mean of these five. Chibi is as fast as QuickJS in calls and loses where every number with a fraction becomes an object in memory.

For a system in which each service is a process, a second table weighs more. It shows what an engine costs before the service has done anything: the time from the start of the process to its first line, and the memory that a second process with the same engine takes again.

| Engine | Start, ms | Its own memory, KiB |
|---|---:|---:|
| QuickJS | 0.9 | 360 |
| Chibi, core alone, library read from texts | 55.1 | 6,344 |
| Chibi, core alone, heap made before | 1.9 | 808 |
| Chibi with all modules, heap made before | 7.1 | 2,320 |
| Chez with its compiler, machine code | 51.9 | 19,920 |

Thirty services with Chez would hold 600 MB before they do anything, thirty with Chibi 24. Therefore Chibi is meant for ordinary services and Chez for those that calculate, and both read the same description language, so that a service can change its engine by one word in its first line.

The third and the second row of this table are the same engine. The difference is worth a section.

## 5. A start that has already happened

Most of Chibi's library is written in Scheme. `map`, `guard` and even `syntax-rules` are text, 1,468 lines of it, and an ordinary start reads, translates and performs this text. The result is the same heap each time.

So it can be made once, while the engine is built. Chibi has functions for that: they write all objects of a heap into one piece, and a later start copies the piece and corrects every address in it, because it lies elsewhere now. Built-in procedures need more care. They hold the address of a function in C, and in another program that function has another address. Chibi stores the function's name and looks it up at the start, with a service of the dynamic linker that Glimmung does not have.

A neighbouring project, which brings Common Lisp to the same kernel, found a shorter way, and the design was changed to it. Programs of Glimmung are linked for fixed addresses and never moved. If the engine is started once on the building computer, reads its library and then writes out all memory that it has written, these pages can become the first contents of the variables in the program's own file:

```text
 while the engine is built                 for each service
 start, read the library                   the kernel loads the file:
 write out every page that was written       code is shared, written pages are copied
 put these pages into the program's file   the program sees that everything is ready
```

No address has to be corrected, because everything lies where it lay, the functions in C included. For Common Lisp this took the start from 26 milliseconds to 4 microseconds. For Chibi, from the start of the process until the service has said that it runs, 0.5 milliseconds are left of 55. The picture of the heap, with the library, all procedures of R7RS and the part that knows Glimmung, has 1,265 KiB. It rests on three conditions: all memory taken until then lies inside the program's own variables, nothing in it belongs to the building computer, and the program does not notice under which kernel it runs until after that point.

On the laptop, the time from sending a service's text until the service has said that it runs is 42 to 49 milliseconds, and 38 to 39 for the same service in JavaScript. What is left for Chibi to do is reading the person's text and checking the description; no part of its library is read again.

The picture has a price that shows itself only in the comparison with another engine. The kernel copies its pages for each service. Pages that no service ever writes could be shared by all of them, and for Common Lisp 84 % of the picture is of this kind. For Chibi it is 2 %, 7 of 326 pages. Chibi's collector marks a living object in the object's own first word, so the first collection writes into every page that has one. A collector that kept its marks in a table apart would leave these pages as they are.

## 6. A call that waits and holds nobody up

A service asks others. If `battery` needs 300 milliseconds to answer, and ten programs ask a service that asks `battery`, the tenth must not wait for 3 seconds. JavaScript has `await` for this: the function stops there, the program serves others, and the function goes on when the answer has come.

Scheme has something more general, the *continuation*: the rest of a calculation as a value. In `(+ 1 (f 2))`, while `f` runs, the rest is "add 1 to it, and go on behind that". `call-with-current-continuation` hands this rest to a procedure as an argument. Whoever calls it later continues at that place.

With it, waiting is a few lines. A *turn* is what runs between two looks at the messages:

```scheme
(define leave #f)
(define (turn thunk)
  (let ((outer leave))
    (call-with-current-continuation
     (lambda (back)
       (set! leave back)             ; from now on "leave" means: back to here
       (thunk)
       (leave #f)))
    (set! leave outer)))

(define (pause keep)
  ((call-with-current-continuation
    (lambda (rest)                   ; the rest of this turn, as a value
      (keep (lambda (thunk) (turn (lambda () (rest thunk)))))
      (leave #f)))))                 ; and back to the loop
```

A question sends its message, and then `pause` puts the rest of the turn into a table under the number of the question. The loop goes on with other messages. When the answer comes, the loop takes the entry and calls it. The person writes `(battery 'read)` and sees an ordinary call that takes a while.

Two brackets stand in front of `call-with-current-continuation`. What comes back through the continuation is a procedure without arguments, and the outer bracket calls it. It returns the value, or it raises the error that the other service has reported. So an error arises exactly where the question stands, and a handler around the question catches it.

**The mistake.** In the first version, `turn` did not give `leave` its old value back. A turn can begin inside another one: when the last of several parallel questions is answered, the turn that waited for all of them goes on at once. Afterwards `leave` still belonged to the inner turn, the outer one left to the wrong place, and the test ran for ever. It did so in both engines in the same way, and this was the best hint: two programs that share no line had the same fault, so the fault was in the text that they shared.

**The test.** Ten checks run against an imitated kernel with a clock of its own, which goes forward only when nobody has anything to do. "Ten questions of 300 end at 300 and not at 3,000" is then an exact statement, on every computer and under every load.

One pause with its answer costs 5.0 µs in Chibi and 2.8 µs in Chez's bytecode. The way of doing it differs. Chibi copies its stack into the continuation and back, so the price grows with the depth of the calls. Chez keeps its stack as a chain of segments in memory, and a continuation takes the chain as it is.

## 7. Values that must come back unchanged

What goes between services is JSON. The kinds of JSON and the kinds of Scheme do not match one to one, and a loose mapping loses something silently:

| JSON | Scheme | What goes wrong otherwise |
|---|---|---|
| `null` | the symbol `null` | as `#f` or `()` it would come back as `false` or `{}` |
| `[]` | the empty vector | as `()` it could not be told from `{}` |
| `{"mv": 13000}` | `((mv . 13000))` | |
| `3` | an exact whole number | must not return as `3.0` |
| `0.1` | a floating-point number | must return with the shortest digits, `0.1` |
| a whole number beyond 2⁵³ | an exact number of any size | JavaScript would read another number, so sending it is refused |

Twenty-two such values, bytes among them, go to a service and back in the common test (section 11), and each has to return as the same text. On the laptop all of them do.

This is the mapping of SRFI 180, a public proposal for JSON in Scheme. A person who writes Scheme will still return a list where a list is promised. The description helps here. It says `(returns #("number"))`, so the host knows that `(1 2 3)` is meant as `[1,2,3]`. Where nothing is promised, it refuses and says why, instead of guessing.

## 8. A contract and its second reader

Common Lisp is brought to the same kernel at the same time by another helper. So the common part was written first, as a contract: the first line, the messages, the form of the description, the limits, and one test that does not know which language it talks to.

Four things in it did not survive the first use. It said that waiting needs continuations; Common Lisp does it with a stack of its own for each call, and what must hold could be said without naming a mechanism. An example of a description had a field in the wrong places, because it had been written from memory. A part of the format was a list of names where the program that sets the standard writes a list of objects. And Common Lisp has something that no other language here has: after an error the failed call can stay where it is, and a person chooses how it goes on. That needed rules about how many calls may wait, for how long, and with how much memory.

The example is now printed by the program that sets the standard. Its first version had looked plausible to everybody who read it.

## 9. An error that needs memory

A service must survive the mistakes in its text. Three of them would stop it: a loop without an end, a recursion without an end, and data that only grows. Chibi is prepared for the first two. The third one, with a limit of 32 MiB on Linux:

| Line | Published program |
|---|---|
| `(let loop ((l '())) (loop (cons 1 l)))` | no answer after 20 s |
| `(let loop ((s "a")) (loop (string-append s s)))` | segmentation fault after 0.35 s |
| `(make-vector 100000000 1)` | is done; the process had 771 MiB in spite of the limit |

The function that finds a place for an object returns, when there is none, a certain exception in place of the object. Its callers are expected to look. `string-append` does not. It takes the exception for a text. Where a text has the distance to its bytes, an exception has the address of its message. So the program copied 16,777,216 bytes to a place in the middle of its own heap and stopped when it reached a page that it could not write to. With less data it would have continued with destroyed objects.

A check in each caller would be a rule for some hundred places, in this version and in each later one. The other way is to make sure that nobody ever sees the wrong result: the allocating function does not return. It leaves the interrupted functions with `longjmp` and continues where the interpreter was entered, and there the error is raised as an ordinary error of Scheme.

Forgetting functions in the middle of their work is safe under one condition only: nothing may be half done. There is a moment for which the program guarantees this already. The garbage collector can run whenever an object is requested, so all callers must be in order at that point. The jump happens there and nowhere else. The same place serves for the limit of time, so that a multiplication of numbers with millions of digits ends as well.

Three further things had to change before a service survived all three lines:

- **Raising the error needs memory**, for the message, the handler, the answer. Two reserves of a sixteenth of the memory each are kept apart and opened one after the other. If the service's own variables have filled the heap, a reserve stays open for the next request too; otherwise nobody could perform the line that empties them.
- **The collector must not allocate.** It follows addresses with a list of places still to visit and asked the allocator for more when 1,024 were not enough. It now has a fixed table. If that is full, it lets the rest go and afterwards walks over the whole heap, continuing from each reached object with neighbours that were not reached.
- **No object without a type may stay behind.** A first version checked the time after a place had been found. The next collection read the size of the unfinished object, got zero, and never came past it.

All three lines now end with "out of memory", after 46, 10 and 0.8 milliseconds, and the service answers the next question.

## 10. The line in which the mistake is

`(string-append "x" 5)` fails inside the library. A person wants to know the line of their own text. The interpreter's stack has a frame for each call, with the address from which it was called, and a table gives the line for an address. So the engine walks down the frames until a line of the person's file appears. Before this gave right answers, four faults had to be found. The saved address belongs to the *next* instruction, which can be the first of the next line. Where an inner and an outer expression begin at the same address, the table kept only the outer one. For expressions outside of any procedure the compiler dropped the first entry of the table; this and the one before are gaps in the original.

The fourth is a property of the language. A call in last position replaces its caller's frame, so that a loop written as a procedure calling itself needs no memory. In `(define (greet name) (string-append "x" name))` the frame of `greet` is therefore gone when `string-append` fails, and with it the line. The standard requires this treatment for every call in last position. But for a call from a service's text into the library it can matter only for those library procedures that call back in last position, and the standard names them: `apply`, `call-with-current-continuation`, `call-with-values` and `eval`. For all others the compiler now leaves the frame. Loops through the four still run in constant memory.

## 11. One test for every language, and what it found

The service `probe` exists in JavaScript, in Scheme and in Common Lisp. The test asks it the same questions and does not know which one answers: values of each kind there and back, ten questions that wait at the same time, the state over a replacement, mistakes and their lines, limits, documentation. In the simulator JavaScript passed first, as the standard, and Scheme five minutes later. On the laptop both passed in the same run, with 133 checks. A state written by the one version is taken over by the other, in both directions.

The test found one fault in the engine: a service with both a written and a computed documentation showed only the written one. It had more faults of its own. One check accepted a refusal because any text counts as true; another found the word it was looking for in the line that searched for it. A test that has never failed has not been tested.

One number looked bad: the five programs ran 1.5 times slower than in the published Chibi. Half of this was caused by the port. `setjmp` prevents the compiler from keeping variables in registers, because the function may return twice, and it stood in the function with the interpreter's loop. In a function of its own it costs nothing. The other half is the compiler: for this one large `switch`, gcc 11 makes code that is a quarter to a third faster than that of clang 18, from the same source. The project stays with clang, which builds everything else, and leaves speed to Chez.

## 12. What to keep

- Ask the object files what a program wants, not its source. Then test what must still work, because the list cannot show what is missing.
- Take out in this order: the program's own switches, a header that gives a name no effect, a patch. Keep the published source beside it, unchanged.
- Where each program has its own engine, measure the idle engine first.
- What an engine does at every start in the same way can be done once. Fixed addresses make this simple.
- When two independent programs fail in the same way, look at what they share.
- When a rule would have to be followed in a hundred places, look for the one place through which all of them go.
- Handling an error uses the resource whose absence may be the error. Put it aside before.
- A clock that a test controls turns statements about time into exact ones.
- An example in a specification should be the output of a program.

**Open.** How often and how long Chibi's collector stops a service that holds much data; for Common Lisp this has been measured ([[PROJECT REPORT - F12-OS - Why one call in a hundred and forty is slow]]). Whether Chez's compiler works when a page of memory may either be written or be performed, and never both; its source has a switch for this, and nobody here has tried it yet. One result is not understood: Chez's bytecode with a library translated to C needed between 192 and 1,117 milliseconds for the same floating-point program within seven runs.

## Where to read

- Repository: `/home/manuel/code/wesen/2026-12-24--f12-os`, ticket F12-SCHEME: `design-doc/01-how-a-further-language-becomes-a-service-the-contract.md`, `design-doc/02-services-in-scheme-analysis-design-and-implementation-guide.md`, and the diary with the failures.
- `book/kern/devloop/user/scheme/`: `grammar.scm`, `turns.scm`; `host.scm`; `chibi/none.h`, `less-unix.patch`, `engine.c`; the test is `host/languagetest.py`.
- `scripts/five/` in the ticket: the five programs, the rules, the results.
- Chibi Scheme 0.12.0 by Alex Shinn, <https://github.com/ashinn/chibi-scheme>; Chez Scheme 10.5.0, <https://github.com/cisco/ChezScheme>; SRFI 180, <https://srfi.schemers.org/srfi-180/>.
- [[PROJECT REPORT - F12-OS - What a compiled file from a stranger may do]]
- [[PROJECT REPORT - F12-OS - What a finished Linux program relies on without asking]]
