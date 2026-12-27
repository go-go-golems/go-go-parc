---
title: "F12-OS: What a failed call needs so that it can wait"
aliases:
  - F12-LISP report
  - Common Lisp as a language for services on Glimmung
tags:
  - project
  - operating-systems
  - common-lisp
  - interpreters
  - porting
  - garbage-collection
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a failed call needs so that it can wait

Glimmung is a small kernel for the Framework Laptop 12. Its services are programs with their own memory that answer questions of each other by messages. They are written in JavaScript, C or Rust, and since today there is a plan for two further languages, Scheme and Common Lisp. The report on Scheme, [[PROJECT REPORT - F12-OS - What is left of a language when nothing answers its system calls]], tells how one finds out what an interpreter wants from the system below it. This one is about what Common Lisp brings with it that the others do not have: an error that nobody handles does not have to end the call. The call can stay, somebody repairs the program, and the call goes on.

In a normal Common Lisp this works because the program stops and a person sits in front of it. A service may not stop. It has other questions to answer, and there is no keyboard. So the question of this report is technical: what has to be kept, exchanged and told to whom, so that one call stands still in the middle of its work while the same program goes on with others?

> [!summary]
> - A call in progress is more than its stack of C. In ECL it is the C stack, one structure that a single pointer finds, and the present values of all dynamic variables that it has changed. With these three, a change from one call to another takes 15 instructions and a loop.
> - A conservative garbage collector believes that it knows the stack. With several stacks in one thread it has to be told about those that wait, and it has to be kept from *clearing* them.
> - Without signals an interpreter can still stop an endless loop: it counts jumps. Eight places in the interpreter are enough.
> - The whole Unix can be taken out of a full Common Lisp: 200 names of the C library at 636 places before, none after it.
> - A start of 24 to 88 ms becomes one of 5 to 10 µs if the memory after the start is stored in the program's file. That needs fixed addresses and nothing from the program itself.

**Status.** 26 December 2026. The guide is written. The engine, the waiting calls and a prototype of the notation for services have run as programs under Linux that make three system calls themselves. Nothing has run on Glimmung's kernel yet. That is the next step.

**Added later on the same day.** All of it runs on the laptop now, and passes the test that every language of the system has to pass. In a service, the example of section 1 looks like this: whoever asks for `price` gets `The function TAX is undefined` at once; `(look 1)` at the service's prompt shows the function, its place in the text (`service.lisp:11:10`) and its variables; after `(defun tax …)`, `(choose 1 0)` gives 119. Three things were different from what this report expected:

- *The place of a mistake* can be exact, to the column. The reader that finds a missing bracket notes where each list begins; the compiler to bytecode puts this place in front of each form; the interpreter stores it in the frame of the running function. It costs 6 to 12 % of the time in a program that only calls functions.
- *"Three quarters of the memory in use"* (section 8) must be measured right after a collection. At any other moment most of what is in use may be garbage, and a call would be given up for nothing.
- *The stacks* must not lie side by side. Why, and how the end of memory is told, is in [[PROJECT REPORT - F12-OS - Why one call in a hundred and forty is slow]].

## 1. The behaviour, first

This service is asked for the price of something that costs 100. The function `tax` does not exist:

```lisp
(defservice shop "What things cost.")
(defstate *sold* 0)

(defcall price ((net number))
  "With the tax."
  (:returns number)
  (incf *sold*)
  (+ net (tax net)))
```

The output of the run, where `spawn` begins a call and `resume` lets one go on:

```text
> (spawn '(answer "price" "[100]"))
(:WAITS 1 "The function SHOP::TAX is undefined."
          ("Do the whole call again." "Give this call up."))
> (defun shop::tax (net) (* net 0.19d0))
SHOP::TAX
> (resume 1 '(0))
(:VALUE "119")
> shop::*sold*
2
```

Three things are visible here. The call has a number and offers ways to go on, called **restarts**. Between the error and the choice the program does other work, here the definition of `tax`. And the last line shows a limit: `*sold*` is 2, because "do the whole call again" did the counting again. A restart continues, but it does not undo.

## 2. Why the call is still there

In a language with exceptions, raising one means to look for a handler *further down* the stack and to cut the stack off there. When the handler runs, the function that failed no longer exists.

Common Lisp separates the two. Signalling a condition is a function call on top of the stack of the function that failed. It looks for handlers and *calls* them. A handler that returns has declined. One that wants to act invokes a restart, and only then the stack is cut, at the place that offered this restart. If all handlers decline, the last call is that of the debugger, still on top of everything.

An implementation that lets this last call be replaced therefore offers a precise point to intervene. In ECL it is the variable `ext:*invoke-debugger-hook*`. The function there can do anything, as long as it does not return before somebody has decided. Ours collects the restarts, writes them into a structure, and leaves for the main loop *on another stack*.

```text
main loop                         call 1
─────────                         ──────
spawn ──── change of stack ─────▶ (price 100)
                                    (tax 100) → signal → hook
     ◀──── change of stack ─────      "waits", list of restarts
answers others, defines TAX
resume ─── change of stack ─────▶     the hook goes on, invokes restart 0
     ◀──── change of stack ─────  119
```

## 3. What belongs to a call in progress

The change of the C stack is short on x86-64. Six registers must survive a function call by convention, so they are pushed; the stack pointer is stored; the other one is loaded; six registers are popped; and the return address found there belongs to the other call.

An interpreter has more than this one stack. ECL has three of its own: for the values of its bytecode, for the places to which `throw` and `return-from` can go, and for the changes of dynamic variables. In a build without threads, a single pointer finds the structure with all of them, because this pointer is the only thing that would differ from thread to thread. Setting it to another structure exchanges all three. That is the gift of a program that was once prepared for threads: its state is already in one place.

One thing is not in that structure. A dynamic variable is changed for the duration of a call:

```lisp
(let ((*who* :first))
  (serve))
```

There are two ways to implement it. With **deep binding**, each lookup searches a list of the running call. With **shallow binding**, the value is always in the symbol; `let` stores the old one in a list and writes the new one over it. Lookup is one load. ECL uses the second way when it has no threads.

Shallow binding has a consequence that a single-threaded program never sees: *the present values belong to the call that runs.* If a call is left in the middle, its values must leave with it. Each entry of the list and its symbol exchange their contents:

```c
static void go_to(struct strand *to) {
    struct strand *from = now;
    for (b = from->env->bds_stack.top; b >= from->env->bds_stack.org; b--)
        exchange(b);                          /* newest first */
    now = to;
    cl_env_p = to->env;
    for (b = to->env->bds_stack.org; b <= to->env->bds_stack.top; b++)
        exchange(b);                          /* oldest first */
    tell_the_collector(to);
    switch_stack(&from->sp, to->sp);
}
```

The order follows from a call that binds one variable twice. Its list has `(*who*, outside)` and `(*who*, 1)`, and the symbol has 2. Undoing begins at the newest: the symbol gets 1 and the entry 2; then the symbol gets `outside` and the first entry 1. In the wrong order the symbol would end with 1, a value from inside the call that is now visible to everybody.

The test has two calls that wait with `:first` and `:second`, two thousand calls between them, and a look at `*who*` from outside after each step.

## 4. The collector and the stacks that wait

ECL frees memory with the collector of Boehm, Demers and Weiser. It is *conservative*: compiled C does not say which words are pointers, so every word on the stack that could be the address of an object keeps this object alive. The collector asks where the stack begins, takes the stack pointer as its end, and reads what lies between.

With several stacks there are three duties:

1. **Move the base.** At each change it must learn where the new stack begins.
2. **Give it the others.** A stack that waits is not read by itself. At each collection a function of ours pushes its used part, and also the bindings, frames and values of its environment.
3. **Keep it from clearing.** This is the one that no error message announces.

The third deserves its own paragraph. Old addresses stay in the unused part of a stack, below the stack pointer. A later function whose frame covers them without writing to each word would bring them back to life, and with them objects that nobody uses. So the collector occasionally writes zeros below the stack pointer. It remembers the lowest address that the stack has ever reached, and clears down to there (`misc.c`, `GC_clear_stack`, version 8.2.8). In a program with one stack this is safe by definition: nothing lives below the pointer.

If a thread has several stacks in one piece of memory, "the lowest address ever" is the lowest one *of all*. What lies between are the stacks of other calls. A waiting call would find zeros where its return addresses were, minutes later. The build option `ALWAYS_SMALL_CLEAR_STACK` limits the clearing to a small buffer in the function's own frame. We found it by reading the source with the question "what does it assume about the stack?", before it could happen.

There is a fourth trap in the moment of birth. The structure for a new stack is filled with objects from the collected heap, before anything points to the structure. A collection in this short time frees them. Collection is switched off for these few lines.

## 5. Ending a loop without a signal

The kernel ends a service that calculates for 2 seconds without a pause. For the service that would be the loss of everything because of one bad call. The interpreter must act before, at 1.8 seconds.

On Unix one would use a timer and a signal. Without them there are two ways: let the kernel interrupt, which would need a new mechanism and an interpreter that can be interrupted anywhere; or let the interpreter look at the clock itself at places where it is safe. Every endless loop in bytecode jumps back or calls something. ECL's interpreter has seven instructions that jump and one place where a function begins:

```c
#define TICK do if (!--ecl_ticks) ecl_tick(); while (0)
```

After 10,000 of them `ecl_tick` reads the clock. If the time is over, it throws to the outermost place of this call. `(loop (ignore-errors (loop)))` ends, because a throw is no error that could be ignored. `(unwind-protect (loop) (loop))` ends too: the cleanup gets a little time of its own, and then the same happens to it.

What it cannot end is a long calculation in C, which passes none of these places. For that the kernel's limit remains. Two walls of a different kind are better than one, provided that one knows which cases only the second one catches.

This is the only change in ECL's own source.

## 6. Taking the Unix out

The method is the same as in the report on Scheme: compile, and let `nm -u` say which names the object files want from outside. For a full Common Lisp the list is longer:

| For what | Names | Places | What became of them |
|---|---:|---:|---|
| files and streams | 46 | 159 | taken out; files will be messages to a service |
| processes, environment | 16 | 38 | taken out |
| signals | 10 | 49 | taken out; section 5 and a comparison of the stack pointer replace them |
| pages of memory, `malloc` | 10 | 51 | our own, over pages of the kernel |
| where stack and variables lie | 8 | 11 | our own addresses |
| time, chance, the end, messages for people, numbers as texts | 30 | 80 | our own |
| bytes, jumps, flags, mathematics, one function of its own | 80 | 248 | kept; they only calculate |

The sum is 200 names at 636 places, in 67,625 lines of C, 28,733 lines of Lisp, a collector and a library for large numbers. It took about 600 lines to replace them. The first compile against headers with a few lines each is the most useful step, because everything that is missing appears at once, with file and line.

The result is a static program of 3.0 MB that asks its surroundings for a line of output, the time and the end. In five small programs it is not slower than the same ECL built normally for Linux. Compared with QuickJS, the interpreter of our JavaScript services, it takes between 2.2 and 8.7 times as long.

## 7. A start that is stored

The start of ECL builds the language: it makes the symbols and runs the first part of each Lisp module. The result, about 4 MB of tables, is the same each time. After the start the program writes all of its writable memory to a file, and a script of 42 lines puts it into the program's own file, in place of the first values of its variables. The next start finds a variable `booted` that is already 1.

The conditions are few and worth writing down, because they hold for any program:

- all addresses are the same in each run: no random placement of program, stack or heap;
- the stack that is used at the moment of the copy is part of the stored memory;
- nothing outside belongs to the state, such as an open file or a connection;
- whatever must differ from run to run is made anew: the clock's origin, limits, and above all the random numbers.

The time falls from tens of milliseconds to 5 to 10 µs. The price is memory. A kernel that copies all writable pages of a program when it starts copies 1,622 of them for each service, 6.5 MB, although a small service later writes to 221. A kernel that shares a page until somebody writes to it would need 0.9 MB for it. Whether ours should learn this is an open decision.

## 8. How a failed call may wait in a service

The mechanism alone would be a way to fill a service with ruins. The rules that go with it:

- **Whoever asked gets the error at once.** They do not wait for a person. A value that a restart gives later goes to the person who chose it.
- **Four calls at most, ten minutes each.** At a fifth the oldest is given up, with its cleanup forms, and the log says so. The same when three quarters of the memory are in use, and for all of them before the service is replaced.
- **Some errors never wait:** those of time, of memory and of the stack's depth.
- **What holds something that others need must not wait.** The program says so with one form, `(without-waiting …)`; an error inside of it ends the call at once. A transaction of the database cannot be held in this way in any case, because our database takes a whole transaction as one question.

The last point is the general one. A stack that waits is harmless as long as only its own variables are on it. It becomes a danger with the first lock.

## 9. What to keep

- To suspend a computation, make a list of everything that is "the present state": registers, stacks, the pointer to the environment, and *global places that hold values of the running call.* The last kind is easy to miss, because it works perfectly with one call.
- Ask of each library that touches the stack what it assumes about it. Conservative collectors read it, clear it, and compute its end.
- Programs that can be built without threads and could be built with them have their state in one place. That build without threads is the best base for changing between computations oneself.
- An interpreter that counts its jumps needs no timer.
- An error text that arrives immediately, and a call that remains, do not exclude each other.

What was not done: one candidate, AmiLisp, was read and not measured, because the safety check of the tool refused to build it. NPT, another Common Lisp in plain C, could be built and stopped at every start for a reason that is not known. The numbers come from a computer on which others worked at the same time; those that stand beside each other were measured in turns.

## 10. Added later on 26 December: the files come back, as questions

Section 6 took 46 names for files and streams out of ECL. A Common Lisp without `load` and `open` is a strange one, though, and a service may want to keep something. So the words are there again, and none of the 46 names is. Two services keep files: one those of the person, and one those of each service, which no other service can see. `load`, `open`, `probe-file`, `directory` and the others are now functions of about 250 lines that ask these two by messages. A path says which one is meant: `home:/letters/a.lisp`, `private:/names.txt`.

Three questions had to be decided, and each has an answer that holds for other systems without files of their own.

**When is a file written?** The stream collects what is written, and only `close` sends it. `with-open-file` closes with `:abort t` when an error leaves its body, and then nothing is sent: the old file is still there, whole. So the language's own rule gives what a program under Unix has to build itself with a second file and a new name. The price is that a file has to fit into the service's memory.

**Which file is read?** An answer has at most 1 MiB. A larger file is several answers, and between two of them somebody may write the file. Then the first half would be from the old content and the second from the new one. Therefore the loader first asks about the file, gets a number that stands for exactly this content, and gives the number with each further question.

**Which errors mean "there is none"?** Common Lisp has the condition `file-error`, and programs handle it by going on without the file. Only the answer "missing" becomes such a condition. "The card is away" does not: a program that takes "I could not look" for "there is none" would begin with an empty state and later write it over the good one.

Two traps cost time:

- **`home:` belonged to somebody.** When ECL starts, it defines a *logical host* with the name `HOME`. Such a name comes before a volume, and its paths have other rules. `home:/notes/today.lisp` came back as `HOME:/NOTES/TODAY.LISP`. The list of logical hosts is now emptied before the engine's memory is stored.
- **A stream that never came back.** ECL 26.5.5 has a stream that writes octets into a vector. When the vector is full, the function reads its size once, makes the vector larger and compares with the old size again, for ever. The count of jumps from section 5 did not see it, because the loop is in C and not in the interpreter. In the test a limit of processor time around the whole program ended it. That is why both walls are needed: the interpreter's own, which ends one call, and the one around the program.

A file of 1,048,577 bytes was read and written again in 50 to 92 ms in the simulator, and in 50 ms on the laptop, where the files lie on its memory card.

## 11. Added later on 26 December: a register that reads differently each time

*(Corrected the same afternoon. The first version of this section said that the processor needs long to set a flag anew. The remedy was right, this explanation was not. How that came out is told below.)*

Five small programs were written twice, in Common Lisp and in JavaScript, to compare the two interpreters. A rule had been fixed before the measurement: up to 10 times as long as JavaScript is as expected, above 12 is to think about. On the laptop four of them took 2.1 to 5.8 times as long. The fifth, which computes with floating-point numbers, took 18.6 times as long. The simulator, on a computer with a processor from AMD, had said 10.1.

The obvious explanation was that ECL makes an object for each floating-point number. It does. But the other four programs took about half the simulator's time on the laptop, and this one took longer there. Making objects would have become faster with the rest. So the reason had to be something that costs much on one processor and little on another.

Two products separated it, repeated 200,000 times each. 1.5 × 1.5 has an exact result; 1.1 × 1.1 has to be rounded. Nothing else differs. The time for one step in ECL:

| | exact | rounded |
|---|---|---|
| the laptop | 44.5 ns | 138.3 ns |
| Intel i7-1165G7 | 50 ns | 155 ns |
| AMD Ryzen 9 3950X | 85 ns | 82 ns |

The processor notes in a register, MXCSR, what happened in floating-point operations: a division by zero, a result that is too large, and also "this result was rounded". Such a flag stays until a program clears it. Common Lisp has to report the first two as errors, so ECL reads the register and clears all flags before each operation, and reads it again afterwards to look at four of them. It never looks at "rounded", but clears it with the others, and almost every operation sets it again.

The remedy is one condition: write the register only if a flag is set that somebody looks at. "Rounded" then stays set. A second reason was found beside it: in ECL's bytecode `(* a b)` is `1 * a * b`, two products and two objects. With both corrected, the program takes 82.6 ms on the laptop and not 259.5: 5.9 times as long as JavaScript and not 18.8. Three rules for this measurement had been written down before it, and all three were met.

### Why it was slow

Setting the flag anew seemed to be what takes so long. A small program in C, with the same steps around two products and nothing else, says something different (i7-1165G7, both products together):

| | ns |
|---|---|
| read, clear, product, read, for two exact products | 8 |
| the same for an exact and a rounded one | 92 |
| the same without any reading: the flags are cleared and set as often | 1.6 |
| two exact products; the flag changes only because the program writes it, and is read | 87 |

The flag may change as often as it likes while nobody reads the register. What costs is a read that finds another value than the read before, about 42 ns each time, whoever has changed it. ECL's `1 * x * x` is an exact and a rounded product, so the register read "not rounded", "rounded", "not rounded", and so on: two changes in each step. Leaving the flag set makes all reads alike, and that is why the remedy works. On the processor from AMD the same two rows take 26 ns each.

It may be that the processor goes on with the old value while the read is under way and has to begin again when it was wrong. That is a guess. Intel's optimization manual says only that a read of this register has "a fairly long latency" and that a write is "a serializing instruction" (248966-051, section 3.9.3). This part was measured on the desk computer; the laptop's 94 ns for two changes fit it.

### What is worth keeping

- A comparison of *ratios* between two computers says more than the time on one of them. If one program does not follow the others, look for something that depends on the processor.
- On the AMD computer the first correction showed no difference at all. Whoever measures only where the programs are built would have thrown it away.
- A remedy that works does not prove its explanation. "Leave the writing out, and it is fast" fitted several explanations. The one that was written down first fell when it was asked for its number in a program that contains nothing else.

## 12. Added later on 26 December: how a page learns that a call waits

A call that waits is of use only if somebody learns of it. Every service of this system has a page, made from the service's description of itself. The page now lists the failed calls that wait and has a button for each way in which a call can go on. Three things about it hold for other systems with a prompt.

**A program must not ask through the prompt of a person.** The first idea was that the page types `(waiting)` every two seconds, since the prompt has this function already. But a prompt has a memory. In Common Lisp `*` is the value of the last line and `+` the line itself. A person who types `(+ 1 2)` and then `(* * 2)` expects 6; if the page has asked in between, `*` is a list of waiting calls, and the product is an error. So the engine got a question of its own for this, `$waiting`, that leaves the prompt's variables alone. The test types these two lines with a pause of four and a half seconds between them, and gets 6.

**The answer contains the lines that a person could type.** For each way the page gets a text for its button and a line, `(choose 3 0)`. A press sends this line to the prompt, where it stands with its result. So the page contains no word of Lisp, another language with waiting calls can use it as it is, and a person who has pressed the button three times knows the line.

**A way may want a value.** Common Lisp has no question for "how many arguments does this restart take?". The convention that exists is `:interactive`, a function that a restart brings along to ask a person for values. The engine takes it as the sign, together with the two standard names `use-value` and `store-value`. The answer then says at which place of the line the value belongs, and the button writes the line into the prompt with the cursor there instead of sending it.

The test for the page found a mistake that was older than the page's new part. A service in Common Lisp was shown as "JavaScript". The page had the right word at first, from the service's description. One second later came the kernel's regular report, in which every service that is a text has the language "js", and the page let the newer message overwrite the older one. The newer message was not the better informed one. The page now reads the language once, from the description, and takes from the report what the kernel knows better: state, memory and time.

## 13. Added later on 26 December: a program that sleeps, and what a copy of it leaves out

The laptop can sleep while its programs stay in memory. Afterwards the same kernel goes on, and each program continues at its next instruction. The way back can fail; then a fresh kernel starts, and everything in memory is lost. So before each sleep the kernel asks every service for a copy of its state, a small text in JSON, from which a fresh kernel could begin it. The rules of this copy are the same for all languages of the system, and the report on Scheme explains them. For a language in which failed calls wait there is a further question: what becomes of such a call?

A test tries both ways. A call fails and waits. The machine sleeps for ten seconds.

| | the same kernel goes on | a fresh kernel begins the service |
|---|---|---|
| the service's variables | as they were | as they were, from the copy |
| the failed call | still waits, and can be repaired | is gone |
| a variable that was made at the prompt | is there | is gone |

In the first case nothing had to be done for it. The stack of the call lies in the program's memory, and the memory was kept. One detail matters: a waiting call is given up after ten minutes, and a night is longer than that. The clock of the programs stands still during the sleep. In the test it went on by 1.7 seconds around ten seconds of sleep, which is the time in which the machine was awake. So the call is still there in the morning.

In the second case the call cannot be saved with the copy. A value such as a number or a list can be written as text and read again by another program, even in another language. A call in progress is a row of return addresses and of pointers into the memory of one particular process. No other process can use it. **A copy of a program's data is not a copy of the program**, and a system that offers both should say which one a person gets.

**An error while the copy is made must not wait.** Everywhere else in this engine a failed call waits for a person. The code that makes the copy is a call, too, and it may run a function of the service that fails. But at this moment the laptop is about to sleep, nobody is at the prompt, and the kernel has two seconds for all services together. So this call belongs to those that answer with their error at once. The kernel then keeps what the service was given at its last start.

**A smallest value that was wrong five times.** For Scheme it had turned out that a function written directly into a description was compiled again at each event. The engine for Common Lisp makes it once, as its code shows. A measurement should confirm that: 300 events for a service that names its function, 300 for one that has it written in place, by turns, and the least of several rounds. The result was 15 to 16 microseconds with the name and 19 to 21 without it, five times in a row.

The two functions had the same bytecode, and in a loop both took 0.15 microseconds. With 1,000 events in each round, and with 3,000, both ways took 19. Somewhere in the 300 events of the one service lay about 1.2 milliseconds of other work, and in those of the other service none. One run of the garbage collector fits this; the runs were not counted, so it remains a guess.

The least of several rounds is a good measure against disturbances from outside, because they come in some rounds and not in others. It does not help against work that the program itself does in every round. A cost that comes once in some hundred steps needs rounds that are long enough to contain it many times. Whether they are, a second measurement with longer rounds tells: the time for one step must not change.

## Where to read

In the repository, ticket F12-LISP: the guide (`design-doc/01-…`), the diary with all errors (`reference/01-diary.md`), `scripts/02-ecl-without-unix/strands.c` for sections 3 to 5, `build.sh` for section 6, `snapshot.py` for section 7, and the outputs in `scripts/results/`. The rules for all languages are in ticket F12-SCHEME, the contract. Section 10 is `book/kern/devloop/user/ecl/files.lisp`, with the shared test in `host/languagetest.py`, group `files`. Section 11 is `scripts/14-costs.py` with `results/15-costs.txt` and `scripts/17-flag.c` with `results/17-flag.txt`; the corrections are in `user/ecl/include/fenv.h` and `user/ecl/build.sh`. Section 13 is `state-copy` in `user/ecl/host.lisp`, with `scripts/20-an-event.py`, `scripts/21-a-call-sleeps.py` and their outputs. Section 12 is `js/www/service.js` and `user/ecl/prompt.lisp`, with `scripts/18-panel.mjs`.
