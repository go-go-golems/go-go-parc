---
title: "F12-OS: Why one call in a hundred and forty is slow"
aliases:
  - F12-LISP report on pauses and limits
  - What a garbage collector costs a small service
tags:
  - project
  - operating-systems
  - common-lisp
  - garbage-collection
  - measurement
  - error-handling
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why one call in a hundred and forty is slow

Glimmung is a small kernel for the Framework Laptop 12. Its services are programs that answer questions by messages. Since today they can be written in Common Lisp. Two reports tell how that became possible: [[PROJECT REPORT - F12-OS - What a failed call needs so that it can wait]] and [[PROJECT REPORT - F12-OS - How a program can begin after its own start]].

This one begins with a number of the first run on the laptop that did not fit. It explains how a slow call can be asked for its reason, what a garbage collector costs a small service, why a common way to describe speed hides just this cost, and what has to be prepared so that a program can still say that its memory is used up.

> [!summary]
> - A cost that falls on one call in $k$ is invisible in the 99th percentile as soon as $k > 100$, however large it is. Our collector comes once in 140 calls.
> - Whoever wants to know why a call was slow lets the program count possible reasons and gives the counters out with each answer. The place where the counter is read decides to which call a reason is given.
> - On this laptop a collection takes 0.87 ms with 3 MiB in use, and 0.48 ms more for each MiB of lists.
> - A limit of the heap is not a limit of the memory. Whatever else takes pages reaches the wall first, and then the error for want of memory has no memory for its own text.
> - Addresses without memory below each stack turn silent damage into an end with a sentence. They cost nothing.

**Status.** 26 December 2026. The engine is ECL 26.5.5, without a C library and without any Unix. The test that all languages of the system have to pass runs on the laptop without a mistake. All numbers here are from the laptop unless another place is named.

## 1. A round that did not fit

A script in the kernel asks a service 2,000 times to add 1. In between it asks the same service written in JavaScript. The first run had three such rounds:

| 2,000 calls in Common Lisp | round 1 | round 2 | round 3 |
|---|---:|---:|---:|
| the middle one | 20 µs | 21 µs | 20 µs |
| the 99th percentile | 31 µs | 648 µs | 72 µs |
| the longest | 1,567 µs | 4,586 µs | 2,370 µs |

The middle one is excellent; JavaScript needs 31 µs. But a service that draws has 16.7 ms for each of 60 pictures in a second. It must know what can take time away, how much, and how often. In the second round, twenty calls or more needed thirty times the usual time.

The obvious suspect is the garbage collector. It is worth writing down what that would mean before looking, because then the measurement can say no.

## 2. When a collector comes

ECL uses the collector of Boehm, Demers and Weiser, version 8.2.8. It stops the program, marks everything that can be reached from variables and stacks, and takes the rest for new data. It begins when the program has asked for enough new bytes since the last time. Its source defines "enough" (`alloc.c`, `min_bytes_allocd()`):

$$A = \frac{2 \cdot C + D/4 + R}{3}$$

$C$ are the bytes in use that may contain addresses, $D$ those that cannot, $R$ the variables and stacks. The work of a collection is roughly proportional to $C + R$, and it comes after a number of new bytes that is proportional to the same. So the cost for each new byte stays constant when the data grow. The pause itself does not stay constant. It grows with $C$.

One `add` of our service asks for 10,048 bytes: the message as text, the values made from it, an event, the answer. With about 1.4 MB between two collections there should be 14 of them in 2,000 calls, evenly spread, in every round.

This already contradicts the table. Fourteen are not twenty, and "every round" is not "the second". The collector can be a part of the answer, but not all of it.

## 3. What a percentile cannot show

There is a second lesson in this calculation. Fourteen of 2,000 calls are 0.7 %. The 99th percentile is the smallest number that is not exceeded by 99 % of the calls, so it ignores the slowest 1 %. A cost that falls on a fraction $f$ of the calls enters it only when $f > 0.01$. Its size does not matter. The pause could be 1 ms or 1 s, and the 99th percentile would be the same.

This holds for every periodic cost: a collection, a log that is written out, a table that is enlarged. In a typical round here the 99th percentile was 38 µs with the collections and 34 µs without them. Whoever had looked only at it would have reported that the collector costs nothing.

The average is more honest and less useful: 14 pauses of 0.87 ms in 2,000 calls add 6.1 µs to each, on top of 26. It says that a quarter of the usual time is added, and not that it comes in pieces of thirty times the usual time. For a service that draws, the length of one pause and the distance between two are the answer, and they are two numbers.

## 4. Asking the slow call

From outside, all slow calls look the same. The program itself knows more. The collector offers a function that is called at each stage of its work, so the engine can write down when a collection begins and ends. A test service answers each `add` with these counters in place of the sum: collections so far, duration of the last one, bytes asked for. The script compares each answer with the one before:

```text
for each call i:
    from  = clock
    c[i]  = ask("add", 1)         counters, read inside of the call
    t[i]  = clock - from
a collection between c[i-1] and c[i] belongs to call i
```

The last line is wrong, and the data showed it. Of 14 collections only 8 belonged to slow calls. Six other slow calls of about 1.5 ms had no collection, and 1.5 ms was just what a collection took on that computer. The counters are read *in the middle* of a call. Making the answer needs memory again, so a collection can come after the reading and before the end of the same call. Its count then appears in the next answer.

```text
 call i                                    call i+1
 ├── work ── read counters ── answer ──┤   ├── work ── read counters ── …
                              ▲
                              a collection here: call i is slow, c[i+1] says so
```

The correction gives a collection between two readings to that one of the two calls that took at least as long as the collection did. After that all 14 of 14 were among the 20 slowest calls.

The rule behind it is general. *A counter that is read inside of an interval says something about the interval between two readings, not about the one between two clocks.* If both are not the same, some events are given to the neighbour. The sign of it is an unexplained delay that is as long as an explained one.

## 5. Two reasons, and how they differ

With the correct attribution, an undisturbed round on the laptop looks like this:

| | with collections | without |
|---|---:|---:|
| the middle call | 26 µs | |
| the 99th percentile | 38 µs | 34 µs |
| the longest | 1,107 µs | 114 µs |

In such a round the long calls are the collector and nothing else. Other rounds had more: 500 and 1,688 µs without a collection, all between 25 and 31 ms after the beginning. The kernel counts the processor time of each program. The script asks for it before and after the round, and in the disturbed rounds a further name appears: a page of the browser with 3 ms in one of them; the services for the card and the database in another, probably because the text of the test service was just being stored.

A call goes from one program to another and back, and at each change somebody else may be first. So the two reasons leave different traces:

| | the collector | another program |
|---|---|---|
| in time | alone, evenly spread | side by side, for some milliseconds |
| duration | nearly constant | anything |
| the 99th percentile | does not move | jumps, in this round only |

The second round of the first run has the trace of the right column. Its 36 ms above the usual time are more than ten collections can explain. In that run nobody had asked who else worked, so this remains a guess, and it is written down as one.

## 6. What it costs to hold data

The same script makes the service hold short lists:

| held | in use | one collection | one in so many calls |
|---:|---:|---:|---:|
| nothing | 3.0 MiB | 0.87 ms | 140 |
| 4 MiB | 7.3 MiB | 3.0 ms | 670 |
| 12 MiB | 15.6 MiB | 6.9 ms | 1,000 |
| 20 MiB | 23.7 MiB | 10.8 ms | 500 |

The pause grows by 0.48 ms for each MiB. Lists are the worst case: each element of 16 bytes holds two addresses, and following them jumps through the memory. Vectors of numbers are allocated as "atomic", and the collector does not look into them.

The last column first grows, as the formula demands, and then falls. This service may have 32 MiB. In the last row there is no room for the bytes that the formula allows. So a collection comes whenever the remaining 5 MB are used up. A program near its limit pays twice: each pause is long, and there are more of them. That is a reason to give a service about twice the memory that it holds.

The rule for judging had been fixed before the measurement: with 20 MiB in use, at most 10 ms are good and more than 30 are not. By interpolation it is 9.0 ms.

## 7. An error that needs what is missing

One of the common tests asks a service to take memory without end. The call has to fail with a sentence, and the service has to go on. What happened was silence for 2.1 seconds. Then the kernel ended the program, because it had calculated for too long.

ECL has a mechanism for this case. The heap has a limit; at the limit it is raised by 1 MiB, so that there is memory for the error. We had set the limit a little below what the kernel gives. A trace of all requests for pages showed the state at the end:

| pages of 4 KiB | |
|---|---:|
| allowed by the kernel | 16,384 |
| in the heap | 14,091 |
| taken by `malloc`, in one piece, for the interpreter's stacks | 2,048 |
| taken by the collector for its own tables | 240 |
| left | 5 |

The last two are not heap, so they are in no limit of the heap. The kernel refused first. ECL's handler raised a limit that was not the reason, made a condition object with a text, and for the text it needed memory. That failed, which called the handler. Each turn of this recursion made a complete collection of 11 ms.

Two changes were needed. The first is *where to count*. There is one function through which all pages come into the program, and the limit belongs there. Then everybody is counted, including those that a later version adds.

The second is *what to keep*. The program holds a piece of at most 1 MiB that nobody uses. When memory ends:

```text
full(n):
    collect; try n bytes once more, quietly        most of it may be garbage
    if there is no piece: end the program, and say why
    give the piece free                            now an error can be made
    signal storage-exhausted                       the call is unwound, answered
later, when the call is over:
    collect; take the piece again
```

The attempt must be made with a different handler, or it would call itself. The piece must be free *before* the condition is made. And it must be taken back afterwards, because otherwise only the first such error can be told. The failing call now ends after 0.14 s, and the service has its state (simulator).

One case remains: a service whose variables hold everything. The piece cannot be taken back, and the next error ends the program, with a sentence of its own. No mechanism can help there without throwing away data that the program still names.

The general form: *for every error, ask what telling it needs, and whether the error itself has taken it away.* Memory is the known case. A full log, a broken screen and a network that is down are others.

There was a mistake of my own in this. I had first read the trace as "the collector's tables took it all" and had passed that on. Only adding up the numbers for a table showed the 2,048 pages of `malloc`. The conclusion was the same; the reason was not, and with the wrong reason the piece of 8 MiB would have stayed. It is 256 KiB now.

## 8. A hole below each stack

Each call that waits has a stack of its own. The interpreter compares the stack pointer with the stack's end at every call of a Lisp function. Functions in C do not. Comparing two lists goes through `equal`, which calls itself for each level, and on a list that is 200,000 deep it needs more than the 512 KiB of its stack.

If the stacks lie side by side, it goes on into the neighbour: the stack of a call that waits for a decision, perhaps for ten minutes. Nothing happens at that moment. The damage appears when the neighbour continues, with a return address that belongs to nobody, and nothing points to the cause.

Stacks need addresses, and a program with 64-bit addresses has more than it can use. So each stack gets 1 MiB of addresses, and only the upper half may be touched. The program asks the kernel to open these pages; the lower half is never opened, and it costs neither memory nor time. The deep comparison then ends with

```text
page fault, a write to 0x40000007fff8
```

8 bytes below the first stack, and the kernel starts the service again (simulator). The service is lost, which is harsh for one bad call. But the mistake has a place and a moment, and nobody else is damaged. The half MiB instead of a single page is there for functions with large local variables, which could step over a page without touching it.

## 9. What to keep

- Before measuring, calculate what the suspected reason would look like. Here "14, in every round" was refuted by "20, in one round" before anything was built.
- Percentiles describe the usual. For periodic costs, state the length and the distance.
- Let programs count reasons, not only durations, and give the counters out with the answers.
- An unexplained event with the size of an explained one is usually the same event, given to the wrong place.
- Put a limit where the resource comes in, not where most of it is used.
- Keep in advance what telling the error needs.
- Check an explanation by adding up all of its numbers, also when its conclusion is right.

**Open.** What the second round of the first run met. How long the pauses are when the processor runs at its lowest clock on battery. Whether the collector could work in small steps between the calls: for that it must learn which pages were written meanwhile. The processor notes this for each page, and our kernel already counts these notes for another purpose.

## Where to read

In the repository, ticket F12-LISP: the guide (`design-doc/01-…`), sections 7.2, 9.4, 10.2 and 15.1; `scripts/10-pauses.py` and `10-pauses.lisp`; the trace in `scripts/results/11-the-end-of-memory.txt`; the diary, step 7. The code: `book/kern/devloop/user/ecl/host.c`, functions `collects` and `full`; `below.c`, functions `below_grow` and `below_stack`. The logs of the laptop: `notes/hw-runs/2026-12-26-cycle50-gen139-…`, `…-gen141-lisp-pauses-and-the-language-test.txt`, `…-gen143-bit-13-and-lisp.txt`. The collector's source is in `reference/ecl/`.
