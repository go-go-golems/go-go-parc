---
title: "GLIMMUNG-OS - Process isolation, message queues and program replacement"
aliases: ["Replacing a program while others wait for its answer", "Glimmung OS nucleus", "Programs, messages and replacement"]
tags: [project, operating-systems, glimmung, ipc, scheduling, x86-64]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T15:42-05:00
commit: d7b9801
code: https://github.com/go-go-golems/glimmung-os/tree/d7b9801
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: f1f1c34d-855b-4a38-9697-7c1aa0d7b09b
---

# Process isolation, message queues and program replacement

A program keeps a number. Another program asks it to add 1, a hundred thousand times, and checks each answer. While this goes on, another version takes the place of the first program, a hundred times:

```text
client: 100000 answers, the count is 100000, 6940 ns each, the slowest 132 us, the version changed 100 times
init: the counter was replaced 100 times, version 1 serves now
```

Nobody told the client. Each counter writes its version into its answers, and this is the only reason why the client could count the changes.

This report explains what a kernel has to provide so that this is possible, and one question to which the kernel must *not* give an answer. It needs C, and nothing about kernels.

> [!summary]
> - Each program has its own memory. When it is interrupted, the processor writes its registers directly into a record in the kernel. So the kernel needs one stack, and nothing in it ever waits.
> - A client sends to a queue and not to a program. Only one program at a time may take requests out of it, and another one can be chosen while requests wait.
> - A request that was taken and never answered is not given to anybody else. The client learns that nobody knows what has happened.
> - A model that read the plan as a new developer found some thirty cases that it left open. The answers became the specification.
> - All of this runs in a simulated computer (QEMU 8.2.2 with KVM), on one processor. Nothing has run on the laptop yet.

## Who is there

Glimmung OS is an operating system that we write for one laptop. Its kernel is called the **nucleus**. It offers memory, time and messages, and nothing in its code depends on what a program is for. It starts exactly one, the first in a file with all programs. We call it `init`. That one starts all others and decides what takes the place of what.

Three programs matter here: `init`, the *counter*, and the *client*. A second kernel, the **monitor**, runs beside the nucleus during development. It keeps a history of what the nucleus did in a database, and the tables in this report come from there. An [[PROJECT REPORT - GLIMMUNG-OS - What did the kernel do differently this time|earlier report]] describes it.

## Memory that nobody else can reach

A program uses *virtual* addresses. Tables in memory say which page of real memory each one means, and every program has its own tables. The address `400000` is one page in the client and another one in the counter. Neither can name a page of the other.

One part is the same everywhere. The kernel is in the tables of every program, in the upper half, because the processor continues with the kernel's code at the moment in which a program is interrupted. These entries are marked: a program that uses one is stopped by the processor.

A program that wants to send something tells the kernel where the bytes are. This address is only a number. It could be one of the kernel's own. So the kernel looks it up in the program's tables, checks for each page that the program itself may use it, and then copies. We tried this with an address of the kernel, and the call was refused.

A page that a program uses counts as its own, and so do the tables. Each program has a limit. In all our demonstrations the number of free pages at the end is the same as at the beginning, 121,153, also after a thousand programs have been started and stopped.

## One stack

A running program gives the processor back in three ways. It asks for something, one of its instructions fails, or something outside interrupts it. Its registers have to be kept until it goes on.

Usually a kernel has a second stack for each program and keeps them there. If a function of the kernel has to wait for something, it stops in the middle and leaves everything on this stack. We did not want that. Whoever looks at such a system sees a program that "waits", and the reason lies in return addresses on a stack.

The processor makes another way possible. When it changes from a program to the kernel, it takes a new stack pointer from a structure in memory and writes five registers there. We let it point to the *end of the program's record*. So the processor itself writes into the record, and the next few instructions add the other registers:

```text
 record of a program   [ r15 ... rax | number, error | rip cs flags rsp ss ]
                         <---- our code writes ----->  <- the processor --->
```

Then the kernel changes to its only stack and calls a function in C. On the way out it chooses a program, and loads its registers from its record. Whatever was on the stack is forgotten.

The consequence is a rule: **no function of the kernel may stop in the middle and wait for something.** It does its work and leaves. Inside the kernel, interrupts are off. So whatever one entry into the kernel does is complete before anything else happens. If a program waits for a message, this is written in its record, in a field that anybody can read. The database shows it with one question:

```text
name     state
init     waits
trouble  ready
trouble  ready
```

## Taking the processor back

Two of the programs in this table are loops that never end. Before a program begins to run, the kernel sets an alarm for 5 milliseconds later. The interrupt arrives like the other two ways, and the kernel can choose somebody else.

It chooses the program that has had the least time so far. After 408 milliseconds the two loops had 204 each. A third program wanted to be woken every 20 milliseconds, and was woken 20 microseconds late at most. It had used little time, so it was always the next one.

There is one more rule. A program that has slept for an hour has a very small account, and could keep the processor for a long time. So when somebody wakes, the account is raised until it is at most one turn behind the others.

## A queue, and who may take from it

The client must not name the counter's program, because that one will be gone soon. It names an **endpoint**, a queue in the kernel. At any time, at most one program is its *receiver* and may take requests from it.

Here are two requests in the history. Program 1 is `init`, which plays the client here, and program 2 is a counter:

```text
seq  us     process  event  a        b
69   74193  1        send   1        16
70   74194  2        run    0        0
71   74196  2        took   1        1
74   74203  2        reply  1        16
75   74204  1        run    0        0
80   74214  1        send   2        16
81   74215  2        run    0        0
82   74216  2        took   2        1
83   74218  2        trap   4194498  14
84   74218  1        fate   2        1
```

*(Some lines in which the processor only changes between the two are left out.)*

Request 1 is sent, taken, and answered 10 microseconds later. `init` had to wait, so the processor went to program 2 at once.

Replacing the counter needs nothing new. `init` has created the clients' endpoint, and so it may choose the receiver. It has also created a second endpoint for each counter and has given nobody else a right to it. A replacement goes like this:

1. `init` takes the receiver away from the clients' endpoint. From now on requests wait there.
2. It asks the old counter, at the second endpoint, for its count. A counter does one thing after the other. So when it answers this, it has answered everything that it had taken before.
3. The old counter ends.
4. `init` starts the new one, tells it the count, and makes it the receiver. It finds the requests that have waited.

If the old counter does not answer in step 2, `init` gives up after a second, because every request has a time limit. What should happen then is a decision for `init`. Our demonstration only reports it.

 The slowest of the 100,000 answers took 132 microseconds, and that includes starting a program.

### Who may answer

The answer goes to the *request*, not to the client. Each request has a number that is never used again, and the kernel notes who has taken it. Only this program can answer, and only once. An old counter that woke up late could not answer a request of its successor.

The first plan said that the right to answer "contains the number of the request", and that there are 256 places for requests. The reader of the plan asked what happens when a place is used again: then an old right would fit a new request. So the numbers count upwards for ever, and the place is the remainder after division by 256.

## The question without an answer

Look at request 2 in the table. The counter took it, and its next instruction failed. We made it fail on purpose. The kernel ended the program. It then goes through its list of requests and looks for those that this program had taken. The table shows it as `fate`, less than a microsecond after the `trap`.

Which fate should that be? There are two obvious answers, and both are wrong.

- **"Give it to the next counter."** Perhaps the first one had already added the number and failed just before answering. Then it is added twice.
- **"It has failed, try again."** That is the same mistake, made by the client.

We tried both cases. One counter fails before it adds, and another one after. **In the kernel's view they are identical**: taken, not answered, ended. No kernel can tell them apart, because the difference lies in the memory of a program whose meaning it does not know.

So the client gets the answer `UNKNOWN`. A request that nobody had taken when its time was over gets another one, `EXPIRED`, and may be sent again without danger. If the time ends *after* somebody has taken it, the answer is `UNKNOWN` as well. The kernel looks at the time before it looks at what a program asks for, so an answer in the same moment is late. The second request in the queue, behind the one that killed the counter, was not touched: the next counter answered it.

A service that wants more has to help. It could write down the number of each change together with the change. The kernel cannot do this for it.

## What we believed, and what was true

**"The rules are clear."** I had written the plan in one piece and thought that it was complete. The model that read it listed what was missing: who owns the report of a program that has ended, whether an endpoint lives longer than its creator, what happens to an answer if the buffer for it is too small. Each of these would have been decided anyway, by whatever the code happened to do. Now there is a page of rules, and a test that goes through them.

**"A refusal is a negative number."** In one expression, one branch was `UNKNOWN`, which is −10, and the other one a number of bytes without a sign. C converts both to the same type, and −10 became 4,294,967,286. The client would have believed that it had received four gigabytes. The test for the rules found it in its first run. Our compiler, clang with `-Wall -Wextra`, had said nothing.

**"The way into the kernel is expensive."** One question took 17.6 microseconds at first, and I suspected our simple way of calling the kernel. It was the alarm. Setting it is one instruction, but in a simulated computer the simulator has to carry it out, and we did it on every way out. An alarm that rings too early does no harm: the kernel reads the clock, finds that the turn is not over or that nobody has to be woken, and chooses again. So an earlier one now stays as it is, and a question takes 6.9 microseconds. On the laptop, the relation may be different.

**"The kernel file does not change when a program is added."** This is a promise of the project, and a test compares the files byte for byte. It failed. The code was the same, but 20 bytes differed. They are a sum over the file that includes the names of the source folders, and the test had built in another folder.

## Can the test fail?

A test in which everything is right proves little. So the bundle has a counter that adds one too much at every thousandth answer. The client reported it:

```text
client: FAILED: after 999 questions the count is 1000
```

## What this does not show

One processor runs all programs. With several, two programs could enter the kernel at the same time, and none of the code is prepared for that.

A message has at most 4096 bytes and is copied twice. Larger things need another way, which does not exist yet.

`init` has all rights, and if it ends, everything ends. Nobody watches it.

And no line of this has run on the laptop. The simulator starts with settings that a real firmware may leave differently, and an earlier project has lost days to one such bit.

## If we began again

I would keep the record with the registers in it. All of the kernel's part of this work is about 830 lines, and I think that this is the reason: there is one way in, one way out, and nothing to be found on a stack.

I would write the page of rules before the plan. The plan explained how it works when it works.

What may be useful in five years is a question for every system that passes work on, whether a kernel, a message queue or a payment service: **at which moment does it stop knowing what happened?** Before the work is taken, it can be given to somebody else. After the answer, everything is known. In between, there is an interval in which only the worker knows, and if the worker is gone, nobody does. You can find this interval in any such system: stop the worker at each step, and compare what the sender is told. If two different states lead to the same message, the message has to say so.

## Try it

You need Linux with KVM, and the packages that the project's README lists.

```text
$ tools/build.sh
$ tools/qemu.sh demo=replace
$ tools/qemu.sh demo=fates
$ tools/qemu.sh demo=wrong
```

Each run ends with `good` or `FAILED`. Then change `count += q.number;` in `programs/counter.c` so that the counter answers *before* it adds, and fails in between with `FAIL_AFTER`. What will the client be told, and is it still true?

## Where to read on

- `abi/calls.h`: everything that a program can ask, on one page
- `nucleus/execution/process.c`: `program_stopped()` is the way in, `processes_run()` the way out
- `nucleus/ipc/endpoint.c`: requests and their fates
- `programs/init.c`: the demonstrations
- `ttmp/2026/12/28/GLIM-EXEC--isolated-programs-that-call-each-other-and-can-be-replaced/`: the guide with its page of rules, and the diary
