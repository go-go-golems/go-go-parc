---
title: "F12-OS: How a kernel for one processor lends seven more to its programs"
aliases:
  - F12-SMP report
  - Multiprocessor scheduling without locks in the kernel
  - Seats
tags:
  - project
  - operating-systems
  - multiprocessor
  - scheduling
  - tlb
  - concurrency
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a kernel for one processor lends seven more to its programs

Glimmung is a small kernel for one laptop, the Framework Laptop 12. Its processor, an Intel i3-1315U, has two large cores with two hardware threads each and four small cores, together eight logical processors. The kernel was written for one of them. Its variables have no locks, and every program took its turn on the same processor, while the other seven rested.

On 25 December 2026 threads of programs began to run on the other seven, although the kernel itself still runs on the first one only. This report explains that design: the protocol between the processors, which consists of one word in memory with three values; the treatment of old address translations; and the choice of the next thread. It then reports the first measurements on the laptop, among them one that was wrong by a factor of four because the test disturbed what it measured.

> [!summary]
> - The kernel stays on the first processor. Another processor runs only a program's own code. For each system call and page fault the thread returns to the first processor.
> - One word per processor says which side may write next. No lock is needed, because there is one writer at any time.
> - Before a page of memory is given to somebody else, every processor that runs a thread of its former owner must empty its store of translations. With this step left out on purpose, the old page was still visible in 2,000 of 2,000 rounds; with it, in none.
> - A system call from a small core takes 5.2 µs and from a large core 3.3 µs, against 0.1 µs on the first processor.
> - Random work that calls the kernel all the time became 2.0 times as fast with one other processor and 3.0 times with four. With more, the first processor is the limit.
> - A thread that returned from another processor was always served first. One program could thereby keep all others from the first processor for more than a second. The advantage now ends after one millisecond.
> - An idle laptop takes no more power with the feature on: +0.005 W, with a margin of 0.008. This holds for the lightest rest of the chip, the only one that the laptop reached during the measurement.
> - The same film took 5 % less power, for the whole chip, when the decoding threads could use one small core as well. With four small cores it took as much as with none, and with one large core 2 % more. No picture was lost.
> - Sixty minutes of random load, in two parts, gave no wrong result: 139 million steps, 48 of the minutes at a reduced clock.
> - Beside a program that calculates, a menu of the desk is painted 88 ms after the press of its button, and 54 ms after it when that program uses a small core. The desk itself gains nothing on another processor.
> - The order in which programs get the first processor mattered more than the number of processors: beside six threads that wait for each other, the same menu took 970 ms with one rule and 95 ms with another.

**Status.** The feature is in the kernel and off by default. Run on the laptop: the hand-over, the old translations, an hour of random load in two parts, the taking back of windows, and the display of each processor's load. Written but not run on the laptop: a program that asks for the feature in its own first line. Measured: the power of the idle laptop, and that of one film. Not measured: what happens when such a program is ended from outside or the kernel is replaced meanwhile (tried in a simulator only), other films, ordinary web pages, and battery operation. The repository is private; short excerpts are shown here.

## 1. The problem

### 1.1 Two kinds of work

A *thread* is a sequence of instructions with registers and a stack of its own. The threads of one program share its memory. While a thread calculates, it needs only its registers and that memory. When it wants to sleep, to wait for another thread, or to get memory, it executes a *system call*, and the processor changes from the program's code to the kernel's. The same change happens without a request when a thread uses an address for which there is no memory yet. This is a *page fault*, and the kernel then supplies a page of 4,096 bytes.

Two threads can calculate at the same moment on two processors without help. The kernel cannot simply run twice. It has a list of free pages, a list of programs, and several hundred other variables that keep their value between calls: a script counted 561 of them. If two processors take a page from the list of free pages at the same moment, both can get the same page, and two programs will write into each other's memory.

### 1.2 Three designs

| Design | A system call costs | What has to be proved |
|---|---|---|
| Only programs run on the other processors | a trip to the first processor and back | that the hand-over is right, and the handling of translations |
| One lock around the kernel | about 0.1 µs more if the lock is free, else the wait for it | that every place in the kernel is right when another processor could have been there before |
| A lock for each structure | little, also under load | the same, and the order of all locks |

We chose the first design, for two reasons. While a film played, the kernel's own work was 4.5 to 4.7 % of the processor, so the work worth spreading is in the programs. And its correctness depends on one header, one file of C and the paths into the kernel, not on every list in it. Turned off, it leaves a few comparisons in the old paths. The second design remains possible later. It would need the same handling of translations, the same accounts and the same tests.

Kernels that use the second design exist and work well. The authors of seL4, a microkernel, measured one lock against many and found that for short system calls and processors close to each other a single lock is a reasonable choice (Elphinstone and others, arXiv 1609.08372, 2016). Our kernel does not meet that condition. Its main loop also serves the network and the screen, and would hold the lock while doing so.

## 2. One word with three values

### 2.1 Who may write

Each of the seven other processors has a structure called a *seat*. Its central field is one 32-bit word:

```mermaid
stateDiagram-v2
  [*] --> EMPTY
  EMPTY --> GIVEN: the first processor has put a thread there
  GIVEN --> BACK: the other processor has saved the thread
  BACK --> EMPTY: the first processor has taken it
```

In `EMPTY` and `BACK` all data of the thread belong to the first processor: its entry in the kernel's list, its kernel stack, its saved registers. In `GIVEN` they belong to the other one. There is no state in which both may write.

This gives mutual exclusion without a lock, if each processor also *sees* the writes of the other in the right order. The first processor writes the thread's data and then the word. If the word became visible before the data, the other processor would start a thread with old registers. So the word is written with *release* order, which means that everything written before it is visible to whoever sees it, and read with *acquire* order, which is the other half of the same promise:

```c
static inline void seat_give(struct seat *s, void *who) {
    s->who = who;
    __atomic_store_n(&s->recall, 0, __ATOMIC_RELAXED);
    __atomic_store_n(&s->word, SEAT_GIVEN, __ATOMIC_RELEASE);
}
```

### 2.2 One call from beginning to end

A thread on processor 4 executes `getpid`, a system call that only returns the number of its program.

```mermaid
sequenceDiagram
  participant T as processor 4
  participant K as processor 0, the kernel
  T->>T: SYSCALL, registers saved on the thread's kernel stack
  T->>T: vector registers saved, kernel's page tables loaded
  T->>K: word = BACK, and an interrupt
  Note over T: watches the word and rests
  K->>K: sees BACK, writes EMPTY, the thread is ready
  K->>K: changes to the thread and does the call
  K->>T: word = GIVEN
  T->>T: loads the thread's registers and page tables
  T->>T: returns to the program
```

A thread may leave only at one place in the kernel, the end of a system call or of an exception, when its next step is the return to its program. Anywhere else, it would continue in kernel code on the wrong processor.

The other processor waits with the instructions `MONITOR` and `MWAIT`. They let it rest until somebody writes to a given line of memory. No interrupt is needed in that direction.

### 2.3 Testing the order of writes

The lines that read and write the word are in a header of their own, `seat.h`, which contains nothing that needs a kernel. So the same lines can be compiled into an ordinary program with real threads. On the desk computer it made 10,000,002 hand-overs without a mistake. A checker for data races, ThreadSanitizer, reported none. When the word was written too early on purpose, the test failed. That last step matters: without it, a test that never fails might be one that cannot.

## 3. Translations that outlive their page

### 3.1 What goes wrong

Programs use virtual addresses. The processor translates each into a physical address with the help of the page tables, and keeps the translations that it has used in the *translation lookaside buffer*, the TLB. Each processor has one of its own. No hardware updates it when the page tables change.

Suppose that one thread returns a page to the kernel. The kernel removes the entry from the page tables and gives the page to another program. A second thread of the first program, on another processor, still has the old translation. It can go on reading and writing a page that now belongs to somebody else, and no fault is reported.

### 3.2 The question and its answer

Before a page can go to anybody, the kernel does the following for each processor that runs a thread of this program:

```
ask(processor):
    if its word is not GIVEN: nothing to do
    ask = ask + 1                       # written with release order
    send it an interrupt

there, in the interrupt:
    n = ask
    load the page tables again          # this empties the TLB
    done = n

wait until done >= ask, or the word is no longer GIVEN
```

A word that is not `GIVEN` is as good as an answer. The other processor writes `BACK` only after it has loaded the kernel's own page tables, and that load has emptied its TLB.

One question is enough for a range of many pages, although they are marked as free before it is asked. Only the first processor hands out pages, and it is still occupied with this call. A kernel that runs on several processors at once cannot use this order without a further precaution.

### 3.3 Seeing the mistake first

The kernel has a switch for tests that leaves the question out for one named program. One thread returns a page and gets a new one at the same address, while another reads there continuously:

| 2,000 rounds on the laptop | Old page still visible |
|---|---:|
| the question left out | 2,000 |
| the question asked | 0 |

The first row makes the second one meaningful. It also shows that this mistake is not a matter of rare timing: on this processor the old translation stayed in every round.

## 4. The cost of a trip, and a test that changed it

### 4.1 An expected number and another one

The estimate before the measurement was 6 to 7 µs for a trip. A rule was fixed with it: above 15 µs, find the reason before anything else. The program calls `getpid` 200,000 times:

| Place of the thread | Mean of one call in the first test |
|---|---:|
| the first processor | 0.10 µs |
| a large core | 3.4 µs |
| a small core | 20.9 µs |
| any | 35.2 µs |

The first explanation was the depth of rest. The first processor, when idle, enters a state from which it needs some 64 µs to return. Limiting it to the lightest state changed nothing in the test. But the same program, started by hand, needed 5.2 µs, with either setting.

The difference was the test's way of waiting. It asked for the list of programs, saw that the program was still there, gave up the processor for no time, and asked again, 27,097 times in 6.6 s. Each question occupies the first processor, and every trip needs the first processor. With a pause of 20 ms between questions, the same work took 2,274 ms instead of 6,638.

### 4.2 The program that got no turn

The large core was not slowed by the same questions, which seemed to be good news. The count of questions says otherwise. In 1.6 s, the test that wanted to ask without a pause had asked 14 times, and once it had no turn for 905 ms.

The reason was a rule of the scheduler. A thread that comes back from another processor has already waited, so it was served before all others. From a large core, a thread with short calls returned before the kernel made its next choice. It was therefore first every time, and any other program on the first processor waited until this one ended.

The rule now has a limit. If somebody else is ready, a returning thread goes first for one millisecond at most. Then it is the other's turn:

| Core, pause between questions | Longest gap before | after |
|---|---:|---:|
| small, none | 22 ms | 7 ms |
| small, 20 ms | 969 ms | 23 ms |
| large, none | 905 ms | 6 ms |
| large, 20 ms | 1,741 ms | 25 ms |

In the rows with a pause, 20 ms of each gap are the pause. Throughput did not suffer. The mistake appeared in the case that looked fastest, and no measurement of speed alone would have shown it.

## 5. How much more work is done

A program called *storm* starts six threads that calculate, take locks, take and return memory, sleep, and start other threads, at random and with a known seed. Each result is checked. One minute for each row, on the laptop:

| Other processors | Steps | Against none |
|---:|---:|---:|
| 0 | 569,323 | 1.0 |
| 1 | 1,149,876 | 2.0 |
| 2 | 1,530,691 | 2.7 |
| 4 | 1,718,378 | 3.0 |
| 7 | 1,595,022 | 2.8 |

All results were right. The rows were measured before the test's way of waiting was corrected, so the large ones are too low: a storm with seven others and nobody asking made 2.6 million steps, with another seed. Even then there is a limit. In a later storm the first processor was busy for 99.4 % of the time, while the others worked for 29 to 41 %. They waited for system calls, as the design predicts for a program that makes them all the time.

A film should be far from that limit. The threads that decode it, counted on one processor, would need 26 trips for a picture, which is 0.5 % of the first processor. That film has little movement, however, so its decoder also had little to do.

## 6. Is the display of the load true?

With several processors, "how busy is the computer" has several answers. The kernel keeps an account of the time for which each processor was lent to a thread. Independently of it, each processor counts the cycles for which it was awake. The two were compared under load for the two busiest small cores:

| Processor | Awake, by its own counter | Lent, by the kernel's account |
|---|---:|---:|
| 4 | 86.7 % | 81.3 % |
| 5 | 85.3 % | 79.8 % |

The counter must be higher, because it includes the way in and out of a thread and the moments before a rest begins. The limit fixed before was a difference of ten points. The comparison is useful because the two numbers have different origins; a simulator could not provide it, since ours hides these counters.

## 7. What is missing

- **Power.** Spreading work does not save energy by itself, because the same instructions are executed. It can save if the processors then run at a lower speed, or if small cores need less energy for the same work. An idle laptop must not take more than before. The idle laptop has been measured, as section 8 describes, and one film, as section 9 does.
- **A benefit that a person notices.** The film needs less power. Whether the desk answers sooner is the subject of section 12. A Linux guest gains nothing, because it runs inside a system call and those stay on the first processor.
- **The highest clock.** Of the hour of random load only 12 minutes ran without a power limit.

**The hour.** The rule fixed before the first run asked for an hour of the storm in all, with the test of old translations after each minute. It was met in two parts. After 12 minutes the processor was at 100 °C, its limit, and a guard ended the run. The other 48 minutes ran with the chip limited to 15 W for the first and 12 W for the rest, at 85 °C or less with 12 W. All 60 storms were right, with 139 million steps; in 1.2 million rounds no old translation was seen; and no page was left without an owner. The free memory fell by 54 MiB in the 48 minutes. That memory has owners, probably services that grow, but the record does not name them.

If a mistake came by chance once in 20 minutes on average, an hour without one would have a probability of 5 %. This is what an hour can say, and for the highest clock, with 12 minutes, the corresponding interval is 4 minutes.

**Endings from outside.** On 26 December this was tried on the laptop. Twenty loads were ended from outside after 0.4 to 1.9 s, with threads on one, two or four small cores, on one large core, or on all seven other processors. After each one all seven seats were empty, and the number of pages without an owner had not changed. In three more loads the other processors were taken away and given back 40 times each, and in three the test program of the kernel used them for itself. All results were right. Last, the same kernel started again in the middle of a load and answered after 9 s. What has not been tried is a sleep while a thread is on another processor.

**A weakness that belongs to the small cores.** A program on a small core of this processor may read what the registers held when another program used them. The name is register file data sampling, and the large cores do not have it. As long as every program ran on the first processor, a large core, the kernel needed no remedy. Lending small cores changed that, and I noticed it only when I asked what two programs on one core can learn from each other; a log of the kernel's own had named the weakness a day before. The instruction `VERW` empties the registers on processors that promise it. The kernel now executes it before each thread that begins on another processor. The cost is measured in section 11.

**Windows that are taken back.** The window of the web engine got a new size 134 times while its decoder worked on a small core for 30 % of the time. Each time the kernel took the old memory back. The program continued, there was no page fault, and three pictures were identical, point by point, in six comparisons. This does not prove that a thread was reading the very page that went away; the test of old translations is made for that.
- **The cost while it is off.** Giving up the processor and getting it back takes about 2.6 µs. An older kernel took 2.4, but it was measured right after its start and the new one after several tests, and one and the same kernel differs by 0.17 µs between two such states. The cost is too small to be seen in these runs.

## 8. A measurement that said "met", twice

The first comparison of the idle laptop with the feature off and on ran in the following night. Before each phase a storm of two seconds was to work on the other processors, so that the phase would show whether they find back into deep rest. The script reported +0.13 W, less than two equal phases differed, and by its rule that was "met".

The result was worthless, for two reasons.

**Nobody had left.** The script also printed for how long threads had been on other processors: 0 or 6 ms, after a program that works for two seconds on six threads. The kernel looks up by name which programs may leave. A change of the same evening had moved this question to a place where the new program's name was not yet written into its entry of the program table. So the kernel found the name of the program that had used the entry before. The storm got somebody else's rule and stayed at home, and some other program got the storm's rule and was outside for 6 ms. The correction moves one line. The new test starts two kinds of programs in turn and compares the rule of each; with the mistake put back in, it fails.

**The rule was too easy.** The watts rose from phase to phase, 5.25, 5.50, 5.68 and 5.68, whatever the switch was. A rule that compares with the difference of two equal phases becomes easier to pass the more the laptop is disturbed. The new rule fits a line through eight phases, with one term for the time and one for the switch, and asks that the term for the switch *and its margin of error* together stay below 0.1 W. It can also answer "undecided". For the four phases of that night it gives -0.03 W with a margin of 1.8 W, which is the correct description of what they showed.

One result remained: the other processors were started four times with the feature on, and each time none was in use 15 seconds later. They stop by themselves.

**The repetition.** With the corrected kernel and the new rule, eight phases of a minute counted. Before each phase with the feature on, 4.1 to 4.2 s of work had been done on other processors:

| Feature on, against off | Difference | Margin, 95 % | Limit |
|---|---:|---:|---:|
| Power of the chip | +0.005 W | 0.008 W | 0.1 W |
| Share of time in the state C2 | +0.02 points | 0.05 | 2 |

So after work the seven processors return to a state that costs as much as if they had never been started, to about 0.01 W. Three more phases were discarded and repeated, because the web service had used the network once during each. With them included the difference is 0.009 W, so discarding them did not decide the result.

The measurement has a limit of its own. A chip as a whole has states of rest too, C2 to C10, and it can only enter a deep one if all its processors rest deeply. During all phases the panel was lit, a screensaver painted 19 times a second, and the chip was in C2 for 91 % of the time and never deeper. In C2 there is little to lose. Should the laptop one day rest in C8 or C10, a processor that prevented this would cost far more, and this measurement would not have shown it. It has to be repeated then.

## 9. A film on one processor and on several

The program with the web engine decodes a film with two threads. The film for the measurement has 1920 x 1080 points, 30 pictures in a second and much movement, and it was shown at 640 x 360 points in a window. The sound was muted and the charger connected. Before each run the film stood still for a minute, and the last 20 seconds of it are the state of rest; then it played, and 30 seconds were measured. Each way came twice, forwards and backwards.

| The program may use | The film adds, for the chip | The chip in all | The program's time in a second | Of it elsewhere |
|---|---:|---:|---:|---:|
| the first processor | 4.08 W | | 134 ms | 0 |
| and one small core | 3.67 W | -5.1 % | 189 ms | 172 ms |
| and two small cores | 3.74 W | -4.2 % | 189 ms | 174 ms |
| and four small cores | 4.08 W | -0.4 % | 189 ms | 174 ms |
| and one large core | 4.29 W | +2.4 % | 136 ms | 120 ms |

Two runs of the same way differed by 0.04 W at most. In each run some 900 pictures were shown, none was lost, and three pictures that were compared point by point were the same in all ways. The rule fixed before allows the feature for a program that loses no picture and costs at most 5 % more energy, so the film passes it.

**Longer and cheaper.** About 116 ms of work in each second moved to the small core and took 172 ms there. A small core needs so much less power that 1.5 times the time still costs less energy. On the second large core the same work took the same time as before and more energy, probably because one more large core was awake.

**Four are not better than one.** With one, two and four small cores the program worked for the same 189 ms, and with four it made fewer calls. So the additional 0.4 W are not work. What differs is the waiting: the kernel lets every processor that may get a thread wait in C1, the lightest state of rest, for as long as the feature is in use. Four small cores in C1 instead of one are the likely cause. This is an inference from the code; the measurement did not record the states of the single cores.

**What the first attempt was worth.** An earlier, shorter run had given -3.8 % for two small cores. It was not used, because the window with the film was not on the screen, and so the pictures were decoded and never painted. The script now opens the window itself, and it refuses to measure until the kernel reports that the pictures are seen.

## 10. What holds elsewhere

1. A kernel that was written for one processor can let programs use the others without becoming parallel itself. This pays if the kernel's part of the work is small, and it ends where system calls are frequent.
2. A word that names the side whose move it is replaces a lock wherever ownership passes back and forth between two sides.
3. The test for a missing invalidation should be able to leave the invalidation out. Otherwise its zero proves nothing.
4. A test that waits by asking uses the resource that it measures. With a pause between the questions, and the corrected scheduler, the cost of a trip in the same test fell from 20.9 to 5.9 µs.
5. A measurement should also record whether the thing to be measured happened at all. Here one number beside the watts, the time outside, showed that it had not.
6. Random load does not find every mistake. With the question about translations left out on purpose in a simulator, the storm still reported every result as right, because each of its threads gave back only memory that no other thread had read. A mistake that needs two processors at one address needs a test that brings them there.
7. Small cores can save energy although they need more time, but only as many of them as have work. A core that waits in a light state of rest costs something too.
8. A rule has to name the counter that it uses, by what the counter counts. One rule for the hour spoke of hand-overs, and the script counted interrupts for the translations. The system calls in the log led to the same decision, but that was luck.
9. Whoever is given precedence needs a limit to it, and the program to watch is the one that is *not* being measured.

## 11. Added on 26 December: what `VERW` costs, and ten milliseconds from 1997

### 11.1 One instruction before each thread

Section 7 describes why the kernel empties a small core's registers before a program gets it. What this costs was measured with the trip of section 4: a thread on another processor asks the kernel for its number, `getpid`, which is about the smallest question that there is. The question goes to the first processor and the answer back. Two kernels ran one after the other, with the instruction and without it:

| `getpid`, there and back | without `VERW` | with it |
|---|---:|---:|
| on the first processor | 46 ns | 46 ns |
| from a small core | 5,445 ns | 5,590 ns |
| from a large core | 3,699 ns | 3,656 ns |
| from any of them | 5,460 ns | 5,509 ns |

On a small core it is 0.05 to 0.15 µs, 1 to 3 % of a trip. From a large core the trip was even 43 ns *shorter* with it. An instruction cannot save time by being executed, so this number says something about the measurement: differences of this size are its own noise, and each row is one run. A film makes 700 to 900 such trips in a second. That is about a tenth of a millisecond, and the instruction stays.

The table says something else, which is older than this change. A question from another processor takes a hundred times as long as at home. This is the reason why the kernel lends the other processors to programs that calculate, and not to all.

### 11.2 A pause that nobody needs any more

The seven other processors stop when no thread has needed them for ten seconds, and are started again for the next one. A look into the log of a run that had made the desk jerk a little showed what a start costs:

```text
cpu  starts  us after INIT   start-up IPIs  ns from the IPI to C
  1      68   10201- 10204   1-1              2750-  4663
  …
  7      68   11529- 11618   1-1              2103- 11205
```

To start a processor, the running one sends it two kinds of messages. INIT puts it into a state in which it waits. A *start-up IPI* tells it where to begin. The last column is the time from this second message until the processor runs the kernel's own code in C: 2 to 16 µs. Everything else is waiting. The kernel waited 10 ms after INIT, and 200 µs after each start-up message, without doing anything else. This is the first processor, the only one that the kernel itself runs on. For 11.5 ms nobody gets a turn, neither a program nor the desk.

The 10 ms stand in the example of Intel's manual and in the Multiprocessor Specification of 1997. Linux used them for a long time and says why it does not any more: "that slows boot and resume on modern processors, which include many cores and don't require that delay". It leaves them out on every Intel processor since the Pentium Pro.

"Don't require" is a statement about hardware that we had read and not measured. So the pause did not disappear. It became the second try:

```text
INIT to all seven
for each one:
    a start-up IPI; if it does not run after 200 us, a second one
    if it still does not run:
        INIT to this one, 10 ms, and both again          the old way
```

If the pause is needed after all, nothing breaks. The start takes 10 ms longer, a counter goes up, and the log has a sentence. The second try would be code that never runs, and such code is usually wrong. The test therefore withholds the message from one processor in one start, so that it runs at least there.

The rule was fixed before the run: all processors have to run each time, and none of a hundred starts may need the old way. The expectation was 200 to 400 µs, calculated from what the old log leaves beside the pauses. The answer of the laptop:

```text
starts: 8 processors 100 times: 62 us at once, 107 us after 3 ms of rest, 170 us at most;
        to stop them 3 us; 0 needed a second try with 10 ms
```

All seven together start in 62 µs, or in 107 after they have rested for 3 ms. The old kernel needed more than a hundred times as long. The expectation was too high by a factor of three to four, probably because the old log also contains the lines that the kernel printed for each processor. This was not examined.

Three things follow for others. A constant from a manual's example is a value that worked for every machine that its author had in mind, and it may be older than one's own processor by decades. Whoever removes it can keep the old way as the second try, and then learns from the first run instead of risking it. And a wait of 10 ms is not noticed at the start of a machine. It became visible here because the same function had begun to run in daily use.

### 11.3 Still open

Whether a person at the desk notices the other processors at all is a question with its own test, whose results are in section 12: what a tap on the screen takes until the picture has changed, at rest and beside a load, with and without them. The first attempt ended in its first row, because the test had wanted to pretend a finger and the services of the input devices do not let it. That wall is meant to be there. The test uses another way now.

Evidence: guide of ticket F12-SMP, section 19, and diary, steps 20 and 21; logs `2026-12-26-cycle50-trip-1-with-verw.txt`, `…-trip-2-without.txt`, `…-starts-with-10-ms.txt`, `…-gen131-starts.txt`; `kernel/smp.c`, `kernel/spread.c`; Linux 7.3, `arch/x86/kernel/smpboot.c`, lines 804 to 840 and 918 to 934.

## 12. Added on 26 December: what a person at the desk gets from it

### 12.1 The question and the measurement

The sections before this one show that programs can use the other processors without a wrong result, and what that costs. They do not show that anybody is better off. The test for that is the desk itself. Its Start button is pressed by a program, twenty times at random moments, and the time runs until the menu has been painted. Meanwhile something else happens: nothing, a film, a program that copies memory without a pause, or six threads that call the kernel and wait for each other all the time. Every arrangement is measured twice, once on the way through the list and once on the way back. What counts as a gain was fixed before the first run: in both rounds the median has to be 10 ms shorter, or the time that nine of ten presses keep has to be 16 ms shorter.

A table of such numbers needs one number that is not in it: how far two rows are apart that measure the same thing. For the idle desk this was 1.3 ms in eight rows. For the loading of a web page it was up to 122 ms with six loads in a row of the table. In one round a page seemed 120 ms faster with its threads on a small core, in the other 48 ms slower. Both numbers are smaller than the difference between equal rows, so they say nothing.

### 12.2 One millisecond in twenty-two

With everything on the first processor the menu took 48 ms beside nothing, about 65 beside a film, 89 beside the calculation, and 970 beside the six threads.

The last number had an obvious explanation. Seven threads want the processor, the desk is one of them, and the menu needs about 45 ms of calculation. A seventh of the processor gives about 320 ms. This is a third of what was measured, so the explanation is wrong.

The kernel gives a program a turn of 1 ms and then chooses again. The rule for the choice had two classes. A program that had not used up its last turn came first, because it probably needed little. One that had used it up came when no other was ready, or after 20 ms. The desk uses up its first turn and belongs to the second class from then on. The six threads wait for each other. When one of them sleeps, the next one continues in the same turn, so at most one of the six is marked in each turn, and almost always another one is ready that is not. The desk gets a turn of 1 ms after each wait of 20 to 22:

```text
45 ms of calculation = 45 turns, and 44 waits between them
45 + 44 * 20 ms =   925 ms
45 + 44 * 22 ms = 1,013 ms          measured: 954, 972, 962
```

This is read from the code and agrees with the number. The single turns were not recorded.

The other rule keeps an account for each program: how much time it has had. The one with the least is next. The threads of a program have one account together. Linux has worked with such accounts since version 2.6.23. With this rule the six threads are one program and the desk is another, and the menu took 95 ms in all three rounds. Everywhere else it took as long as before. The kernel now begins with this rule.

| Beside the desk | two classes | accounts |
|---|---:|---:|
| nothing | 48.2, 47.6 ms | 47.7, 47.3 ms |
| a film | 64.4, 66.0 ms | 65.3, 61.9 ms |
| one program that calculates | 88.2, 90.0 ms | 88.5, 88.7 ms |
| six threads that wait for each other | 972, 962 ms | 94.6, 95.4 ms |

The third row is the one that occurs in daily use, and there the new rule changed nothing. Both rules divide the processor in halves between two programs that calculate.

### 12.3 Who should leave

| Who is where, beside one program that calculates | The menu is there after |
|---|---:|
| both on the first processor | 88.2, 90.0 ms |
| the calculation on a small core | 54.1, 53.6 ms |
| the calculation on the other large core | 71.4, 69.6 ms |
| the desk on a small core | 108.0, 105.9 ms |
| the desk on the other large core | 67.5, 67.7 ms |

The program for which nobody waits belongs on the small core. The desk calls the kernel about every 15 µs, and from another processor each call is a trip. Alone on a large core of its own, with nothing beside it, it was 5 to 7 ms slower than at home in all four rounds.

The cores are not independent even when their programs are. Seven threads that only calculated on the seven other processors needed nothing from the first one, and the menu took twice as long as on an idle machine: about 100 ms while the chip was held at 15 W, and 121 ms at 12 W. All cores share one limit of power. One of the seven threads also shared a core with the first processor. How much belongs to each has not been separated.

### 12.4 A verdict that had not seen everything

The measurement was interrupted and ran in two halves. The program that measures ends with a verdict, and the one of the second half said that whole programs on other processors gave something "with: NONE of these loads". This was passed on as the result. The second half contained neither the film nor the calculation. They were in the first half, which had stopped before its verdict. Judged by the same rule, the calculation is a clear gain, 34 to 36 ms in both rounds.

The verdict was correct for the rows that it had. It did not say which rows were missing. A program that judges has to name what it has not measured, because a reader cannot see an absence. It does so now, and a second program judges the stored records, also of a run that ended early.

### 12.5 What this leaves open

All arrangements with other processors were measured with the two classes. How they do with accounts is not known, and some of the slow ones may have waited for the same 20 ms. (Section 13.1 has the answer.)

The account has a limit of its own. A program that has slept may be 5 ms ahead of the others and no more; otherwise one that has slept for an hour would be alone for an hour. The menu needs 45 ms, so the desk calculates 5 ms alone and shares the rest. A model of the rule says that a limit of 50 ms would bring the menu after 48 ms instead of 88, on one processor. The model has a weakness that is known: the 5 ms of today should be visible in the third row of the first table, and they are not. So this has to be measured before it is believed, and a film beside it has to keep all its pictures.

What holds elsewhere: a rule that favours programs which seldom use up their turn is a common first design, and it fails for a program that needs slightly more than a turn beside others that hand the processor to each other. More processors hide this weakness and do not remove it.

Evidence: guide of ticket F12-SMP, sections 19 and 20, and diary, step 22; `scripts/18`, `20` and `21`; logs `2026-12-26-cycle50-gen146-how-fast-is-the-desk.txt` and `…-desk-2.txt`; `kernel/proc.c`, `procs_turn`; Linux 6.8, `Documentation/scheduler/sched-design-CFS.rst`, sections 1 to 3.

## 13. Added on 26 December, afternoon: a test that could not see the wait, and a clock without a call

### 13.1 The same measurement with accounts everywhere

Section 12.5 left open how the arrangements with other processors do when the first processor divides its time by accounts. They were measured again with a newer kernel, all under one rule and one limit of power.

| Beside the desk | The menu is there after |
|---|---:|
| nothing | 47 ms |
| seven threads on the seven others that only calculate | 98 ms |
| six threads on the seven others that calculate and call the kernel all the time | 142 ms |

For the last row a forecast had been written down, 90 to 110 ms, and it was wrong. With the older rule the row had 280 ms, and about 140 of those were waits of 20 ms. The remaining 142 consist of three parts. The desk needs 47 alone. Seven busy processors take power from the first one, and one of them shares a core with it: that makes 98. The rest is the kernel. The six threads came home 247,000 times a second. The kernel answers on the first processor, and it takes that time off before the accounts divide anything, so no account shows it. From 98 to 142 ms is 31 % of the processor, or 1.3 µs for each trip. This is derived from the rows and was not measured directly.

It is also the limit of the design. A kernel that runs on one processor and needs 1.3 µs of it for each call from outside has nothing left for its own programs at about 700,000 such calls a second. A film made 460.

One conclusion of section 12.3 becomes weaker. With accounts, the desk on the other large core has its menu after 58 ms beside a calculation. That is as good as the calculation on a small core, 56 and 63 ms, and the calculation keeps the faster core. At rest the desk on a core of its own costs 1 W and gives nothing. Which of the two should leave is one question now, and it is open.

### 13.2 Waiting that counted as work

The limit from section 12.5, 5 ms ahead after a sleep, became a setting. Its test has a service that sleeps for 100 ms and then needs 30 ms of calculation beside a program that never stops. The rule can be calculated. With a lead of `a` and a calculation of `w`, both in milliseconds, the service is alone for `a` and shares the rest in halves:

```text
answer = a + 2 * (w - a)      for a < w
a =  5:   55 ms        a = 20:   40 ms        a = 45:   30 ms
```

The first run gave 30.4 ms for 5 and 31.1 for 20. The setting was not at fault. The service calculated like this:

```js
const t = now(); while (now() - t < ms);
```

The clock goes on while another program has the processor. A wait inside the loop is counted as calculation, and the answer takes 30 ms whatever the rule is.

An older test, `turns.share`, used the same loop and had passed on the laptop. Its result has to be read again. A wait that is longer than the whole calculation is visible, because the loop ends late; so the 22 ms of the older rule were real. Several short waits inside the calculation are invisible; so the statement that an answer under the new rule comes 0.2 ms later than alone is not supported by that test.

The loop now does a fixed number of steps. The number is found once, while nothing else calculates. An answer of 3 ms, asked for again 3 ms after the last one, then takes 4.4 ms longer beside two programs that never stop. The test failed, and this time the limit in the test was wrong: a third of the processor is the share of one among three, and 3 ms in every 6 are more than that. An answer of `w` with a pause of `p` after it takes at least `3w - p` under equal shares. With a pause of 12 ms the answer is not delayed at all.

Five mistakes were then planted, one at a time, to see whether the tests notice them.

| Planted mistake | Test | What it reported |
|---|---|---|
| the setting is accepted and has no effect | `turns.ahead` | 66.4 ms where 44 and 34 are due |
| the lead is given anew after each short wait | `turns.ahead` | noticed by the wrong check, see below |
| the counter of one processor is 1 µs behind | `spread.clocks` | 2,940 of 45 million readings before an earlier one, by up to 628 ns |
| the factor is wrong by one part in 100,000 | `spread.clocks` | 99 % of the kernel's answers outside |
| the time of day is 1 s late | `spread.clocks` | all answers outside, for this clock only |

The second mistake showed another flaw. `turns.ahead` has one check that exists for it: a service that is asked again and again without a pause must not get more than half of the processor. Under the mistake this check passed, with 41 %, while other checks failed. The program beside the service slept for no time after each 1.5 ms of calculation, which the kernel counts as a wait. It received the lead anew every 1.5 ms, and the service only every 30. The program now calculates for 200 ms without a sleep. The service then gets 98 % under the planted mistake and 51 % without it, and all other checks pass in both cases. Whoever plants a mistake has to look at which check fails, not only at whether one does.

### 13.3 The time without the kernel

A program on another processor came home 34,000 times a second to ask what time it is. The kernel answers by reading the processor's time-stamp counter and multiplying it by a constant. The instruction that reads the counter is allowed in user mode, and the constant can lie on a page that programs may read and not write:

```c
lfence; rdtsc                      /* wait for earlier instructions, then read */
ns = ((unsigned __int128)ticks * factor) >> 32
```

The product of a counter value one minute after the start and the factor has 68 bits. With 64 bits the clock would be right for 4.3 seconds.

In a simulator a reading takes 17 ns this way and 123 by the call. For a thread on another processor the difference on the real machine should be the whole trip, 4 to 6 µs; that has not been measured yet.

Four conditions make this safe:

- The counters of all processors have to agree. The kernel compares them when it starts the processors, and keeps threads at home if they do not.
- `rdtsc` does not wait for earlier instructions. The `lfence` in front of it makes it wait.
- After a sleep in S3 the counter begins at 0. The kernel has to set it forward before any program continues. The time of day, in contrast, has to jump. Its base lies on the same page, and a program reads it once more after the counter; if it has changed, the program begins again.
- A program that a test starts on Linux does not have the page. It finds out once whether it is there. For the Lisp system this needs care: it builds an image of its own memory on Linux, and an answer found while it builds would be stored in the image.

The test has eight threads. Under a lock each compares its reading with the last one of all threads. Every hundredth time a thread asks the kernel between two readings of its own, and the answer has to lie between them. On eight simulated processors 45 million readings and 450,000 answers were right.

### 13.4 What holds elsewhere

- Work in a test for a scheduler has to be an amount, not a duration. A loop that ends when the clock says so hides the very delay that is measured.
- A test that passes has shown something only if it can fail. Planting the mistake that it is meant to find is the cheapest way to know.
- On a system where a call to the kernel is expensive, first count which calls there are. Here one of them, the clock, could be removed without any change to the kernel's design. Linux does the same with its vDSO.

On the laptop, one hour later, the corrected test, the setting and the clock passed. An answer of 1.5 ms came no later than alone; one of 3 ms, repeated every 6 ms, came 3.8 ms later, of which its share explains 3. The answer with 30 ms of calculation took 62.4, 46.9 and 33.5 ms with a lead of 5, 20 and 45 ms. The clocks agreed on eight processors. For the desk's start menu beside a calculation, a lead of 20 ms saved 13 and 11 ms in two rounds, and 45 ms saved 32 and 7. The rule had asked for 25 ms in both rounds, so the lead stays at 5. The measurement will be repeated: the menu itself had become 19 ms slower between two kernels, because a new order of its groups no longer fitted and the page was laid out twice. Two lines of its style sheet, which let a group go on in the next column, repaired that: at rest the menu takes 45.6 to 47.0 ms again (generation 165), where 48 had been foretold. Evidence: guide of ticket F12-SMP, sections 16, 19 and 20; `kernel/start.h`, `js/tests/turns.js`, `user/threads.c`; logs `2026-12-26-cycle50-gen149-desk-shares.txt`, `2026-12-26-cycle50-gen155-clock-and-ahead.txt` and `2026-12-26-cycle50-menu-repaired.txt`; Intel SDM, volume 2B, RDTSC; Linux 6.8, `lib/vdso/gettimeofday.c`.

## 14. Added on 26 December, evening: a longer lead, whom it hurts, and who went first

### 14.1 The desk without another processor

With the menu repaired, the measurement of section 13 was repeated. Each number is the median of 20 presses of the start button beside a program that calculates without a pause; first and second round, all rows at the same limit of power, on one processor.

| Lead after a sleep | The menu is there after | 9 of 10 within | The other program had, in a second |
|---:|---:|---:|---:|
| 5 ms | 86.8 / 88.8 ms | 97 / 101 ms | 658 / 666 ms |
| 20 ms | 73.1 / 72.6 ms | 83 / 84 ms | 656 / 653 ms |
| 45 ms | 48.0 / 49.1 ms | 71 / 85 ms | 642 / 644 ms |

A picture of the menu needs some 45 ms of calculation. With a lead of that length the desk finishes before it has to share, and the menu comes as soon as on an idle machine. The model of section 13.2 had said 48. The other program stands still once for 45 ms and has some 3 % less in the sum. At rest and beside a film nothing changed by more than 1.4 ms, and no picture of the film was lost.

This closes the question that section 13.1 left open. If the calculation leaves for a small core, the menu takes 48.4 and 47.5 ms. If the desk leaves for a large core, it takes 51.7 and 54.8. So for the person at the desk neither gives more than one number in the order of the turns, and neither is built for that purpose. What remains is the amount of work that the calculation gets done, and that has not been counted.

### 14.2 The same error twice

The test for the lead failed on the laptop. An answer with 30 ms of calculation came after 63.6 ms with a lead of 5 and after 48.6 with 20; 59.5 and 44.5 were foretold. With 45 it was right to a tenth.

The same 4.1 ms twice suggest a constant in the kernel, such as the end of a turn that has to be awaited. The cause was in the formula:

```text
wrong:   due = alone + max(0, 30    - lead)
right:   due = alone + max(0, alone - lead)
```

"30 ms" is an amount of work, counted at the speed of the fastest of 40 short pieces. A long calculation is slower than its fastest piece, and the laptop needs 34.5 ms for it when nothing else runs. The service shares what it really needs beyond its lead. The corrected formula gives 64.0, 49.0 and 34.5. With 45 ms nothing is left to share, so that row could not show the mistake.

Two explanations that fit the same numbers need a case in which they differ. For 60 ms of work with a lead of 45, the constant foretells an answer 4 ms later than the old formula, the real length one about 10 ms later. It was 7.6 and 9.0 ms in two runs of a simulator.

### 14.3 Whom a longer lead hurts

The rule for the new number had one film and one calculation. Before the number may become the start value, each kind of program was asked for.

"Ahead" is measured from the least account of all programs that are ready. Consider a machine that rests most of the time and one program that needs 1 ms of every 4. It is nearly always the only one that is ready, so the least account is its own, and it moves with it. This program is never ahead of the measure, although it uses a quarter of the time. A second program wakes, begins with the whole lead and needs 40 ms. In the simulator the first one then stood still for 3.2 ms with a lead of 5, and for 37.4 ms with 45.

None of the measured rows could show it. Beside a calculation somebody is always ready, and at rest the moving dot belongs to the desk itself, which has the lead.

The repair is one addition. The time in which the processor rested is added to the measure:

```c
void procs_rested(u64 ns) { least += ns; }
```

The rest then acts like one more program that is always ready. A program that needs less than half of the time falls behind that measure, so it is ahead when it wakes. In the simulator it waited 0.5 ms afterwards, with both leads. One kind of program remains for which the longer lead is a loss: one that needs more than half of the time without an end and has nothing in stock. It may stand still for 45 ms in one piece.

The repair has not run on the laptop yet, and the start value is still 5 ms.

### 14.4 Who had the processor meanwhile

Sums of time do not explain a late program. The kernel now writes down the single cases: a program was ready, got the processor 8 ms later or more, and these programs and these parts of the kernel ran meanwhile.

The difficult part is the beginning of the wait. A kernel with one loop finds out in that loop that a sleeper's time is over. If a driver has just kept the loop for 20 ms, the sleeper has been ready all that time, and a kernel that counts from its look would report no wait. The wait has to begin at the moment for which the program had asked. In the test one call keeps the loop for 200 ms, and two services that sleep for 3 ms at a time have waited 199 to 202 ms, under the name of that call. With the later beginning, planted as a mistake, both waits disappear.

The view is right to about 1 ms, because turns of one program that begin within the same millisecond share an entry. That is the price for a small ring: two programs that ask each other take turns of 3 µs.

What it costs is open. In a simulator a question to a service took 83.7 µs in the kernel before and 84.7 to 85.8 with it. The kernel before, with the same amount of memory and code added and never used, took 86.8 in one start and 83.7 in the next. A difference of 2 % cannot be assigned to the new code by such a measurement.

### 14.5 What holds elsewhere

- A test's formula is a claim like any other. If it is off by the same amount twice, look for a quantity that is written down in one place and measured in another.
- A number that helps the program in front has to be tested with the ones behind it, and with a machine that is idle as well as with one that is busy.
- A simulator whose computer has other work stops now and then. Its kernel cannot see that; a program inside can, by its own clock, and Linux outside counts it in the second number of `/proc/PID/task/TID/schedstat`. Two of our tests failed only in such runs.
- To judge a cost of 2 %, first change the kernel in a way that cannot cost anything, and see how much the number moves.

Evidence: guide of ticket F12-SMP, sections 19 to 21; `kernel/proc.c`, `kernel/waited.c`, `js/tests/turns.js`; scripts 26 to 29 of the ticket and its folders `sources/ahead` and `sources/waited`; logs `2026-12-26-cycle50-ahead-and-calculation.txt` and `2026-12-26-cycle50-ahead-45-tests.txt`.

## Where things are

In the repository `2026-12-24--f12-os`, below `book/kern/devloop`:

- `kernel/seat.h`: the word and the order of its reads and writes; `host/seattest.c`: the same lines with real threads
- `kernel/spread.c`: which thread leaves and where to, the questions about translations, starting and stopping the others
- `kernel/proc.c`, `procs_turn`: the choice of the next thread
- `user/threads.c`, `js/tests/spread.js`: the storm and the other tests
- `ttmp/2026/12/25/F12-SMP…`: the design guide, the diary, the scripts
- `notes/hw-runs/2026-12-25-cycle50-programs-on-several-processors.txt`: the record of the laptop
- sections 8.2, 8.6 and 8.7 of the book
