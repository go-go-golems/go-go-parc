---
title: "F12-OS: Where a question waits while its service is replaced"
aliases:
  - F12-SERVICES report
  - F12-OS services in JavaScript and C
  - A small kernel with sixty replaceable services
tags:
  - project
  - operating-systems
  - microkernel
  - message-passing
  - fault-isolation
  - hot-reload
  - javascript
  - api-design
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Where a question waits while its service is replaced

On the night of 25 December 2026, two small programs on a Framework Laptop 12 asked a third one the same question, each up to a hundred times a second. While they did that, the third program was replaced one hundred times. Each time its text was sent again, the running copy was ended, and a new copy took its place. When it was over, 338 questions had been asked and 338 right answers had come. The median answer took less than 0.1 ms, the longest 4.0 ms. The last copy had a counter in it, and the counter stood at 338.

That result depends on one decision, which is where a question waits between the moment when it is asked and the moment when it is read. This report explains that decision and the others around it: how a small kernel starts its services, passes their questions and events, keeps their variables when they are replaced, and goes on when one of them fails. It also explains the language in which a service describes itself, and what a request costs.

F12-OS is a set of small kernels, written for this one laptop and explained in a textbook. One of them, Glimmung, stays on the laptop and is developed while it runs. Its core is written in C. Nearly everything else is a *service*. The source tree holds 61 of them today, from the battery to the browser engine: 52 in JavaScript and 9 whose program is C or C++. The fullest handover in the saved logs carried the state of 55 services from one kernel to the next (run 50, generation 1).

> [!summary]
> - A question belongs to the **name** of a service and not to the program that runs under it. So a program can be replaced or can fail while questions wait, and nobody has to ask twice.
> - A replacement has an order: the new text is checked beside the old one, the old one finishes and hands over its variables, and only then does the new one start. A text that cannot be read never disturbs the running service.
> - A program that calculates without a pause is ended after 1.8 s. In the median of the tries its name answered again 0.21 s later, and after three failures in a row the kernel waits 10 s.
> - A service only *describes* itself. From this one description come its library, its documents, its panel, its settings, its sandbox and the error messages.
> - A short question from one service to another takes 14 µs in a quiet system and 24 to 29 µs in a busy one. Long answers cost far more, and the probable reason is the JSON and not the kernel.

**Status.** All services have been programs of their own since generation 23 of the kernel, in the night to 25 December 2026. Replacement under load, endless loops, crashes in C programs, and twenty kernels in a row were run on the laptop. Two trials that the plan asks for have not been made: a wrong write inside the JavaScript interpreter itself, and a loss of power while a setting has just been changed. The logs and the tickets are in a private repository, so this report names them without a link.

## 1. What the kernel keeps for itself

A *program* in this report is code that runs in the processor's unprivileged mode, ring 3, with page tables of its own. It can only reach memory that these tables name. A *service* is a program that runs as long as the kernel does, has a name, and answers questions from others. A kernel that leaves everything it can to such programs is called a *microkernel*.

Glimmung's kernel kept five tasks:

- It knows the names and passes messages between them.
- It divides the time of the processor.
- It gives out memory.
- It gives a program access to a device, and takes it back.
- It starts, replaces and ends the programs.

It did not begin like that. Until the evening of 24 December the JavaScript interpreter, QuickJS, was a part of the kernel, and all scripts ran inside it. The neighbouring report [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]] describes that design. A mistake in the interpreter, or in one of the C functions that it called, was then a mistake in the kernel. The commit that removed the interpreter from the kernel added 1,479 lines and deleted 2,520. The kernel's file shrank from 2.9 to 1.77 MB, and no name in it begins with `JS_` any more.

The interpreter became an ordinary program, `js.elf`, of 1,114,168 bytes. Each service written in JavaScript is one instance of it, with the text of that service. The kernel tells the two kinds of service apart by the first four bytes. If they are `7f 45 4c 46`, the mark of an ELF file, it is machine code and runs as it is. Otherwise it is a script, and `js.elf` runs it.

```mermaid
flowchart TB
  subgraph ring3["ring 3: each box is a program with page tables of its own"]
    battery["battery<br/>js.elf + service.js"]
    ec["ec<br/>js.elf + service.js"]
    web["web<br/>js.elf + service.js"]
    db["db<br/>machine code, SQLite"]
    box["a sandbox<br/>js.elf + one line"]
  end
  subgraph ring0["ring 0: the kernel"]
    msg["message.c<br/>one list of messages, by name"]
    svc["service.c<br/>start, replace, end"]
    proc["proc.c<br/>turns, limits, memory"]
  end
  battery -- "ask ec.battery" --> msg
  msg --> ec
  web --> msg
  db --> msg
  box -- "asks its parent only" --> msg
  svc --- msg
  svc --- proc
```

### 1.1 The calls between a program and the kernel

A program asks the kernel for something with the instruction `SYSCALL` and a number. The kernel uses Linux's numbers for what Linux also has, and its own numbers from 1050 on for the rest. Six calls carry the whole system of services. They are declared in `kernel/ucall.h`, a file that both sides include:

| Number | Name | What it does |
|---:|---|---|
| 1050 | `describe` | hands over the description of this service, as JSON, and the names that it needs |
| 1051 | `send` | sends a message: a question, an answer, an event, "I have started", "I have stopped" |
| 1052 | `wait` | sleeps until a message is there, or until a given time |
| 1054 | `about` | reads the description or the text of another service |
| 1055 | `child` | starts a sandbox, a small program for one line of text |
| 1057 | `memory` | gives a piece of memory that belongs to the name and outlives the program |

A question is one structure of 136 bytes. It has a `to`, such as `ec`, a `name`, such as `battery`, a time limit in milliseconds, and the address and length of a text. The text is a list of arguments in JSON. When the service `tiles` asks how many letters fit on the screen, the text is `[]` and the answer is `[59,119]`. A text may have a little more than 4 MiB.

JSON is a choice with a price, which section 6 measures. In return any question can be typed by hand, printed in a log, and answered by a program in another language.

## 2. A question that belongs to a name

An obvious place for a waiting question is a queue inside the program that shall answer it. Then the queue ends with the program. Each replacement and each mistake would lose the questions in it, and every caller would need code that notices this and asks again.

Glimmung has one list for the whole system, in `kernel/message.c`. A message in it says either "for this program" or "for the service with this number". The second kind is used for questions. This is the search for the next message, when a program calls `wait`:

```c
static struct letter **find(const void *who, int service, u32 number) {
    for (struct letter **p = &first; *p; p = &(*p)->next) {
        const struct letter *m = *p;
        if (number && (m->kind != MSG_ANSWER || m->number != number)) continue;
        if (m->to ? m->to == who : service >= 0 && m->service == service)
            return p;
    }
    return 0;
}
```

The argument `service` is the name that the asking program holds at this moment. A program that has not started yet holds none, so it sees only what is addressed to itself. As soon as it gets the name, the questions that waited under the name are its own. Nothing is moved or copied for that. The replacement changes one entry, "who runs this name", and the search gives another result.

The kernel also keeps a table of open questions, with who asked, who has taken it, and when its time is over. Every question has an end, and there are four possible ones:

1. The service answers with a value.
2. The service answers with an error, for example because an argument has the wrong type.
3. The kernel answers in place of the service: the time is over, or the program ended while it worked on the question, or the service waits for a device that is not there.
4. The question is not accepted at all. This happens when 32 questions already wait for the same service. The caller hears "busy" at once.

Without the fourth end a slow service would collect questions until the list is full, and then nobody could ask anybody. The list has room for 512 messages. The limit for one name is what keeps one name from using all of it.

*Events* are the other direction. A service says "something has happened", and everybody who has asked to hear it gets a copy. A sender must not wait for a slow listener. So a listener may leave 64 events unread, and after that the oldest is dropped for each new one. A question that is lost would leave a caller waiting, but a sample of the battery from two minutes ago has no value once there are 64 newer ones.

## 3. Replacing a service that is in use

A service passes through a few phases, which `kernel/service.c` names `R_TEXT`, `R_READY`, `R_STARTS`, `R_RUNS` and `R_STOPS`. A replacement is two programs that pass through them side by side:

```mermaid
sequenceDiagram
  participant P as Person or agent
  participant K as Kernel
  participant O as Old program
  participant N as New program
  participant A as A caller
  P->>K: the new text
  K->>N: begin (R_TEXT)
  N->>K: describe: calls, needs, state (R_READY)
  A->>K: question 1
  K->>O: question 1
  K->>O: STOP (R_STOPS)
  A->>K: question 2
  Note over K: question 2 waits under the name
  O->>K: answer 1
  O->>K: STOPPED, with its state as JSON
  K->>N: START, with that state (R_STARTS)
  N->>K: STARTED (R_RUNS): it has the name
  K->>N: question 2
  N->>K: answer 2
```

The order follows from three requirements.

**The new text is checked while the old one works.** A text that cannot be read, or that contradicts itself, ends in the phase `R_TEXT`, and the old program never hears of it. A misspelt word comes back to the sender like this, while the service goes on:

```text
call "read" has no "retruns". Did you mean "returns"?
  It has: doc limit returns run takes use wrap
  at battery/service.js:14
```

**The old one finishes what it has begun.** After `STOP` no new question reaches it, but it still gets the answers to its own questions. Otherwise a call that is waiting for another service could never end properly. It has one second for this, or five when the whole kernel ends.

**The two never work at the same time.** The new program could prepare itself while the old one still answers, and the gap would be shorter. But a service that drives a device holds that device, and the state that the old one hands over is only complete when it has stopped. So there is a gap, and the questions wait through it.

On the laptop this took 10 ms for each of the hundred replacements, the longest 33 ms. At that time the services were still interpreters inside the kernel. Generation 18 compared both forms: from the first byte sent until the new version ran, 39 and 22 ms inside the kernel, and 11 and 13 ms as a program of its own. So the separation did not make the replacement slower.

### 3.1 Which variables survive

What a service puts into `state` is handed over as JSON, at most 65,536 bytes. Everything else in the program is lost with it. This is a rule that the author of a service must know, and it is why `state` is a word of the description and not simply a variable.

How long does a state hold? A service says it with one word, because there is no single right answer:

| Written as | Its own mistake | A new version | A new kernel | The power is off | For example |
|---|---|---|---|---|---|
| `.state({ … })` | gone | stays | stays | gone | samples of the battery |
| `.state({ … }, { until: "the next kernel" })` | gone | stays | gone | gone | a place in this kernel's log |
| `.state({ … }, { until: "changed" })` | comes back | stays | stays | comes back | the volume, the time zone |

After a mistake of the service itself the kernel hands nothing on. The state may be the reason for the mistake, and then the next instance would fail in the same way. The last kind is a *setting*, something that a person has chosen. The service `store` writes it to the microSD card and gives it back from there, also after a mistake.

A new kernel is possible without switching off, because a running Glimmung can load its successor and jump into it. For this case the kernel writes a page with the mark `F12KEPT1`, a count and a checksum, and one entry for each service. The new kernel must read this page before it gives out any memory, since otherwise it could overwrite what it wants to read. In `kernel/kept.c` each entry is checked and is given out only once.

Twenty such handovers in a row were run on the laptop on 25 December between 10:16 and 10:19 (run 34, generations 8 to 27). A test service was asked once in each generation, and it counted from 1 to 20. Each new kernel answered after 5.8 to 6.5 s, and the services were back 0.8 s after it began, 0.9 s at most. The number of free pages moved between 4,108,111 and 4,108,147 without a direction, so nothing is lost with each generation.

### 3.2 A text that fails later

A text can pass every check and still be wrong. So a new text is *on trial* for its first 30 seconds. If it ends in this time, the version before it comes back with the state that it had given. A version that has proved itself is treated with more patience. This is the end of the function `failed()`:

```c
    /* there is no other one, so this one goes on, and has to prove itself */
    s->trial |= s->failed.bad;
    s->again = devloop_now_ns() + (s->fails < 3 ? SECOND / 5 : 10 * SECOND);
```

The first two failures are followed by a new start after 0.2 s. After the third one within 30 s of a start, the kernel takes the version before, or, if there is none, it waits 10 s between the tries. The service `store` remembers such verdicts on the card. In the run of twenty handovers a version with an endless loop was marked "bad", and no later kernel started it again.

## 4. A mistake that ends one service only

The reason for separate programs is what happens when one of them does something wrong. Four kinds of mistake were tried.

**A wrong access.** In generation 20 a program in C made each of the usual mistakes on purpose, and each was run 23 times, 207 programs together with those that end normally. The one that writes to address 0 is reported like this: `page fault, a write to 0x0, at 0x401bec`. During these runs the laptop's web page was asked 600 times. No request stayed without an answer, the median was 12.8 ms, and the slowest took 66.0 ms. Before and after, 4,089,275 pages of memory were free.

**A line that never ends.** The service `tiles` got the line `for (;;);`. A timer interrupt takes the processor away from it after 1 ms, so the others go on. For the 1.82 s that it lasted, the account of the processor looks like this (generation 25):

| Program | Processor time | Share |
|---|---:|---:|
| `tiles`, with the endless line | 1,366 ms | 75.0 % |
| `saver`, the screensaver | 340 ms | 18.7 % |
| `web`, which answered 30 requests | 9 ms | 0.5 % |
| the kernel, and rest | 105 ms | 5.8 % |

There are two limits, one behind the other. The interpreter looks at the clock regularly while it works, and it ends a script that has calculated for 1.8 s without a pause. If the interpreter itself hangs, the kernel ends the program after 2.0 s of processor time. The first limit gives the better message, and the second one holds in any case. Whoever had sent the line reads the reason:

```text
tiles.$eval: the service ended while it worked on this: the script was ended:
it calculated for 1.8 s without a pause (use await sleep(0))
```

The next question, `1 + 1`, was sent at once and waited under the name. It was answered 0.21 s later. When the same line was sent four times in a row, the answers came after 0.21, 0.21, 10.02 and 10.21 s. That is the rule of section 3.2 at work.

**An endless loop in the web server.** Here the isolation has a visible limit. While `web` calculates, nobody else answers the browser. In two tries the page stood still for 1.8 s and four requests were lost each time. Then `web` was back after 0.21 and 0.22 s. The kernel kept all other services running, but a service that others depend on is still missing while it is gone.

**A missing device.** This is no mistake of the text, so it is not treated as one. A service whose device was pulled out waits in the phase `R_READY`, for as long as it takes. Questions to it are answered at once with "the service waits for its device" and do not run into their time limit. The report [[PROJECT REPORT - F12-OS - What has to come back when a cable does]] follows that case.

### 4.1 A turn of one millisecond

The first version of the timer gave each program 5 ms. With an endless loop in `tiles` the web page then needed 50.4 ms in the median, and 141.4 ms at worst. One answer of the page passes through several programs, and at each change it had to wait for the end of a turn. With turns of 1 ms, and with a rule that a program which has used up its turn waits behind the others, the median fell to 12.3 ms and the longest to 52.6. In a quiet system the median is 5.8 ms.

The second rule has a limit too. A program that always waits behind the others could wait for ever when the others are always busy. So nobody waits longer than 20 ms. The longest answers of 50 to 75 ms remain, and their reason is not known.

### 4.2 A sandbox for one line

Every service has an address to which a line of JavaScript can be sent. For most services the line runs inside the service and may change everything there. This is wanted: it is the way to look into a running system and to repair it.

For some it is too much, and they declare a *sandbox*. Then the line runs in a program of its own, a child of the service. All questions of this child go to its parent, whatever name stands on them. So it can do exactly what the service offers to it. The endless line, sent to the sandbox of `db`, ended the sandbox after 1.81 s, and `db` went on without noticing. A sandbox for a line, from the request over HTTP to the answer, costs 12.6 ms in the median.

A second kind of limit came later. The first line of a service can say what it asks: `#!page 1500 asks dns.lookup,clock.changed`. Then the kernel refuses every other question of this program, in one function, `may()` in `kernel/ucall.c`. A service without such a list may ask everything. So this is a wall for programs that work with data from strangers, and it is no general system of rights.

## 5. The grammar: a service describes itself

The text of a service does no work when it is read. It builds a description, which is data, and beside it keeps the functions that the description refers to. The examples here are from the project's guide for newcomers. A script runs them all and compares each answer, in `node` and in QuickJS.

### 5.1 From one call to a working service

The smallest service has one call:

```js
service("hello").call("greet", { run: () => "hello from Glimmung" });
```

At the prompt, or in any other service, `use` loads a library for it:

```js
const hello = await use("hello");
await hello.greet();              // hello from Glimmung
```

Arguments get a type, and the check comes from it. The caller never sees the service fail over a wrong argument:

```js
service("hello").call("greet", (c) =>
  c
    .doc("A greeting, loud if you want.")
    .takes({ name: "string", loud: "boolean?" })
    .returns("string")
    .run(({ name, loud }) =>
      loud ? `HELLO, ${name.toUpperCase()}!` : `Hello, ${name}.`,
    ),
);
```

```text
await hello.greet("Ada")     Hello, Ada.
await hello.greet(7)         hello.greet: name is a number, not a string
```

The two examples show two ways to write the same thing. An object is the short form. A function that receives the builder is the long one, and it can calculate what it adds.

The next step is a service that works by itself. It needs another service, keeps variables, does something every two seconds, answers, and tells whoever listens:

```js
service("battery")
  .doc("Charge and voltage of the battery, read every two seconds.")
  .needs("ec")
  .state({ samples: [] })
  .every("2 s", async ({ ec, state, emit }) => {
    const { percent, mv } = await ec.battery();
    state.samples.push({ percent, mv });
    if (state.samples.length > 900) state.samples.shift();
    await emit("sample", { percent, mv });
  })
  .call("read", (c) =>
    c
      .doc("The newest sample.")
      .returns({ percent: "number, 0 to 100", mv: "number, millivolts" })
      .run(({ state }) => state.samples.at(-1)),
  )
  .event("sample", (e) =>
    e.doc("After each reading.").gives({ percent: "number", mv: "number" }),
  );
```

`needs("ec")` does three things. The kernel starts `ec` first. Every function of `battery` gets an object `ec` with its calls. And when the kernel ends, `battery` ends before `ec`, so that it can still ask it. The service that runs on the laptop has the same form. It has grown by an estimate of the time that is left, a call that makes up a charge for tests, and a panel.

### 5.2 What the description becomes

When the kernel is asked about `battery`, it gives back this (shortened):

```json
{ "kind": "service", "name": "battery",
  "needs": [ { "name": "ec", "service": "ec" } ],
  "state": { "samples": [] },
  "every": [ { "ms": 2000, "run": "fn 1" } ],
  "calls": [ { "name": "read", "doc": { "text": "The newest sample." }, "run": "fn 2" } ],
  "events": [ { "name": "sample" } ] }
```

The functions have become `fn 1` and `fn 2`. They stay in the program, and nobody outside can call them except through a question. Everything else can be read by programs that know nothing about batteries. The library that `use` loads is made from it, and so are the documents, the page of settings, the tile on the screen and the completion of words at the prompt. How far this goes is the subject of [[PROJECT REPORT - F12-OS - Documentation that a running system gives about itself]].

This is also what lets services in different languages stand side by side. `db` is SQLite in C. Its functions are in a table in C, and what it says about itself is written with the same grammar and turned into JSON when the kernel is built. A caller cannot tell the difference:

```js
service("db")
  .needs("block")
  .call("query", {
    doc: "One statement; its rows as objects.",
    takes: { sql: "string", values },
    returns: ["any"],
  })
```

### 5.3 Words for what a service shows and lets others do

A panel is a list of rows, and each row has a function that gives its present value. The laptop's own screen draws it with letters, and a browser draws it as a page:

```js
.panel((p) =>
  p
    .row("Charge", ({ state }) => `${state.samples.at(-1).percent} %`)
    .bar("", ({ state }) => state.samples.at(-1).percent / 100)
    .key("r", "read now", ({ read }) => read()),
)
```

A setting joins a state that is kept until somebody changes it with the call that changes it. It adds what a person needs to know, the label and the range. The service `settings` shows all settings of all services without knowing any of them by name:

```js
service("sound")
  .state({ level: -30 }, { until: "changed" })
  .setting("level", (s) =>
    s.label("Volume").group("Sound").range(-60, -12, 3)
     .says((level) => `${level} dB`),
  )
  .call("level", {
    takes: { db: "number" },
    run: ({ db, state }) => { state.level = Math.min(-12, db); },
  });
```

A sandbox names what a line may use. `give` passes on a call, or defines a new function that runs in the service and not in the sandbox:

```js
.sandbox((s) =>
  s.doc("A line may look, and change nothing.")
   .give("read")
   .limit("1 s"),
)
```

In that sandbox `typeof state` is `undefined`. The variable is not forbidden there, it does not exist.

### 5.4 Extending the grammar

A piece of a description that several services use is a function that receives the builder. This one gives any service a history of what it measures:

```js
const history = (ask, { every = "2 s", keep = 900 } = {}) => (s) =>
  s.state({ samples: [] })
   .every(every, async (c) => {
     c.state.samples.push(await ask(c));
     if (c.state.samples.length > keep) c.state.samples.shift();
   })
   .call("history", { doc: "The last ones.", run: ({ state }) => state.samples });

service("fan").needs("ec").use(history(({ ec }) => ec.fan(), { keep: 5 }));
```

A *fragment* goes one step further and adds a word to the grammar itself. After `.use(cached)` every call of that service also knows `.cached(60000)`, which keeps an answer for a minute. A fragment wraps the function of the call and needs no change in the grammar's own file.

### 5.5 Mistakes are named where they are made

The builder is a *proxy object*, an object in JavaScript for which every access runs a function. So an unknown word is not simply `undefined`. It is a moment at which the grammar can answer:

```text
service "fan" has no "evry". Did you mean "every"?
  It has: call doc event every example guide needs notice on panel sandbox
    setting slot start state stop thing use version
  at fan/service.js:4
```

```text
"2 sec" is not a time. Write "500 ms", "2 s" or "5 min"
  at fan/service.js:4
```

What is missing is found at the end of the text and reported together, so that an author does not repair one gap only to hear of the next. The replacement of section 3 needs these checks: it is safe because a wrong text is recognised before the old service stops.

## 6. What a request costs

The first numbers are from a quiet system in the night, in generation 23. Each line is a question and its answer, 300 or 2,000 times, measured inside the asking program:

| Question | Letters in the answer | Median |
|---|---:|---:|
| to a name that the kernel answers itself, `screen.size` | 8 | 0.0025 ms |
| to another service, `$doc` | 21 | 0.014 ms |
| to another service, a history of 7 samples | 190 | 0.039 ms |
| to another service, its panel | 1,976 | 0.111 ms |
| to another service, a history of 307 samples | 8,290 | 0.786 ms |
| `battery.read`, which asks `ec`, which asks a chip | 26 | 0.346 ms |

The step from the first line to the second is the price of a second program: its answer needs changes of page tables, and two programs have to be woken. The rest of the table shows that the length of the answer soon counts for more than the way. Copying 8,290 bytes is little work for this processor. So most of the 0.786 ms probably goes into making the JSON text on one side and reading it on the other. This is a guess, since the parts were not measured apart. The last line is different again: 0.35 ms is what the embedded controller, a small chip on the board, needs for its answer.

Is a program slower than a script inside the kernel? Generation 18 ran the same service in both forms. A short answer took 0.010 ms inside and 0.013 outside. An answer of 24 KB took 1.94 to 1.97 ms inside and 2.02 outside. A million rounds of a loop took 16.09 and 16.14 ms. So the separation costs about 3 µs for each question, and it costs nothing for the work itself.

Memory was another matter: 695 KiB inside, and 9,016 KiB outside. A program got all pages of its heap at the start, whether it used them or not. Now a page is given out when the program first touches it, and a service in JavaScript has 704 to 884 KiB.

In the evening of the same day the system was much busier, with about fifty services, a desktop drawn by a browser engine, and video. The measurement was repeated in another way (run 49, generation 33). The way into the kernel and back takes 45 ns. One request to another service and back takes 24.0 µs when it is repeated 2,000 times, and 28.9 µs when it is repeated 5,000 times. Of these 28.9 µs, 11.9 belong to the service that answers, 7.7 to the caller, and 7.6 to the kernel's loop.

That gives an answer to the question whether all these small programs are a waste. While a video played, there were between 341 and 411 requests a second from one service to another. With 29 µs each, that is about 1.1 % of one processor. This number is calculated from two measurements. It does not contain the 231 to 274 requests a second to the names of the kernel, which were counted but not timed.

## 7. Mistakes, and what found them

**A replacement that took 584 years.** In the first long trial, services were sometimes ended with the message "its start() was not done after 10 s", although they had started a few milliseconds earlier. The loop read the clock once at the top of its turn. A little later in the same turn a program reached a new phase, and the time of that was noted. Then the loop subtracted the later time from the earlier one. The difference was −5,000 ns, but times are unsigned numbers of 64 bits, and there −5,000 is 18,446,744,073,709,546,616. That is more than ten seconds. The repair is one function that reads the clock itself, and it is used wherever an age is asked for:

```c
static u64 age(const struct run *r) { return devloop_now_ns() - r->since; }
```

The rule behind it holds for every program with unsigned times: subtract only a time that was certainly read earlier.

| What was wrong | How it showed | What changed |
|---|---|---|
| The reason why a program had ended stood only in the kernel's log | the sender of the line read "the service ended while it worked on this", and nothing more | `msg_drop` gets the reason and puts it into the answer |
| The battery's history seemed 94 times slower as a program: 0.021 against 1.977 ms | the first history had been empty and the second one full | both measured with 24 KB: 1.95 against 2.02 ms |
| The length of a message was checked in the system call, but some scripts still ran inside the kernel and came another way | a question of more than a megabyte stayed first in the queue of `db`, and `db` answered nobody for ten minutes | all senders are programs, and there is one way in |
| A program's memory for scripts was fixed at 8 MiB | the Wi-Fi card's firmware file of 1,735,904 bytes could not be loaded, with 15.4 GB free | the memory grows up to 64 MiB |
| The report of the run with twenty handovers said "after the power button: PASS" | nobody had pressed the button | the point is open, and is listed as open |

The memory that grows has a weakness of its own. It never shrinks. In a test the service `log` went from 1.6 MB to 62.3 MB, then got the error "out of memory" and went on working. But the 62.3 MB stayed with it until its next start.

## 8. What holds elsewhere

**On this laptop only.** The times in milliseconds and microseconds are from its processor, an Intel Core of the 13th generation, with one of its eight logical processors doing the work of all programs. The 0.35 ms of the embedded controller belong to this board.

**In this kernel.** The numbers 32, 64, 1.8 s, 10 s and 30 s are chosen. Nothing in the hardware asks for them.

**In general.** These points do not depend on the machine or on JavaScript:

- *Separate the address from the program behind it.* What waits at the address survives the program, and the callers need no code for a restart.
- *Say who restarts.* The timer, the page tables and the clean-up after a program belong to every common system. They differ in who starts the failed part again. Here it is the kernel, and in many microkernels it is a program with that task.
- *A restart policy needs a memory.* A service that is started again at once after every failure can keep a processor busy with nothing but starts. Counting the failures, waiting longer, and going back to an older version are three answers to that.
- *Do not hand on a state after a mistake*, because the state may be its reason.

The price of this design is also general. Every value that passes between two services is copied and is turned into text and back. For pictures and video that is too much. Glimmung passes those through shared memory and sends only a short message about them.

## 9. Limits and open questions

- A wrong write inside `js.elf` itself has not been tried. C programs with such mistakes were, and the kernel treats `js.elf` in the same way. That is a conclusion and not a measurement.
- By default every service may ask every other one. The list in the first line restricts a program that has one. Whoever can reach the laptop over the network can send it a line, as its owner has decided for now.
- The longest answers of the web page, 50 to 75 ms while another program calculates, are not explained.
- `db` is ended when its start takes more than 10 s by the clock. On a slow simulator this has hit a service that was working properly. The limit should count its own processor time, or `db` should be able to say that it is still busy.
- All programs shared one processor when these numbers were measured. Work on using all eight has begun, and it will change section 6.
- Settings that were changed just before a sudden loss of power, and the power button in the middle of the test of the twenty handovers, have not been tried on the laptop.

## 10. Working rules

- Let questions wait under a name, and never inside the program that will answer them.
- Give every question an end. If the one who should answer is gone, the kernel answers, and it says why.
- Check a new version completely before the old one is asked to stop.
- Let the author of a service say how long each variable holds. A default cannot know whether a value has a meaning in the next kernel.
- Describe first and run later. A description that is data can be checked, shown and used by programs that were written after it.
- Before two times are compared, check that both have done the same work.
- Subtract unsigned times only in one place, and read the clock there.

## Sources

All paths are in the private repository `/home/manuel/code/wesen/2026-12-24--f12-os`.

- The ticket F12-SERVICES in `ttmp/2026/12/24/`: the guide (`design-doc/01`), the contracts for messages, programs, kernel names, storage and settings (`design-doc/02` to `07`), the diaries, and the measured replacement (`sources/06-replace-laptop.txt`).
- The guide of the whole system, `design-doc/03` in the ticket F12-ROADMAP, section 8.3: all examples of the grammar. Those here are shortened.
- Code in `book/kern/devloop/`: `kernel/service.c`, `kernel/message.c`, `kernel/proc.c`, `kernel/ucall.c`, `kernel/ucall.h`, `kernel/kept.c`, `js/host.js`, `js/grammar.js`, `js/services/battery/service.js`, `user/db/service.js`.
- Runs in `notes/hw-runs/`, all of 25 December 2026: `gen18-inside-or-outside`, `gen20-programs-run`, `gen21-24-names`, `gen25-endless-line`, `run34-twenty-handovers`, `cycle49-gen33-cost-of-a-request`, `cycle50-gen1-first-kernel-over-wifi`.
- Entries of the project's diary in `notes/diary/`: 2026-12-25-01, 02, 03, 30, 31 and 82.

## Related notes

- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
- [[PROJECT REPORT - F12-OS - Documentation that a running system gives about itself]]
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]]
- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- [[PROJECT REPORT - F12-OS - A key that is used and never given away]]
