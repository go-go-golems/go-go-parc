---
title: "F12-OS: A page from outside, a wall, and a film that ended after forty seconds"
aliases:
  - F12-WEB report
  - Pages from the Internet on Glimmung
  - The wall around page
tags:
  - project
  - operating-systems
  - blink
  - security
  - networking
  - debugging
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A page from outside, a wall, and a film that ended after forty seconds

Glimmung is a small kernel for the Framework Laptop 12. Its drivers and tools are *services*: separate programs that have names, and calls that others can use. Its desktop is a web page, drawn by a program with Blink inside, the part of Chromium that turns HTML into a picture. That program may ask every service everything, so it shows only our own pages.

On 25 December 2026 a second program was added, the service `page`. It shows pages from the Internet in a window on that desktop. This report treats two questions that came with it. The first is what such a program needs from a kernel, and what it must not get. The second is why a film from YouTube ended after about 40 seconds, again and again. Four explanations were tried for that, and the first three were wrong.

> [!summary]
> - Chromium's network code runs inside the same program as its engine. Below it, our side supplies little: names, connections, a clock, a picture. The hard part was finding the questions that nobody answered.
> - What the program may ask is a list in its first line. The kernel holds the list, and checks each question before any service hears of it.
> - A refusal proves something only if the same question succeeds without the list. Our first test of the wall lacked this comparison and showed nothing.
> - The film ended for a program that called itself only Chrome. The same program with `Glimmung/1` added to its name played on: 0 of 4 runs against 4 of 4. Why the server does this is not known.
> - One control run was not enough, because the server did not answer the same way each time. It led to a wrong report.

**Status.** Pages and films have run on the laptop. The wall was tested in the simulator in full, and on the laptop with one film. The code is in a private repository; short excerpts are shown here.

**A warning about the engine.** It is Chromium 122 from February 2024, without the security fixes that came later. A page may be able to take over the program that shows it. Nobody should sign in anywhere with it. Section 3 is about what such a page could do next.

## 1. One program instead of three

Take a short page, `https://example.com/`. Its name has to become an address. A connection is opened, the server proves with a certificate who it is, and both sides agree on a key. A request goes out, a compressed text comes back, and the text becomes boxes, letters and points.

Chromium divides this among processes. The *browser process* decides which document is loaded. The *network service* does everything between the name and the uncompressed text. The *renderer* contains Blink. We have one program, so for each part the question was whether to take it, to write it or to leave it out.

| Part | What we did | Reason |
|---|---|---|
| Renderer (Blink) | taken, as in the program that draws the desktop | it was there |
| Network service | taken, in the same program and on the same thread | HTTP/2, certificates, cookies and compression are finished, and Blink's loader fits it. It adds 10.5 MB to a file that now has 139 MB |
| Browser process | replaced by classes of our own | most of it is about windows, tabs, profiles and other processes |

The other way for the network would have been our own code for TLS and HTTP, in a program between the two. A page that takes over the engine could then not reach the connections. But HTTP/2, cookies and the rules for requests across origins would all have had to be written again. We chose the smaller effort, and that has a price: a page that takes over the program also has the cookies of all other pages that were open in it.

```mermaid
flowchart TD
    subgraph P["the program page"]
        B["Blink: document, scripts, painting"]
        O["our classes: which document is next"]
        N["Chromium's network service: HTTP, TLS, cookies"]
        S["our sockets"]
        B --> O --> N --> S
        B -->|"styles, scripts, pictures"| N
    end
    S -->|"question: lookup"| D["service dns"]
    S -->|"calls: open, read, write"| K["the kernel's TCP"]
    B -->|"changed parts of the picture"| W["a window of the desktop"]
    style N fill:#dfe8c9
    style K fill:#dde6f0
    style D fill:#dde6f0
    style W fill:#dde6f0
```

Two details at the lower edge show how such a joint is made.

**A name that looks like an address.** Chromium first turns a name into an address, and then opens a connection to the address. We want to do the looking up ourselves, when the connection is opened. So our resolver gives each name an invented address, out of a range that is reserved for tests (RFC 2544). Our socket turns it back into the name and asks the service `dns`. The certificate is checked against the name, so nothing is lost by the invention.

**A piece is read only when somebody wants it.** The socket asks the kernel for bytes only after the engine has asked the socket. If a page is slow, the bytes stay in the kernel, the window that TCP announces to the server becomes smaller, and the server waits. No memory fills up in between.

## 2. Questions that nobody answered

Leaving out the browser process means that some questions from Blink have no receiver. Which ones, no document lists in full. We found them one at a time, and the failures looked nothing like their cause.

**A page that stayed white.** YouTube did not appear. The document's `readyState` was `loading`, and the parser waited for one script. The script was large and came over HTTP/2, where each answer has a limit of bytes that the receiver has to raise. A mistake there would stop large answers only, which fitted. To test it, a large script was served by a local server over HTTP/1.1, which has no such limit. It stood still as well, so the limit was not the cause.

The cause was a second question. Chromium keeps compiled scripts in a store. Blink asks this store and the network *at the same time*, and hands the script to the page when **both** have answered. The store belongs to the browser process. Here nobody answered and nobody refused. Our loader now says that there is no such store, and Blink does not ask.

Wikipedia had the same gap. Its large scripts had not run on the laptop, and its article had looked right, because it can be read without scripts. It had been noted as a success after a look at the picture.

**A call that had never worked.** `fetch(address).blob()` gives a script the body of an answer as one object. For this, Blink asks a registry to make an object out of a stream. Our registry answered "nothing", so the call failed with "Failed to fetch" on every page. This came to light by accident some hours later, in a test of another feature, the page's own store for answers. Our earlier test of such objects had passed: it used an object that the page had made itself.

*What holds elsewhere:* whoever takes a part out of a system of processes has to answer for the missing ones, and "there is none" is an answer. Silence makes the other side wait, and then the symptom appears in a place that has nothing to do with the cause.

## 3. What the program may ask

### 3.1 The problem

Until that evening every service of Glimmung could ask every other one. For our own programs this is convenient. For `page` it meant that a page which takes over the program could read the keys that a person presses, listen with the microphone, or hand the laptop a new kernel.

There was another path. On the same evening the machine got a service that keeps a secret key for others ([[PROJECT REPORT - F12-OS - A key that is used and never given away]]). It refuses `page`. But it trusts another service, and `page` could have asked that one. A refusal by the last service in a chain does not help if the first question is allowed.

### 3.2 The list

A service begins with a line that says how it is to be run. That line now has a list:

```text
#!page 1500 code asks surface.open,surface.show,sound.open,sound.write,dns.lookup,clock.zone,…
```

`page` is the program, 1500 its memory in MiB. `code` is explained in 3.4. After `asks` stands each call and each event that it may use, as *service.word*. The full list has 26 entries.

The first plan was to name services only. Reading them showed why that is too coarse:

| Service | `page` needs | the same service also has |
|---|---|---|
| `surface` (windows) | `open`, `show`, `close` and four more | `input`, which types into other windows |
| `sound` | `open`, `write`, `pause` and three more | `hear`, which is the microphone |
| `clock` | `zone` | `set` |

The kernel keeps the list with the program, and checks it at the one place through which all questions go. The program cannot change it. In short:

```text
question to service S, call C, from program P:
    P has no list                  → pass it on
    "S.C" is in P's list           → pass it on
    otherwise                      → answer at once, from the kernel:
                                     "page may not ask sound.hear: its first line does not name it"
                                     and write each refused name into the log once
```

A list of questions alone leaves four ways around it, and each needed a rule of its own:

- **Events.** Some services tell everybody who listens. Without a check, `page` would ask nothing and hear every key.
- **Other programs.** A program that `page` starts would have no list. So a program with a list starts none.
- **Its own computer over the network.** Glimmung accepts lines of JavaScript over HTTP, for the people who develop it. A program with the right to open connections could go out by TCP and come back in there. The kernel refuses connections to each of the laptop's own addresses.
- **A forgotten list.** A service that is a separate program and has no list gets no connection at all. Whoever forgets the list sees no page, and does not run without protection by mistake. A word in the first line that the kernel does not know is an error for the same reason: `ask` instead of `asks` must not start a program whose list is missing.

### 3.3 How we know that it holds

The rules for passing were written before the code. The first test was a service in JavaScript that asked for forbidden things. Everything was refused. Then the same service ran *without* a list, and everything was refused again. A service in JavaScript cannot see the kernel's raw calls at all, so every attempt had failed before it reached the kernel.

The second test is a program in C that does what it is told: ask, listen, start, connect. It is loaded twice, once with a list and once without. Where a question does no harm, both ask it, and the refusal counts only if the program without a list was *not* refused. This also catches a misspelt name, which would otherwise pass as a refusal. Seven of the seventeen forbidden calls have this partner. The others would have opened the microphone or typed into a window, so for them the test checks only the kernel's sentence with the name of the call.

With this, all four groups of rules passed in the simulator. On the laptop, `page` played 78 seconds of a film behind its list, and the kernel had counted three refusals. The counter did not say what they were. Reading the code pointed at `video.free`, a call that had been added to the program that evening and not to the list. The call was added to the list, and the kernel was changed to write down the name of what it refuses.

The next film showed that this explanation was wrong. The count was three again, with two names: `ask screen.front` and `start a sandbox`. Neither has to do with the film.

The first came from a stored setting. Glimmung has a service, `store`, that keeps what a person has set in a program and hands it back at each start. `page` shares its source with the program that draws the desk, and had inherited a setting from it, "the desk is in front". When that comes back as true, the program asks the screen to put it in front. A look into `store` on the laptop confirmed the setting. `page` no longer has it, and the name no longer appears.

For the second name there was again a plausible explanation: `store` also keeps lines of JavaScript for a service, and such a line needs a small program of its own, a sandbox, which the wall forbids. In the simulator a kept line did produce the name. On the laptop `store` kept no line for any service. The simulator had shown one way to this refusal, and not the way that was taken.

The question came from the window of `page` itself. Every service has a small web page on the desk, and that of `page` shows the address line and the picture. It asks its service with lines of JavaScript, like all the others: `place()` when it opens, and `open(...)` when somebody types an address. Behind the wall each of these lines was refused. So since the wall existed, that window had shown no picture, and its address line had led nowhere. The tests had not noticed, because they spoke to the program by another way.

This refusal was no noise in a counter. It was the report of a real fault, and it had been explained away twice. The window now sends its lines through another service, and the wall is as it was. A test operates the window with the old page and with the new one: the old one fails and is refused twice, the new one works and is not refused.

*What holds elsewhere:* a test that expects a refusal needs a partner that succeeds. Otherwise every mistake in the test looks like success.

### 3.4 Memory that is written and then run

V8, the part that runs JavaScript, can translate it into machine code while the page runs. For WebAssembly, a compact format for compiled programs, V8 12.2 has no other way. So the program needs memory that it may write and then run. A kernel should be slow to give that, because running bytes that came from outside is what an attacker wants.

Glimmung gives it only to a service whose first line says `code`. The better rule, *writable or runnable, never both at once*, is not possible with this version of V8 on this path: it keeps its code pages both. V8 can protect them with *protection keys*, a feature of the processor that switches the right to write on and off for each thread. That is planned and not built.

### 3.5 What the list does not do

It compares names and not arguments. `page` may open a stream of sound, and the list cannot say how loud. Some services tell their streams apart by a number and do not check whose it is, so `page` could disturb the film of another program. It can also reach other computers in the same local network, as every browser can. And the cookies are in the program itself. The list limits what a page that has taken over the program can do to the *machine*. It does not protect one page from another.

## 4. Forty seconds

### 4.1 The observation

At 18:38 a film from YouTube ran in a window of the desktop, 854 × 480 points and 30 pictures a second. After 40 seconds it stopped, and the page said "Something went wrong".

A film comes in pieces. While one piece plays, the page asks for the next. The page's own list of requests, taken in the simulator, showed what changed. Until about second 31 the answers contained film. From second 36 on, each had the status 200, which means success, and **85 bytes**. The server went on answering and sent no more film.

### 4.2 Three explanations that were wrong

**Too many files.** The log had this line 103 times, during the film:

```text
Creating shared memory in /dev/shm/… failed: Too many open files (24)
```

It is a real error. Chromium moves the bytes of an answer through shared memory, on Linux each piece of that is a file, and our layer had room for 16. It was written down as the cause. With room for 1024 the line was gone, and the film ended after 40.0 seconds.

**A missing feature.** The program had no WebAssembly, no threads for scripts and no cookies that a script can read. A page can notice that. This explanation was dropped, taken up and dropped again:

1. An ordinary Chromium without a window, which has all of this, ended after 40 seconds as well. I took that as a refutation. It was none: two programs can show the same end for different reasons.
2. The features were built, because other pages need them. The new program passed 80 seconds in its first three runs. That looked like a proof.
3. As a control, the old program ran once more. It passed, too, and I reported that the features were not the reason. In the same report I wrote that this was the very file which had failed before. It was not. It was a build made some minutes later.
4. Then came three pairs, old and new at the same moment. The old program was refused three times and the new one never.

**The other system.** One difference was left in this comparison. All runs of the new program had been on Linux, and all of the old one on Glimmung. So both ran on the laptop. The old program ended after 37 to 51 seconds in each of three runs, the very first one included. The new one was still playing when it was stopped, in four of four runs, after 76 to 97 seconds. These runs did not take turns, because each change of the program means sending 139 MB over the air. Still, the system was not the reason.

Something in the new program decided. It was still natural to think of the features, so I took them away again: a line of JavaScript that runs before the page's own scripts removed threads, cookies or WebSocket connections, one at a time and then all together. Twelve of twelve runs passed 80 seconds, as did three controls beside them. On the laptop, one of the four runs had been without the right `code`, and so without WebAssembly. It was still playing after 77 seconds.

### 4.3 The difference that nobody had counted

Every request contains a line with the name of the program that asks, the `User-Agent`. The old program sent what the engine writes by itself, the words of Chrome 122. While the features were built, one more thing had been changed for a different reason. A program should say who it is, so the new one adds `Glimmung/1` at the end.

The last test built the old program again and added only that. Three programs took turns, twelve runs within 22 minutes, on Linux:

| Program | Passed 80 s | The film's clock at the end |
|---|---|---|
| old, says only Chrome's words | **0 of 4** | refused after 37 to 49 s |
| old, with `Glimmung/1` added | **4 of 4** | 83 to 88 s, still playing |
| new, with everything | **4 of 4** | 84 to 88 s, still playing |

If the name had no effect, and four of the eight runs in the first two rows had passed by chance, then the chance that they are exactly the four with the name is 1 in 70. The runs took turns, so a change in the server's behaviour over time would have met all three programs.

### 4.4 What is known and what is not

**Known**, for this film, on this evening, from one address: the added name decides whether the server goes on sending film to this program.

**Not known**: why. It would fit that the server examines whoever claims to be exactly Chrome, that ours does not pass as one, and that an unknown name is not examined in the same way. That is a guess. The server's rules cannot be seen from outside, and they may be different tomorrow.

**Does not fit**: one run. At 19:52 the old program did pass 80 seconds. It stays in the table of all runs, without an explanation.

We did not try to resemble Chrome more closely, and we will not. The honest name was there first, for its own sake. That it also ended the problem was not foreseen.

### 4.5 What would have been shorter

| Explanation | What spoke for it | What ended it |
|---|---|---|
| Too many files | a real error in the log, at the right time | the error removed, the film still ended |
| A missing feature | new program passes, old one does not | the features removed, the film still played |
| The other system | all good runs were on Linux | both programs on the same laptop |
| The name | the last difference on the list | it did not end: 0 of 4 against 4 of 4 |

Each explanation fitted everything that was known when it was made. Three habits would have saved hours:

- **List all differences first.** Between the old and the new program there were seven or eight, and one had been made for good manners. It was not on anybody's list of suspects, because it was not a feature.
- **Remove the suspected cause, and do not only add it.** Adding five things and seeing a change says that one of them, or something done beside them, matters. Taking one away tests that one.
- **Find out how much the answer varies before trusting a single run.** The old program passed once and was refused many times. A single control gives one of the two answers, and says nothing about how often the other one comes.

## 5. Numbers

| What | Value | Where |
|---|---|---|
| Size of the program | 139 MB | file |
| Largest memory while it shows `example.com` | about 76 MiB, before and after the features of that evening | Linux |
| First film: share of one processor, power of the processors | 25 %, 9.2 W | laptop |
| Pictures lost in it | 22 of 1206 | laptop |
| Feature pages of our own | 8 of 8 and 5 of 5 | Linux and simulator |
| Patches in the engine for this work | 1 | |

The one patch is for WebSocket connections: Blink asks a frame for an object that ours does not have, without looking whether it is there. Everything else is written against Chromium's own interfaces, in files of ours, because every patch has to be carried over by hand to the next version of the engine.

**Not measured**: whether compiled JavaScript saves power. The one attempt gave no result, because pictures were lost at different rates in the two runs and other work ran beside them. The comparison of our pages with those of an ordinary Chromium, point by point, has rules and has not been made. Nor has the behaviour with wrong certificates been tested.

## 6. What to keep

- When a program is cut out of a larger system, answer for the parts that are missing. "There is none" is an answer, and silence is a fault that shows somewhere else.
- A right belongs to the smallest thing that can be named. Here that is one call, not one service.
- After writing down what a program may ask, look for the ways around the question: events, other programs, the network back to the same machine, and the case that the list was forgotten.
- Test a refusal together with the same action where it is allowed.
- An error in the log near the moment of a failure is a place to begin. It is no proof.
- Keep the runs that do not fit, and say so.

**Open.** The newest program, which also has sound for scripts and a page's own store for answers, has not been on the laptop yet. Code pages are writable and runnable at once. A list of refused addresses in the local network does not exist. WebGL, drawing with the graphics unit from a page, is missing; what it needs is the next design.

## Where to read

- Repository: `/home/manuel/code/wesen/2026-12-24--f12-os`, ticket F12-WEB: the guide, the diary with the failures, scripts 01 to 04, and all runs of the film in `sources/local/`.
- The program: `book/kern/devloop/user/browser/`. Documents are in `blink/outside.cc`, names and sockets in `blink/network.cc`, threads for scripts in `blink/workers.cc`.
- The kernel's part: `may()` in `kernel/ucall.c`, `open()` in `kernel/netcall.c`; the list itself in `user/browser/page.line`.
- [[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]]
- [[PROJECT REPORT - F12-OS - Who owns a picture that several programs paint]]
- [[PROJECT REPORT - F12-OS - A key that is used and never given away]]
