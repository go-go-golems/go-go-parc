---
title: "F12-OS: What a compiled file from a stranger may do"
aliases:
  - F12-BINARIES report
  - Native and WebAssembly services on Glimmung
tags:
  - project
  - operating-systems
  - webassembly
  - security
  - c
  - rust
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a compiled file from a stranger may do

Glimmung is a small kernel for the Framework Laptop 12. What it offers is divided into *services*: programs with a name, whose calls others can use. Until 25 December 2026 nearly all of them were written in JavaScript, and a new one could be sent to the running machine as a text. This report describes how the same became possible for compiled files, as machine code for x86-64 and as WebAssembly.

Starting such a file is the smaller part of the work. The larger part is to say what it may do, in a form that a person can read, that travels with the file, and that is enforced by something other than the file itself.

> [!summary]
> - A compiled service is one file: a line of text, and behind it the program. The line names memory, the version of the interface, and every call that the program may ask. A missing word means no.
> - The kernel enforces the line. For WebAssembly there is a second wall in front of it, the engine, and the two share no code.
> - An interpreter was chosen, not a compiler, so nothing in the system has to run memory that it has just written.
> - An endless loop cannot be stopped by counting steps alone, because one step can fill a megabyte. Counting is used only to decide when to look at the clock.
> - The same source in C gives a native program and a module. A second version in Rust gives the same answers.

**Status.** 25 December 2026. Everything below has run in a simulator with the real kernel, and most of it also on the development computer. The rights, the replacement, the sandbox, the planted mistakes and the costs have run on the laptop as well. Coming back from the card after the power was off has been tried in the simulator only. The code is in a private repository; short excerpts are shown here.

## 1. What a service is

A service is a process in ring 3, the level of the processor that can touch neither devices nor foreign memory. It exchanges messages with the kernel: a question arrives, an answer leaves. It describes itself in JSON, with a sentence for each call, and from this description the system makes documentation, type declarations and a web page.

When a new version is sent, the old one keeps running until the new one has described itself. Then the old one is asked to stop and may leave a text, and the new one starts with this text. If the new one fails within 30 seconds, the old one comes back.

None of this depends on JavaScript. A few of our own services were C programs already. What they lacked was everything that somebody else would need: a header, a way to build one file, a description in the source, a limit, and a way to notice that the program was built for another kernel.

## 2. One file with a readable first line

```text
#!wasm 4 abi 1 eval asks clock.zone
00 61 73 6d 01 00 00 00 …
```

The program begins behind the line break. The words mean: run it with the engine `wasm`; 4 MiB of memory for everything; it was built for version 1 of the interface; lines of JavaScript may be run for it; and it may ask one question, `zone` of the service `clock`. For machine code the first word is `native`.

Both formats have places for such data: ELF has notes, WebAssembly has custom sections. The line stands outside for three reasons.

- The kernel needs no parser for either format to know the rights.
- A person can read it with `head -1` and can give *less* than the author wished for, without changing the program.
- The checksum of the file covers the rights as well, and whatever stores the file stores both.

The author does not write the line. The source says what the program needs, and the build command prints it. In C:

```c
const struct glimmung glimmung = {
    .name = "counter",
    .doc = "Counts, and tells everybody.",
    .memory = 4,
    .calls = calls, .events = events,
    .start = start, .stop = stop,
    .asks = "clock.zone",
    .lines = "add read",
};
```

**The meaning of a missing word** needed care. Older files with a first line exist, among them the browser, and there a missing list means "everything". A new meaning for all lines would have stopped the browser at the next start. So the word `abi` has a second function: a line that contains it is complete, and what it does not name is refused.

**The version.** A compiled program contains the numbers and structures of the day on which it was compiled. The kernel compares `abi` with the range that it still serves and refuses a file with a sentence before it runs. A number like this is worth nothing if somebody changes a structure and forgets it. The library therefore contains compile-time assertions about the size and the offsets of each promised structure, and their message names the number.

## 3. Choosing an engine

A WebAssembly module contains instructions for a machine that does not exist, with a stack of numbers and one array of bytes as its memory. No instruction can name a register, a page or the kernel. An engine has to do what they say. Four were built from their current sources and ran the same module on an i7-1165G7. The figures are milliseconds:

| Engine | many calls | memory | fractions |
|---|---|---|---|
| machine code, clang -O2 | 7.3 | 8.1 | 21.5 |
| wasm3 0.9.2, counting its steps | 85.5 | 80.1 | 48.5 |
| WAMR 2.4.3, fast interpreter, counting | 113.5 | 147.2 | 112.7 |
| wasmi 2.0.6, counting | 65.2 | 94.5 | 60.9 |
| toywasm 76 | 292.6 | 564.0 | 334.3 |

Other programs ran at the same time, so differences below some 20 % say nothing.

The first decision was between an interpreter and a compiler to machine code. A compiler is about as fast as C. It also has to write memory and then run it, and a mistake in it can become machine code of the module's choice. In Glimmung the right to do that has to be named, and only the browser has it. An interpreter does not need it. Most small services wait for messages nearly all the time, so we begin with the interpreter and measure whether anybody needs more.

Among the interpreters it was wasm3, in C with the MIT licence. It is as fast as wasmi within the accuracy of the measurement, needs `calloc`, `realloc` and little else from the system below, and can count steps. The whole program, engine and our part, has 163,840 bytes. It is not in the kernel, but is sent with the first module and kept on the card.

One earlier belief was wrong and is worth a warning: our notes said that wasm3 was hardly maintained. Its README still says so. Its history shows validation, limits for memory and new releases in 2026. The date of a statement matters as much as who made it.

## 4. Twelve functions

A module reaches the world only through *imports*, functions that it lists and that the engine has to supply. There are twelve: `describe`, `message`, `answer`, `emit`, `ask`, `hear`, `state`, `every`, `log`, `now`, `date`, `fail`. All belong to a module name that ends in a version, `glim1`.

There is no WASI, the usual interface with files, arguments and a console. Glimmung has no files that a program opens by name, and an imitation would have been a second list of rights beside the first line. A module that wants WASI is refused with the name of the import and the hint which target to build for.

`message(part, to, room) -> length` shows the style. The engine cannot allocate memory inside a module without knowing its library, so it copies as much as there is room for and always returns the full length. A guest asks again if its room was too small, and nothing is cut off unnoticed.

```mermaid
flowchart LR
    subgraph P["process: the program wasm"]
        M["module: its own array of bytes"] -->|"twelve imports, each address checked"| E["engine and glue"]
    end
    E -->|"system calls"| K["kernel: compares with the first line"]
    K -->|"named"| C["service clock"]
    K -->|"not named"| R["refused, with a sentence"]
    style K fill:#dde6f0
    style M fill:#dfe8c9
    style R fill:#f3d9d3
```

The picture shows why the engine is not the guard of the rights. If somebody finds a mistake in it and takes over the process, they have a process with its own page tables and the same list. Nothing that the engine believes about the module reaches the kernel.

## 5. Stopping what does not stop

Memory is easy to limit: `memory.grow` returns -1, as the format prescribes. Of 6 MiB in the line a module got 4 for itself, of 40 it got 38. Time is harder, and the reason is instructive.

wasm3 can add a step to each straight piece of code that subtracts its cost from a counter. The cost is a weight and not a time. `memory.fill` counts 10,000, whether it fills 16 bytes or 16 MiB. A limit in such units is too short for one program or hundreds of seconds long for another.

The clock is exact, and too slow to read at every step. So the counter only decides *when* to read it:

```text
counter below zero:
    if this call has used 1 s of processor time:  end
    the last portion took less than 1 ms:  the next one is twice as large
    it took more than 10 ms:               the next one is a quarter
    go on
```

A loop of additions is looked at seldom, a loop of large fills often, and neither has to be recognised. Behind this stands the kernel's own limit of 2 s, which also holds if the engine has a mistake.

This way of counting has a weakness that a test showed. In a simulator that got 9 % of a busy processor, a correct call was ended, because the virtual machine's clock includes the time in which it was not running. On a real machine the measure is the processor time of the process. On a virtual one it is not.

**A trap ends the service, not only the call.** After a division by zero in the middle of a change, the module's memory may be half changed, and nobody can say which half. The service then starts again as after any mistake, and whoever asked gets the reason: `[trap] integer divide by zero, in the call "divide"`.

**A stack that nobody sees.** A function that calls itself for ever was expected to end with `stack overflow`. It ended with `out of bounds memory access`. The format's own stack holds only numbers, so a C compiler keeps every variable that has an address on a second stack inside the module's memory, and grows it downwards. Where it lies decides what an overflow does. With the linker's option `--stack-first` it ends at address 0, and the next step leaves the memory and traps. In the other order it overwrites the module's own variables without a sign.

## 6. A line of JavaScript for a program that has none

A service in JavaScript can run a line that somebody sends it, inside itself, which is how the system is explored and repaired. A compiled program has no such language. It gets one by a detour: the kernel starts a separate process with a JavaScript interpreter and that one line. For each call that the service offers to lines, the process has a function, and calling it is a question to the service.

```js
await services.counter.eval("for (let i = 0; i < 100; i++) await add(1); await read()")
```

This sandbox can ask its service and nobody else. Whatever a line causes therefore passes through functions of the service, whose own questions are still compared with its first line. The word `eval` is a right of its own, because a sandbox takes memory and processor time.

## 7. How the wall was tested

Three rules were fixed before the tests.

- Each refusal is tested beside the same question where it is allowed. Without this, a system in which nothing works passes.
- A planted mistake counts as caught only if the sentence names it.
- After each mistake the machine must answer, and the service must run again.

| Group | Where | Result |
|---|---|---|
| The same questions to C native, C as a module, Rust as a module | development computer | equal answers, equal descriptions |
| 13 modules made byte by byte that no compiler would make | development computer | each refused, with the right reason |
| 400 copies of a good module with one wrong bit | development computer | 286 refused, 114 ran, the engine never fell |
| Rights, replacement, sandbox, six native and seven planted mistakes in modules | simulator, real kernel | 104 checks passed |
| The same checks, 104 lines | laptop, 21 seconds | all passed |
| Power off, and start from the card | simulator | all three kinds came back and answered |

400 is a small number for damaged input. It finds a coarse mistake and proves nothing about a fine one.

The tests also found what reading had not:

- **A native service would not have survived a restart.** The part that keeps services on the card takes the name behind `#!` for a program that has to be there first, and there is none called `native`.
- **The web server decoded every module as text.** It knew only ELF files as binary.
- **A way around the memory limit.** A service can keep pieces of memory for its next version, up to 64 MiB, and they did not count. They are now bounded by the same number, so the true limit is at most twice what the line says.
- **A missing row in a list.** The words for JavaScript worked in every test on the development computer, where files come from a folder, and in no kernel, where they come from a list in the program.

## 8. What it costs

The claim was fixed beforehand: a call that does almost nothing costs nearly the same in all languages, within a factor of 2, because the way of the message through the kernel costs most. In a loop of calculation they differ by more than a factor of 10. The rule: three rounds, and if the medians of one way differ by more than 10 %, the machine was busy and the run does not count.

On the laptop, one run:

| | a call that changes the state | a call that only reads | one round of a loop |
|---|---|---|---|
| JavaScript | 30.8 µs | 22.5 µs | 64.7 ns |
| C, machine code | 18.2 µs | 13.1 µs | 1.3 ns |
| C, WebAssembly | 20.3 µs | 14.5 µs | 3.2 ns |
| Rust, WebAssembly | 26.1 µs | 17.8 µs | 4.7 ns |

For the loop, the rounds in JavaScript differed by 13 %. By the rule as it was written, the whole run therefore does not count, and the script says so. We read it by columns all the same, and decided that only after we had seen the numbers. The reason is that the columns for calls agree between the rounds within 2 %, and the loop has no part in them. A run that keeps the rule is still to be made.

Read in this way, the first half of the claim holds: for calls the largest factor is 1.7. The second half looks wrong. JavaScript is slower than machine code by a factor of 50 in the loop, but the two compiled forms differ only by 2.5, and the claim had said more than 10. The comparison of the engines in section 3, on another computer, had given a factor of 10 for memory and for calls, and the claim was made from that. The loop is a few instructions, and one small loop is no measure of a program.

Two earlier runs did not count at all, and they are worth telling. Both runs were made in the simulator, on a computer with other work, and the rounds differed by up to 152 %. The first run also showed a mistake in the measurement itself. The calculation was timed as "call with work" minus "call without", with the same number of steps for every language. For C the result was less than zero, because its loop took less time than a message varies. Each language now gets as many steps as make some ten milliseconds, and the result is the time of one step.

## 9. What to keep

- Put the rights beside the program, in a form that a person can read and reduce.
- Let the absence of a word mean no, and mark the files for which this holds, so that older ones keep their meaning.
- Two walls are worth more than one if they share no code. The engine keeps a module inside its memory. The kernel keeps the process inside its list.
- A count of steps is not a measure of time. It is a good reason to look at the clock.
- Ask for the state of a library's maintenance in its history, not in its README.
- Run a test also where the files come from the place that the finished system uses.

**Open.** The costs of a real program, not of one small loop. A state that is written to the card: after switching off, a compiled service begins with nothing, and only JavaScript has a word for keeping it. Memory that a module shares with another program, which pictures would need. A longer run with damaged modules.

## Where to read

- Repository: `/home/manuel/code/wesen/2026-12-24--f12-os`, ticket F12-BINARIES: the guide, the diary with the failures, and the scripts of the comparisons.
- `book/kern/devloop/user/kit/`: `glimmung.h`, `counter.c`, `glimmung.rs`, `counter.rs`, `mistakes.c`.
- `book/kern/devloop/user/wasm/main.c`: the twelve imports and the limits. `kernel/binary.c`: the words of the first line.
- `book/kern/devloop/host/kit.py`: builds, tries and sends a service.
- [[PROJECT REPORT - F12-OS - A page from outside, a wall, and a film that ended after forty seconds]]
- [[PROJECT REPORT - F12-OS - Documentation that a running system gives about itself]]
- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]
