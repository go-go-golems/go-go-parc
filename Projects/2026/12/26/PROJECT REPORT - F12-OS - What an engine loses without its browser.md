---
title: "PROJECT REPORT - F12-OS - What an engine loses without its browser"
aliases:
  - What an engine loses without its browser
  - Finding the rules that Blink does not enforce by itself
tags:
  - project
  - operating-systems
  - browser
  - chromium
  - blink
  - security
  - testing
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What an engine loses without its browser

A web page is taken apart, laid out, painted and run by an *engine*. In Chromium the engine is called Blink, and it is built to be used inside of a browser. This report is about what happens when it is used without one. The surprising part is not what stops working. That shows at once and is repaired. The surprising part is what goes on working although nobody checks it any more.

The project is Glimmung, a small operating system for one laptop. Its program `page` shows pages of the Internet. It contains Blink, the JavaScript engine V8 and Chromium's network code, all of version 122, in one process. Chromium's *browser process*, the part that starts all others and decides what they may have, was not taken along. Our own code answers in its place.

> [!summary]
> - In Chromium, Blink carries rules out, and the browser process decides which rules hold, for whom. If only Blink is taken, the forces are there and the decisions are missing. Nothing reports that.
> - Three examples are followed to the end: a request that does not say who asks, a document that has no server and so no rules, and a request to a device in the local network.
> - Reading the source found some of the gaps. A test that runs the same pages in the complete browser and compares every line found the rest, and among them a header that ended the whole program.
> - Such a test needs a *control*, the program without the repair, and it needs to prove that it has asked something. Two of ours reported success with nothing behind it.

## 1. Who decides, and who carries out

A page's script runs in a *renderer process*. This process is assumed to be hostile: it interprets data from strangers in a very large program, and sooner or later somebody will find a mistake that lets a page take it over. So Chromium keeps no decision there that others depend on. The renderer asks, and the browser process, which never runs a page's script, answers.

```mermaid
flowchart LR
  subgraph R["renderer process, one for a site"]
    B["Blink: runs the page,<br/>carries rules out"]
  end
  subgraph P["browser process"]
    H["knows every frame and worker,<br/>decides their names and rules"]
  end
  subgraph N["network service"]
    U["sends requests,<br/>checks what it can see"]
  end
  B -- "I need a database" --> H
  H -- "a document, its rules, its origin" --> B
  B -- "a request" --> U
  H -- "in whose name, with which rules" --> U
```

The arrow from the browser process into the network service is easy to overlook. A renderer sends its requests to the network service directly. But the object over which it sends them was made by the browser process, which has written into it for whom it is.

`page` has one process. That is a choice with a price: a mistake in the engine is a mistake in the whole program, and only the kernel's wall around the program is left. The report [[PROJECT REPORT - F12-OS - A page from outside, a wall, and a film that ended after forty seconds]] is about this wall. The question here is a different one. Leave aside pages that break the engine. Take only pages that use it as it is meant to be used. Which of them get something that they would not get in Chromium?

One would expect the answer to be found by looking for errors. There are none. If nobody has decided which rules hold for a document, Blink applies the empty list of rules, correctly.

## 2. First example: a question without a name

A *frame* is a page within a page, often from another site. A *worker* is a thread that a page or a frame starts for a script. An advertisement in a frame may start a worker, and this worker belongs to the advertisement.

When a script opens a database, Blink asks for it by sending a message. This is the whole content:

```text
name:  "blink.mojom.IDBFactory"      the interface for databases
pipe:  one end of a new connection   the answers come here
```

The message does not say who asks, and that is right: a renderer that has been taken over could write any name into it. In Chromium the name follows from the connection. Each frame and each worker has a *broker* of its own in the browser process, `BrowserInterfaceBrokerImpl`, owned by the `RenderFrameHostImpl` or the `DedicatedWorkerHost` that the browser process keeps for it. Whatever arrives over this broker is asked in this name.

We had written the broker for workers ourselves:

```cpp
void GetInterface(mojo::GenericPendingReceiver receiver) override {
  // The origin is the outermost page's: this way does not say which frame asks.
  std::string const name = *receiver.interface_name();
  ServeOutside(app->frame.Get(), name, receiver.PassPipe());
}
```

`app->frame` is the outermost page. Every worker got that page's name. The comment says so. When it was written, workers could ask for one thing only, and no page with foreign frames had been tried. Then stored answers, channels and databases were added to the list, one after the other, and each inherited the sentence.

The effect was measured with a page of site ONE that contains a frame of site TWO. The frame itself saw nothing of ONE. A worker of this frame read a record from ONE's database and replaced it. It also opened a WebSocket to ONE's server, which arrived there with ONE's origin and ONE's cookies, among them the one that is marked never to be sent from another site.

An earlier test of the same wall had passed. It asked from pages and from frames. It had no worker in it.

The repair keeps the idea of the original. The identity became a value, made once, and whoever starts a worker asks for the worker's broker over its own broker. The question travels the ordinary way and so gets the right name by itself:

```cpp
mojo::PendingRemote<blink::mojom::BrowserInterfaceBroker> broker;
starter_.GetInterface(broker.InitWithNewPipeAndPassReceiver());
```

A table from worker numbers to frames would have worked too. It would need an entry for each start, a removal for each end, and an answer for the worker whose frame has already gone. With the identity inside of the connection there is nothing to look up.

**Where this was shown.** The fault was measured on Linux and in the simulator with Glimmung's kernel, not on the laptop. The repair was measured on Linux with 27 askers beside Chromium. On the laptop one test of the repair ran, three times on 26 December, and passed each time: a worker of a frame from another site finds no database, hears no channel, and its WebSocket arrives with its own origin.

## 3. Second example: a document without a server

A server can send rules with a page, in headers beside the content. The most important one is `Content-Security-Policy`: from where scripts and pictures may come, to whom requests may go, whether text may be turned into a program with `eval`. It limits the damage when a stranger's text gets into the page as a script.

Some documents come from no server. A script can make a frame and fill it with an address like `blob:…`, which stands for bytes in memory, or with a text in the attribute `srcdoc`. Such a document has no headers. If it had no rules either, every rule of the page could be avoided by writing the forbidden thing into an empty frame. So the standard says that it takes over the rules of whoever made it.

Blink contains the parser for these rules and enforces them. It does not decide which rules a new document gets. That is `NavigationPolicyContainerBuilder::ComputeFinalPolicies`, in the browser process. In our program the decision was missing, so the answer was: none. This is one line of the comparison, for a page whose rules forbid all three things:

```text
a frame with a blob: address
    a request to another server     ours: sent        Chromium: refused
    a picture from another server   ours: shown       Chromium: not shown
    eval                            ours: runs        Chromium: EvalError
```

### 3.1 The word that ended the program

The first run of this comparison did not produce a table. In six of its seven parts the program ended:

```text
FATAL:execution_context_csp_delegate.cc(75)] Check failed: flags | mask == flags
```

One word that may stand in this header is `sandbox`. It takes away nearly everything, and in particular the document's origin: the document gets a name that nobody else has. The origin decides with which other documents a document shares its JavaScript memory, and that cannot be changed after the document exists. So the browser process works the flags out *before*, from the frame's attribute, the flags of the parent and the header, and hands over both the header and the finished flags. Blink reads the header again and compares. `mask` is what the header says, `flags` is what the document was made with. If the first contains something that the second lacks, a document exists under a name that it must not have, and the program stops at once.

We passed the header on and not the flags. The comparison did what it is for.

Pages with this header are not rare. GitHub sends it with every raw file (`default-src 'none'; style-src 'unsafe-inline'; sandbox`). Opening the README of Linux there ended `page`, with everything that was open in it.

### 3.2 What was built

```text
rules of a document
    from a server             what its answer says
    srcdoc                    a copy of the parent's
    about:, blob:, data:      a copy of those of whoever began the way there
    our own error page        none, and an origin without a name

flags  =  the frame's attribute  |  the parent's flags  |  "sandbox" in the header
```

Two decisions have no document yet, because they say whether there will be one: does this answer allow to be shown within that page (`X-Frame-Options`, `frame-ancestors`), and does the page allow a frame from there (`frame-src`)? In Chromium the first is `AncestorThrottle` and the second `NavigationRequest::CheckCSPDirectives`. Both live in the browser process, and both were missing without a sign. The comparison of addresses itself could be taken from Chromium, because it is a small class without a process around it (`network::CSPContext`).

**Where this was shown.** The comparison ran on Linux only. In the simulator two pages were tried: one with the header `sandbox`, which is shown now, and one that forbids `eval` and makes a frame with a `blob:` address, in which `eval` is refused. The same two pages passed on the laptop on 26 December. The program from before was not asked there.

## 4. Third example: the neighbours

The computer that shows a page is inside of a network, and so is the page's script. A router, a printer, or a program that somebody is just writing answers whoever can reach it, because nobody from outside can. The script can.

A browser keeps the *answer* from the script, unless the other side allows it. It does not keep the *request* back. A simple `POST` is sent first, and the permission is looked for in what comes back:

```js
fetch("http://192.168.1.1/reboot", { method: "POST", mode: "no-cors", body: "now" });
```

Chromium has been working on this for years, under the name *Private Network Access*. The network service compares two values, before a byte of the request is written: the *address space* of the asking document (public, private, or this computer), and the one of the connection that is really open. The comparison is in `PrivateNetworkAccessChecker`. The policy and the document's address space are handed over by the browser process (`private_network_access_util.cc` in `content/browser/renderer_host`).

We had the network service, and so the comparison. It had never decided anything, for two reasons.

The first is the one of the other examples: nobody had said for whom a request was made, and without that the checker answers "allowed, because the information is missing".

The second reason lies further down, and no comparison with Chromium's structure would have shown it. In Glimmung another service looks up names, and connections are opened by the kernel. So the network code never needed to know an address. Our resolver gives it a made-up number for each name, from the range 198.18.0.0/15, and the real question is asked later and elsewhere. Every connection looked as if it went to a public address.

Both had to be repaired. The program now reports the address when a connection is open, and the socket object hands it to whoever asks for the peer's address. After that, Chromium's own code decides, with one addition for WebSockets, which it does not check in version 122.

### 4.1 Why the name is not enough

It is tempting to look at the address bar: refuse `192.168.1.1` and all names that lead there. But whoever owns a name decides what it leads to, and may change it between two questions. `harmless.example` answers 203.0.113.6 when the page is loaded and 192.168.77.1 a second later. For the browser both are the same site, and so the page may even read the answers. This is called *DNS rebinding*. The decision is only right if it is made with the connection that exists.

The test plants exactly this. A page is loaded from a name with a public address, the name changes its answer, and the page asks its own site for something. In the program from before, everything arrives at the new address. In the new one the server counts zero.

### 4.2 Two layers, and why both stay

The computer itself is no neighbour, and there the decision lies elsewhere. Since the evening of 25 December the *kernel* refuses such a program each connection to 127.0.0.0/8 and to every address of the computer, at the call that opens it. This holds even if a page has taken over the whole program.

It cannot be extended to the neighbours, because a person may want to open the page of the router. The kernel sees the program and the address. It does not see whether a person has typed the address or a page from outside has sent the request. Only the program can know that. So the second layer knows more and is weaker, and the first is stronger and knows less.

| Layer | Knows | Decides | Holds if a page has taken over the program |
|---|---|---|---|
| kernel | which program, which address | never to this computer itself | yes |
| `page` | which document asks, from where it came | nobody from outside asks a private address | no |

**Where this was shown.** On Linux the addresses were played, with 34 lines in the new program and with the same ways in the old one, where all arrived. In the simulator and on the laptop they were real: a page from `example.com` asked a neighbour with a `POST`, a WebSocket, a frame and the whole window. In the old program all four arrived, in the new one none, and this holds for both machines. The names that change their answer, and the redirects, were tried on Linux only.

## 5. How to find a rule that is missing

A missing decision gives no error message, and a list of missing decisions exists nowhere. Three ways of looking were tried.

**Go along the boundary.** Every structure that crosses from the browser process to Blink was filled by somebody. For each field that our code left empty, look in Chromium for who fills it, and with what. This is reading, it is cheap, and it found the workers, the documents without rules and the empty `ClientSecurityState`. It also produced two false alarms. One was that a frame could send the whole window elsewhere without a press. In the test Blink refused that by itself. The other was that a page could reach the laptop's own services. The kernel had refused that since the evening before, and the file that says so had not been read.

**Ask the complete browser.** The same pages run in Chromium 139 and in our program, a script in every document writes down what it can do, and the lines are compared. What the right answer is does not have to be known in advance, and that is the strength of it: these rules have exceptions that nobody here would have written from memory. The questions are a product of dimensions, and not a list of what seems worth asking:

```text
for each set of rules          (none, headers, text, sandbox, allow, sandbox by header, only counted)
    for each kind of document  (20: from a server, empty, srcdoc, blob:, data:, nested, loaded again …)
        write down 12 things   (origin, requests, referrer, pictures, eval, storage, what it may ask for …)
```

The product has 140 documents, and the header that ended the program was in it only because "a document with a sandbox by its header" was one more value of a dimension.

**Keep the program from before.** It is the *control*. If the test calls it good, the test is worthless. For the workers 19 of 27 askers were wrong in it. For the rules it ended in six of seven parts, and where it survived, 100 of 140 lines were wrong. For the neighbours, all 25 ways of asking arrived.

### 5.1 Four times a result with nothing behind it

- **Zero of zero.** The first run of the third test said "0 of 0 ways arrive" in five lines and called each of them right. The function that tried the ways had returned before it began, and the list was empty. A test that expects nothing to arrive must show that something was sent. Now it stops if fewer than 20 ways were tried.
- **Held back, and not refused.** After many failed WebSockets Chromium waits up to five seconds before it opens the next one (`websocket_throttler.cc`). In that time none arrives, permitted or not. The permitted ones are asked first now, and the server looks once more at the end.
- **The old program twice.** The kernel refuses to replace a program that is running. A comparison of "before" and "after" on the simulator had measured "before" twice. The checksum of what runs is compared first now.
- **A browser with a feature switched off.** The tool that starts Chromium for tests (Playwright) disables the separation of storage between sites, with a switch on the command line. The reference would have been wrong in exactly the lines that mattered. The script reads the command line and starts a second browser without this switch.

## 6. When the program ends all the same

There will be other headers of this kind. Chromium has an answer that needs its two processes: the renderer ends, the browser process remains and shows a page that says so.

In Glimmung a service that ends by a mistake is started again by the kernel. After a mistake the kernel hands nothing on, because what the program had may have been the reason. So `page` came back with its first page, and whoever had been reading lost the place. If it came back with the same address instead, and the page was the reason, it would end again, for ever.

Now the program writes its address into a small record in memory that the kernel keeps for a service even after a mistake. The next one reads it:

```text
the one before said that it stops              go on with its page
it did not, the first time in ten minutes      open the page once more
it did not, again                              a page of our own: a sentence, and the address as a link
```

The test uses a page that fills the memory of scripts, which no repair takes away. The server counts two requests, then the sentence stands there. The program does not know that the page is to blame, only that it was there both times. So a person decides.

**Where this was shown.** In the simulator, and on the laptop on 26 December: seven lines out of seven in both.

## 7. Who enforces what

| Rule | In Chromium decided by | With the engine alone | Now |
|---|---|---|---|
| in whose name a script asks for storage, channels, sockets | browser process: `BrowserInterfaceBrokerImpl` of a frame or worker | our broker: right for frames, wrong for workers | an identity in each connection |
| which rules a document without a server has | browser process: `NavigationPolicyContainerBuilder` | none | taken over, 140 of 140 lines as in Chromium |
| the flags of a sandbox | browser process, the same class; Blink compares | the program ends | worked out before the document |
| who may show an answer in a frame | browser process: `AncestorThrottle` | everybody | `rules.cc`, 11 of 11 |
| from where a page's frames may come | browser process: `NavigationRequest::CheckCSPDirectives` | from everywhere | `rules.cc`, 4 of 4, also after a redirect |
| whether a frame may move the whole window | browser process and Blink | Blink refused already | unchanged, 11 of 11 |
| locks between documents of a site | browser process: `LockManager` | a request waited for ever | a list for each site, 19 of 19 with two known differences |
| requests to the local network | network service, with values from the browser process | allowed | refused for documents from outside |
| connections to this computer itself | the same | allowed | refused by our kernel, before the engine is asked |

## 8. What is known and what is not

| | Linux | Simulator, with Glimmung's kernel | Laptop |
|---|---|---|---|
| 1. in whose name a worker asks | 27 of 27 askers as in Chromium 139 | the fault, and one test of the repair | the same test of the repair |
| 2. rules of a document without a server | 166 of 166 lines as in Chromium 139 | two pages | the same two pages |
| 3. the neighbours | 34 lines, with played addresses | 11 lines, with real addresses; the fault, too | the same 11 lines; the fault, too |
| locks | 22 lines | not tested | not tested |
| after an end (section 6) | not tested | 7 of 7 lines | 7 of 7 lines |

Not done:

- When a frame is refused by the two decisions in `rules.cc`, the page hears no event about it.
- A page from outside can still find out from the time it takes whether something listens at a private address. The connection is opened and closed again without a byte in it. Chromium does the same.
- The address of a private network is recognised for version 4 of the Internet protocol only, because Glimmung has no other.
- The engine is of version 122, without later security fixes. Everything here is about pages that use it as intended.

## 9. What to keep

- **When a part is taken out of a system, ask what the others decided for it.** What the part cannot do any more shows by itself. What it does without being told how does not.
- **A check that ends the program is worth more than a warning.** It found a mistake that a line in a log would have hidden.
- **An identity belongs to the connection.** If it has to be looked up later, the nearest place to look is the wrong one.
- **A comment that names a limit should be a task as well.** The next person changes the line below it and does not read the comment again.
- **Compare with a complete system, over a product of dimensions, with the unrepaired program beside it, and count what was asked.**

## Where to read

- The guide for whoever continues: ticket F12-WEB, `design-doc/04-databases-boxes-requests-that-wait-and-files-for-a-page.md`, sections 11 to 15.
- The code: `book/kern/devloop/user/browser/blink/` with `workers.cc`, `frames.cc`, `rules.cc`, `network.cc`, `locks.cc`; and `ended.h` one folder above.
- The tests, in the ticket's `scripts/`: `31-the-wall-of-workers.py`, `32-locks.py`, `33-what-a-child-takes-over.py`, `34-ended-again.py`, `35-the-neighbours.py`, with their results.
- In Chromium's source: `content/browser/renderer_host/navigation_policy_container_builder.cc`, `services/network/private_network_access_checker.cc`, `docs/security/compromised-renderers.md`.
- The standards: "Policy containers" in the HTML standard, Content Security Policy Level 3, and Private Network Access (WICG).
