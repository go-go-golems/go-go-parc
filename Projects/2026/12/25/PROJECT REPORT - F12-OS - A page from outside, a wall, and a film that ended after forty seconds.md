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

---

## Later: a shop, storage that lasts, and ten pages (25 December 22:00 to 26 December 2026)

*Added on 26 December 2026. The text above is as it was written on the evening before. A newer program than the one described there has been on the laptop since 11:20 on 26 December. What this part tells of the 26th ran on Linux and in the simulator; the laptop has run the check of the storage since then, and not the rest.*

The first evening ended with a program that shows articles and films. The next question was larger: can somebody buy something with it? This part follows the front page of a large shop to its cart, and then compares ten named pages with those of an ordinary Chromium. Most of what was missing had one form. Blink asks its surroundings, and where we had not written an answer, a default answered for us.

### 7. The answer that was already there

#### 7.1 A line that ended the program

At 21:50 the shop's front page ended the program. There was no message on the page and no error for its script. This is enough to do it:

```js
crypto.subtle.importKey("raw", new Uint8Array(16), "AES-GCM", false, ["encrypt"])
```

`importKey` turns bytes into a key for encryption. Blink does not encrypt. It asks its *platform*, a C++ class through which it reaches everything outside of itself, and which whoever embeds Blink has to write:

```c++
Platform::Current()->Crypto()->ImportKey(...)          // Blink, subtle_crypto.cc:462
virtual WebCrypto* Crypto() { return nullptr; }        // the platform's default, platform.h:679
```

We had not written `Crypto()`, so the default gave the address 0, and Blink used it. The repair was small, because Chromium has the finished part and we only had to return it. The useful question was how many more such lines there are. A script now calls every function that a page can see, one after the other, and writes down after which one the program is gone. It found one more.

#### 7.2 A default that refuses quietly

A default that ends the program is found on the first day. The next one had been there since the first day, and nobody had seen it.

A server may answer a request with "it is there now", the status 302 and another address. The network code follows such a *redirect* by itself, but first asks Blink, and Blink asks the platform (`platform.h:274`):

```c++
virtual bool IsRedirectSafe(const GURL& from_url, const GURL& to_url) {
  return false;
}
```

So each picture, script and style sheet that was reached by a redirect had failed, on every page. The page itself was free of it, because our own code loads the document. A page that lacks one picture looks nearly right, and we had looked at pages.

It came to light when a page of our own asked for 74 ordinary things in a row, once in our program and once in Chromium. 48 of them worked. One of the others was a `fetch` with a redirect, and its message was only "Failed to fetch".

| The default | What it does | When it was found |
|---|---|---|
| no object | the program ends | the first page that asks |
| "no" | something is missing | when a list was walked through |
| never answers | the page waits (section 2) | when a page stayed white |

*What holds elsewhere:* the defaults of an embedding interface are written so that tests compile. Go through them as a list when you embed something, and decide each one. Looking at pages does not find the ones that say no.

#### 7.3 An answer that was too friendly

The third answer was a yes. Before a film begins, its page asks which formats the browser can play. Chromium's engine says yes to AV1, a newer format, because it contains a decoder that calculates with the processor. The laptop's processor also has a *video engine*, a unit of its own that takes this work over, and the page cannot know which of the two will do it.

YouTube began a film in the format VP9, which the engine decoded, and changed to AV1 after 1,266 pictures. AV1 went to the processor. Our `yes` was true and had an expensive consequence. Now `page` asks the service `video` which formats the hardware decodes, and while a film is to be decoded there, it says no to the rest. The page then stays with VP9.

The question is asked in four places of Chromium: in three functions that a page can call, and once more when a file is opened. The fourth was missing in my plan, and somebody who read the plan found it. An answer about what a program can do has to be the same everywhere, or the page chooses by the one and fails at the other.

### 8. Storage that outlives the program

#### 8.1 What has to be kept

A page can leave things behind. A *cookie* is a small text that the server gives and that goes back with each request; if it has a date, it lives until then, and otherwise until the browser ends. `localStorage` is a list of names and texts for one site, without an end. `page` begins anew with every new kernel, so until then everything had ended several times a day.

Our store for `localStorage` also had a mistake. It had been written for the desktop, whose pages all come from one place, and said so in a comment. In the program for outside pages the same code gave all sites one common store. Each could read what another had written. Nothing had failed, so no test had spoken.

#### 8.2 Who may write to the card

The items have to get to the storage card, and `page` is the program that is trusted least. Three ways were open:

1. `page` gets the right to write files. Then a page that takes over the program can put a kernel onto the card.
2. `page` gets the right to use the database. Then it can read every table that is not private.
3. A small service stands between them. It accepts items from `page` and from nobody else, hands them back to `page` only, and keeps them in a table that belongs to it alone.

The third was built. It adds three names to the list of section 3.2 and no right to anything that other programs have.

```mermaid
flowchart LR
    B["Blink and the network service, in page"] -->|"localStorage, cookies"| K["a list in memory"]
    K -->|"after 3 s: name and bytes"| C["service cookies: takes items from page only"]
    C -->|"rows of a private table"| D["service db"]
    D --> S["the card"]
    style C fill:#dfe8c9
    style D fill:#dde6f0
    style S fill:#dde6f0
```

Two rules decide what happens when something goes wrong:

- **Nothing is written before the old items have come.** If the service does not answer after a start, `page` begins empty and writes nothing until the next start. Otherwise the empty list would replace the full one.
- **Forgetting is not collected.** Changes wait for up to three seconds, so that a page which writes often does not write to the card often. The first version of "Forget" waited in the same way. Whoever pressed the button and switched the laptop off had forgotten nothing.

The first rule proved itself before the work was finished. The database gives bytes in another form than the one we had expected, so the first three tries in the simulator read nothing back. The items on the card were still there after each of them.

> **Correction, 26 December 2026, 15:10: the separation of sites has a gap, and the test did not look there.** This report said that the rules for storage, with the separation between sites, had all passed. That holds for pages and for frames. It does not hold for *workers*, the threads in which a page can run scripts beside its own.
>
> A page can contain a frame from another site, an advertisement for example, and the script of that frame can start a worker. `page` answers every request of a worker in the name of the outermost page, and not in the name of the site that started it. So the worker of the foreign frame receives what belongs to the page around it.
>
> *Measured on Linux on 26 December*, with a page from one address and a frame from another: the frame itself saw nothing, as intended. Its worker listed the page's databases, read a record from one, replaced that record, saw the page's stored answers (`caches`), and heard what the page sent to its own other parts (`BroadcastChannel`). A worker that was started by this worker did the same.
>
> *Only read in the source, not measured yet*: a WebSocket that such a worker opens should name the outer page as its origin, because the request takes the same way. `localStorage` and `document.cookie` do not exist in a worker. The services on the card are not concerned: another service still receives nothing. The desktop has no workers.
>
> *Added at 15:35: the WebSocket is measured now, and it is worse than the source had suggested.* A WebSocket that the foreign worker opened to the server of the outer page arrived there with the outer page's origin **and with that page's cookies**, also with those that are marked `SameSite=Strict`, which a request from another site must never carry. A server that recognises its visitor by a cookie would have taken the connection for one of its own page. Workers from a file, from a module, from `blob:` and within another worker all did this. Requests by `fetch` were right: they had the frame's own origin and no cookies of the outer page. In the same test Chromium 139 sent the frame's origin and no cookie.
>
> The earlier test asked from pages and from frames, and had no worker in it. Its result was right, and the word "all" was too wide. The repair is under way: a worker gets the identity of the frame or worker that starts it, at the moment when it starts.
>
> *Repaired on 26 December, 15:46.* The identity of an asker is a value now: the storage key (which site, within which outermost page), the origin, and the origin of the outermost page. It is made once, from the frame, and a worker receives a copy when it starts. The mechanism uses something that was there already. Every document and every worker in Blink has a *broker*, a connection over which it asks for services by their names, and the broker itself is a service with a name. So whoever starts a worker asks its own broker for the worker's broker, and the answer carries the identity of the one who asked. No table from workers to sites is needed, which would have to be emptied when a worker ends.
>
> The test compares 27 askers with Chromium 139: workers from a file, from a module, from `blob:` and `data:` addresses, workers within workers, sandboxed frames, a frame of the outer site within the foreign one, and a worker whose frame has been removed. The repaired program gives the same answers for all 27. The program from before gives other answers for 19 of them, in the same test. Both were measured on Linux; a shorter version of the test ran on Glimmung in the simulator, where the old program fails and the new one passes. On the laptop it passed at 16:01 in the program's second round there (generation 152): the foreign worker finds no database of the page, hears nothing, and its WebSocket carries its own origin.

#### 8.3 What is not protected

The items lie on the card as they are. A cookie of a site where somebody is signed in is worth as much as the password. As long as nobody signs in with this engine, there is none. For signing in there is a design and no code: the service that holds secrets *types* the password as keys, after a person has pressed a button outside of the page, and only for the address for which the password was entered. Another way, in which the page never sees the password, fails at the many pages that change a password by script before they send it.

### 9. From the search to the cart

#### 9.1 How it was tried

A script imitates a hand: it moves the pointer, presses, and gives letters as keys. JavaScript is used only to read where things are. It has six rules, written down before the first look, from the field for the search to a cart that shows a product and a sum. The visitor is not signed in. Nothing was ordered, no address and no payment was entered, and the walk ends at the cart. If the shop had asked whether a person is there, it would have ended at that place, too.

All six rules pass, on Linux: a search with 22 products, a product with its price, "Add to Cart", the number at the cart changes from 0 to 1 after a second, and the cart lists the product with its sum. The longest piece of work in one go was 0.7 s on a busy computer. In that time the page does not react.

The program of the evening before had reached the cart as well, before any of the repairs. That was no reason to stop. The log of that walk had lines about parts of the page that had failed, and following them led to the redirects, to a history that loaded pages again instead of going back, and to six smaller things.

#### 9.2 A cart that is empty the next time

After "Add to Cart" the program ended and started again, and the cart was empty. The cookies were compared before and after, by a hash with a random number, so that no value is shown. The shop's number for the visitor was the same, and its number for the session was new.

The explanation seemed clear. A cookie without a date ends with the browser, so the shop had lost the one that names the cart. A program was built that keeps these cookies, too, for one try. The cart was still empty. The explanation was wrong.

Two more comparisons followed:

| Try | The shop's session |
|---|---|
| front page again, same program | the same, the cart shows 1 |
| three new starts with nothing in the cart | the same |
| new start with something in the cart | new, the cart shows 0 |
| the first request before and after a new start, at a server of our own | every line is the same, and all cookies are there |

So nothing is missing in what we send, as far as a server of ours can see it. What else the shop looks at is not known, and whether an ordinary Chromium keeps the cart was not tried. The search ended here, because the next step would have been to examine the shop's own checks.

### 10. Ten pages beside Chromium

#### 10.1 The rule

"It looks right" had been wrong before, for the article of section 2. So ten pages were named before any but two of them had been opened, and the rule was fixed:

- Each page is taken three times in a row: in Chromium, in ours, and in Chromium again. Where the two pictures of Chromium differ, the page changes by itself, and that place does not count.
- At least 98 % of the elements that stand still in Chromium are at the same place in ours, within one point.
- At most 1 % of the squares of 8 × 8 points have another colour.
- A page that asks whether a person is there is not judged, and no other page takes its place.

#### 10.2 What came out

| Result | Pages |
|---|---|
| as in Chromium | example.com, news.ycombinator.com, debian.org, openstreetmap.org, nasa.gov |
| different | docs.python.org, github.com, developer.mozilla.org |
| not judged | Wikipedia, w3.org |

Five of ten. The reasons for the others have names:

- **docs.python.org**: each line of code is 1/64 of a point lower than in Chromium 139. After 64 lines this is 1.02 points, and the rule allows 1.
- **github.com**: a menu that is laid out and not visible has another height, because of a property that Chromium has since version 133. The visible points are equal.
- **developer.mozilla.org**: an advertisement, a new one at each visit. An hour before it had been the same by chance, and the page had passed.
- **Wikipedia**: a banner for donations came at one of Chromium's two visits, so more than half of the picture changes by itself.
- **w3.org**: its protection asked whether a person is there, in both browsers. The script had first counted this page as passed, because the two pictures of the question were equal.

Four differences were repaired, because each needed only a few lines. Two are functions of newer style sheets, `light-dark()` and `round()`, which are finished in version 122 under another name or switched off. One is a rule of the HTML standard for lists within lists. The fourth is a number that the engine remembers too long: the width of a box whose columns depend on its height. The map had no height when it was calculated first, so seven buttons got seven columns, and stood 240 points beside their place. A comment in the engine's source says that this is wrong and why it was left so.

#### 10.3 What the rule could not see

`page` had two fonts. Neither had bold letters, and Russian or Arabic text consisted of empty squares. The rule did not notice, because Chromium had been given the same two fonts, to make the comparison fair. Both pictures had the same empty squares.

A comparison finds what the reference has and we lack. What was given to both sides cannot be found by it. This one was found by looking at a page with Russian and Arabic text, so looking has its place, too.

### 11. A design that was not built: WebGL

*WebGL* is the interface with which a page draws by the graphics unit. The design for it exists, and it recommends to wait. The shop and YouTube ask for WebGL, get "no", and go on. For a page that needs it, the design uses ANGLE, Chromium's own translator from WebGL to Vulkan, and below it a driver that can be exchanged: first one that calculates with the processor, later the one for the graphics unit.

One measurement for it is worth telling. While an article scrolled, our counter said 23 ms for each picture, and the four parts of the work added up to 5. The counter measured time on the wall, and the parts measured the processor's time. The other 18 ms were waiting, because the computer was busy with other work. Linux counts this for each thread (`/proc/PID/task/*/schedstat`). A *compositor*, a part that keeps finished pieces of a page and only moves them, would have saved at most the 3 to 5 ms of drawing, and not the 23. It has since become a project of its own, and this is the number to compare it with.

### 12. Numbers of this part

| What | Value | Where |
|---|---|---|
| Ordinary things that work, of 74 | 48, then 55 | Linux |
| Forms: letters, lists, a date, sending, going back | 21 of 21 | Linux |
| Storage: rules for keeping and forgetting | all | Linux and simulator |
| Storage: separation of sites | holds for pages and frames; did not hold for workers until 26 December, 15:46 (correction in 8.2); since then 27 of 27 askers as in Chromium 139 | Linux |
| Storage: kept over the program's end, closed to other services, forgotten | 8 of 8 checks | laptop, 26 December, 12:17 |
| The walk through the shop | 6 of 6 rules | Linux |
| Ten pages | 5 as in Chromium, 3 different, 2 not judged | Linux |
| Changes to the engine's own files for this part | 2 | |

**What still cannot be done**, and is refused so that a page can notice it: IndexedDB, the large database of a page; a request for which a script stands still; choosing a file; calls with camera and microphone; WebGL. And everything that is newer than February 2024, except four things that were cheap to add.

### 13. What to keep from it

- Walk through the defaults of an interface as a list. A default that says no is found by nobody.
- Read the log of a test that has passed.
- Code that was right for one user carries its assumption to the next one. "Our pages have one origin" was a comment, and true, and a hole on the evening of the same day.
- Fix the rule and the names before the first look. With names chosen afterwards, ten of ten would have been easy.
- Ask of a comparison what both sides have in common.

## Later again: a database, a question, a file, and two halves that did not fit (26 December 2026, afternoon)

*Added on 26 December 2026. It answers the first three points of "what still cannot be done" in section 12. Everything here ran on Linux and in the simulator, and not yet on the laptop.*

The list of defaults in section 7 ended with things that Blink offers a page and that our program refused. Three of them have one thing in common: the page needs something that lives outside of the engine. A database needs a place that lasts, a dialog needs a person, a chosen file needs somebody who may read the card. In each case the design question is the same. How much does the program that shows foreign pages have to be allowed?

### 14. A database for a page

#### 14.1 What has to be built

*IndexedDB* is the database that a browser offers to scripts. A page has named databases with *object stores*, which hold records of a key and a value. Reads and writes happen in *transactions*: all changes of one take effect, or none. Of 18 public pages, 5 used it in their first ten seconds without any press.

Chromium divides the work. The engine holds the JavaScript objects, turns values into bytes, and computes the keys of indexes. The browser process holds the records, decides which transaction may run, and writes to the disk. An interface of about 35 calls connects them (`indexeddb.mojom`). Our program had the first half from the beginning, and in place of the second an object of twenty lines that said no.

The second half exists in Chromium as 27,694 lines on top of LevelDB, a library with 11,507 more that keeps keys and values in a folder of files. We have no folder of files for it, and one would have had to be built on our own database service, which is SQLite. Two systems for safe changes would then run one inside the other. We wrote a small one instead: 2,429 lines, 160 KB of machine code, records in memory, changes sent to a service. The first guess had been 1,000 lines.

The price of a rewrite is that nobody knows whether it behaves like the original. So the original was the test. One page exercises 40 behaviours and prints a line for each; the output of our program has to equal that of Chromium 139. The first run gave 37 of 40. Two of the three differences show what kind of mistake survives reading:

- The keys `-0` and `0` are equal for the database and different for JavaScript. Replacing one record by the other in a sorted map kept the old key object with the new value.
- Automatically given numbers end at 2^53. The code compared a 64-bit integer with a double, and at that size a double represents only every second integer.

#### 14.2 Making a change whole

A transaction must be complete on the card or absent. The natural design is one table row for each record and one SQLite transaction for each commit. It fails for a reason outside of the design: a transaction of our database service may change 16 MiB at most, since its log on the card has a fixed size, and deleted content counts because it is overwritten. One page may own 16 MiB. A large commit must be sent in parts, and a power failure between two parts would leave half of it.

The rows therefore hold *changes*, and not records. Each line says "write this key" or "remove the keys from here to there". Lines are only appended. Beside them, each database has one number, `done`.

```text
 id   what
 101  write  note 6    "Call Anna."
 102  write  count     6
 ------------------------------------ done = 102: a reader stops here
 103  write  note 7    "Buy milk."          first part of a change
 104  write  count     7                    last part; the same SQLite transaction sets done = 104
```

Three properties follow.

- **The change is visible all at once**, because one number makes it visible, however many parts it had.
- **An interrupted change leaves only lines after `done`.** Nobody reads them, and the next change removes them.
- **Tidying is safe at every step.** A line that a later one has replaced can be deleted or not; reading in order gives the same result.

The test kills the program at 20 random moments while a page writes records in pairs. Of 501 pairs none was ever half there, and no pair was missing before one that was present. At most the last complete pair was lost for each kill. That loss is intended and has a name in the standard, *relaxed durability*: the page is told "complete" when the change is under way. The test ends a program and not a machine; what the card does at a power failure was examined for the database service separately.

> **Correction, 26 December 2026, 15:10.** The databases of this section are separated by site for pages and frames, and not for workers: a worker of a frame from another site reads and changes the databases of the page around it. The passage at the end of 8.2 says what was measured. None of the tests in this part had a worker of another site in it. Repaired on the same day at 15:46.

#### 14.3 Bytes that outlive their program

The program changes daily, and the lines on the card stay. The first byte of each database names the form in which its lines are written. A program that meets an unknown form gives the page an empty database for that start, writes nothing, and records it in the log. The alternative, an error to the page, would be more honest and less useful, because many pages then show nothing at all. An empty database is a state that every page knows from its first visit.

### 15. A script that stands still

`confirm("Delete?")` returns after a person has pressed a button. In the meantime no line of the script may run and no timer of the page, while the box has to be drawn, the press has to arrive, and downloads should continue. The engine and the network service share one thread in our program, so the waiting thread is the one that would have to do all of this.

The answer is a *nested loop*. The function behind `confirm` repeats a small version of the program's main loop: wait for an event, handle it if it is of the network or the answer to the box, put it aside otherwise, let the engine run what is not paused. All pages are paused by Chromium's own mechanism for this case.

Events that were put aside need a decision. During a box, presses and keys for the page are thrown away: the person sees the box and not the page, and a click that arrives later could hit a button that has moved. During a waiting request (`XMLHttpRequest` with `false`, the second user of the same loop) they are kept and delivered in their order, since the person had no sign that anything was waiting.

The box is drawn outside of the program, by the HTML of the desktop's window around the picture. The page cannot cover it or press it. It shows which site asks, and the text is shown as text.

### 16. One file, and not the card

A page may ask for a file that a person chooses. The direct implementation lets the program read files. That would add a call to the list of section 3, and a page that has taken over the engine could then read everything on the card.

The chooser therefore belongs to the desktop. Its own page lists folders, reads the file that the person has chosen, and passes name, date and bytes to the program. The path never arrives there. The list of permitted calls has not changed by a word. As a rule: when a program needs one object of many, somebody else should pick it, and the program should receive the object and not the right to look for it.

### 17. Two halves that did not fit

In the middle of this work a version of the program was put onto the laptop that showed pages and played no film. The length of the film was known, no picture came, and no part reported an error.

The program is linked from two separately compiled halves: the engine, and the part around it that speaks with the kernel. They share a structure with the addresses of functions. This work had added four functions in the middle of it. The engine had been compiled with the new declaration, the other half with the old one.

| Byte in the structure | Written by the old half | Read by the new engine as |
|---|---|---|
| 56 | `sound` | `change` |
| 88 | `full` | `sound` |
| 96 | behind the end | `video` |

The engine asked for a sound stream and called the function that reports a page's wish for the full screen. No answer came back, and a film waits for its sound. The linker had no reason to object. It joins names, and the members of a structure are not part of any name.

An explanation of this kind is easy to believe, so it was tested. The same engine objects were linked once with the matching other half and once with the old one. The first played both test films, the second stopped both at the same point as the laptop. Its log contained the line `full 1` at the start of each film: the engine's first question for sound, number 1, received by the function for the full screen. The link step now compares the declaration that the engine was compiled with, byte for byte, with the one that the other half is about to use, and refuses. And "a film plays" has become part of the test of every new version, because this fault was in a part that nobody had changed on purpose.

### 18. Numbers of this part

| What | Value | Where |
|---|---|---|
| Behaviours of IndexedDB equal to Chromium 139 | 40 of 40 (37 at the first run) | Linux |
| Kills at random moments without a half change | 20 of 20, 501 pairs | Linux |
| Databases, boxes, waiting requests and files together with the services | 18 of 18 checks, no call refused | simulator |
| The box and the chooser in the window | 7 of 7 | simulator |
| A public page's own database (github.com, 237 KB) found again after a new start | yes | Linux |
| Ordinary things that work, of 74 | 57 (55 before) | Linux |
| Growth of the program | 311,296 bytes of 144 million | |
| New entries in the list of permitted calls that concern files | 0 | |

**Still refused**: service workers, `navigator.locks`, notifications, calls with camera and microphone, WebGL, and signing in, for which only a design exists.

### 19. What to keep from it

- Where a large change cannot be atomic, append it and make it visible by one small change that can.
- A second implementation of a standard needs the first one as its test, and not the standard's text.
- Give bytes that outlive their program a number for their form on the first day.
- Hand over the object, not the permission to search for it.
- Separately compiled halves need a check that they mean the same structure. The linker does not make it.
