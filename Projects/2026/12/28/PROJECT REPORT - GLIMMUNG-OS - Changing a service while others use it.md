---
title: "GLIMMUNG-OS - JavaScript services: supervision and replacement"
aliases: ["Changing a service while others use it", "Glimmung OS services", "JavaScript services over HTTP"]
tags: [project, operating-systems, glimmung, javascript, http, supervision]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T16:15-05:00
commit: 77d2e8c
code: https://github.com/go-go-golems/glimmung-os/tree/77d2e8c
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: f1f1c34d-855b-4a38-9697-7c1aa0d7b09b
---

# JavaScript services: supervision and replacement

A machine has no screen and no keyboard. From another computer, a developer sends it eleven lines of JavaScript:

```js
service('counter')
  .doc({ text: 'Count completed jobs.' })
  .doc(({ state }) => `The count is ${state.value}.`)
  .state({ value: 40 })
  .call('increment', {
    doc: 'Add amount and return the new count.',
    takes: { amount: 'number' },
    returns: 'number',
    run: ({ state, amount }) => (state.value += amount),
  });
```

and uses them at once:

```text
$ tools/glim js 'const c = await use("counter"); await c.increment(1)'
41
```

Then the developer changes the last line so that each step counts ten times, adds a field to the state, and sends the text again:

```text
$ tools/glim service counter counter.js
counter: version 2 serves
$ tools/glim js 'const c = await use("counter"); await c.increment(1)'
51
$ tools/glim js counter state
{"value":51,"more":1}
```

The count went on from 41. The machine was not restarted, no connection was lost, and whoever was using the counter at that moment only waited a little. This report is about what has to be true for that, and about the ways in which it can go wrong.

> [!summary]
> - A new version is started beside the old one. The old one is ended only after the new one has said that it is ready. So a version that cannot be loaded or started does not take the service away.
> - A test replaced the counter 100 times while another service asked it 20,000 questions and checked every answer.
> - The program that starts and replaces services never waits for one of them, and never reads what they say. A broken service cannot hold it up.
> - HTTP does not depend on JavaScript. It was built first, and it answers while a service hangs.
> - Everything ran in a simulated computer (QEMU 8.2.2 with KVM). Nothing has run on the laptop yet.

## Who is there

Glimmung OS is an operating system that we write for one laptop. Its kernel, the **nucleus**, runs programs in memory of their own. They send each other messages through *endpoints*. An endpoint is a queue in the kernel. One program at a time is its *receiver*, and another one can be chosen while messages wait. The [[PROJECT REPORT - GLIMMUNG-OS - Replacing a program while others wait for its answer|report before this one]] is about that.

```mermaid
flowchart LR
    D[Developer's computer] -->|HTTP, port 8080| H[http]
    H -->|lines of text| I[init, the supervisor]
    I -->|control| C[js: counter]
    I -->|control| S[js: shell]
    S -->|calls| C
```

- **init** is the first program. It knows the names of the services and starts, replaces and ends them.
- **http** answers the developer. It passes questions on to `init` and knows no service itself.
- **js** is a program that contains QuickJS, a JavaScript engine in C. Each service in JavaScript is a process of its own with a copy of it. It begins with 587 pages of memory, 2.3 MB.

Why one process for each? Because then a service that loops, or uses up its memory, is a problem of one process. The kernel already knows how to end one.

## What a description is good for

The text above does not *do* anything when it is evaluated. It describes. The words `service`, `state` and `call` build a data structure, and the functions are put aside for later. From the data alone, other things can be made, for example the text that a client needs:

```text
/** Add amount and return the new count. */
increment(amount: number): Promise<number>;
```

A wrong argument is refused before the function runs, because the description says that `amount` is a number. And the sentence "The count is 41." comes from the second `.doc`, whose function is called when somebody reads the documentation.

These parts come unchanged from an earlier project of ours. They had no reference to its kernel, and so they needed no port.

## A replacement, step by step

Two words have to be kept apart here. A service that is **stopped** takes no more requests and has handed over its state. Its process is still there and can be started again. A process that is **ended** is gone, with its memory.

```mermaid
sequenceDiagram
    participant D as Developer
    participant I as init
    participant O as Old counter
    participant N as New counter
    D->>I: install, the new text
    I->>N: start a process. load, the text
    N-->>I: its description
    I->>N: compare with the old description
    N-->>I: every old call is still there
    Note over I: the clients' endpoint has no receiver now. Requests wait
    I->>O: stop
    O-->>I: its state, value 41
    I->>N: start, with this state
    N-->>I: ready
    Note over I: the new one is the receiver
    I->>O: end
    I-->>D: version 2 serves
```

Most of what can be wrong with a text shows in the first half, while the old counter still serves. (A version that starts well and then calculates wrongly is accepted. Nothing in the system knows what the right answer is.) We sent six bad versions: one with a syntax error, one that describes another service, one without the call `increment`, one that loops for ever while it describes itself, one that throws an error, and one that fails when it starts. Each was refused with a sentence such as

```text
the call increment is missing, and others use it
```

and each time the old counter still had its 41.

The sixth one is the interesting case. It fails in `start`, after the old one has been stopped. But the old one has not been ended. `init` gives it its own state back and makes it the receiver again. This is the reason why the old one is ended last.

### The time without a receiver

Between "stop" and "ready", nobody takes requests from the endpoint. They wait there. In the test, a service called `asker` asks for `increment(1)` 20,000 times and compares each answer with the one before plus 1. Meanwhile the counter is replaced as often as possible:

```text
100 replacements during 20000 questions
```

The last answer was 20,041. If one question had been lost, or had been counted twice, the test would have stopped at that point.

## A supervisor that does not wait and does not read

`init` is the one program that must not fail. If it ends, everything ends. Two rules follow.

**It never stands still because of a service.** When it sends `stop`, it writes into a list what it has asked and what comes next, and goes back to its loop. If the answer comes, it goes on from there. If it does not come within a second, the kernel says so, and that is an answer as well.

**It does not interpret what services say to each other.** Calls and results are JSON. `init` passes them on as bytes. The orders that `init` gives are lines of text with a single word in front. It reads of an answer only the first letter, which says whether it is a yes or a no. So it contains no JSON parser, and no text of a service can confuse it. Whether a new version offers all old calls is a question about JSON. `init` therefore asks the new version itself to compare.

There is a price. The new version could lie. It would only harm its own clients, and it could do that in simpler ways.

## Breaking it on purpose

A second test gives a service `rogue` every bad habit that we could think of. After each one, HTTP has to answer within a second, and the shell has to know what 6 * 7 is.

| What it does | What happens |
|---|---|
| `for (;;);` | the engine interrupts it after two seconds. The caller gets an error, and the service goes on |
| endless recursion | an error. The engine stops before the stack is full |
| memory without end | an error, or its process ends. Each process has a limit of 16 MB, so the others keep theirs |
| it switches off its own time limit and loops | it hangs. Its caller learns after 10 s that the outcome is unknown. A new version takes its place, and its state is lost |
| its process ends | it is started again with an empty state, three times in a minute. Then it stays away, and the list says why |

The fourth row is the important one. Nobody can interrupt this service from inside. But the kernel takes the processor away from it every 5 milliseconds, so everybody else goes on. And `init` can replace it, because it does not need the old one's consent.

## Where we were wrong

**"No limit" is 0.** The host of a service switches the time limit off while it waits. I had written `limit(0)`. In our own interface this means "stop immediately". It mostly worked, because the engine looks at the limit only after some thousand steps, and then the next call had already set a new one. Only under load was a call interrupted now and then, with a message that pointed to the service. The test with 20,000 questions found it. Under node, with a stand-in for the kernel, 20 checks had passed.

**An interrupt is read by one.** The program `http` was never woken when a message arrived from the network. The supervisor had a right to the same interrupt, in order to pass it on. It came first in the kernel's list, saw the news and used it up. Now every program that has the right gets the news.

**A number has one meaning.** The kernel gives the processor to whoever has had the least time. When a program wakes up, its account is raised, so that it cannot catch up on hours of sleep. We showed this account as "time used". After a two-second loop in another service, every sleeping program seemed to have worked for two seconds. The order of turns was right all the time, and the display was wrong.

**What is copied everywhere contains only what was meant.** The settings of a run are written into the history of the kernel, so that two runs can be compared. A new line in the settings was the key for the services. So the key was in each history file that a developer fetches and perhaps sends to somebody. No test looked for that. One compared the settings of three runs word by word for another reason, and failed.

## What this does not show

Every service may ask for every other one. There are no limits yet on who may call whom.

A service that keeps growing its memory can reach its limit and then answer every question with an error, without ending. Nothing notices that yet.

The key goes over the cable as it is. This is acceptable between two computers and nowhere else.

The state survives a replacement and not a power failure. That is the next milestone.

## If we began again

I would again build HTTP before JavaScript. Several times during the work the engine did not start, and `tools/glim services` said why.

I would write the test with load on the first day. All four mistakes above were invisible with one request at a time.

One idea may be useful elsewhere, wherever something is updated while it is used: **end the old one last.** Many update procedures stop the old version, install the new one, and then find out whether it works. If starting is the last step that can fail, it has to come before the first step that cannot be undone. You can check this in any system: list the steps of an update and mark the first one that cannot be taken back. Everything that can fail and stands behind it is a way to lose the service.

## Try it

You need Linux with KVM and the packages that the project's README lists. The first build compiles SQLite and the JavaScript engine and takes about a minute.

```text
$ tools/build.sh
$ KEEP=1 WAIT=600 PROCESSORS=3 tools/qemu.sh monitor=on &
$ tools/glim services
$ tools/glim js 'const c = await use("counter"); await c.increment(1)'
```

Copy `services/counter/service.js`, change the function, and install it with `tools/glim service counter FILE`. Then remove the call `increment` from your copy and try again.

A question to take along: add a `.stop(() => { throw Error('no') })` to the installed version, and replace it afterwards. Which state will the next version begin with, and where is that decided?

## Where to read on

- `services/counter/service.js`, `services/shell/service.js`: the two services
- `js/host.js`: what a service hears and answers
- `programs/init/supervisor.h` and `supervisor.c`: the supervisor
- `tests/services.py`: the accidents
- `ttmp/2026/12/28/GLIM-LIVE--a-headless-system-that-is-programmed-while-it-runs/`: guide and diary
