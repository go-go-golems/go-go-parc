---
title: "GLIMMUNG-OS - Stopping, inspecting and replacing the nucleus"
aliases: ["Holding, reading and replacing a running kernel", "Glimmung OS monitor", "When a kernel hangs"]
tags: [project, operating-systems, glimmung, debugging, x86-64]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T13:37-05:00
commit: b10f3fa
code: https://github.com/go-go-golems/glimmung-os/tree/b10f3fa
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: 8b4edf5d-7621-4ca6-b947-59728318dfbf
---

# Stopping, inspecting and replacing the nucleus

A kernel is the program that controls the whole machine. If it makes a mistake that the processor notices, such as writing to an address that does not exist, the processor calls a function of the kernel, and this function can write a report. [[PROJECT REPORT - GLIMMUNG-OS - How a stopped kernel names its own line after the restart|An earlier report]] follows one such crash.

This report is about the other case. A kernel waits for something that never comes. Every instruction it executes is allowed, so the processor notices nothing. No function is called, nothing is written, and the screen stays as it is. Usually the only way out is the power button, and with it goes every trace of where the kernel was waiting.

Glimmung OS is an operating system that we are writing for the Framework Laptop 12. During development two kernels run on it at the same time. The **nucleus** is the kernel that we are building. The **monitor** is a second, small kernel on a processor of its own. A developer asks it over the network, with the command `tools/glim`. This is the answer for a nucleus that waits forever:

```text
$ tools/glim freeze
nucleus: build e959cb110d9bc5e6, start 1 of boot 1: held
processor 1 of the nucleus: held
  stands at ffffffff80003410 (trial_hang + 16)  nucleus/trials.c:76
  called from ffffffff800031d4 (trial_start + 276)  nucleus/trials.c:110
  called from ffffffff8000307d (kernel_main + 333)  nucleus/main.c:38
  called from ffffffff80000008 (start + 8)  arch/x86_64/entry.S:8
processor 2 of the nucleus: not started
```

We will follow this one hang from here to its cause, correct the source, and put the corrected nucleus into the place of the old one without restarting the machine.

> [!summary]
> - One kind of interrupt reaches a processor that has switched interrupts off. With a few words of shared memory, this is enough to hold it, read its registers and let it go on.
> - The monitor reads the nucleus's memory by following its page tables itself. It never loads them, so damaged tables cannot take the monitor down with them.
> - Holding has a limit that we found only while writing this report: a nucleus without a table of handlers restarts the whole machine when it is interrupted. Replacing it still works.
> - Before a kernel is replaced, every processor has to be out of its memory. Our first version forgot this, although the plan said it.
> - All of this has run in a simulated computer (QEMU 8.2.2 with KVM) only. Nothing has run on the laptop yet.

## Who is where

The simulated machine for this report has three processors. Processor 0 belongs to the monitor. The nucleus gets the others and most of the memory. It has started only processor 1 so far, because it cannot use more of them yet.

The monitor has the file of the nucleus. It writes the nucleus into memory, sends processor 1 a message to begin there, and from then on answers questions from the developer's computer. It has a single loop and handles one request after the other. A question that arrives while a nucleus is being replaced waits until that is done.

Each file of a kernel contains a number that is calculated from its contents, the **build**. The `e959cb110d9bc5e6` in the answer above is one. It connects three things: the nucleus that runs, the file that the monitor has, and a larger file with all line numbers that stays on the developer's computer.

How the monitor gets onto the network is the subject of [[PROJECT REPORT - GLIMMUNG-OS - A second kernel that answers over the network|another report]]. Here we only need the result: a request such as `POST /freeze` arrives, and a function of the monitor runs.

The mistake is planted, so that we know the right answer. It is line 76 in this function of the nucleus:

```c
static void trial_hang(void) {
    static volatile u32 answer;
    __asm__ volatile("cli");
    while (!answer) {} /* planted: hang */
}
```

Nobody ever writes to `answer`. The instruction `cli` tells the processor to ignore interrupts. An **interrupt** is a request from outside that makes a processor leave its program for a moment and run a function of the kernel. Kernels switch interrupts off for short times, to change something that such a function also uses. A kernel that waits in this state cannot be reached by an ordinary interrupt.

## Reaching a processor that does not listen

There is one kind of interrupt that `cli` does not hold back, the *non-maskable interrupt* or **NMI** (Intel manual, volume 3A, section 7.7). One processor can send it to another. It can arrive between any two instructions, and the receiving processor looks up entry 2 in its table of functions for such events.

The nucleus and the monitor share no functions, so they have to agree on something in memory. It is one structure in the nucleus, `the_stop` in `lib/kernel/stop.h`. It has a word `wanted`, and for each processor of the nucleus a state and room for its registers. The monitor finds it by its name, in the list of names in the nucleus's file. When a nucleus is loaded, this memory is filled with zeros, so nothing remains from the one before.

```mermaid
sequenceDiagram
    participant M as Monitor, processor 0
    participant W as the_stop, in memory
    participant X as Nucleus, processor 1
    Note over X: loops in trial_hang
    M->>W: wanted = 1
    M->>X: NMI
    X->>W: write the registers
    X->>W: state = STOPPED
    M->>W: read the state, then the registers
    Note over X: waits until wanted is 0
    M->>W: wanted = 0
    X->>W: state = RUNNING
    Note over X: goes on in trial_hang
```

The order of the writes matters, because the reader is another processor. If the state came first, the monitor could read registers that are not there yet. Two processors do not always see each other's writes in the order of the source, so both sides use instructions that guarantee it.

"Held" therefore means something precise: processor 1 still runs, but in our function `stop_wait()`. We looked into the simulator while the nucleus was held. The instruction pointer of processor 1 was `ffffffff80002f1c`, which is line 27 of `stop.c`, the loop that waits for `wanted`. The address in the report above, `ffffffff80003410`, is the one that was interrupted. The processor had put it on the stack, and the handler had copied it.

In 101 looks during development, a nucleus was held after 3 to 8 microseconds. The monitor waits for at most 10 milliseconds.

### The processor that must not be reached

The answer says "processor 2 of the nucleus: not started". Why does the monitor not interrupt it as well?

In the same look into the simulator, processor 2 stood at `1eb6b034` and slept. This is no address of ours. It is a waiting loop of the firmware, the software that ran before both kernels. Whether the firmware's table of functions still exists is unknown. If an NMI finds no usable entry, the processor tries to report that, fails twice more, and resets the whole machine, together with the monitor.

So a processor has to announce itself. The state has a third value, `NOT_OURS`, and this value is 0. A processor writes `RUNNING` when its own table is ready. The monitor interrupts only processors in this state.

### When the nucleus has damaged its own table

What if a nucleus announces itself and destroys its table afterwards? Our handbook said that such a processor never answers, and that the monitor reports this after 10 milliseconds. This could not be the whole truth, because it contradicts the section above. Nobody had tried it. For this report we built two more nuclei that damage their own table and then loop.

| What the nucleus did to its table | `freeze` | A new nucleus |
|---|---|---|
| entry 2 leads to an endless loop | "processor 1 of the nucleus: does not answer" | runs |
| the table is empty | the whole machine restarts | runs, if it is sent without a `freeze` before |

In the second case the monitor is lost together with the nucleus, and `tools/glim` only sees that the connection ends. The monitor could look at entry 2 before it sends the interrupt, because it can read the nucleus's memory. It does not do this yet.

A replacement works in both cases. It uses another message to the processor, which needs no table. The section about replacing explains it.

## From an address to a line

The processor knows addresses only. The report needs a function, a line and the callers. They come from two places.

**The names come from the monitor.** The file of the nucleus contains a list of all functions with their addresses and sizes. `trial_hang` begins at `ffffffff80003400`, so `ffffffff80003410` is 16 bytes behind its beginning.

**The lines come from the developer's computer.** With its line numbers, the file of this nucleus is three times as large, 89,616 bytes instead of 28,680. The build script keeps the large files there, in one file for each build, and `tools/glim` looks up the build `e959cb110d9bc5e6` that the answer names.

For the callers, the monitor follows a chain on the nucleus's stack. We compile with an option that makes each function begin in the same way: it saves the register RBP on the stack and points RBP at the saved value. The address to which the function returns lies directly above. RBP is among the registers that the handler has copied, so the monitor knows where the chain begins. The nucleus could do this itself, and does so after a crash. Here the monitor does it, because the nucleus's memory may be damaged, and the monitor can read it without risk. The next section shows why.

There is a detail in the last step. The address to return to is the one *after* the call, and it may belong to the next line already. So `tools/glim` looks up the address before it.

The first version of this lookup said `trial_hang, nucleus/trials.c:0`. There is no line 0. The word `volatile` was missing in the source then. The compiler had seen that nobody writes to `answer`, and had replaced the loop by one instruction that jumps to itself. This instruction came from no line. The answer was correct for the program that ran, which was not the program that we had written.

## Reading memory that belongs to somebody else

We know the line now. The next question is what the nucleus was waiting for:

```text
$ tools/glim memory trial_hang.answer 4
ffffffff800235b0  00 00 00 00                                      ....
```

It waits for this number to change, and it is 0. The answer is simple, but the way to it is not. `ffffffff800235b0` is a *virtual* address. The processor translates such addresses into places in physical memory with **page tables**, and each kernel has its own. The same address means something else in the monitor.

The obvious way is to load the nucleus's tables into the monitor's processor for a moment. If they are damaged, however, the next instruction of the monitor cannot be fetched, and the monitor is gone as well. The kernel that is to be examined would take its examiner with it.

So the monitor reads the tables as data and does by itself what the processor would do. Take the variable `the_log`, the nucleus's own log, at `ffffffff80010790`. The lower 48 bits of the address consist of four numbers of 9 bits and one of 12 bits. The first four are 511, 510, 0 and 16 in decimal. The last one is 790 in hexadecimal, like all addresses here. Each of the first four selects an entry in a table, and the entry says where the next table lies:

```text
table at 18f9f000, entry 511:  0000000018fa1023
table at 18fa1000, entry 510:  0000000018fa2023
table at 18fa2000, entry   0:  0000000018fa3023
table at 18fa3000, entry  16:  8000000018f76063

page at 18f76000, and 790 behind its beginning:  18f76790
```

The last three digits of an entry are no part of the place. They say, for example, whether the entry is valid and whether the page may be written. So `18fa1023` means the table at `18fa1000`. The `8` at the beginning of the last entry is a single bit that forbids executing the page.

To check this, we read these entries out of the simulator, and then the physical memory at `18f76790`. It begins with `97 00 00 00 00 00 00 00`, followed by the letters `nucleus:`. The monitor gives the same bytes for `the_log`. The first eight are the length of the log.

`look_up()` in `monitor/look.c` checks each step. The entry has to be marked as valid. The place that it names has to be memory according to the list that the firmware has given to the loader. This second condition protects devices: at some of their addresses even reading changes something. If a check fails, the function returns 0, and the developer is told that nothing is mapped there. The checks keep the monitor alive. They cannot know what the nucleus meant: an entry that points to the wrong page of real memory gives wrong bytes.

`wanted = 1` is written the same way. This is the only thing that the monitor ever changes in the memory of a running nucleus.

## Going on

`tools/glim continue` sets `wanted` to 0. Processor 1 leaves the loop, returns from the interrupt, and continues with the instruction at which it was interrupted. For our nucleus nothing has changed: a second `freeze` finds it in the same loop.

`nucleus_continue()` contains one more step that is easy to leave out. It waits until no processor is `STOPPED` any more. Without this, a quick second request could find the state of the first one and take old registers for new ones.

A held nucleus is not always a broken one. When a healthy nucleus of today has finished its work, it sleeps. The monitor holds it as well, and says that it stands in `kernel_main`. One look shows where a kernel is. It does not show that it hangs. For this one needs two looks and a log that does not grow.

## Replacing the nucleus

The correction is a time limit. The function now gives up after 10 milliseconds and says so:

```c
    u64 start = ticks();
    while (!answer && ticks() - start < 10 * boot->ticks_per_ms) {}
    log("trial hang: no answer after 10 ms, and on it goes\n");
```

We build it and send the new file. The old nucleus is still held at this moment, and that is no obstacle (the path of the file is shortened here):

```text
$ tools/glim start out/nucleus.elf trial=hang
nucleus: build 715dc30f1513ae03, start 2 of boot 1: running

$ tools/glim log
...
monitor: the nucleus begins on processor 1
nucleus: build 715dc30f1513ae03
nucleus: boot 1, start 2, 2 processors, 5227 ms after the loader began
nucleus: 55675 of 126824 frames are free, 217 MiB
trial hang: no answer after 10 ms, and on it goes
nucleus: end of run
```

`boot 1, start 2` says that the machine has not restarted, and that this is the second nucleus in it. When we measured the whole step for the handbook, building took 2.0 seconds and the replacement 0.09. In the runs for this report, while other programs were working on the same computer, a replacement took between 0.12 and 0.22 seconds.

A file that is not a nucleus changes nothing. The monitor checks it before it touches the old one:

```text
$ tools/glim start tests/run.sh
glim: this is not an ELF file
```

### The order that restarted the machine

A kernel that hangs cannot be asked to leave. Processors have another message for this, **INIT**. It stops a processor in every state and makes it wait for a start message. The plan for the monitor therefore says: first INIT for all processors, then load the new nucleus.

I had read this an hour before I wrote the code, and wrote it in the other order. The new nucleus was loaded into the memory of the old one, and only then did processor 1 get its INIT. The first attempt ended with this line from the script that runs the simulator:

```text
qemu.sh: the machine restarted without a crash record
```

Between the two steps, processor 1 was still executing the old nucleus, and its instructions were being overwritten while it did so. Its page tables lay in the same memory. When they were gone, the processor could neither continue nor report the mistake, and it reset the machine.

Nothing in the code had asked for the right order. It is now the first thing that `nucleus_start()` does after the check of the file:

```mermaid
flowchart TD
    A[Check the file] -->|not usable| R[Say why. The old nucleus goes on]
    A --> B[For each processor of the nucleus:<br/>INIT, then a start message<br/>into a loop of the monitor]
    B --> C[Write the new nucleus,<br/>its page tables and its stack]
    C --> D[INIT and start message<br/>for its first processor]
```

Three decisions are hidden in the second box.

- **The loop.** After INIT a processor is stopped already. But it then waits for a start message and hears nothing else. The firmware of some laptops interrupts all processors together and waits until each has answered. The earlier project from which this one learns has a note about machines that hung for this reason, and it names the change in Linux that repaired it. A processor in our loop still answers.
- **All processors, without asking.** The states that would tell us which of them are running lie in the memory of a kernel that may be broken.
- **The memory is not erased.** The plan wanted that. The new nucleus overwrites what it needs, and everything else counts as undefined for it, as after a real start.

A test replaces a hanging nucleus 100 times and compares the number of free memory pages that each one reports. It is the same number each time, so no round takes memory away from the next one. In a longer run in the simulator we did 2,067 rounds of holding and replacing over the network. None of the 4,134 requests failed, and the slowest took 67 milliseconds.

## A page that says it in one sentence

The same questions can be asked in a browser. `tools/glim open` shows a page that the monitor itself sends. It consists of four files that lie inside the monitor's own image, about 23,000 bytes together.

![The page while the nucleus is held.](_assets/glimmung-monitor-held.png)

The largest text answers the question with which somebody opens the page: "The nucleus is held in `trial_hang`". Below it on the left is the log of both kernels. On the right are the processors with the same way through the callers as above, and a field for a name or an address, here with the memory of `the_log`. The strip on the left edge is green, amber or red, for running, held and crashed. The buttons send the same requests as `tools/glim`.

The page asks for the state and for the new part of the log, waits 400 milliseconds, and asks again. The monitor never sends anything without a question, which keeps it simple.

Three things on this page were less obvious than the layout.

**The key.** Whoever reaches the monitor could replace the kernel. So every request except those for the four files needs a key of 32 digits. `tools/glim open` puts it into the address, behind the character `#`. A browser uses this part itself and does not send it to the server (RFC 9110, section 7.1). The page takes the key from there, removes it from the address, stores it in the browser, and sends it in a header of each request. This keeps the key out of addresses that people copy. It does not hide it from somebody who can listen on the cable, because the connection is not encrypted.

**The text.** The log comes from a kernel that we change all the time. If it printed a line with HTML in it, and the page inserted this line as HTML, the browser could run a program from it. This program would have the key and could press every button. So the page creates its elements itself and gives them the log as plain text. As a second barrier, the monitor sends a header that forbids programs written into the page and connections to anywhere else (a *Content-Security-Policy*). In the browser's console we inserted a program as an element of the page, a second one as the error handler of an image, and a request to another server. The browser refused all three.

**The names.** The log can contain lines of several nuclei. An address in an old line may belong to another function today. Every nucleus writes its build into the log first, so the page knows for each following line which build wrote it. For an address of another build it says so, instead of giving a wrong name.

## What we got wrong, and what showed it

### A variable with the name of something else

The page asks the monitor for the name of an address. For `the_log` the first answer was this:

```text
ffffffff80010790  build_id_note + 48308
```

The address is right. The function that finds the names, `symbol_at()`, took the last symbol that begins before the address. It considered functions, and also labels from assembly code, because the nucleus's first instructions have only a label. A function has a size, so an address behind its end is not counted as part of it. A label has none. `build_id_note` is a label in the data, and so it gave its name to everything behind it, 48,308 bytes further on.

The function had been in use since the first look at a hang, and every answer had been right. We had only ever asked about functions. Now variables count as well, and a label counts only within its own section, and only for code.

### The button that switched the machine off

"Restart machine" sends `POST /reset`. In the simulator, the machine was gone afterwards. Neither the page nor the monitor had made a mistake. The script `tools/qemu.sh` ends a machine that restarts without a crash record, because this is how a silent crash looks. We had written this rule ourselves after an earlier experience, and it could not tell a wish from a failure. The monitor now writes "somebody asks for a restart of the machine" into its log, and the script counts these lines.

### Two machines in one log

After a restart the log begins again, so the page has to discard the old one. How does it notice a restart? The first version compared how long the machine had been on. If the time was shorter than before, it was a new machine.

In one experiment the old machine had been on for 3.6 seconds. When the page reached the new one, that had been on for 3.7. The page saw nothing unusual and put 7 new lines below the 11 old ones. The state contains a number that counts the boots, and it had been there from the beginning. Now this number decides.

### What only a picture showed

A test goes through the page in a browser without a window. All 20 checks of its first version passed at the first attempt. Then we looked at the pictures that it had taken. On a dark page the upper part was light, because its colour changed slowly and the picture was taken in the middle. The report of a crash stood in a box of its own, although its reason, its callers and its registers were on the page already. And the wrong name of `the_log` was there in plain sight. None of the 20 checks had asked about any of these.

### Tests that asked too early

The test with 100 replacements first demanded 100 looks that find `trial_hang`. It passed at first, and failed later on a busy computer. A nucleus needs a moment until it hangs. One look had come while it was still counting its memory, another before its processor had announced itself. Both answers were correct. The test now asks again until the nucleus has arrived, and only then replaces it.

No test that existed at the time found any of the first four mistakes. Each of them needed somebody who used the program, or who wrote a new check for a case that had been forgotten.

## Where it differs from the plan

- **No history yet.** The plan ends with a comparison of the two runs, by a question to a database in the monitor. This part (SQLite, in the monitor's memory) is planned and does not exist. Today one compares two runs by reading the log.
- **No check of the structures.** The monitor knows the layout of `the_stop` and `the_log` because both kernels are compiled from the same file. According to the plan, a new nucleus should bring a checksum of this file, and the monitor should refuse to interpret structures that differ. Nothing checks this today. Whoever changes `stop.h` has to restart the machine with a new monitor, or the answers will be wrong.
- **The nucleus does not hold its own processors yet.** The handler was meant for a second use: when one processor of the nucleus crashes, it should stop the others.

## What this does not show

Nothing has run on the laptop. Two things may be different there in any case. A processor may need longer to answer, for example while the firmware has interrupted it. And the nucleus will drive devices one day, which write to memory by themselves. They have to be stopped before a replacement, in addition to the processors. The plan has a step for this, but there is no code and no device yet.

Only one running processor has ever been held. The handler has a single stack for this kind of interrupt. With two running processors, each needs its own, or they overwrite each other's registers.

And the monitor cannot protect itself from everything. Both kernels have full rights. The nucleus has no page table entry for the monitor's memory, so an ordinary wrong pointer leads to a fault. A nucleus that writes wrong page tables could still reach it.

## If we began again

I would keep the monitor as a separate kernel with a processor of its own. Everything in this report depends on the fact that something else still works when the nucleus does not.

I would turn an order that matters into something that the code demands. "First stop the processors, then write their memory" was a sentence in a document. The function that writes the memory could require proof that nobody is running there, for example a value that only the stopping function returns. We have a comment and a test instead.

I would look at the pictures before I count the checks. And I would again run every experiment of the handbook before I write down its result. The mixed log came out in such a run, and the restart button failed in the check that I then added.

One idea may be useful beyond kernels. **An observer needs a result for every damaged state of what it observes, and only destroying the thing shows whether it has one.** For an invalid page table entry, `look_up()` returns 0. A processor that does not answer is reported after 10 milliseconds. A file that is no kernel leads to a sentence, and the old kernel goes on. For the empty table we believed that we had a result, and wrote it into a comment and a handbook. The first time that we tried it, the machine restarted. You can test any monitoring tool in this way: damage what it watches, one part after the other, and see whether it still says something true.

## Try it

You need Linux with KVM, QEMU, clang, lld and Python.

```text
$ tools/build.sh
$ KEEP=1 WAIT=600 PROCESSORS=3 tools/qemu.sh monitor=on trial=hang &
$ tools/glim freeze
$ tools/glim memory trial_hang.answer 4
```

You should see the report from the beginning, with line 76 of `nucleus/trials.c`. If you change the source, the addresses change as well.

Then change the loop as shown above, add `#include "../arch/x86_64/cpu.h"` for `ticks()`, and run `tools/build.sh && tools/glim start out/nucleus.elf trial=hang`. The log should say `start 2` and `boot 1`.

For a harder question, freeze the corrected nucleus. It stands in `kernel_main`, and the monitor says "held", as before. How would you find out, with `tools/glim` alone, that this one does not hang?

## Where to read on

- `handbook/06-when-a-kernel-hangs.md` and `handbook/09-watch-in-the-browser.md`: the two labs
- `lib/kernel/stop.h`: the agreement between the two kernels
- `monitor/nucleus.c`: `nucleus_start()`, `nucleus_freeze()`
- `monitor/look.c`: reading by somebody else's page tables
- `monitor/page/page.js`: the page
- `ttmp/2026/12/28/GLIM-MONITOR--watch-and-restart-the-nucleus-from-another-computer/`: the plan and the diary
- [[PROJECT REPORT - GLIMMUNG-OS - From the first instruction to memory that can be trusted|Initial boot and physical memory]]: how the nucleus starts and what page tables are
