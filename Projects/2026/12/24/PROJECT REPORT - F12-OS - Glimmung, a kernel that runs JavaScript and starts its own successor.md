---
title: "F12-OS: Glimmung, a kernel that runs JavaScript and starts its own successor"
aliases:
  - "Glimmung"
  - "F12-OS: JavaScript inside a kernel"
  - "F12-BENCH report"
tags:
  - project
  - operating-systems
  - kernel
  - javascript
  - quickjs
  - paging
  - hardware
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Glimmung, a kernel that runs JavaScript and starts its own successor

Glimmung is a small operating system kernel for one machine, the Framework Laptop 12. It exists to answer questions about that laptop's hardware: whether a driver works, what a register contains, how long an operation takes. Until this evening every question cost a restart. The C code was changed, the laptop was started again, and about 50 seconds later the answer stood in a log. This report describes how that restart was removed. The kernel now contains a JavaScript interpreter, so that a question is a line of text. It serves a web page and a prompt through which the line arrives. And when the kernel itself must change, the running one loads the next one into memory and jumps into it, in 7 to 8 seconds, without firmware and without Ubuntu in between.

Each of these three parts raises a question that is not specific to this laptop. How does a kernel survive code that never ends? What does an interpreter written for ordinary programs assume about its surroundings, and which of these assumptions are false in a kernel? And what must be true at the moment when one kernel stops existing and another begins? The last question produced a crash whose explanation is one sentence in Intel's manual, and most of this report's section 6 is about measuring whether that sentence was really the cause.

![](_assets/glimmung-page.png)

> [!summary]
> - An interpreter can run inside a kernel if the kernel decides three things for each script: which memory it may use, which stack it runs on, and at what time it loses the processor. Ending a script then means giving back one run of pages.
> - Two time limits are needed. The interpreter can stop itself between two JavaScript operations. A long C function inside the interpreter can only be stopped by a timer interrupt, and only if the interrupted instruction belongs to the interpreter.
> - A page that has just been mapped may not be there yet for the next instruction fetch. On the laptop, 2,483 of 10,000 fetches faulted without a serializing instruction, and none of 10,000 with `INVLPG`.
> - All scripts share one processor and the interpreter has all rights of the kernel. The next step moves each service into a program of its own.

**Status.** Everything described in sections 1 to 8 has run on the laptop, except where the text says otherwise. In the last run, fourteen kernels were started by their predecessors, one after the other, without a restart. Section 9 lists what the tests do not notice and what has never happened on the real machine.

## 1. What had to change

The first version of this kernel did one thing. The firmware loaded it, it found the USB network adapter, it sent its log to a second computer, and after a fixed list of measurements it reset the laptop. The log was the only output. This is a good shape for the first proof that a driver works, and a poor one for finding out why it does not. Most questions during such work are small, and most of the 50 seconds are spent in firmware and in starting Ubuntu, which prepares the next run.

Three kinds of change can be separated by how much of the system they touch:

| What changes | Example | Old way | Now |
|---|---|---|---|
| A question | What is the battery's voltage? | new kernel, restart | one line of JavaScript, about 9 ms there and back |
| A service | A new version of the web page | new kernel, restart | one upload; the service alone is started again |
| The kernel | A correction in the USB driver | restart | upload and handover, 7.3 to 8.2 s |

The three rows are three mechanisms, and each protects the system against a different thing. For the first two, the kernel must survive code that may be wrong. For the third, nothing of the old kernel may be needed after a certain instruction, although the old kernel is what executes that instruction.

```mermaid
flowchart LR
  subgraph F["Development machine"]
    T["bench.py<br/>tests, uploads, new kernels"]
    B["Browser"]
  end
  subgraph L["Laptop, one processor"]
    N["Kernel<br/>USB network, TCP, memory, timer"]
    S1["shell.js"]
    S2["web.js"]
    S3["saver.js"]
    X["scripts from outside"]
    K["next kernel, kept in memory"]
  end
  T -- "framed messages over TCP" --> N
  B -- "HTTP, event stream" --> N
  N --- S1
  N --- S2
  N --- S3
  N --- X
  N -- "handover" --> K
```

Two connections lead to the kernel. One is a private protocol over TCP, used by a Python program on the development machine. It carries tests, scripts, new services and new kernels, and each message has a length and a checksum. The other is HTTP. A third path goes the other way: every line of the log leaves by UDP at once, so that the last lines before a crash have a chance to arrive.

## 2. What an interpreter expects from its surroundings

The interpreter is [QuickJS](https://github.com/bellard/quickjs) by Fabrice Bellard and Charlie Gordon, in the version of 4 June 2026, and its source files are unchanged. It is written in C for ordinary programs. Such a program has a C library, a heap that can grow, an operating system that ends it if it misbehaves, and addresses in the lower half of the address space. In a kernel, none of this is given. Four of these expectations needed an answer.

**Addresses.** JavaScript variables have no declared type, so each value must carry its type with it. QuickJS can pack both into one 64-bit word, a method called NaN boxing: many bit patterns of a 64-bit floating-point number mean "not a number", and the unused ones can hold a type and a pointer. This leaves fewer than 64 bits for the pointer. `quickjs.h` states where the spare bits come from:

```c
#elif defined(__x86_64__) || (defined(__aarch64__) && defined(__APPLE__)) || defined(__riscv)
/* we assume pointers fit on 47 bits */
#define JS_NAN_BOXING
```

On x86-64 this is true for programs, whose addresses end at 2⁴⁷. A kernel lives in the other half. Glimmung's own code begins at `ffffffff80000000`, an address whose upper bits are ones and not zeros. If they are cut off, the pointer leads somewhere else. The remedy is a compiler option: with `-U__x86_64__` the interpreter chooses its other representation, two words for each value, which leaves the pointer whole. When the option is removed on purpose, the evaluation of `1 + 1` ends in a fault inside the interpreter.

**Floating-point registers.** Every JavaScript number is a 64-bit floating-point number, and the compiler calculates with them in the SSE registers. A kernel normally avoids these registers completely. The reason is the interrupt: it can arrive between any two instructions, and the handler saves only the registers that it is known to use. If a handler used an SSE register without saving it, a script would continue with a changed number, and no error would be reported. Glimmung's kernel code is therefore compiled with `-mno-sse`, only the interpreter's files are compiled without this option, and the build script disassembles the result and stops if any other file contains such an instruction. One file is exempt: it measures what saving these registers costs, and this kernel never calls it.

**Memory.** The interpreter calls `malloc`. Each script gets an *arena*: 2,048 consecutive pages, 8 MiB, from which all its allocations are served and to which they return. The interpreter can obtain memory from nowhere else. A script that fills its arena receives an `out of memory` error, and the other scripts do not notice. This decision has a second consequence, which section 3 needs: the kernel can end a script at any moment without knowing what it had allocated, because all of it lies in one range.

**A stack.** Each script runs on a stack of 64 pages, 256 KiB. The interpreter compares the stack pointer with a limit at each call and reports `stack overflow` before the end is reached. Below the stack lies a page that is not mapped, so that an overflow in C code, which has no such check, causes a page fault and does not overwrite another script's memory.

The rest is a small C library of 359 lines, mostly functions for strings and for printing numbers, together with the mathematical functions of musl 1.2.5. It also has the entry points through which the outside world would normally come in, such as the time of day, and connects them to the kernel's own clock.

## 3. Ending a script that does not end

The line `for (;;);` is a complete program. It never finishes, and in this kernel it runs on the same processor that must answer the next network packet. The question of when a kernel may take the processor away is easy for ordinary programs, because the timer interrupt can switch to another program at any instruction. Here the script and the kernel share one address space, one privilege level and one flow of control. The kernel started the interpreter by a function call, and it gets the processor back when this function returns.

**The first limit is cooperative.** QuickJS offers a callback for this purpose. After every 10,000 jumps or calls it asks a function supplied by its host whether to continue. Glimmung's function compares the clock with a limit of 2 seconds since the script last waited for something. If it answers "stop", QuickJS raises an error that the script cannot catch, unwinds its own stack, and returns. Its memory is in order afterwards, because it stopped at a place of its own choosing. A prompt session that ends this way keeps its variables.

**The second limit does not ask.** Consider this line:

```js
("a".repeat(3e6)).indexOf("a".repeat(1.5e6) + "b")
```

`indexOf` is one JavaScript operation. Inside, it is a loop in C that compares 1.5 million characters, finds that the last one differs, advances by one position, and begins again. During this loop no JavaScript jump or call takes place, so the callback is never reached. QuickJS avoids this problem where it is best known: its regular expressions, which can also run for a very long time, count their steps and ask the callback too. For the string functions there is no such count.

Before the kernel enters the interpreter it therefore programs the local APIC timer, a clock inside each processor core that raises an interrupt, to fire one second after the cooperative limit. The interrupt handler receives the saved registers of the interrupted code, and it can change them:

```c
/* go on in jsvm_abort(why) instead, as if it had been called there */
static void leave(struct frame *f, const char *why) {
    f->rsp = ((f->rsp - 256) & ~15ULL) - 8;
    f->rdi = (u64)why;
    f->rip = (u64)jsvm_abort;
}
```

When the handler returns, the processor loads these registers and continues in `jsvm_abort`, which uses `longjmp` to return to the point where the kernel had entered the interpreter. The frames of the interpreter that lie in between are abandoned.

This is only safe under a condition. The script may have called a kernel function, for example one that queues a network packet, and the interrupt may arrive while the queue is half changed. Abandoning that function would damage the kernel. The handler therefore inspects the interrupted state first:

```c
static int inside(const struct frame *f) {
    return hi && f->rsp > lo && f->rsp <= hi &&
           f->rip >= (u64)__js_text_start && f->rip < (u64)__js_text_end;
}
```

The instruction pointer must lie in the interpreter's code, which the linker has placed in a range of its own, and the stack pointer must lie on the script's stack. If either is not the case, the handler sets the timer again for a moment later. Kernel functions are short, so the condition is soon met.

The interpreter's data are not in order after such an end. It may have been interrupted while it was linking a block into its list of free memory. Repairing this is not possible in general, and because of the arena it is not necessary. The kernel gives the 8 MiB back and creates a new instance. The variables of the session are lost.

The same path serves a third case. If the processor reports a fault, for example a wrong address, and the interrupted code satisfies `inside`, the script ends and the kernel goes on.

These are the results on the laptop, sent as lines to its prompt from the development machine:

| Line | Answer | Time |
|---|---|---|
| `1 + 1` | `2` | 0.007 s |
| `for (;;);` | ended: "it calculated for 2 s without a pause" | 2.014 s |
| `for (;;) try { for (;;); } catch (e) {}` | the same | 2.019 s |
| the `indexOf` line above | ended: "a built-in function did not return" | 3.035 s |
| `const f = () => f() + 1; f()` | `InternalError: stack overflow` | 0.036 s |
| arrays added to a list without end | `InternalError: out of memory` | 0.013 s |

An ordinary line sent 50 times had a median of 9.0 ms and a maximum of 45.4 ms, including the network in both directions.

## 4. Services are scripts that wait

A *service* is a script that the kernel starts by itself and starts again when it ends. Three exist: the prompt on the laptop's screen, the web server, and a screensaver. Each has an instance of its own, so an error in one does not reach the variables of another.

All of them run on one processor and take turns. A service gives up its turn by waiting: `await sleep(50)`, or `await conn.read()`, returns control to the kernel until there is something to do. Between two turns the kernel handles the network and the keyboard. When no script has work, the processor executes `HLT` and rests until the next interrupt. An early version did not do this, and a photograph of the prompt showed the fan at 5,682 revolutions per minute while the machine was doing nothing.

Waiting is also the exception to the 2-second rule. The limit counts time since the last wait. A loop such as `for (;;) await sleep(100)` is a legitimate program, and all three services consist of one.

The web server is the longest of them, 262 lines of JavaScript on top of the kernel's TCP. Its most useful address is `/live`, which never finishes its answer. The format is that of [server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html), a stream of short text records that a browser can receive with a few lines of code. Each record contains either new lines of the log, with their position in it, or the sensors' values:

```js
for (;;) {
  const [bytes, next] = bench.log(at);
  const end = bytes.lastIndexOf(10) + 1;   // whole lines only
  if (end) {
    const from = next - bytes.length;
    at = from + end;
    await send("log", { from, next: at, text: http.decode(bytes.subarray(0, end)) });
  }
  if (now() >= due) { due = now() + every; await send("status", status()); }
  if (!end) await sleep(50);
}
```

The position `at` makes the stream repeatable. When the connection breaks, the browser asks for the log from the last position it has seen, and no line is missing or doubled. The page stores everything in the browser's own database, so the log of a kernel is still there when that kernel is gone.

A service is replaced by sending a new source text under its name. The kernel ends the old instance and starts the new one. The three files of the page can be exchanged in the same way, and an error in the page's style was corrected on the running laptop without interrupting anything else.

## 5. Drawing without the graphics unit

The firmware leaves the screen in a mode in which a range of memory, the *framebuffer*, is shown as pixels. Writing to it is all that is needed to draw, and no driver for the graphics unit is involved. Scripts receive a canvas with one essential operation, `fill(path, colour, matrix)`, where the path is a list of outlines made of straight lines.

![](_assets/glimmung-screensaver.png)

Filling a shape means deciding for each pixel how much of it the shape covers. The routine cuts every row of pixels at four heights. At each height it calculates where the outline crosses, sorts the crossings from left to right, and walks along them with a counter that increases at a downward edge and decreases at an upward edge. Where the counter is not zero, the point is inside. Along the row, the ends of each stretch are kept as fractions of a pixel. So a pixel at a vertical edge receives its exact share, and at a horizontal edge the share is a multiple of a quarter.

The large interior of a shape should not cost time per pixel and height. The routine therefore records only where whole pixels begin and end, `+1` at the start and `−1` after the end, and one pass over the row adds these marks up from left to right. The running sum is the number of heights at which the pixel is covered completely.

The first screensaver drew the black outline of its letters as several hundred small discs, and one picture took 36 ms. Now the outline is calculated as one shape, and a picture takes 12 ms, both measured at 1280 × 800 pixels in a virtual machine. On the laptop the screensaver shows 20 pictures per second and uses about a quarter of one processor core.

## 6. A kernel that starts the next one

A correction in the USB driver cannot be sent as a script. The *handover* replaces the whole kernel while the machine stays on. Linux has the same function under the name [kexec](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/arch/x86/kernel/machine_kexec_64.c).

### 6.1 The difficulty

A kernel is linked for one address, here `ffffffff80000000`. The page tables translate this address to the physical memory where the kernel lies. The new kernel is linked for the same address, so it needs a different piece of physical memory and page tables that lead there. At some instruction the tables change. The next instruction is fetched through the new tables, from the same virtual address. If this address belongs to the old kernel's code, the new tables lead to the middle of a different program.

The solution is a page of code that has the same address in both sets of tables. Glimmung prepares it like this:

1. The loader reserves two places in memory, called slots. The running kernel occupies one. The new kernel is copied into the other.
2. All devices are stopped, so that none of them writes to memory that will soon have another meaning.
3. A page is taken from the free memory, and a few instructions written in assembly are copied into it. The running kernel enters it in its page tables at a virtual address equal to its physical address. The loader's tables, still present, map all memory in this way.
4. The kernel jumps into the page. The code there switches to the loader's tables, changes the entries of `ffffffff80000000` to the new slot, sets a new stack, and jumps to the new kernel's first instruction.

One detail in step 4 concerns the *translation lookaside buffer*, TLB, in which the processor keeps recent translations. Changing the page tables does not change what the TLB already holds. Loading the register CR3 discards its contents, except for pages marked as *global*, and a kernel marks its own pages as global because they are the same for all programs. Here they are not. The code first clears the bit in register CR4 that enables global pages, which discards everything. Without this step, the old kernel's code can still be found at the new kernel's address. When the step is removed on purpose, a new kernel fails to report within the first few handovers.

### 6.2 The crash

In the simulator, 20 kernels in a row started their successors. On the laptop, the first handover ended without a word: the new kernel never reported, and Ubuntu was back after 86 seconds. Nothing was left to read. So the kernel was first taught to save its log also while it crashes, in the small memory that holds the firmware's settings. In the next run that got as far as a handover, the first handover worked. The second one crashed and left this:

```
devloop: DMA switched off in 2 functions
devloop: unexpected exception 14 (#PF page fault) in the kernel on cpu 0,
         error 10, rip 177b000, cr2 177b000
```

`177b000` is the address of the page from step 3. The instruction pointer and the failing address are equal, so the processor could not fetch the first instruction of the page. The error code is hexadecimal 10: bit 4 is set, meaning an instruction fetch, and bit 0 is clear, meaning that the entry was *not present*. The program had written that entry immediately before:

```c
memcpy(P2V(page), jump_start, (u64)(jump_end - jump_start));
map_page(kernel_cr3, page, page, 0);
((jump_fn)page)(…);
```

### 6.3 The rule

A write does not reach the cache at once. It waits in the *store buffer*, a queue inside the core. The program does not notice this, because its own later reads look into the queue as well. The processor also reads the page tables by itself, when it translates an address, and it fetches instructions ahead of those that are still being completed. So the translation for the jump's target can be looked up while the entry is still in the queue. Intel's manual describes this case (volume 3A, section 5.10.4.3, order number 325462-093US):

> The read of a paging-structure entry in translating an address being used to fetch an instruction may appear to execute before an earlier write to that paging-structure entry if there is no serializing instruction between the write and the instruction fetch.

A *serializing* instruction completes everything before it, and only then are the following instructions fetched. The manual adds that the instructions it lists for invalidating translations are all serializing. The correction is one line after `map_page`: `invlpg(page)`.

`INVLPG` is normally taught as the instruction that removes an outdated translation from the TLB. By that description it is superfluous here, since the TLB does not keep translations for pages that are not present, and this page was new. The instruction had been left out for exactly this reason. It is needed for its second property.

### 6.4 Was that the cause?

After the correction the handover worked. This is weak evidence, because a rare fault can disappear by chance or because of an unrelated change. A test was written that repeats the situation: take a new page, put a single `RET` instruction into it, map it, call it immediately, and count the page faults. The fault handler changes nothing and returns, so that the same fetch is attempted again.

| Laptop, 10 rounds of 1,000 pages for each number | Without `INVLPG` | With `INVLPG` |
|---|---:|---:|
| Mapped as in the handover: new, empty table, then the entry | **2,483** | **0** |
| Store buffer emptied first, then only the entry written | 7 | 0 |

All faults had the error code 10. Each occurred once, and the second attempt succeeded, although nothing had been changed. So the entry was correct and had merely not been visible yet.

The two rows differ in how many writes are ahead of the entry. In the first, a new table of 512 entries has just been filled with zeros. That this queue decides the frequency is a plausible explanation and was not tested by varying its length. The rate also differs between builds of the kernel for a reason that is not known. In one, a round of 1,000 pages had 33 to 283 faults, and in a later one, over 161 rounds, 2 to 33.

The simulator could not have shown this. Its emulated processor executes one instruction after the other and had 0 faults. With hardware virtualization on the development machine, a different processor model, the test that maps the page in the order of the handover found 0 faults in 3,000 in its first version and 6 in 3,000 in its second. Twenty successful handovers there were twenty trials of an event with a probability of about one in a thousand.

Linux has a handler for page faults that turn out to be nobody's error, which it calls spurious. The comment above it in version 6.8 says that they only occur when the TLB holds an outdated entry, and ["Non-present (P = 0) and reserved bit (R = 1) faults are never spurious"](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/arch/x86/mm/fault.c#L989-L992). The faults counted here were for entries that were not present, and a second attempt succeeded. For the first instruction fetch from a page that has just been mapped, the statement does not hold on this processor. Whether any path in Linux can meet the case was not investigated.

## 7. A device that writes after it was stopped

Step 2 of the handover, stopping all devices, has a trap of its own. Many devices read and write memory by themselves, which is called direct memory access, DMA. Behind an IOMMU, a unit that translates the addresses used by devices in the way page tables translate those of programs, such an address has a meaning only as long as the translation is on.

In the simulator, the kernel stopped its USB controller, waited until the controller reported that it had halted, switched the IOMMU off, and reset the machine. In three runs of one evening it died in the last step, with a page fault for an address it had just used. QEMU 8.2.2's controller continues after it has halted: when a packet arrives for a USB network adapter, it processes the transfer and writes a 16-byte event into its event ring. The ring had the device address `104000`. The kernel's top-level page table was at the *physical* address `104000`. With translation off, the event replaced two entries of the page table.

The remedy works for any device on the PCI bus. Bit 2 of its command register, *bus master enable*, decides whether it may start memory accesses at all. The kernel clears this bit, reads the register back, so that the write is known to have arrived, and only then switches the translation off. Whether the laptop's controllers would write after a halt is unknown. Clearing the bit costs nothing.

## 8. When the network is the thing that fails

All of the above is reached over a USB network adapter behind a hub, described in [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]]. In one run the kernel reported that there was no adapter. A line typed at the laptop's prompt, and a photograph of its result, showed more: the hub was there, and its first port had the status `02c0`, a link that had failed. Three warm resets, the reset that USB 3 provides for this state, had no effect, and neither had three more in a second search.

Linux switches the port's power off and on when such resets fail. Glimmung now does the same, and if this does not help either, it restarts both controllers and searches again. This has passed in the simulated hub only. The link has not failed on the laptop since, so the remedy is unproven where it matters.

The episode was also the first use of the prompt for its purpose. The log could not be sent, because the network was what had failed, and the kernel could still be asked.

## 9. What the tests notice

The tests run the kernel in a virtual machine and operate it from outside through its network connections. Their number says little about their quality. To find out what they notice, 40 deliberate mistakes were put into the kernel one after the other, and the matching group of tests was run against each.

| Result | Number | Examples |
|---|---:|---|
| Noticed | 33 | pointers of 47 bits; global pages kept in the TLB; an arena not given back; no hard time limit |
| Not noticed | 3 | the new kernel's file not kept for a restart after a crash; USB controllers left running at a handover; a missing guard against re-entry in the network driver |
| Could not be planted | 3 | the source text had changed since the mistake was described |
| Aborted | 1 | bus mastering left on: the test program ended with an error of its own |

The second row is the useful one. Two of its three mistakes concern the handover, and the fourth row belongs to the same subject. So the statement "the handover works" is supported by the fourteen handovers on the laptop and by the test of the jump, and *not* by a test that all devices are at rest beforehand.

These parts exist and have not been seen working on the laptop:

- **The hang detector.** A performance counter raises a non-maskable interrupt if the kernel does not report progress for 12 seconds, writes the address where it was stuck into the log, and restarts. It caught a planted hang in the simulator.
- **The power cycle of a hub port**, as described in section 8.
- **`bench.restart()`**, which saves the log and returns to Ubuntu.

## 10. What went wrong on the way

- **The measurement was unfair at first.** The first version of the fetch test compared `INVLPG` with its absence only after the store buffer had been emptied, where faults are rare in any case. It could not have shown the effect in the situation of the crash. The comparison has to be made in the same situation as the failure.
- **A test blamed the kernel for its own printing.** "All pages came back" failed repeatedly on the laptop, always by exactly 16 pages. The test counted free pages after printing a line, printing also handled incoming packets, and one of them was a new connection, for which the kernel reserves 16 pages.
- **Only one script could have the screen.** A documented example failed on the laptop because the screensaver held the canvas. The screensaver now gives it up when another script asks. The first check of this correction was wrong as well: it looked at the screen after the script had ended, when the text had already returned.
- **An example in the documentation never ended.** `for (;;) await sleep(100)` was suggested as something the kernel would stop. It does not, and should not, for the reason given in section 4.

## 11. Limits, and the next step

Two limits follow from the design and cannot be removed by corrections.

**A script that calculates stops everything else.** During the 2 to 3 seconds of a runaway script, no packet is answered and no other service runs, since all share one flow of control.

**The interpreter has the kernel's rights.** JavaScript itself offers no way to reach foreign memory. A mistake in the interpreter would, and QuickJS adds about 82,000 lines of C to a kernel of about 11,000. The arena separates scripts from each other only as long as this code is correct.

Both have the same remedy, and it is the next step. Each service becomes a program of its own, in the processor's unprivileged mode, with its own page tables. The timer can then interrupt it at any instruction, and a wrong address ends only that program. JavaScript services share one program file that contains the interpreter. Others are written in C, among them SQLite as a storage service, which reads and writes blocks in memory or on a microSD card through a second service. They communicate by messages with a time limit. The kernel keeps memory, processor time, messages, access rights to devices, and the handover. At first it also keeps the HTTP server, until that can be replaced like the others.

The scripts are not supposed to notice. They already use only messages, handles and text, and no shared objects.

Open questions:

- Where do the 7.3 seconds of a handover go? Most of it is assumed to be waiting for the USB hub and the network. It has not been measured.
- Why does the rate of early fetches differ between builds of the same kernel?
- Do the laptop's USB controllers write to memory after they have reported a halt?
- What do a message and a change of address space cost on this laptop, compared with a call inside the kernel?

## Working rules

1. A script's memory, stack and time belong to the kernel. If all three are fixed at the start, any script can be ended at any moment by giving back what it had.
2. Change where interrupted code continues only after checking *which* code was interrupted.
3. Software written for ordinary programs contains assumptions about addresses. Search it for them before it runs in the upper half of the address space.
4. After writing a page-table entry, execute a serializing instruction before fetching an instruction through it, also if the page was never mapped before.
5. Before translation is switched off or memory changes its owner, take away the devices' right to start memory accesses. A device's report that it has halted is not enough.
6. A test that passes *n* times shows that a fault is rarer than about one in *n*. Decide how rare it has to be before counting.
7. After a correction, reproduce the original fault in isolation, with and without the correction, under the same conditions.
8. Put mistakes in on purpose. The ones that no test notices show what has not been tested.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/js/jsvm.c`, `js/arena.c`, `js/libc.c` | One instance of the interpreter: limits, memory, C library |
| `book/kern/devloop/kernel/jsguard.c` | The hard limit: `inside()`, `leave()`, `alarm()` |
| `book/kern/devloop/kernel/service.c`, `js/shell.js`, `js/web.js`, `js/saver.js` | Services |
| `book/kern/devloop/js/paint.c` | The rasterizer |
| `book/kern/devloop/kernel/handover.c`, `kernel/jump.S` | The handover |
| `book/kern/devloop/kernel/ctests.c` | `t_fetch()`, the test of section 6.4 |
| `book/kern/devloop/kernel/stuck.c` | The hang detector |
| `notes/hw-runs/2026-12-24-cycle27-*`, `…-cycle29-*`, `…-cycle30-*` | The silent failure, the crash, and the run with fourteen handovers |
| `ttmp/2026/12/24/F12-BENCH…` | Design guide, list of planted mistakes, lines sent to the laptop with their answers |
| `ttmp/2026/12/24/F12-ROADMAP…/design-doc/02-…` | Seven ways to change a running system, compared |

Documents:

- Intel, *64 and IA-32 Architectures Software Developer's Manual*, order number 325462-093US, September 2026, volume 3A, sections 5.10.4.1 and 5.10.4.3.
- Linux 6.8, [`arch/x86/mm/fault.c`](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/arch/x86/mm/fault.c#L989-L992) on spurious faults, and [`relocate_kernel_64.S`](https://github.com/torvalds/linux/blob/e8f897f4afef0031fe618a8e94127a0934896aba/arch/x86/kernel/relocate_kernel_64.S), Linux's own jump into the next kernel.
- [QuickJS](https://github.com/bellard/quickjs/tree/6daaa0f12ac4614ffe81376f6f86cc962d4693e7), commit `6daaa0f`, `quickjs.h` on the 47 bits.
- QEMU 8.2.2, `hw/usb/hcd-xhci.c`, `xhci_wakeup_endpoint()`.

Related: [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]], [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count]], [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]] and [[PROJECT REPORT - F12-OS - Asking a question on a line of code that will move]].
