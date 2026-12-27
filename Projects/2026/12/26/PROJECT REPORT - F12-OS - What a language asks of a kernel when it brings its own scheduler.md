---
title: "F12-OS: What a language asks of a kernel when it brings its own scheduler"
aliases:
  - F12-GO report
  - Go's runtime on a kernel without Unix
  - Go's compiler as a program of Glimmung
tags:
  - project
  - operating-systems
  - go
  - compilers
  - porting
  - reproducible-builds
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a language asks of a kernel when it brings its own scheduler

Glimmung is a small kernel for the Framework Laptop 12. What runs above it are services: programs that answer questions of each other, each in an address space of its own. Until now they were written in JavaScript, C or Rust. This report describes two steps that belong together. First, services written in Go run on this kernel, on its own calls and without a layer that imitates Linux. Second, Go's own compiler and linker run there too, still with such a layer, and make the same bytes as on Linux, so that a service can be compiled on the machine on which it will run.

Go is an instructive case because it brings so much along. Every Go program contains a scheduler, a garbage collector, timers and a random number generator, 1.2 MB of machine code before the first line of one's own. This *runtime* was written for operating systems of the usual kind. The question of the first part is what of an operating system it really uses, and the question of the second is how one can be certain that a compiler works in a place for which nobody made it.

> [!summary]
> - A program that prints one line makes 208 system calls, and 130 of them are about signals. Without signals, names for memory and small files, what remains is memory, threads, sleeping on a word, and a clock.
> - The port replaces ten source files while the program is compiled, with 1,100 lines. Compiler and linker are the official ones.
> - A thousand goroutines that wait cost the kernel nothing, not one call in 250 seconds, after one line had switched off a collection that the runtime forces every two minutes.
> - Programs for Linux are generous with addresses, because Linux counts memory when it is touched. On a kernel that promises memory this appears as a bill for 32 MiB that nobody uses.
> - A compiler whose output is reproducible can be tested with one number. On the laptop it was equal, and a changed service answered 138 ms after its text had been handed over.
> - A test that looks whether anything was left behind finds only what its author thought of.
> - Whoever asks a service in Go cannot tell what it is written in, also when it fails: the reason and the line arrive, for an endless loop and for the end of memory too.
> - A pointer that is nil costs one question and not the service, since the kernel gives a fault back to the program. On the laptop that took 53 µs, and showed that the kernel had relied on a bit of the processor that the firmware sets, or does not.

**Status.** 26 December 2026. A service in Go has run on the laptop three times, the last time by rules that were fixed before, and Go's compiler once. The package with which one writes such services passes the test that is the same for all languages, in the simulator; one of its examples runs on the laptop. The service that will turn a folder of sources into a running program is designed and not written.

## 1. Four words

- A **goroutine** is a function that runs beside others. It has a stack of its own that begins with 2 KiB and grows. The runtime decides which goroutine runs; the kernel does not know them.
- A **thread** is what the kernel knows. The runtime starts a few and lets them run goroutines, one after the other.
- To **park** is to sleep until another thread says that one may go on.
- A **port** of Go is the set of files that connects the runtime with one operating system. Go's source has them for Linux, Windows, Plan 9, WebAssembly and others.

## 2. Counting before deciding

There were four ways to bring Go to this kernel: compile for Linux and let a layer answer Linux's calls; write a port; compile to WebAssembly and use the interpreter that is there; or use TinyGo, another compiler of the same language for small chips. Reading alone does not decide between them, so each was tried with the same small programs.

`strace` shows what a program asks Linux. For one that prints `hello`:

| How often | For what |
|---|---|
| 130 | signals: handlers, stacks, masks |
| 24 | memory |
| 22 | names for pieces of memory, for debuggers |
| 14 | reading small files: the size of large pages, the share of the processors |
| 13 | three threads, their sleeping and waking |
| 5 | the rest, among them the `write` |

A *signal* is Unix's way to interrupt a program at any instruction and make it run something else. Go uses it for two things. A read from address 0 becomes an error that the program can handle, and a goroutine that calculates for too long is interrupted so that others get their turn. Glimmung has no signals. But neither have two of Go's official ports, Plan 9 (for the second purpose) and WebAssembly. So the runtime can do without them, and its authors have already written down how.

That left a short list, and the kernel had an answer to each entry.

| The runtime wants | The kernel's call |
|---|---|
| pages that may be used from now on, at an address that the program chooses | `access(at, pages, how)` |
| a thread with this first instruction, this stack and this base of FS | `thread(rip, rsp, fs)` |
| to sleep if a word still has this value, until a time | `park(at, value, until)` |
| to wake so many who sleep at this word | `unpark(at, n)` |
| the time | the processor's counter and a factor, both readable without a call |
| chance | the processor's instruction `RDRAND` |

The third row deserves a second look. A thread that finds no work wants to sleep. Between its last look and its sleep another thread may bring work and call for it; the call comes too early, and the sleeper never wakes. The remedy is to hand the kernel the value that was seen. The kernel compares once more and puts the thread to sleep in one step. In Go's source the function for Linux carries the comment "Atomically, if(*addr == val) sleep". The kernel's own description of `park` says the same in other words, and it was written for a browser's engine, with nobody thinking of Go. When two parties arrive at the same call independently, it is probably the right one.

WebAssembly worked too, but a change from one goroutine to another cost about 90 times as much in the interpreter, and a service needed 0.7 to 1 s to start. TinyGo made files of 68 KB in place of 1.2 MB, and a thousand waiting goroutines then took 68 MiB, twenty times what they take in Go. The choice fell on the port.

## 3. A port as ten replaced files

A port in Go's sense has a name, such as `GOOS=plan9`, and this name stands in tables of the compiler, the linker and the build command. Everybody who writes a service would need tools that we have compiled. There is a smaller way. `go build` has an option `-overlay`: a file with pairs of paths, the original and its replacement. It exists for editors, which want to compile a file that has not been saved. It also works for files of the runtime.

```json
{ "Replace": {
  "/go/src/runtime/sys_linux_amd64.s": "/port/sys_glimmung_amd64.s",
  "/go/src/runtime/mem_linux.go":      "/port/mem_glimmung.go",
  "/go/src/runtime/netpoll_epoll.go":  "/port/netpoll_glimmung.go" } }
```

For the compiler the program remains one for Linux. Only what it stands on is another. Sleeping is this:

```go
func futexsleep(addr *uint32, val uint32, ns int64) {
	until := ^uint64(0)
	if ns >= 0 {
		until = uint64(nanotime()) + uint64(ns)
	}
	park(addr, val, until)
}
```

The price has two parts. The program carries Linux code that can only fail, and `runtime.GOOS` says something that is not true. And the files belong to one version of Go exactly; the build refuses any other. Between two versions a year and a half apart, about 215 lines in five of these files had changed, so following along is a small piece of work twice a year.

```mermaid
flowchart TD
  S["the person's code: calls, events, state"] --> G["glim: messages as Go types"]
  G --> R["Go's runtime: goroutines, collector, timers"]
  R --> P["ten replaced files"]
  P --> K["the kernel: access, thread, park, unpark, send, wait"]
  G --> K
  style P fill:#fde9c9
  style K fill:#d6e8d5
```

## 4. Who wakes a sleeping laptop

A service sleeps most of the time, so its cost at rest matters more than its speed. The kernel counts for each thread how often it has called and how long it has calculated.

One thread of the runtime, `sysmon`, watches the others and wakes up to 50,000 times a second while there is work. One might expect that it never quite stops. Its source says that it sleeps until the next timer, at most a minute, when no goroutine can run. A service with a thousand waiting goroutines confirmed that: no call in 20 seconds.

After some work the picture was different: 57 calls and 3 ms of processor time in 250 s. The reason is a period of two minutes, after which the runtime forces a garbage collection if there has been one before. This is little work, but it wakes a processor four or five times a minute, for each service, for ever. The period is a variable of the runtime, and one of the replaced files belongs to the runtime:

```go
func osinit() {
	forcegcperiod = 1 << 62 // no collection while nothing happens
```

Measured again: 250 s, a thousand goroutines, no call and no microsecond. What is given up is that a service which has made garbage and then rests keeps it.

## 5. Addresses that somebody counts

The first service used 3.3 MiB, and the kernel had promised it 39.8. A second program did not start at all, because it was "larger than it may be", with a file of 3.4 MB.

Both have one cause. Linux gives out addresses freely and counts a page when it is first touched. If too much is touched in the end, some program is killed. Glimmung counts when a program *may* use a page, so that a program that has been given memory can rely on it. Go keeps a table with 4 million entries, one for each piece of 64 MiB that its heap could ever occupy: 32 MiB, of which a small program touches a few pages. And its random numbers have a mode for use by public authorities, off by default, with a scratch area of 2^25 bytes. The comment beside it says that it costs nothing if nobody uses it. On Linux that is true.

The cures were in Go's own source. Windows counts memory as Glimmung does, and there the table has two levels. On WebAssembly the scratch area is left out. With the same two choices the promise fell to 7.4 MiB. The general rule: if a program for Linux seems to want absurd amounts of memory, look at what the same program does on Windows.

## 6. Ways to go wrong

The first line of a service says how much memory it may have, and the kernel ends a program that calculates for two seconds without a pause. The aim is that a mistake ends as little as possible and says where it is.

| Mistake | What ends | What the asker reads |
|---|---|---|
| an index out of range, a division by zero | this one call | `index out of range [3] with length 0 (main.go:202)` |
| an endless loop | the service; it is back after 0.2 s without its state | `main.spin calculated for 1.8 s without a pause, at main.go:97` |
| a nil pointer | this one call | `invalid memory address or nil pointer dereference (main.go:204)` |
| too much memory | the service | `out of memory, in main.hoard at main.go:22` |
| a function that calls itself for ever | the service | `stack overflow, in main.deeper at main.go:26` |
| two goroutines write into one map | the service | `concurrent map writes, in main.shared.func1 at main.go:48` |

The second row needed help from the compiler. Without signals nobody can interrupt a loop that calls no function. Go's compiler has an experiment, `preemptibleloops`, that puts a look into each loop. So the service itself notices which goroutine still calculates, asks for its stack, and ends with a sentence that names the line, before the kernel's limit would end it with less to say.

The first version of this was wrong in a way that no test had shown. It relied on the kernel for the case that the service missed: a thread that calculates for two seconds without a pause is ended. A service with a clock of its own has a second goroutine. Because of the look in each loop, that goroutine gets its turn on the same thread, and then the thread waits for a moment. For the kernel this is a pause. The loop was still running after 20 s and would have run for ever. A limit that counts threads says nothing about goroutines. Now the package looks at the stacks of all its goroutines while a question is being answered, and at no other time: a timer that also ran at rest would wake the laptop.

**Last words.** The last three rows of the table said `exit 2` at first. Go does explain itself, in a hundred lines of stacks that go to the log, and whoever asked never sees the log. All of that text passes one small function of the runtime. The port replaces it with one that reads along. It keeps what follows `fatal error: ` or `panic: `, and the first function in the stack that belongs to the service and not to Go's library. At the end this sentence goes to the kernel as a message. The function may use no heap, no lock and hardly any stack, because the program may be out of all three. When the compiler refused its first version, it was for a pointer: where the garbage collector itself may be the one that prints, a stored pointer would have to be reported to the collector.

The third row was the weak one at first: the kernel ended the program with `page fault, a read from 0x0`, and a nil pointer is the most frequent mistake in Go. On Linux it is a signal, and Go makes an error of one call from it. Now a thread of Glimmung can name an instruction, a stack and a place for its registers, and its next fault goes there. The question that took longest was how such a program is prevented from hiding an endless loop of faults. The answer is that a fault is no pause: the two seconds go on, and the kernel looks at them at each fault. On the laptop a program that did nothing but fault was ended after 2.0 s and 7.1 million faults, 0.28 µs each.

**A bit that somebody else had set.** Ten of eleven kinds of fault came back on the laptop. After an error of the old floating-point unit, x87, the program stood still until the kernel ended it. In every simulator the same test had passed. The cause is bit 5 of the register CR0, called NE. If it is 1, such an error is an exception. If it is 0, the processor reports it over a wire to the interrupt controller, as computers of the 1980s did, and waits. The kernel had never written this bit. The firmware in the simulator sets it and the laptop's does not. On an Intel processor the simulator could not even have shown it: a virtual machine on those that were tried runs with the bit set, whatever its kernel writes, and only a kernel that reads the register back sees the difference. On an AMD processor the same kernel stands still in the simulator too.

The kernel sets the bit now, and all eleven came back on the laptop. The more useful result is a list: 43 bits of three control registers, with who sets each one, what it has to be, and a test that compares them on all processors. Twelve are the kernel's own. Most of the others were simply found as the firmware had left them, and two of those decide about protection.

## 7. On the laptop, and why the simulator had it the wrong way round

One question there and back, the middle one of 2,000, three rounds in turns:

| | Go | JavaScript |
|---|---|---|
| in the simulator | 112 µs | 100 µs |
| on the laptop | 23, 24, 23 µs | 26, 26, 26 µs |
| memory on the laptop, fresh | 3.3 MiB | |
| memory after 8,001 and 6,001 questions | 7.7 MiB | 1.2 MiB |

This was a first look. The measurement by the rules that had been fixed before came later the same day, with 2,000 questions in each of five rounds, in turns:

| | Go | JavaScript | C |
|---|---|---|---|
| the middle one, best round | 25.5 µs | 28.2 µs | 15.4 µs |
| the longest of all | 3,709 µs | 621 µs | 2,383 µs |

One thing is clear: in the simulator Go was behind JavaScript, and on the machine it is ahead. A simulator says whether something works. It does not say which of two things is faster. The longest times say little about the language, because C has no collector and had one of 2.4 ms as well; other programs work on the same processor.

The memory grows because the collector begins only when the heap has doubled, and not below 4 MiB. So a service that makes little garbage should stay near 8 MiB, and it does: 8,092 KiB after 10,000 questions, 8,276 after 30,000, 8,284 after 100,000.

**Zero, and what a zero proves.** In ten minutes without a question the service with its thousand waiting goroutines used 0 µs, called the kernel 0 times and ended the processor's rest 0 times. The next question is what else would have given three zeros. For the third number there was an answer: it came from a table with 64 rows, a program without a row of its own was read as 0, and the script did not print whether there was one. So that number proves nothing by itself. The test now goes on after the rest: the same service gets a clock that rings every second, and all three counters have to notice. In the simulator they do, with 619 µs, 73 calls and 19 ends of the rest in 20 seconds. On the laptop they do too: 287 µs, 72 calls and 27 ends of the rest. The table had 44 rows then, and none for the service until its clock had ended a rest for the first time. So a missing row does mean zero as long as the table is not full, and the script now prints the number of rows, so that one can see it.

## 8. A compiler, and one number that tests it

If the laptop is to change a service in Go by itself, it needs the compiler. `go build` is a large command, but `go build -x` shows that two programs do the work: `compile` makes an *archive* from one package, and `link` makes a program from all archives. The rest is finding files and deciding what need not be repeated. Calling both by hand, with lists that a script writes, gave the same file as `go build`, byte for byte.

That sentence is also the test. Go's tools put no date, no path and no computer's name into their result if one asks for that. The same sources give the same file everywhere. For a compiler in a strange place this is worth more than any number of programs that seem to work: a wrong instruction in a function that is rarely called would stay hidden for months, and it cannot hide from a comparison of all bytes.

The two programs were taken as go.dev offers them for Linux and put on the layer that answers Linux's calls. The layer had to learn 19 lines: threads as Go starts them, an error for files that cannot be watched, and two forms of calls about folders. All files lie in memory. The results on the laptop, ten rounds:

| Step | Middle | All ten |
|---|---|---|
| compile the service's own package | 60 ms | 54 to 65 |
| link it with 80 packages that were compiled before | 55 ms | 51 to 79 |
| start; the new version takes over the variables of the old one | 21 ms | 11 to 22 |
| a question and its answer | 0.2 ms | 0.1 to 1.2 |
| **from the text to the answer** | **138 ms** | 125 to 162 |

Both files had the SHA-256 of Linux. A mistake in the text came back after 11 ms with file, line and column. One gap remains: the linker received the archive from Linux and not from the compiler that had just made the equal one, because a program of this layer takes only texts as input at present.

Most of the speed lies in what is *not* done. The compiler opened two archives of the 80. An archive repeats what it uses from others, so the compiler never follows the chain, and packages may not import each other in a circle.

```mermaid
flowchart LR
  T["main.go"] --> C["compile"]
  A["2 archives"] --> C
  C --> M["main.a"]
  M --> L["link"]
  B["80 archives, compiled before"] --> L
  L --> X["program, 3.1 MB"]
  X --> H{"SHA-256 as on Linux?"}
  H -- yes --> S["the kernel starts it"]
  style H fill:#fde9c9
```

## 9. A test that asked the wrong question

The script for the laptop promised in its first lines that it writes nothing to a disk or a card. At its end a rule compared the services, the images and the memory with those before. The rule passed.

Somebody who read the output noticed that the service `store` had grown by 9 MB. `store` keeps each text that is sent, so that it comes back after the next start. Removing a service does not remove its versions, on purpose, so that one can go back. So 3 MB had been left in its database, and the promise in the script had been wrong. The rule had checked the author's own list of things that might stay. The useful question is another one: *who is told about what I do, and what do they do with it?*

An earlier version of the same rule had failed for the opposite reason. It allowed all programs together to grow by 4 MB, and they grew by 38, because the interpreters that had helped with the test had larger heaps afterwards. Nothing was lost. The rule was changed to count pages that belong to no program. A rule that is changed after it has failed is suspicious, and rightly. The script therefore keeps the old rule, its result and the reason for the change in its own text.

## 10. Neighbours in other languages

A service in Go is asked by others in JavaScript, Scheme or Common Lisp, and asks them. One test service exists in each language, and one program asks all of them the same, some 60 checks of values, waiting, mistakes, limits and settings. Go passes it. Three places needed thought.

**Numbers.** Go has whole numbers of 64 bits. JSON can write 9007199254740993, and a reader in JavaScript gets 9007199254740992 without a word, because its numbers have 53 bits. The package compares each long number with what a reader would get, and refuses to send one that would change.

**Error texts.** Go's new package for JSON says "cannot marshal" in one process and "unable to marshal" in the next. Its authors draw one of the two by lot, so that nobody writes a program that depends on the words. A test here had depended on them, passed on one computer and failed on another. The difference between the computers was looked for and does not exist.

**Types from a description.** Each service describes its calls as data: names, types, a sentence for each. From that a page makes a library for other languages. The one for Go is a package with a function for each call, so an editor completes the names and the compiler refuses a wrong type. The generator was tried on all 60 services of the system, and every library had to compile. No invented example would have been as strange as what many hands had really written: a field `made_up`, one called `range`, the same object under two names, an event with the name of a call.

One discovery on the way concerned services in C and Rust. Their descriptions were checked by a script when they were built. The script handed a function to a word of the grammar, `service(name, f)`, and expected that `f` would be called with the description. That word takes one parameter. JavaScript ignores a second one, so nothing was checked, and nothing complained, because all descriptions so far had been right. It came to light when somebody made a mistake on purpose. Now eight wrong descriptions belong to the tests; the old script refused two of them.

## 11. Files, connections, and a limit that came too late

The last ability was files and the network. Neither needed a system call for files. Go's type for a folder, `fs.FS`, asks for one function, and here a message to another service stands behind it. Go's own test for such folders passes over both file services. For `net/http` one function that opens a connection was enough. Both run on the laptop.

The test with files of 8 MB found a fault in the port. A service with 32 MiB ended with "out of memory" while most of its memory was garbage. `GOMEMLIMIT` was set. But Go compares the heap with its goal *after* it has taken a large piece. On Linux the program exceeds its limit for a moment, and the collection follows. A kernel that refuses the piece never lets it come to that. The port now asks the kernel how much is left before it takes 1 MiB or more, and collects first if that is too little.

The first four tests written for this repair also passed without it. Only the fifth reproduced the fault. A test for a repair is finished when it has failed with the repair taken out.

## 12. What to keep

- Count what a program asks for before deciding how to bring it over. The number says where the work is, and here more than half of the calls were for a mechanism that could be left out.
- Look into the program's own ports. Somebody has already solved the absence of signals, or a stricter way of counting memory, for another system.
- "How often does it wake up when nobody asks" is a question of its own. The answer was not zero, and one line made it zero.
- A check is known to work after it has refused something. Give it something wrong, and keep that as a test.
- After a zero, ask what else would have given it, and make the same counter show something that is not zero.
- A register that the firmware has filled is an assumption. Write down which bits were set by whom, and compare.
- Reproducible output turns a doubtful experiment into a comparison of two numbers.
- Take the layer that imitates another system where a finished program cannot be changed, and leave it out where the source is at hand. Here the compiler has it, for now, and the services do not.

## 13. Open questions

- `https` from Go is not tried; it needs a list of root certificates.
- The libraries between Go and JavaScript are measured in the simulator only. The end of a loop and of a service with too much memory are measured on the laptop too.
- The compiler can be built with the same files. It links. It cannot run yet, because the port answers no question about files; some ten calls are missing.
- Is a build service on the laptop worth having, beside a Linux guest that can do everything `go` can and needs 5 s to start?
- The test of the registers has passed on all eight processors of the laptop. But what does the laptop's firmware leave in them? A new kernel is handed over to by the one before it, so it finds what that one left; only a start from the firmware can answer this. The missing bit had come down through 48 such handovers.

## Where to read

All in the repository named above: the guides of the tickets F12-GO and F12-GO-BUILD in `ttmp/2026/12/26/`, with their scripts and outputs; the replaced files in `book/kern/devloop/user/go/port/`; the package and its examples in `book/kern/devloop/user/go/glim/`; the runs on the laptop in `notes/hw-runs/`, generations 133, 140, 149, 150, 172 and 174; the table of bits in the ticket's proposal 03.
