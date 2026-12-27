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
> - A program that ends when its memory does may leave a function half done at that moment. If the same function reports an error instead, everything around it has to be read again.
> - A page of memory with machine code can be writable or runnable and never both. For a running service this costs 2 %; for compiling a text it costs most of the time, because the switch happens for every byte or word.
> - A list of free memory that is searched from the front each time makes the reading of a text quadratic. Remembering where the last search ended is enough, because free pieces only become smaller between two collections.
> - A program that stays in memory during a sleep can be asked before it what it would leave if it ended. The answer must never be an empty state where the truth is that no copy could be made.
> - A contract between two people who port two languages is finished when the second one has built something with it.

**Status.** 26 December 2026, evening. Both ports are complete, and Chibi, Chez as bytecode and Chez as machine code have passed the common test on the laptop. A service in Scheme with Chibi starts on the laptop in about 50 milliseconds, waits with 1.7 MiB of memory, and answers a question in 36 microseconds, where one in JavaScript needs 31 and one with Chez as machine code 16. Sections 9 to 11 describe the finished port of Chibi, sections 12 to 15 that of Chez and the choice between the two, section 16 a repair in Chibi, which the laptop has confirmed, and section 17 what a service gives before the machine sleeps.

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

Thirty services with Chez would hold 600 MB before they do anything, thirty with Chibi 24. Therefore Chibi is meant for ordinary services and Chez for those that calculate, and both read the same description language, so that a service can change its engine by its first line. These are the numbers from before the ports; section 15 has what became of them.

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

## 12. The same work for a compiler

Chez Scheme consists of a part in C, which has the collector and the access to the system, and of a library and a compiler that are written in Scheme. These two are delivered as compiled files, the *boot files*. A boot file contains code either for one kind of processor or for an imaginary one, whose instructions a loop in C carries out. The second kind is called *bytecode* here. It served as the first step, because the processor never runs anything that the program has written itself, and every error is an ordinary one.

The object files of the part in C wanted 144 names, with 867 calls. The distribution is the same as before: memory, texts and mathematics remain or are replaced; 24 names for files, 18 for compressed files, 16 for processes and persons, 5 for signals go. There is one difference. Chez's library asks for functions in C *by name, while it is loaded*: 282 of them, and 56 are for files, processes and signals. A missing one prevents the start, although nobody would ever call it. So all of them get the same function, which raises an ordinary error with the sentence "there are no files and no processes here: ask a service". Three must give an answer, because the library asks at the start whether descriptors 0, 1 and 2 are files. The answer is no.

The start that has already happened, section 5, works for Chez too, and better. Its collector can move all living objects into a *static generation*, which no later collection looks at. It writes its marks beside the objects and not into them. Of the 2,326 pages of the picture that a service may write, one that waits has written 208. And Chez keeps code apart from data, so 10,840 KiB of the library's code lie in pages that can only be read. The kernel gives such pages to all programs of one file without copying them.

Two faults of this work have the same form, and it is worth a rule. A variable that says "this has been done already" is saved with the picture. In the service it still says so, but what was done has remained in another process: addresses reserved there, a table filled there. The first time it was the test's own imitation of the kernel, and the engine reported "out of memory" with 256 MiB. The second time it was the list of free addresses, and the note about the first time was already written. In a picture of a program *all* its variables are part of the picture.

## 13. A refusal has to leave everything whole

The five programs ran, and when one of them was repeated nine times, the service ended with a page fault. With seven repetitions it had not. It made a vector of a million places, again and again, in a service with 128 MiB. The fault was the same in bytecode and in machine code, and the write went to an address 8,000,048 bytes behind the beginning of a segment. That number is a vector of a million places with its head.

Chez divides memory into *segments* of 16 KiB. When the current one is full, a function closes it, asks for a new one, and opens that:

```text
 close the current segment           its end is written down, its rest given up
 S_find_segments(kind, 489 of them)  published: ends the process if there is no memory
 open the new one                    the pointer for the next object stands at its beginning
```

In the published program the second step always succeeds, or the process is gone. In a service "gone" is not acceptable, so there it raised an error of Scheme, which a handler can catch. The third step was then missing. The pointer for the next object still belonged to a segment that was closed, moved on by the size of the vector that had been refused. The next small object was written there.

The repair is an order: the pointers are set to "no segment" before the question is asked. After it a refusal is a refusal. But two more things were wrong with it, and both concern the rule by which the port decides whether to refuse.

*What was refused could have been given.* The vectors before it were garbage. Chez collects only between two calls, never while it looks for a place, so what nobody needs any more still counts. The procedures that make large things now ask first, and collect if the answer is no.

*The collector itself must never be refused.* It copies what is alive to new segments and frees the old ones afterwards. In between everything is there twice, and there is no way back from the middle. So whether a program may have more memory is not a question about now, but about the next collection:

```text
 needed = what the kernel has given
        + 2 x the new thing                 itself, and its copy
        + large things that are still new   each is copied once, then it stays where it is
        + small things, and 2 MiB more      their copy, and what comes until then
        - segments that are empty already
        + 5.5 MiB                           parts of segments, tables
```

The first version had a simpler rule and took large things for ones that are never copied. The source says otherwise in one line. The test's own output, 48 KiB counted for three vectors of 4 MB, had said that something was wrong.

With this the test passed, and in the simulator the service ended once more: "out of memory", although its own limit was far away. The *kernel* had said no. It promises all programs together half of the free memory, and five engines beside seventy services had used that up. A program that takes memory when it needs it can therefore be refused at any time, for reasons that lie outside of it. The port now has the pages for the next collection promised in advance and cuts new segments from them. If the promise is refused, nothing has begun, and one call fails.

## 14. A page is written or run, never both

Chez translates `(define (twice n) (+ n n))` into instructions for the processor. It writes them into memory and jumps there. The same two steps are what somebody needs who has found a mistake in a program and wants it to run instructions of their choice. For each page of 4 KiB the processor has two bits, "may be written" and "may not be run". If no page is ever both writable and runnable, a wrong write cannot become an instruction: it hits either a page with code, and faults, or a page with data, which cannot be run.

Chez has what is needed for this, because one of its systems, iOS, demands it. Around each write into code there is a pair of calls that switch the page. In the port they lead to a call of our kernel, which a service may use only if its first line has the word `code`. Two places in the published source did not hold. Each procedure took 256 KiB, because the segment was closed after each one, so that no other thread runs what lies beside a page that is being written; with one thread this can stay open. And after a collection the function that makes all code runnable again went through the lists of memory pieces with free space and left out the list of those that had just become full.

Whether it holds is shown by three planted mistakes, each beside the same access where it is allowed: six bytes of data are read and then run; one byte of a procedure is read and then written back unchanged; the same with a byte of the engine itself. All three reads succeed and all three mistakes end in a page fault, the kernel starts the service again, and whoever had asked is told.

The price was measured against an engine whose pages are both, under Linux:

| | written or run | both |
|---|---:|---:|
| a call that adds | 123 us | 124 us |
| five programs, geometric mean, two runs | + 1.6 and + 2.7 % | |
| from a text of 100 lines to the running service | 94 ms | 12 ms |
| from 1,000 lines | 625 ms | 86 ms |

A running service does not notice it. Compiling takes seven to eight times as long, because Chez puts a procedure into its place byte by byte and word by word, and each of these writes has a pair of switches of its own: 21,322 for a text of 57 lines. The compiler does this work in a section that nothing can interrupt, and ends it with a call that exists for processors with a separate cache for instructions. One pair of switches for the whole procedure is therefore enough, and it was built. The rule had been fixed before: a text of 100 lines at least a third sooner, measured in the simulator with our own kernel, and none of the five programs slower by 3 %.

| | as published | one pair for each procedure |
|---|---:|---:|
| switches for 57 lines and 1,500 calls | 21,322 | 1,061 |
| 1,000 lines, Linux | 606 ms | 119 ms |
| 100 lines, simulator with our kernel | 56.2 ms | 52.5 ms |
| 1,000 lines, simulator with our kernel | 206 ms | 158 ms |

Under Linux the text is ready five times sooner. With our kernel it is 7 % for 100 lines, so the rule was missed, and the change was not kept. Both measurements are right. The first one shows how often something happens, and I had read it as what it costs. The same switches cost about ten times as much with Linux's `mprotect` as with our kernel's call.

This table was wrong at first. The script that builds the second engine left it in place under the first one's name, and the next measurement took it for the first. It reported that a text of 100 lines takes 12.7 ms, that is, as if the switches cost nothing, and I passed the number on. Nothing in the output said which file had been measured. Now every measurement prints the checksum of the engine, and an engine that is made wrong on purpose has a name of its own.

## 15. Both engines, and what each number leaves out

Five programs, the same for each language, each as a call to a service, **on the laptop**; the least of seven, in milliseconds. All engines give the same results.

| | QuickJS | Common Lisp (ECL) | Chibi | Chez, bytecode | Chez, machine code |
|---|---:|---:|---:|---:|---:|
| calls, `fib` 27 | 11.8 | 55.3 | 16.5 | 20.4 | 1.1 |
| a vector, sieve of a million | 83.5 | 176.0 | 128.9 | 93.9 | 16.1 |
| floating-point numbers | 13.9 | 84.3 | 87.0 | 130.1 | 6.8 |
| a table with texts as keys | 18.0 | 96.5 | 467.0 | 610.9 | 19.9 |
| small objects, sorted by a function | 40.6 | 83.1 | 197.5 | 109.7 | 8.3 |
| geometric mean, QuickJS = 1 | 1 | 3.66 | 4.43 | 4.41 | 0.29 |

Machine code needs less than a third of the time of QuickJS. In the fourth line the two are equal within what such a measurement can tell: QuickJS has its tables and texts in C, Chez in Scheme. A program that spends its time in the library is as fast as the library. The simulator had given the same order and nearly the same ratios, 4.9, 5.5 and 0.27 for the last three columns.

This table leaves out what somebody who has to choose needs as much. The laptop's numbers again, for the texts the middle of five:

| | Chibi | Chez, bytecode | Chez, machine code |
|---|---:|---:|---:|
| from a text of 3 lines to the running service | 31 ms | 39 ms | 37 ms |
| of 100 lines | 55 ms | 115 ms | 74 ms |
| of 300 lines | 84 ms | 236 ms | 96 ms |
| of 1,000 lines | 454 ms | 631 ms | 181 ms |
| a question that adds two numbers, the middle | 36 us | 41 us | 16 us |
| the 99th of 100 such questions, by their time | 81 to 129 us | 67 us | 21 us |
| memory of a service that nobody asks | 1.7 MiB | 9.5 MiB | 9.5 MiB |
| memory that the kernel must promise it | 7.4 MiB | 20.9 MiB | 20.9 MiB |
| the program itself, once on the card | 1.7 MB | 20.2 MB | 21.3 MB |
| *under Linux:* longest pause of the collector with 500,000 list elements held | 26 ms | 4 ms | 1 ms |

- **Chez compiles each text when it arrives**, and again after each start of the machine. In the speed table this does not appear at all.
- **The memory is mostly copied and then only read.** Of Chez's 9.5 MiB a waiting service has written less than one. If the kernel shared a page until somebody writes it, most of the difference to Chibi would go. This is noted as work of its own and has not begun.
- **In a small question the engine is not everything.** Chez as machine code needs 16 us, and the way of two messages through the kernel is in them. JavaScript, with 31, Chibi and the bytecode add 15 to 25 to that.
- **Not all of a start is the engine's either.** From 3 to 100 lines each engine loses some 25 ms, although Chibi needs only 7 for them. In the simulator the kernel's own count of who calculates gave the answer. The service that keeps new texts on the memory card is told of every step of a start, and compares all its versions with the running services each time. While that service was stopped, 100 lines ran after 13 ms and not after 38. Now it waits until the list of services has been quiet for 50 ms and looks once, and the 100 lines run after 13 ms with it as well (simulator; the laptop's numbers above are from before). On the laptop two more programs were busy during each start: the one that sends pages and the browser that draws them, because the desk's page was told of every step as well. With both repaired, the least of 20 starts of 100 lines went from 33.6 to 13.3 ms there, and the middle from 37.5 to 15.7. That is the time until the answer. The list for the page is now made up to 60 ms after the first step, so a part of that work has moved behind the answer. It is done once instead of at each step, and so it should be less; how much less, the measurement did not say, because it stopped at the answer. The script now also counts the second after it. In the simulator, where no page is open, a start of 100 lines costs all programs together 10 ms until the answer and 8 ms in the second after it, most of these for keeping the text on the card. The laptop has not run it in this form yet. The first explanation had been the network, and a careless measurement had confirmed it: it sent the bytes to a prompt that also writes them into a log. The same bytes to a name that the kernel refuses take 1.8 ms, for 100 bytes as for 50,000.

At first the common test of Chez as machine code did not run on the laptop, and the reason was in the test. It removes its service at the end of one engine and sends it again for the next. On the laptop the old one was not gone yet, the kernel refused the new one, and the test went on without a service. Now it waits until the name has left the kernel's list, and a refusal ends the tests of that engine. In the simulator small services are gone at once, so the repair was tested with one that needs 700 ms to stop. With it, both variants of Chez passed all groups on the laptop, one directly after the other.

The decision follows from the second table, not from the first. A service gets Chibi, unless its first line says `code`; then it gets Chez with machine code. Most services answer small questions, and for them a fifth of the memory counts. Those that calculate, hold much data or are long texts gain more than they pay.

Chez as bytecode is offered to nobody. It beats Chibi with the vector, the sorted objects and the pauses, and in the mean of the five programs the two are equal. But wherever it is ahead, machine code beats it at the same weight, and its own compiler, running as bytecode, needs more than a millisecond for each line. It stays in the build and in the tests: it is the same port without machine code, so a fault that shows in both has nothing to do with the pages. That was the first thing known about the fault of section 13.

## 16. A search that begins at the front each time

On the laptop Chibi took 84 ms for a text of 300 lines and 454 for 1,000. Three times the text should take three times as long, and here it is more than five.

Chibi's heap is a sequence of objects with free pieces between them, and the free pieces form a list in the order of their addresses. Whoever needs memory gets the first piece that is large enough. After a collection the front of the list is full of small pieces, because small objects die between others that live. A pair of 32 bytes fits into the first one. But for each definition the compiler also makes a stack of 8 KiB, and no small piece holds that, so it walks past all of them. The next request does the same again. A longer text has more objects that live, therefore more gaps, and more definitions that walk past them. The time grows with the square of the text.

The first suspicion was another one: the list of all variables, which is searched for each name. The tool that would have shown the truth is not allowed on the computer where all this is measured. A debugger that stops the program every 3 ms and notes where it is needs no permission. In 120 of 177 samples the program was in the function that looks for memory, in 19 in the search for names.

Between two collections a free piece can only become smaller or disappear. What was too small stays too small. So for eleven sizes the engine now remembers the piece before the first one that may do, begins there the next time, and forgets everything at the next collection. It finds the same piece as before.

| | before | after |
|---|---:|---:|
| 300 lines, Linux | 25 ms | 19 ms |
| 1,000 lines, Linux | 256 ms | 59 ms |
| 100 lines, simulator with our kernel | 36 ms | 33 ms |
| 1,000 lines, simulator with our kernel | 291 ms | 90 ms |
| the five programs, simulator | 1 | 0.95 to 0.99 |
| **on the laptop:** 100 lines | 34.9 ms | 34.7 ms |
| 300 lines | 63.0 ms | 50.1 ms |
| 1,000 lines | 440.3 ms | 104.1 ms |
| the five programs | 1 | 0.90 to 1.00 |

The rule for the laptop had been written down before: 1,000 lines in at most half the time, and nothing else slower by 3 %. It was kept.

The search was repaired at the first attempt. The rest of the work was to make nothing else slower. A program that makes only floating-point numbers, and so asks for 32 bytes millions of times, took 6 % longer. I took work out of the function, and it became 14 %. I changed the end at which a piece is cut, which saved more work, and it became 15 %. I aligned all functions, and nothing changed. The cause was that the published function is so short that the compiler puts it into the one that calls it. Mine had grown beyond that, and each number now paid for a call. The list of the program's symbols shows it directly, because in the old program the function has no name of its own. With a short function for the smallest objects the program is 1 % faster than before. One text, a real one of 115 lines, took 4 % longer to start than before, 23.9 milliseconds and not 22.9 under Linux. On the laptop it takes 0.97 of the old time. Why the two differ is not known.

## 17. A program that goes on, and is asked what it would leave

The laptop can sleep with its memory switched on. The kernel and the programs then stay where they are and go on afterwards; only a program that drives a device ends before the sleep and starts again behind it, because the device loses its power. The way back can fail. The kernel then gives up, a fresh one begins, and everything in memory is lost.

When a service is replaced by a new version, it hands its variables on as it ends. A program that sleeps does not end, so nobody has its variables if the way back fails. Therefore the kernel asks every such service before the sleep for a copy of its state, by a question with the name `$state`, all of them at once and with two seconds for all together. Services in JavaScript, C and Go answered it. Scheme did not: the question came into the kernel on the same day as the port, a few hours after the contract that the port had been written from, and nobody had added it there.

For Scheme the answer is nearly what the service gives at its end, and the differences are the interesting part.

- **The program goes on.** The answer must not close anything or change a variable. A service in Rust gets its state for this question as `&S` and not as `&mut S`, so there the compiler checks it.
- **Some things have to be saved first**, and some must be in the copy but not in the state while the service runs, such as a key. For both there is a word in the description, `copies`, with a procedure. It may ask other services and wait for them; the waiting of section 6 holds here, too, and other questions are answered meanwhile.
- **An error means something else.** At the end of a program there is nothing better than an empty state if the real one cannot be written down, because it is too large, for example. The first version of the answer used the same function and gave the same empty object. For a copy that is wrong. A service that refuses is begun by the fresh kernel with what it was given at its own start. That may be hours old, and it is better than nothing. An empty copy that calls itself a success would have replaced it.

The test for it needs a kernel that fails. Nobody but the kernel may ask this question, since a state can hold a key, so a test program is refused, and that is the first thing it checks. In the simulator the machine then sleeps, the kernel comes back, makes a mistake on purpose, and the fresh kernel begins the services with their copies. The service of the common test adds a note to its copy that the running program does not have. If the note is there afterwards, the state came from the copy and from nowhere else. 64 services needed 308 milliseconds, and 300 of these were a wait that the test service has on purpose.

**A word that was compiled anew each time.** While an error inside `copies` was tried out, something else became visible. Where a description wants a procedure stands an expression, the name of one or a `lambda`. The host evaluated this expression at each use. For the start and the end of a service that is once. For an event it is each time the event comes:

```scheme
(on battery.sample (lambda (x) (set! last x)))
```

In Chibi, to evaluate a `lambda` costs 30 microseconds. In Chez, to evaluate is to compile.

| processor time of the engine | Chibi | Chez, machine code |
|---|---:|---:|
| one event, with the name of a procedure | 40 us | 12 us |
| one event, with a `lambda`, before | 72 us | 1,873 us |
| the same, after | 38 us | 12 us |

Now the first use evaluates the expression and keeps the procedure. All earlier measurements had passed this by, because the services that were measured have calls and neither events nor settings. A table of measurements says nothing about a word that is not in the measured text.

## 18. What to keep

- Ask the object files what a program wants, not its source. Then test what must still work, because the list cannot show what is missing.
- Take out in this order: the program's own switches, a header that gives a name no effect, a patch. Keep the published source beside it, unchanged.
- Where each program has its own engine, measure the idle engine first.
- What an engine does at every start in the same way can be done once. Fixed addresses make this simple.
- When two independent programs fail in the same way, look at what they share.
- When a rule would have to be followed in a hundred places, look for the one place through which all of them go.
- Handling an error uses the resource whose absence may be the error. Put it aside before.
- A clock that a test controls turns statements about time into exact ones.
- An example in a specification should be the output of a program.
- When a function that used to end the process returns an error instead, read all its callers. What stands before the call has happened, and what stands behind it has not.
- Ask for the memory of a step that cannot be refused before the step begins.
- In a stored picture of a program every variable is stored, also "this has been done".
- A measurement should say which file it has measured.
- A measurement on another system says how often something happens. What it costs has to be measured where it will run.
- Fix the rule for a change before it is built, and write it into the script that measures. Then a disappointing 7 % is a result and not a discussion.
- To find out what a program waits for, take the suspect away. That somebody else is busy at the same time does not prove it.
- When less work makes a function slower, look at whether the compiler still puts it into its caller.
- An answer that means "it did not work" must look different from one that means "there is nothing". Whoever asks may have something better than nothing.
- Work that is moved behind an answer makes the answer come sooner. Whether it also became less has to be counted separately.
- Measure the same thing twice under two names. How far the two numbers lie apart is the smallest difference that the method can see.
- Beside a table of speeds belongs one of what is paid for them: start, memory, size, and what a small request costs.

**Open.** What a start costs after its answer (section 15) has to be counted on the laptop. Pages that are shared until somebody writes them. And one result from the beginning is still not understood: Chez's bytecode with a library translated to C needed between 192 and 1,117 milliseconds for the same floating-point program within seven runs. That variant was not ported.

## Where to read

- Repository: `/home/manuel/code/wesen/2026-12-24--f12-os`, ticket F12-SCHEME: `design-doc/01-how-a-further-language-becomes-a-service-the-contract.md`, `design-doc/02-services-in-scheme-analysis-design-and-implementation-guide.md`, and the diary with the failures.
- `book/kern/devloop/user/scheme/`: `grammar.scm`, `turns.scm`; `host.scm`; `chibi/none.h`, `less-unix.patch`, `engine.c`; the test is `host/languagetest.py`. For Chez: `chez/config.h`, `platform.c`, `less-unix.patch`, `engine.ss`.
- `scripts/` in the ticket: `five/` with the programs of section 4; `14-code-pages.py`, `15-written-or-run.sh`, `16-large-things.py`, `18-five.py`, `19-a-text-arrives.py`, `20-old-and-new.py`, `22-what-a-start-waits-for.py` and `23-starts-by-turns.py` for sections 13 to 17; the outputs are in `sources/`.
- Chibi Scheme 0.12.0 by Alex Shinn, <https://github.com/ashinn/chibi-scheme>; Chez Scheme 10.5.0, <https://github.com/cisco/ChezScheme>; SRFI 180, <https://srfi.schemers.org/srfi-180/>.
- [[PROJECT REPORT - F12-OS - What a compiled file from a stranger may do]]
- [[PROJECT REPORT - F12-OS - What a finished Linux program relies on without asking]]
