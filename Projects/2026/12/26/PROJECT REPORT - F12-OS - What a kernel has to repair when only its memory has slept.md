---
title: "F12-OS: What a kernel has to repair when only its memory has slept"
aliases:
  - F12-RESUME milestone 1
  - "The same kernel goes on after S3"
  - "Suspend to RAM in a microkernel without a resume function in any driver"
tags:
  - project
  - operating-systems
  - suspend-to-ram
  - acpi
  - microkernel
  - time-stamp-counter
  - f12-os
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a kernel has to repair when only its memory has slept

Somebody types half a sentence into a page and closes the lid of the laptop. The memory keeps its power for the whole night. In the morning the lid opens, and the half sentence is gone.

Nothing in the hardware has lost it. The kernel has thrown it away. Glimmung, a small kernel for the Framework Laptop 12, had until now the simplest possible way out of a sleep: a second copy of the kernel lies ready in memory, and after waking this copy starts from its beginning. It takes all memory as free and starts every program anew. A program gets back what it had handed over as its *state*, a short text, and nothing else.

This report describes the other way, in which the *same* kernel goes on after the sleep, and with it all programs that own no device. It explains what a sleep really takes away, why a kernel of small services needs no resume function in any of its drivers, how a clock can lose its value without any program seeing it go back, and how the old way out stays as the answer to every failure.

> [!summary]
> 1. After S3 only what the hardware itself had stored is lost. In a kernel whose drivers are programs that can be replaced at any time, the drivers simply start again. The kernel has to repair only its own hardware: processor, clock, interrupts, USB, IOMMU.
> 2. The time-stamp counter begins again at zero. The register `IA32_TSC_ADJUST` moves it back below all programs, so that none of them can be caught between reading the clock and correcting it.
> 3. A checksum of every page in use decides whether the memory can be trusted. Page tables are the hard case, because the processor writes into them by itself.
> 4. A limit in seconds may only count time in which somebody could have answered. Otherwise a sleep makes questions fail that nobody had a chance to read.
> 5. Every failure ends in the fresh kernel that was there before. For this to be true, programs that are left alone must be asked for a copy of their state.

**Status.** 26 December 2026. All of this runs in a simulator (QEMU 8.2 with KVM, four processors, 2 GB of memory). Nothing has run on the laptop yet, and the option is off unless somebody asks for it. Where a number comes from the laptop, the text says so; it is then from earlier sleeps with the fresh kernel.

## 1. What a sleep takes away

ACPI, the standard for power management on PCs, defines several states of sleep. In **S3**, also called suspend to RAM, the memory keeps its power and refreshes itself. The processor, the caches, the chipset and nearly all devices are off. When the power button or the clock's alarm ends the sleep, the processor starts as after switching on: in a mode with 16 bits, at a fixed address in the firmware. The firmware finds a note that this was a sleep, and jumps to an address that the operating system has left for it.

At this moment two kinds of knowledge have to be kept apart:

| Kind | Examples | After S3 |
|---|---|---|
| stored in memory | page tables, the table of programs, their stacks and variables, waiting messages, buffers of network connections, pictures of windows | still there |
| stored in the hardware | the processor's registers, its clock, the interrupt controllers, the USB controller, the tables of the IOMMU's registers, every device | gone, as after switching on |

The first kind is by far the larger one. In the simulator it was 195 MB in 50,015 pages, in 67 services. For the second kind a system must know, register by register, what was there and how to put it back.

Most of the work of a resume therefore depends on one question: how much knowledge of the second kind belongs to the kernel?

## 2. Why no driver needs a resume function

In Linux every driver belongs to the kernel, and every driver has a pair of functions. Before the sleep `suspend` writes down what the device knows; afterwards `resume` puts it back. The kernel calls them in a fixed order for all devices. That gives the most: a drive can go on in the middle of a file. It is also where most mistakes lie, because a resume function runs seldom, in a situation that is hard to reproduce, against a device that may have come back differently. On our laptop, for example, three controllers came back from S3 at *other addresses* than before (measured on 25 December 2026).

Glimmung's drivers are programs. A program that drives the Wi-Fi card is called a *service*, has its own memory, and answers questions that come as messages. Each service can be replaced by a new version while others use it. The steps for this exist since the beginning:

1. The kernel asks the old program to stop. It finishes what it has begun and hands over its state.
2. Questions that arrive from now on wait under the service's name.
3. The new program starts, gets the state, sets its device up, and answers what has waited.

Nobody who uses the service has to know about it. The report [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]] describes this in detail.

A sleep fits exactly between steps 2 and 3. Before S3 the services with a device stop. After S3 their next copies start and set up a device that has just been switched on, which is the situation for which they were written. So there is no new code in any driver, and the code that runs after a sleep is the code that runs at every start.

All other programs are simply not given the processor. Nothing is copied or converted; their pages stay where they are.

```text
          before the sleep               S3        after the sleep

 card     asked to stop ─ state ─┐                ┌─ starts, gets its state
 ssd      asked to stop ─ state ─┤                ├─ starts, gets its state
                                 │   (memory)     │
 browser  ───────────────────────┼────────────────┼──────────────▶ goes on
 database ───────────────────────┼────────────────┼──────────────▶ goes on
 shell    ───────────────────────┼────────────────┼──────────────▶ goes on
```

Which services have to stop? The first idea is a list of names. Such a list is wrong as soon as somebody writes a new driver and does not think of it. The kernel already has better information. It has itself given each device to a program, and keeps tables of the owners: PCI functions, I²C controllers, USB devices, the display, the graphics engines. Whoever stands in one of these tables rests. In the test these were two of 67 services.

This has a price, and it should be named. A device cannot go on in the middle of something. The Wi-Fi link, for example, has to be made again after each sleep, which takes 7 to 9 seconds on the laptop (measured with the fresh kernel).

## 3. The point of return

A kernel goes to sleep by writing a number into a register of the chipset. The processor does not come to the next instruction. How can a C function continue behind that?

The C library has a pair of functions for a similar problem, `setjmp` and `longjmp`. The first writes the registers into a structure and returns 0. The second loads them again, and then `setjmp` *returns a second time*, now with another result. In our kernel the sleep and the firmware lie between the two:

```c
int resume_sleep(void (*go)(int), int type) {
    sums_take(me.bi, bad(1));               /* checksums, section 5 */
    if (resume_save(&me.point)) return 1;   /* second time: awake again */
    me.before = rdtsc();
    go(type);                               /* asleep */
    return 0;                               /* it did not fall asleep */
}
```

Eight numbers are enough: the six registers that a C function must leave as they were, the stack pointer, and the address of the return. Everything else, above all the local variables of the functions that are waiting, lies on the stack, and the stack is memory.

The processor cannot jump there directly, because it wakes up with 16 bits and without page tables. A short piece of assembler in a page below 1 MB leads it through the modes to 64 bits. It existed already for the fresh kernel, and needed no change: it loads three values, namely page tables, stack and target. For a fresh kernel these are the loader's tables, an empty stack and the kernel's first instruction. For the return they are the kernel's own tables, the saved stack pointer and `resume_entry`.

Then the processor gets its settings back, in an order that has reasons:

- The table of *memory types* comes first (register 277h). A page table says with a number whether a page is ordinary memory or belongs to a device, and this register says what the numbers mean. Until it is right, only ordinary memory may be touched.
- The descriptor of the *task state segment* says "busy" in memory, because it was in use at the moment of the sleep. Loading a busy one is an exception. So it is written anew.
- The bit for *process numbers* in register CR4 may only be set while the low twelve bits of CR3 are zero.

## 4. A clock that must not go back

The processor counts its **time-stamp counter** at a constant rate, 2.5 billion ticks a second on this laptop. Any program can read it with one instruction and without the kernel. All time in the system comes from it: the kernel notes moments as values of this counter, and so do programs.

In S3 the counter loses its power. This is a line from the kernel's log, from the simulator:

```text
resume: the counter was 57376439027 before the sleep and is 498423845; IA32_TSC_ADJUST is 0
```

If a program now computes `now - before`, it subtracts a larger number from a smaller one. With numbers without a sign the result is not negative but enormous. And a thread that wanted to be woken at a certain value would sleep until the counter reaches it again, for as long as the machine had been running before.

### An offset is not enough

One could write an offset into a page that all programs read, and let everybody compute `rdtsc() + offset`. Look at a thread that is in the middle of this:

```text
 thread                              kernel
 ──────                              ──────
 a = rdtsc()        → 57,376,000,000
                    ─── S3 ───
                                     offset = 57,376,439,027
 now = a + offset   → 114,752,439,027      twice the real value
```

The thread was frozen between two instructions. It adds the new offset to the old counter, and its clock jumps ahead by the whole running time of the machine. The next reading is right again and lies *before* this one. Linux avoids such holes with a sequence number that each reader checks before and after. In our system every program with its own reading would have to do the same, and a test would hardly ever hit the moment.

### Moving the counter itself

The correction has to lie below the instruction that programs use. Intel's processors have a register for it, `IA32_TSC_ADJUST` (Software Developer's Manual, volume 3B, section 20.17.3). Whatever is added to this register is also added to the counter. The kernel adds the last value from before the sleep:

```c
if (now < me.before)
    msr_write(IA32_TSC_ADJUST, me.found + me.before);
```

After that the log says 57,876,583,697, and that is 178 ms after the last instruction before the sleep, the time that the simulator's firmware needed. No stored moment has to be changed, in no program and not in the kernel.

*Corrected on 26 December, before the first try on the laptop.* These two lines had a hole. They ask the counter whether it began anew, and the firmware may have written to it, or to the register, on its way back. A planted number that takes away more than has passed put the counter close to 2^64. That is not *behind* the old value, so nothing was repaired. The log called the pause 4,854,384,012,505,065 µs, which are 154 years, and nobody got an answer from this kernel any more.

The processor itself keeps the note that is needed. It puts every write to the counter into the register, too, and a reset makes both zero. So the counter minus the register is the number of ticks since the reset, whatever anybody has written:

```c
u64 since = now - found;                  /* since the reset */
int reset = since < before - added;       /* less than before the sleep */
msr_write(IA32_TSC_ADJUST, reset ? before : added);
```

Here `added` is what the register held before the sleep. The firmware's number is gone in both cases, on the first processor and on every other one, because they take the first one's. In the simulator a number on the first processor only, and one on another processor only, changed nothing for threads on all four: none of 60,276,562 readings was behind an earlier one. The older rule had passed every test until then, because no test had asked what somebody else might have written.

Adding has an advantage over writing the counter directly. Each processor has its own counter, and they have to agree. Two processors that write the same *value* do so at slightly different times, and then they differ. Two that add the same *number* keep the distance that they had, however long the writing takes.

In the test one program with three threads read the counter 39,587,646 times, over the whole sleep, and compared each value with the latest one that any of its threads had seen. None was smaller. In a second test the threads ran on all four processors at once, over three sleeps: 95,920,520 readings, and again none was smaller.

### The processors that were not asked

Each processor has its own counter and its own register. The first processor corrects itself after the sleep, and the others copy its number when they are started. That seemed complete, until a test did three ordinary things in a row: sleep, wake up, and later replace the kernel by a new one, *without* a sleep.

```text
smp: cpu 1: … TSC -24176733007 ns from the BSP's
```

The new kernel found the other processors 24 seconds behind the first. The kernel before it had moved the first counter and had not used the others since. The new one had never slept, so it did not think of a correction. But the first processor's register still held it.

The rule that follows is independent of any sleep: a processor that starts compares its `IA32_TSC_ADJUST` with that of the first one, and takes that value. Linux has the same rule for the processors of one package (`tsc_store_and_check_tsc_adjust()` in `arch/x86/kernel/tsc_sync.c`). A correction in a register outlives the kernel that has made it, so each later kernel has to look for it.

### Which time counts

The counter moved in this way leaves the *sleep* out. A program that asks how long something took does not see the night. This is a decision, and Linux has made the same one for its monotonic clock. Imagine the opposite: every time limit in the system, every timer and every retransmission would be over in the first moment after waking, all at once. The time of day is another matter. It is read again from the battery-powered clock, and a program that has to know that there was a sleep hears an event.

## 5. Can the memory be trusted?

In all sleeps of the laptop so far, 0 of 2,048 pages with a known pattern had changed. That is encouraging, and it is a sample of a few thousand out of four million pages. The consequences are different now. When a fresh kernel started, a damaged page was a page that nobody used. When the same kernel goes on, it may be a page of the database.

So the kernel computes a checksum of every page that is in use, as the last thing before the sleep, and compares as one of the first things after it. The processor has an instruction for a CRC of 32 bits, and with three calculations side by side 195 MB take 16 to 20 ms in each direction in the simulator. If a page differs, the kernel does not try to find out what it meant. It gives up, and the fresh kernel starts.

The second run of this check failed:

```text
sums: the page at 1334a000 has changed: 4b9c3dba, was ec2f4dfb
resume: step d3: a page in use has changed. The fresh kernel begins
```

Nobody had written there, that is, no program and no line of the kernel. The page was a **page table**. Each entry of a page table contains, beside the address, a bit called *accessed*. The processor sets it when it uses the entry for the first time, and another one, *dirty*, when it first writes through it. The hardware writes these bits into ordinary memory, without an instruction that says so.

I had thought of this beforehand and let the kernel set all these bits before computing the sums, but only in the upper half of the address space, where the kernel lives. The code that runs directly after waking lies in the page below 1 MB, in the lower half. The way back was the first use of its entry in the kernel's tables. Now the bits are set in all of the kernel's tables.

The general rule: memory that hardware writes by itself has no stable checksum. Page tables belong to it, and so do rings and status pages of devices. Here the devices are quiet at this point, because their owners have stopped and their access to memory is switched off.

## 6. Questions that had waited too long

A test program asked four services a question every 20 ms and went on doing so over the sleep. The rule was that each question gets exactly one answer. Of 413 questions to each service, three were refused in the first run, with a sentence like this:

```text
card.info: nobody took it in 5000 ms
```

A question has a time limit, normally 5 seconds. My first suspicion was a circle: the database waits for the card, the card's driver waits for something that needs the database. I wrote a probe that printed after each waking which program waits for which. There was no circle. Everything had started within half a second.

The cause was arithmetic. The clock leaves the sleep out, but it counts the *way* into the sleep and back: saving the log, stopping the USB controller, starting it again. That was 3.6 seconds in which no program had the processor. A question that was 1.5 seconds old when the programs stopped was over before anybody could read it.

The limit exists to notice a service that does not answer. It says nothing about a time in which the service was not allowed to run. So the kernel now does two things when it goes on:

```c
msg_paused(now - froze);      /* no limit counts the time without a turn */
…
msg_patience(i, 10 * 1000);   /* a service that starts again: at least 10 s */
```

After that all 403 questions to each of the four services were answered. The longest wait was 2.2 seconds.

There is a wider point in this. A timeout is a statement about somebody else's behaviour. Whenever a system stops the others, by a sleep, a debugger or a migration to another computer, its timeouts measure the system itself.

## 7. A limit that was written down first

The rules for judging were written before the first run. One of them says that the pause for programs may last 3 seconds at most. The test reported this:

```text
R3: 43520349 looks at the counter, 0 behind an earlier one;
    the longest time between two is 0 ms                          PASS
```

A pause of 0 ms over a sleep is impossible. The test program set its longest pause back to zero whenever it was asked for its numbers, and the other test program asked fifty times a second. The check could not fail. With the mistake repaired, it said 3,316 ms, and in another run, while the computer under the simulator had more to do, 3,754 ms.

At this point one could argue that 3 seconds had been a guess, and that 4 are fine as well. This is why the limit is written down first. Instead the question was where the time goes:

| Part of the pause | Time in the simulator | What happens now |
|---|---:|---|
| the firmware writes the kernel's log into flash memory, so that it survives a failed sleep | 860 to 1,250 ms | full parts are written one by one while programs still run; and once instead of twice |
| a known pattern is written into 2,048 free pages, which the fresh kernel would check | 540 to 1,100 ms | in slices of 64 pages, while programs still run |
| waiting until the embedded controller has done its part after waking | 300 ms | runs beside the start of USB, which needs longer anyway |

None of these pieces has become faster. They no longer stand between a program and its next turn. The pause is now 1,919 ms, and the way from the first instruction in C after waking to the first program has gone from 1,006 to 722 ms.

Moving work forward has a danger of its own, and a colleague's review found it. Writing the patterns begins with clearing the record of the *last* sleep. As long as no program ran at that moment, nobody could notice. Now a program can ask for this record in between, and would have got a mixture of old values and zeros. Whoever moves a piece of code to another moment has to ask who else is awake at that moment.

## 8. Never worse than before

The way with the fresh kernel has worked in ten sleeps of the laptop. The new way has worked in none. So the old one stays, not as an alternative that somebody chooses, but as the end of every failure.

The fresh kernel is loaded into its place in memory *before* the sleep. The states of all services lie ready for it. From the first instruction after waking until the first program runs, three nets are stretched:

| Kind of failure | How it is noticed | After |
|---|---|---:|
| a check says no: a changed page, a clock that does not go on, a USB controller that does not start | the function's result | 1.2 s |
| the processor reports an exception | the handler for fatal exceptions is the same function | 1.5 s |
| a step never ends | a counter of the processor that causes a non-maskable interrupt after 10 s | 11.2 s |

The last column is the time from waking until the fresh kernel said hello, measured in the simulator with failures on purpose. The kernel can be built so that a test asks it for a certain mistake: leave the clock as it is, execute an undefined instruction, loop forever. A net that has never caught anything is an assumption.

### The state that nobody had handed over

For the statement "never worse than before" one more thing is necessary, and it is easy to overlook. With an ordinary sleep every service stops and hands over its state. With the new way most services do *not* stop. If the return fails, the fresh kernel would have nothing for them: open windows, settings, the key of the vault would be gone. A failed attempt would lose more than no attempt.

So before the sleep the kernel asks every service that stays for a **copy** of its state, while the service goes on running. The library that all services in JavaScript share can answer this without any change to the service. In the simulator 60 services gave 2.8 KB in 6 to 12 ms.

For three services a copy of the variables is not enough, because they *do* something at their end. The notebook writes unsaved strokes into the database, the vault adds its key, and the service that keeps installed programs notes that this was an orderly end. I had at first left the third one out and written it down as an accepted loss: a program version that is on trial for its first ten seconds would count as failed.

The test for this compares what the fresh kernel knows after an ordinary sleep with what it knows after a failed return. It showed what the harmless sentence meant. A small service had been installed for the first time and had no earlier version to fall back to. It was not older after the failed sleep. It was not there at all. Now the service does the same for its copy as for its end.

### A failure at each stage, compared value by value

The return has stages, and what the fresh kernel finds depends on the stage at which the return stopped. After the checks, nothing has been changed yet. When the USB controller has started again, the network adapter has been announced anew. When the screens are back, services may already have been told that they can go on. So one planted failure is not enough. The kernel that is built for tests can fail at the end of each stage.

What has to be compared, and with what? Not with the state before the sleep. An ordinary sleep changes some values too: a service counts its starts, the battery's service notes a sample. The question is only whether the fresh kernel after a failed return has *the same as after an ordinary sleep*. The test therefore begins with two ordinary sleeps, one after the other. It reads all states after both, and keeps only the values that were equal. These are the values of which an ordinary sleep can be expected to keep every one.

| Stage that fails | What has happened until then | Fresh kernel after | Values that differ |
|---|---|---:|---:|
| a page has changed | the checksums are compared | 1.2 s | 0 of 444 |
| first line of C | the processor has its tables again | 1.4 s | 0 of 444 |
| the clock | the counter has been moved | 1.2 s | 0 of 444 |
| the checks | all sums, and the clock goes on | 1.2 s | 0 of 444 |
| the chips | interrupts and the IOMMU work again | 1.2 s | 0 of 478 |
| USB | the controller has started, the plug is announced | 1.5 s | 0 of 478 |
| the parts | the picture, the keyboard and events are back | 1.6 s | 0 of 478 |

(The last three rows come from a later build, with more services and so with more values.) What is new after a failure are samples of the battery, which every kernel adds. These numbers come from the simulator.

A comparison that never finds anything proves little until it has found something. One more planted mistake throws the copies of all states away before the sleep. Then the service of the drive, which had counted 84 commands before, says 11 afterwards: only those since its new start. In the same test without the mistake it goes on from 41 to 54.

## 9. A page in five sleeps

With a fresh kernel after each sleep, a page of memory that was lost on the way there cost nothing. With the same kernel it is lost until the next start. So one rule says that the number of free pages may not have a trend. These are the free pages after five sleeps in a row:

```text
493068, 493067, 493066, 493064, 493063
```

Five pages of half a million are nothing, and the test for five sleeps passed. The rule is written for twenty sleeps, though, and there it would have failed. Where does the page go?

Reading all code that allocates something after a sleep did not find it. So for one build the page allocator got a memory of its own: for each page the address of the instruction that had asked for it. Before each sleep the kernel printed every caller that had more pages than before the last one. Most lines went up and down. One went only up, by one each time: 4, 5, 6, 7.

It was the function that makes the tables of the **IOMMU**. This unit translates the addresses that devices use, so that a device reaches only memory that somebody has lent to it. Its tables form a tree, like the page tables of a processor: a table on the last level describes 2 MiB of addresses. The kernel lends the USB controller some pages for its rings, takes them back before the sleep, and lends it other pages after it. When these lie in 2 MiB where the controller never had a page before, a new table is made. Taking the page back empties the *entry*. The table stays, for the next time, and the next time is somewhere else.

The repair has an order that matters. When the last entry of a table is gone, the kernel cuts the table off from the one above it, tells the unit to forget the pages and the way to them, waits for the answer, and only then gives the table back. In any other order the unit could still walk through a page that already belongs to a program.

I wrote such a repair, and found at the next merge that another piece of work had met the same loss a few hours earlier. There a network adapter had been pulled out and plugged in twenty times, and 19 pages were gone. Pulling a plug and sleeping are the same event for the USB controller's domain, which is the reason why section 2 could treat one like the other. The earlier repair is the one that stays.

## 10. The half sentence, a guest and a screen

The sections before this one describe repairs. This one returns to the person with the half sentence, to a guest and a screen, and to a fault that none of the checks so far had seen.

### A page of the browser

The browser is one program of 144 MB with a JavaScript engine, several threads and up to 1.5 GB of memory. It owns no device: it asks the network for bytes and gives its picture to the desk. By the rule of section 2 it stays.

The test opens a page with a text field, types `half a tence`, and moves the caret five places to the left. The page has also opened a connection to a server that sends one numbered line every 50 ms and never ends. Then the machine sleeps for ten seconds.

| | Before | After |
|---|---|---|
| Text in the field | `half a tence` | `half a tence` |
| Place of the caret | 7 | 7 |
| A random number that the script had drawn at its start | the same | the same |
| Longest pause that the script's timer has seen | 51 ms | 1,746 ms |
| Lines from the open connection | 26 | 335, each once and in order |
| Requests that the server has seen for the page | 1 | 1 |

Three more keys then make `half a sentence`. The page was not loaded again, and its script did not start again.

The connection deserves an explanation, because no code was written for it. A TCP connection has no wire that could be cut. It consists of numbers that both ends remember: which byte comes next, and how many the other side may send. Our end keeps them in the kernel's memory, and the memory was asleep. The other end sent lines until our receive window was full, repeated the last ones, and waited. When the network adapter had its address again, the next repetition was answered and everything went on. This works as long as three others have patience: the server, whose repetitions end after some minutes; each router on the way that keeps a table of connections; and the address, which must still be ours. After ten seconds in the simulator all three hold. After a night they will not, and then the page sees what it sees after every long interruption, a connection that has ended.

### Linux as a guest

Glimmung can run a Linux system as a guest, in the processor's virtual-machine mode. The state of a guest processor lies in a structure in memory, the VMCS, but the hardware may hold parts of it in the processor itself, in a form that is not documented. So before the sleep the kernel uses the instruction that writes such a structure back completely (VMCLEAR). After it, it turns the virtual-machine mode on again and loads the structure as if it were new.

The guest's shell had half a line on its prompt. It got the rest after the sleep, and answered with the whole one. It had the same process number, 452. Its `uptime` went on by 2.08 s while 12.01 s passed outside: for Linux the sleep has not happened, as for every other program here. Its log has no complaint about a clock.

### The screen, and two keys that nobody had pressed

For the text screen the kernel already had a function that brings the picture back after a sleep. It had been written for the *fresh* kernel. That one has only a log, so the function laid out an empty grid of letters and filled it with the log's last lines. In the kernel that goes on, the grid was still full: the dashboard of the services, the prompt, and `half + ` behind it. The function erased them, and no service wrote them again, because from their point of view nothing had happened. A function for restoring something can destroy it, if what it assumes to be lost is still there.

With that repaired, one check still failed. A program had painted the whole screen orange once. After the sleep it was orange for a moment, and then the text came back, as if somebody had pressed a key. The log of the keys showed one: number 101 at the first sleep, 97 at the second. No keyboard has sent these. In hexadecimal they are `65` and `61`, and that is what the keyboard's *controller* answers when it is asked for its settings.

The question had been asked before the sleep, in the function that turns the keyboard off. In this simulator the controller announces its answer with the same interrupt as a key. The interrupt's handler was still active, read the answer before the function did, and put it into the queue of keys. Until now this had no consequence, since the queue ended with the kernel. Now the queue survives, and after waking somebody reads it. The repair is one line at another place: the interrupt is closed before the question is asked.

There is a counterpart to a key that was never pressed: a key that was never released. Whoever types a command that puts the machine to sleep presses Enter, and lets it go when the kernel no longer looks. For the kernel that goes on, Enter would stay down for ever, and a Shift held in this moment would turn all later letters into capitals. So after a sleep all keys count as released, and every program that had seen one go down is told so.

### Eight dots on a stack

One run with the browser ended a quarter of a second after the first sleep, with a general protection fault in the function that copies between a program and the kernel. On the laptop this would have been a restart without a word on the screen. The next build slept 24 times in a row without a fault. That was no reason to be content: nobody had found a cause, so nobody could say that it was gone.

The old binary still existed, and with it the fault came again in 2 of 6 runs. So a script repeated the run until the log announced the exception, and then stopped the simulated machine before it could start anew. A stopped machine can be asked for everything: its registers, and all 2 GB of its memory.

The instruction was `rep movsb`, which copies bytes from the address in `rsi` to the address in `rdi`. Here a thread had waited for a message, and the kernel fetched the program's description of that message into a variable on its own stack. The program's address, in `rsi`, was right. The address of the kernel's variable was `00211e2c00211e2c`. It had been computed once, before the thread went to sleep, and kept in `r14`; and `rbx`, `r12` and `r13` had the same wrong value. A processor of this kind accepts an address only if its upper 17 bits are all equal. Here they are not, and the answer to that is a general protection fault, not a page fault.

Why these four registers, and not `r15` and `rbp`? When a thread waits, `switch_to` stores six registers on the thread's kernel stack:

```asm
switch_to:
	push	%rbp; push %rbx; push %r12; push %r13; push %r14; push %r15
	mov	%rsp, (%rdi)
	mov	%rsi, %rsp
	pop	%r15; pop %r14; pop %r13; pop %r12; pop %rbx; pop %rbp
	ret
```

The four in the middle lie next to each other in memory, 32 bytes. Somebody had written 32 bytes into the stack of a thread that slept, eight times the number `00211e2c`. Read as red, green and blue, these are the values 33, 30 and 44: the dark ground on which the text screen shows the lines of the services. A character on that screen is eight dots wide, and a dot has four bytes. The 32 bytes are one row of dots of one empty character.

```text
address of the first other picture     0 + 1280 * 800 * 4          = 3e8000 (hex)
line 26, column 104 of it              3e8000 + 26 * 5120 + 104 * 4 = 4089a0
the page of the stack, from the dump   ffffe8000018a000 is at 408000
so these dots are at                   ffffe8000018a9a0, and they are still there
one line of the picture further down   ffffe8000018bda0: r14, r13, r12, rbx
```

The kernel has more than one picture, so that it can prepare one while another is shown. The others follow the first in memory, and their addresses are computed from the address of the first. After a sleep nobody has given the first picture back yet, and the kernel notes that by setting its address to 0. The text screen had asked only whether the display can exchange pictures. The simulator's imitation of a display said yes. So the text screen painted a picture at address 3e8000, four megabytes above zero, in memory that belongs to programs.

A fault that needs a certain page at a certain place is rare. Its cause is not. A new test therefore asks for the cause: after a sleep without a picture it counts rows of eight such dots in these twelve megabytes. Before the repair it found 5,235, in the run in which nothing else was wrong. Now it finds none, because the display refuses to begin without a picture, and the text screen asks for one as well.

The real display would have refused, since it compares the picture's address with that of its own memory, and 0 is not equal to it. This has been read in the code and not measured. Something else can write into the wrong place, though, on any machine. The kernel now keeps a copy of the top kilobyte of each sleeping thread's stack and compares it before the thread runs again. If something has changed, it is written down, repaired and counted.

## 11. What is known, and what is not

**Seen in the simulator:**

- The same kernel goes on; 65 of 67 services do not notice it, and two start again.
- A program that holds 64 MB with a computed pattern finds all 8,388,608 words right.
- A half sentence in a page's field, its caret, and an open connection go on, through thirteen sleeps in a row.
- Linux as a guest goes on, with its shell and its clock.
- Twenty sleeps in a row leave as many free pages after the last as after the second.
- Threads on four processors go on; in 95,920,520 looks at the counter none was behind an earlier one. With the counters of the other processors left wrong on purpose, the kernel notices it and gives them no work.
- After a sleep without a picture nothing is painted into the memory of programs.
- After a failure at each of seven stages the fresh kernel has what it has after an ordinary sleep.

**Not known yet:**

- *The laptop.* It has a radio, an embedded controller, a graphics chip and screens that the simulator only imitates or does not have. Its firmware may treat `IA32_TSC_ADJUST` in its own way; the kernel logs what it finds there. The first attempt there will only check everything and then start the fresh kernel in any case.
- *Mistakes that add up.* A fresh kernel after each sleep has also cleaned up after every small mistake. Section 9 found one of them. There can be others that no counter shows.
- *What stays readable.* A sleeping machine keeps its secrets in memory, such as keys of open connections. This was so before for the vault's key, and it is now so for more.

**A guess:** the patterns in free memory take so long in the simulator because the computer below has to supply each page at its first touch.

## 12. What to keep

- Separate what the memory knows from what the hardware knew. Only the second part needs repair, and the parts that can start from zero should do that.
- Let the tables that decide about access also decide who has to stop. They cannot be out of date.
- Correct a clock below all its readers. A correction that a reader applies has a moment between reading and correcting.
- Set the bits beforehand that the hardware would set later, before computing a checksum of page tables.
- Do not count time in which nobody could have answered.
- Fix a limit before the first measurement. If a result looks too good, look for the way in which the test cannot fail.
- A correction in a hardware register outlives the kernel that made it. Every later kernel has to look for it.
- When something is lost slowly, let the allocator note who asked. It names the place that reading does not find.
- State that outlives an event for the first time can carry things that were harmless before, because they always ended with it: a queue, a held key, a page.
- Many good runs do not remove a rare fault. Keep the binary that failed, catch the machine in the moment of the fault, and then write a test that asks for the cause.
- A fallback is as good as what it finds. Compare what is there after a failure with what is there after the ordinary way, value by value.

## Sources

In the private repository:

| Where | What |
|---|---|
| ticket F12-RESUME, design 01 | the ways that were compared, the design, the rules R1 to R14, the planted mistakes |
| the same, diary 01, steps 2 to 8 | the runs, with commands and errors |
| the same, `scripts/results/` | the outputs of the test groups |
| `kernel/resume.c`, `again.S`, `sums.c`, `service.c` (`services_rest`, `services_wake`), `message.c` (`msg_paused`) | the code, in `book/kern/devloop` |
| `console.c` (`con_turn`), `display.c` (`display_start`), `start.S` (`switch_to`) | the painter, the display and the stack of section 10 |
| `host/resumetest.py`, `host/goeson` | the tests |
| ticket F12-SLEEP, design 01 | the ordinary sleep, and its measurements on the laptop |

Outside: ACPI Specification 6.5a, chapters 7 and 16; Intel 64 and IA-32 Software Developer's Manual, volume 2A (CRC32), volume 3A, section 5.8 (accessed and dirty flags), volume 3B, section 20.17.3 (time-stamp counter adjustment); Linux 7.3, `kernel/power/suspend.c`, `kernel/time/timekeeping.c`, `arch/x86/kernel/tsc_sync.c`; Intel Virtualization Technology for Directed I/O 4.1, section 6.5.2.3 (what an invalidation covers); QEMU 8.2.2.

## Related notes

- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]
- [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep]]
- [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]
- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
