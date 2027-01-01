---
title: "GLIMMUNG-OS - Run history with an event ring and SQLite"
aliases: ["What did the kernel do differently this time?", "Glimmung OS history", "SQLite inside of a kernel", "A ring of events between two kernels"]
tags: [project, operating-systems, glimmung, debugging, sqlite, concurrency]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T15:12-05:00
commit: c7d9472
code: https://github.com/go-go-golems/glimmung-os/tree/c7d9472
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: f1f1c34d-855b-4a38-9697-7c1aa0d7b09b
---

# Run history with an event ring and SQLite

A kernel hands out memory in pages of 4096 bytes. Whoever has taken a page has to give it back. If one page is forgotten, nothing happens at first. The kernel goes on, every answer is right, and there is one page less. After some days there are none left, and the program that then stops has nothing to do with the mistake.

Here are two runs of the same kernel. Each one takes 100 pages and gives them back. In the second run it forgets one. These are the lines that they write into their logs:

```text
trial tidy: 55634 frames are free
trial leak: 55633 frames are free
```

*Frame* is another word for a page of physical memory. The log shows that one is missing. It does not show which one, and in a real case nobody would have written these lines at the right moment.

Now we ask the same machine another way:

```text
$ tools/glim differences
seq  event  a                 b      event_before  a_before          b_before
3    trial  ffffffff80003500  0      trial         ffffffff80003590  0
145  give   2f000             55576  give          2e000             55576
146  give   50000             55577  give          2f000             55577
...
```

This compares the last run with the one before it, one step at a time. `seq` counts the steps, and only those that differ are shown. Step 3 differs because the two runs began different tests. Then they do the same for 141 steps. At step 145 the earlier run gave back the page at address `2e000`, and this run gave back `2f000`, the next one. From there on it is one page ahead. So `2e000` is the page that was forgotten.

This report explains how a kernel can be made to answer such a question, and what we had wrong on the way. It needs C and a little SQL, and nothing about kernels.

> [!summary]
> - A kernel under test writes small structures into a ring in memory. A second kernel in the same machine copies them into an SQLite database. The first one never waits for the second.
> - Our plan for recognising incomplete structures was wrong. A test with four writers found 1,908 mixed ones among 12 million. The reason was a case with three participants, and the plan had drawn only two.
> - SQLite runs inside of a kernel without an operating system. It needs 15 small functions from outside. If one of its instructions fails, the history is lost and the kernel goes on.
> - New rows go to a memory card about once a second. The code for this survived 5,000 simulated losses of power without losing a confirmed change.
> - The two kernels have run together in a simulated computer only (QEMU 8.2.2 with KVM). The ring and the code for the card were also tested alone, as ordinary programs. Nothing has run on the laptop, and how a real card behaves is not known yet.

## Who is where

Glimmung OS is an operating system that we write for one laptop. While we develop it, two kernels share the machine. The **nucleus** is the kernel that we are building. The **monitor** is a small second kernel for the developer. It has one processor and 256 MiB of memory for itself, and the nucleus has the rest.

```mermaid
flowchart LR
    subgraph machine[One computer]
        subgraph N[Nucleus, processor 1]
            R[(Ring of 4096 events)]
        end
        subgraph M[Monitor, processor 0]
            D[(SQLite in memory)]
        end
        C[(Memory card)]
        R -->|copied all the time| D
        D -->|new rows, once a second| C
    end
    G[tools/glim or a browser] -->|a question in SQL| M
    M -->|rows| G
```

The monitor can read the nucleus's memory, stop its processors, and put a new nucleus into the place of the old one without restarting the machine. An earlier report, [[PROJECT REPORT - GLIMMUNG-OS - Holding, reading and replacing a running kernel|Stopping, inspecting and replacing the nucleus]], explains how. What matters here is where the history lies. The nucleus is the program that is expected to fail. So its history is kept in memory that belongs to somebody else.

The developer sits at another computer. The command `tools/glim` sends requests to the monitor over the network.

## What should be written down?

The nucleus had a log before, lines of text for people. A program cannot compare two logs well, because it would have to understand the sentences first. And nobody would want to read a line for each page of memory.

So the nucleus now writes **events** as well. An event has a fixed size of 40 bytes: a kind, the time, the number of the processor, and two numbers `a` and `b` whose meaning depends on the kind. For `take` and `give`, `a` is the address of the page, and `b` is how many pages are free afterwards. There are seven kinds today, because seven things happen in this young kernel.

One event costs little. The events themselves show it, because each one has a time: in the simulator, two neighbouring `take` events were about 65 nanoseconds apart. This includes finding a free page. That is why every single page can be recorded.

## A ring, and a reader that is not waited for

The nucleus has no database and must not depend on the monitor. It has an array with room for 4096 events. After the last place it goes on with the first one and overwrites what is there. Such an array is called a **ring**. A counter, `begun`, says how many events were begun since the start. Event number `n` goes into place `n % 4096`. (The code stores `n + 1` as the number, so that a place that was never used does not look like event 0.)

The monitor has a single loop, and in each round it looks at `begun` in the nucleus's memory. If the counter is larger than the number of events that it has already seen, there are new ones. It copies them and puts them into the database. If the nucleus is faster, events are overwritten before they are copied. The numbers show this: they are given out without a hole, so a hole in what the monitor has is the number of lost events. It is stored with the run.

The difficult question is another one. **The monitor copies an event while the nucleus may be writing it. How does it know that the copy is whole?**

### The plan

The plan was this. A writer takes a number by increasing `begun` in one indivisible step, so no two writers ever get the same one. Then it writes time, `a`, `b` and the kind into the place. Last of all it writes the event's own number there. A reader that expects event 7 and finds the number 7 knows that everything else had been written before. If it finds the number of an older event, the new one is not complete, and it comes back later. After copying event `n`, the reader looks at `begun` again. If it is more than 4096 larger than `n`, somebody has begun to use the same place for a later event, perhaps while we were copying. Then the event counts as lost.

These two rules cover a writer in the middle of its work, and a reader that is too slow. I believed that there were no other cases. I had drawn the writer and the reader and gone through the possible orders.

### What the test found

Before it went into the kernel, the code ran on an ordinary computer. Four threads wrote three million events each, as fast as they could, and a fifth one read them. In every event, `b` was computed from `a`. So a mixture of two events would show.

```text
11978495 read, 21505 lost, 1908 torn, 29342 out of order
```

1,908 events were mixtures ("torn"), and the reader had accepted all of them.

The explanation needs three participants. Follow place 5 of the ring:

```mermaid
sequenceDiagram
    participant A as Writer A
    participant P as Place 5
    participant B as Writer B
    participant R as Reader
    A->>A: takes number 5
    Note over A: is held up before it writes anything
    Note over B: the others write 4095 more events
    B->>B: takes number 4101
    B->>P: writes time, a, b, kind
    B->>P: writes the number 4101, last
    A->>P: goes on: writes its old time and a
    R->>P: copies: number 4101, but time and a from A
    Note over R: both rules are satisfied, and the event is wrong
```

Writer A took its number and was then interrupted. On an ordinary computer the operating system does that when another program wants the processor. Meanwhile the others went once around the ring, and B wrote a complete event into the same place, 4096 numbers later. When A continued, it wrote its old values over it. A had increased `begun` long before, so this late write changes nothing that the reader looks at.

Can this happen in our kernel, where nobody else wants the processor? In a simulated computer it can. The host may take a processor away from it between any two instructions. On the laptop, the firmware can interrupt a processor for a short time as well. Whether that is ever long enough for a whole round of the ring, we do not know.

### The repair

The mistake was to let one field speak for the others. The number was the last thing to be written, but this says something only about its own writer. So now the field contains the number *combined with everything else in the event*:

```c
e.seal = number ^ e.ticks ^ e.a ^ e.b ^ kind_and_processor;
```

`^` is the exclusive or. Applying the same values a second time removes them again. So the reader computes `seal ^ ticks ^ a ^ b ^ kind_and_processor`. If all fields come from the same event, the result is its number. If one of them comes from another event, the result is some other number, and the reader rejects the copy.

The same comparison also recognises an event that is only half written. The order of the writes does not matter any more. With this change, two runs of the test read almost 24 million events, and none was mixed:

```text
11970746 read, 29254 lost, 0 torn, 0 out of order
11705139 read, 294861 lost, 0 torn, 0 out of order
```

It is not a proof. Two events could differ in such a way that the differences cancel each other. The time makes this unlikely. The two events of a mixture are at least one round of the ring apart, so their times always differ, and other fields would have to differ by exactly the same bits.

## A database without an operating system

SQLite is a database in the form of one C file with 260,000 lines. It has no server. A program calls its functions, and they run in this program. That fits a kernel with a single loop well.

An ordinary SQLite asks the operating system for memory, files, time and locks. Here there is no operating system. But SQLite can be compiled so that somebody else provides these things. We compiled it for our kernel and looked at which functions were missing. There were 15. Thirteen are small functions of the C library, such as `memcpy` and `strlen`. The other two are the place where one tells SQLite how files, time and random numbers work here.

**Memory.** SQLite gets one block and divides it by itself. The database lies in a second block, and here a function of SQLite helped that is made for something else: `sqlite3_deserialize()` takes a buffer in memory and uses it as if it were the database's file. So the buffer *is* the file. To send the database to the developer's computer, the monitor copies the buffer. The result opens with any SQLite.

**How large the blocks have to be** came out of a trial, too. In 96 MiB there was room for 1.7 million invented events. Then the question "how many events of each kind?" failed with `out of memory`. To form groups, SQLite had sorted all rows in its working memory, for which I had given it 16 MiB. An ordinary computer would have used a temporary file. Now the working memory is as large as the database, about 71 MiB each, and a third block of the same size takes the copy for sending.

### What if it fails?

The monitor exists so that something still works when a kernel fails. Now it contains 260,000 lines that we did not write. A mistake in them would normally end the monitor in the same way as any mistake in a kernel.

So every call into SQLite goes through one short function in assembly language, `guarded()`. It notes the stack pointer and then calls. If an instruction fails meanwhile, the processor calls the monitor's trap handler, as always. The handler sees that somebody is guarded. It changes the saved registers, so that the processor does not return to the instruction that failed, but to the end of `guarded()`, with the stack as it was before the call.

Afterwards nothing in SQLite's memory can be trusted, not even its own notes about which parts are free. The monitor gives SQLite the same block again as if it were new, and begins an empty database. A function `fail()` that writes to address 0 exists for trying this out:

```text
$ tools/glim sql "select fail()"
glim: there is no history, or this question has destroyed it
$ tools/glim sql "select run, why, settings from runs"
run  why      settings
4    crashed  trial=null monitor=on
```

The runs 1 to 3 are gone from memory. Run 4 is there again, because its events were still in the nucleus's ring, and the monitor read them a second time. (Its settings say what it did: `trial=null` writes through a null pointer as well, but in the nucleus.)

This protects the monitor from an instruction that *fails*. It does not separate the two. SQLite uses the same memory as the rest of the monitor. If it wrote to a wrong address that exists, it would damage something without a fault, and nobody would notice at once. An endless loop inside of SQLite is stopped only during a question from outside, which has a time limit. A real separation needs programs with memory of their own. The nucleus is going to have them, and the monitor is not.

## Asking

A question arrives as one SQL statement. The monitor allows only statements that read, and stops each one after two seconds. During this time it does nothing else, because it has only one loop. If the nucleus crashes meanwhile, the monitor notices it, and saves it, when the question has ended.

The tables are simple. `runs` has a row for each run of the nucleus: its build, its settings, when and why it ended. `events` has a row for each event. `places` says where a processor stood when the nucleus was stopped or had crashed. The comparison at the beginning of this report is a stored query over `events`, called `differences`.

Two more tables are not stored at all. When somebody asks for `frames`, SQLite calls a function of ours for each row, and this function looks into the nucleus's own list of pages at that moment. So the history can be compared with the present. The history says that page `2e000` was taken and never given back. Is it still in use?

```text
$ tools/glim sql "select printf('%x', address) as page, use from frames
                  where use = 'given out'"
page   use
2e000  given out
```

The machine has 126,824 pages, and this is the only one that the nucleus has given out at this moment.

![The page of the monitor in the browser, with the comparison of two runs. The first differing step after the beginning is number 145.](_assets/glimmung-monitor-differences.png)

One control is important for such a comparison. If two runs of the same kernel always differed in some detail, for example in the order of the pages, the list would be long and useless. We started the same trial twice. The answer was `no rows`. This kernel has one running processor and no devices, so it does the same each time. That will change. With several processors, the order of events will differ from run to run without any mistake, and comparing step by step will not be enough.

### What the monitor misses

There is a trial that takes *all* free pages, writes to each, and gives them back. It produces 111,288 events in about 6 milliseconds. While it was also saving to a card, the monitor stored about 5 % of them. Without a card it was up to 12 %. The time in the table is the one between the first and the last stored event.

| Run | Stored | Written by the nucleus | Lost | Time |
|---|---|---|---|---|
| 1 | 5,120 | 111,288 | 95.4 % | 15.7 ms |
| 2 | 5,108 | 111,288 | 95.4 % | 6.0 ms |
| 3 | 6,256 | 111,288 | 94.4 % | 6.2 ms |

Is a history with 5 % of the events worth anything? Two things help. The last 4096 events are always there, because nobody overwrites them once the nucleus is quiet, and the end of a run is what one usually asks about. And the loss is known exactly. For work that is not made of page allocations alone, the rate should be far lower. We have no such work to measure yet.

A comparison of two such runs is meaningless, however. `differences` shows missing events as if they were different. So `tools/glim` prints a warning below the rows if one of the two runs has lost events. The page in the browser does not do that yet.

## After the power is gone

The database in memory is lost when the machine restarts, which can be just the moment that one wants to know about. The laptop has a slot for memory cards. On the card is a second SQLite database with the same tables. About once a second, and at once when the nucleus is stopped, crashes or is replaced, the monitor copies the rows there that the card does not have yet. It does not remember which those are. It asks the card for its last event, and this answer is right after every kind of accident.

Between "write rows to a card" and a history that is there the next morning lie three separate dangers.

**The wrong card.** Somebody may have holiday pictures in the slot. A tool prepares our cards with a part for the history, and writes a mark at its beginning that repeats the part's own number and size. The monitor writes only if the table of parts is undamaged, exactly one part has our number, it overlaps no other, and the mark fits. It never writes a mark itself. A test changes these things one after the other. All 11 changed cards were refused.

**Half of a change.** A card stores blocks of 4096 bytes, and the power can go between two of them or in the middle of one. SQLite handles this if the layer below it keeps two promises: after a *flush* everything is safe, and nothing is confirmed that is not. This layer comes from an earlier project of ours, together with its trial. A simulated card loses its power at a random moment. Each block that was not flushed yet has arrived, or not, or has half of its bytes, or garbage. Then the database is opened again.

```text
5000 losses of power, 34524 changes, ...: 0 not whole, 0 lost, 0 half, 0 do not open
```

These are 500 simulated cards with ten losses each. Every card has its own sequence of random numbers, which is the same each time the trial runs.

A test that finds nothing could also be a test that cannot find anything. So it runs twice more with a mistake planted in the card. If the card confirms about every tenth flush without doing it, confirmed changes are missing after 31 of 880 losses of power. If the size of the database is kept in one place instead of two, that happens after 1 of 993.

**Two histories with the same numbers.** After a restart, the database in memory is empty, and its first run gets the number 1. On the card there is a run 1 already. The nucleus starts at once, and the card is ready only a second later, so the number cannot wait for the card. When the monitor opens the card, it therefore changes the numbers of its few runs in memory, and they continue where the card ends. A number that somebody has read in the first second is no longer right then. From that moment on, the names `runs` and `events` mean both databases together: the runs from before this start come from the card, the others from memory. This is the answer after we ended the simulated machine without warning and started it again:

```text
run  boot  start  began                settings               why
1    2     1      2026-12-28 20:04:50  monitor=on trial=tidy  replaced
2    2     2      2026-12-28 20:04:51  trial=leak monitor=on
3    3     1      2026-12-28 20:04:58  monitor=on trial=hang
```

Run 2 has no reason for its end. Nobody was there to write one. That is what a loss of power looks like in this table.

## Where we were wrong

- **"Whoever writes the number last guarantees the rest."** This is true for one writer. Described above.
- **"A question and an upload have nothing to do with each other."** After a question in SQL, the monitor refused new nuclei for 40 seconds. It had an old rule against mixing two uploads: until 40 seconds have passed without a new byte, no second one may begin. The bytes of a question counted as well. Each part had been tested, and every test sent the nucleus first and asked afterwards. The test for the memory card was the first one that did it the other way round.
- **"The comparison works."** It did, for the 200 events of the example. For two runs with 7,000 events each it took 1.8 seconds, and with a few more it hit its time limit and gave no answer at all. I had written the query as one `full join`, for which SQLite used no index. So it compared every event of one run with every event of the other. Written as two `left join`s, the same question takes 5 milliseconds. No test had compared large runs. I met it only when I tried out the warning about lost events, long after all tests had passed.
- **"The time is what limits a question."** For questions with many parts it was the stack. A query that joined 49 small ones with `union` used 47 of the 64 KiB that the monitor has. We measured it only because the stack happens to be filled with zeros at the start, so that one can see how far it was used.
- **"All given-out pages are given out by somebody."** The first version of `frames` listed six pages, not one. Page 0 is never used, and four pages contain the nucleus's list itself. All tests had passed. It came out when I ran the examples for this report and wanted to write "only one page".

## What we decided against the plan

- **The monitor is deaf while it answers.** The plan wanted to let the network go on during a long query, from inside of SQLite. Then a second question could arrive before the first one is finished, and SQLite would be called while it is running. Each such case would have needed a rule. Two seconds of silence need none, because the network protocol repeats what was not answered.
- **No route for events alone.** The plan had a special request for following new events. The query `where (run, seq) > (2, 145)` does the same and also continues into the next run.
- **A number for the common headers.** The monitor reads structures in the memory of a program that was compiled separately. If somebody adds a field to an event and sends only the new nucleus, the monitor would store nonsense without noticing. Now both kernels contain a number that is computed from the common header files, and the monitor refuses a nucleus with another number. This had been planned from the beginning and left out until now.

## What this does not show

Nothing has run on the laptop. The simulated card reader is simpler than a real one. In an earlier project we measured that the laptop's reader confirms a flush after 0.07 milliseconds, and we do not know whether the data were safe then. The trial with the planted mistake shows what a reader that lies would cost: some of the last changes, but not the database as a whole.

The driver has a branch for a reader that ends a transfer in the middle. We have not seen the simulated one do that, so this branch has probably never run.

`differences` is useful as long as runs are repeatable. For several processors it will need another idea, for example to compare what each processor or each program has done by itself. That is a guess and not a plan.

## If we began again

I would write the test with four writers before the text that explains why the ring is safe. The explanation was clear, had a diagram, and was wrong.

I would try the most important question with realistic amounts of data on the first day. It was correct in every test and useless for real runs.

I would keep SQLite. Its size was my main doubt, and it was the part with the fewest surprises. The mistakes were all in our own lines around it.

I would run the examples of the report earlier. As with the last two reports, the attempt to write one true sentence about the output found something that more than 40 passing tests had not.

What could still be useful in five years is the answer to a general question: **when may a reader trust data that somebody else is writing without a lock?** A flag or a number that is written last is enough if each place has only one writer until the reader has finished. As soon as a delayed writer can come back to a place that has been given to somebody else, the flag speaks for the wrong writer. Then the data have to prove that they belong together, by a value that is computed from all of them. You can test this elsewhere: let a writer sleep after it has reserved its place, for longer than the buffer needs to go round, and look whether the reader notices.

## Try it

The test of the ring needs only Linux and clang. `tests/run.sh events` runs it, and its output is in `out/tests/events.txt`. To see the mistake again, let `event()` in `lib/kernel/events.c` store the number without the other fields, and let `event_number()` in `events.h` return it as it is.

The rest needs Linux with KVM, and the packages `qemu-system-x86 ovmf clang lld llvm mtools python3 curl unzip sqlite3`.

```text
$ tools/build.sh
$ KEEP=1 WAIT=600 PROCESSORS=3 tools/qemu.sh monitor=on trial=tidy &
$ tools/glim again trial=tidy
$ tools/glim differences
$ tools/glim again trial=leak
$ tools/glim differences
```

The first comparison should say `no rows`. The second one should show the step at which the runs part, and you can read the forgotten page from it.

Then try to find the page without `differences`, with one query over `events` alone. It has to name each page that run 3 has taken and not given back. After that, change `KEPT` in `trial_leak()` in `nucleus/trials.c`, build again, and start the changed nucleus with `tools/glim start trial=leak`. Which step do you expect to be the first different one? The number of the step says more about the program than the address does.

## Where to read on

- `ttmp/2026/12/28/GLIM-MONITOR--watch-and-restart-the-nucleus-from-another-computer/design-doc/03-a-history-of-every-run-in-sqlite.md`: the guide that was written before the code, with a last section about what turned out differently
- `lib/kernel/events.h` and `events.c`: the ring and the seal
- `monitor/history/history.c`: the tables, and `history_with()`, through which every call into SQLite goes
- `monitor/history/save.c`: the card, and how two databases look like one
- `tests/events.c`, `tests/powercut.c`: the two tests that can fail
