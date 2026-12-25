---
title: "F12-OS: An encrypted connection as a function from bytes to bytes"
aliases:
  - F12-TLS report
  - HTTPS for a small kernel
  - TLS in a service without a network
tags:
  - project
  - operating-systems
  - networking
  - tls
  - cryptography
  - javascript
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# An encrypted connection as a function from bytes to bytes

Glimmung is a small kernel for the Framework Laptop 12 whose services are separate programs, most of them in JavaScript. On 25 December 2026 it got an agent, a program that talks to a language model and works on the running system. The model's server takes only HTTPS. Glimmung could connect to an address made of four numbers and speak plain HTTP, and an answer was there only when it was complete. This report describes how names, encryption and answers that arrive in pieces were added, which part of the system has which task, and how the refusals were proved. The part worth taking to other systems is a division of work: the program with the cryptography has no network connection. It takes bytes and gives bytes.

> [!summary]
> - The TLS library, Mbed TLS 4.1.2, runs in a service of its own that can reach nothing: no connection, no file, no device. The script that wants the page keeps the TCP connection and carries every piece to the service and back. So nothing in the service ever waits, and it can be tested on any machine with bytes alone.
> - A connection needs four things from the machine: random numbers whose failure is noticed, a clock with the right day, instructions for AES, and a place where a mistake stays contained. Where one of the first three is missing, there is no connection and a sentence that says why.
> - Most of the tests are refusals: ten wrong certificates in two versions of the protocol, 57 connections with one changed bit, and a processor without random numbers. A good connection runs beside each of the wrong certificates, because a check that refuses everything would pass such a test, too.
> - One compiler flag, `-ffreestanding`, had made the library almost four times slower. Every result was right, so no test noticed.

Everything described here runs, and it ran on the laptop on the same day: the real server's certificate was checked, four public servers with wrong certificates were refused, and downloads of 10 MB came whole. The agent is being built on it.

## 1. What was missing

A request to a web server looks simple in a script:

```js
const r = await http.open("https://api.anthropic.com/v1/messages", {
  method: "POST", headers, body, ms: 120000,
});
for await (const bytes of r.chunks()) use(bytes);
```

Below this line lie four steps. The name has to become an address. A TCP connection has to be opened, which the kernel could do already. The two sides have to agree on keys, and the server has to prove its name. Then the request goes out, and the answer comes back in pieces whose borders mean nothing. A language model sends its answer word by word over a minute or more, so a script has to get each piece at once.

If something fails, the script has to know in which step. A name that does not exist, a server that is switched off, a wrong certificate and an answer that was cut call for different reactions. So every error carries its step: `name`, `connect`, `tls`, `request` or `answer`.

## 2. Who does what

Glimmung's rule is that the kernel does as little as possible, and that each service is small and isolated from the others. Services and scripts talk by messages: a question with a name and arguments in JSON, and bytes behind them if needed. The new work was divided like this:

| Part | Language | Task | What it can reach |
|---|---|---|---|
| the kernel's name `net` | C | TCP connections; new: one UDP datagram there and one back | the network adapter |
| service `dns` | JavaScript | names, remembered for all programs as long as the answers say | `net` |
| service `tls` | C, around the library | encryption and certificates | nothing |
| `http.js`, in every script | JavaScript | HTTP, and the way of each piece between `net` and `tls` | what the script may reach |

### 2.1 A name

The Domain Name System answers one UDP packet with another. The packet that comes back contains names in a compressed form with pointers to earlier places in the packet, and whoever sent it may be hostile. Taking it apart is a loop over a stranger's pointers. In the kernel a mistake in this loop would have all rights. So the kernel got only a general call, `exchange`: it sends one datagram and returns the first one that comes back *from the same address and port*. It understands nothing of the content. The service in JavaScript does the rest, and follows at most 128 steps through a name, however the pointers are laid.

The answer is not proved. Anybody can send a packet that claims to be from the name server. Three things have to agree before it counts: the sender, a number of 16 bits that the question contained, and the question itself, repeated byte for byte. The port that we ask from is chosen by the processor's random generator, so that somebody who does not see the question would have to guess it. Somebody who does see it can still lie. This is acceptable only because the certificate is checked later, for the *name*, and does not depend on the address.

### 2.2 Encryption without a connection

The usual way to use a TLS library is to give it a socket. The library then reads and writes on its own. In a system of isolated services this would mean that the TLS service has connections, waits for them, knows time limits, holds several of them at once, and has to learn that a script has died whose connection it still has.

Mbed TLS, like other libraries, calls two functions for the network, and one can supply them. Ours read and write memory. When the library wants more bytes than there are, the function answers "not yet", the library returns to its caller, and goes on at the same place when there is more. That makes the whole library a function from bytes to bytes, and the service has four calls:

```text
open(name)               -> session, bytes for the server
take(session, bytes)     -> state, bytes for the server, plain bytes
seal(session, plain)     -> bytes for the server
close(session)           -> bytes for the server
```

The script reads from its connection, gives the bytes to `take`, sends what is meant for the server, and uses what is plain. No call waits for anything. There is no time limit in the service, no list of who waits, and no thread. If a script dies, the kernel closes its connection as it always did. Only a session stays behind in the service, some 36 KiB, and it is dropped when the place is needed: there is room for 32, and the one that has rested longest goes first.

The price is that every piece travels twice more between programs. In the simulator a message of 64 KiB to the service and back takes 0.11 to 0.17 ms without any calculation, and 0.42 ms with the encryption.

A second effect was not planned. Because the service needs nothing but bytes, its test needs nothing either. The same C files, linked with another file for the system calls, run as an ordinary process under Linux. The test script has the sockets there. It can cut a connection at any byte, deliver a handshake one byte at a time, or change a bit, without a proxy and without any code for tests in the service.

### 2.3 Which library

Two libraries fit a program that has no operating system below it. BearSSL is smaller (111 KB of code for a client against 230 KB, both before the linker removes what is not used) and was written for constant time throughout. It has no TLS 1.3. Mbed TLS has both versions, publishes its security problems and repairs them; its release 4.1.2 was current. For a program that talks to strangers this counted for more than the size. With only the methods that today's servers use, the finished service has 205 KB, together with eight root certificates.

The options say what exists. There is no server in the program, no files, no old methods, and no way to accept a certificate without checking it. Whoever wants such a switch has to write it.

## 3. What a connection needs from the machine

A TLS library is mostly arithmetic. The computer below it has to contribute four things.

**Chance.** Each connection begins with a secret number that nobody can guess. Linux has a pool of gathered noise. A small kernel has the instruction `RDRAND`, and this can fail in two ways. It can say that it has no number, in one flag, and then the register holds zero. And there have been processors on which it said "all well" and always gave the same value. The service looks at the flag, tries ten times, and compares each value with the one before. After a failure there is no connection. A replacement made from the clock would be worse than an error, because that connection would look like every other one and protect nothing.

**The day.** A certificate is valid from one day to another. A PC's battery clock says the day, and it does not say in which time zone. If its battery was empty, every certificate in the world is "not valid yet", and that looks exactly like an attack. So the error contains both facts: "the server's certificate is valid until …, and this computer's clock says …". On the laptop the clock was about two seconds behind the server's. Up to one second of this came from our kernel, which reads the battery clock's whole second without waiting for its beginning. Certificates count in days, so it does not matter for them.

**Instructions for AES.** Plain C computes AES with tables, and which places of the tables it reads depends on the key. Another program can find out which parts of a cache were used. So the service contains no plain C for AES, and refuses on a processor without the instructions. On the development machine a record of 16 KiB costs 21 ticks of the clock for each byte with the instructions and 64 without, so they make it three times as fast. That is less than they could do: the library encrypts one block of 16 bytes and authenticates it before it begins the next, and the processor never gets several blocks at once.

**A wall.** The library takes apart certificates from strangers before it knows who they are. In Glimmung a mistake there ends one program, which starts again. The connections that were open fail with the step `tls`, and the next one works. The test does this on purpose, in the middle of an answer.

## 4. Proving a refusal

A program that encrypts nothing and checks nothing transfers web pages perfectly. So a successful connection says little, and the value lies in what is refused.

The tests make a certificate authority of their own each time they run, another one in the middle that may sign for it, and the servers' certificates, right ones and wrong ones. The authority counts only in the copy of the service that is built for the test; the copy in the kernel has to refuse it, and that is a test, too. The wrong cases are: another name; a name with one label too many for the pattern `*.wild.test`; an address instead of a name; a certificate that has ended; one that begins the day after tomorrow; one from an unknown authority; one signed by itself; one whose server forgot to send the certificate above it; one signed by an ordinary server; one that is meant for clients. All are refused in TLS 1.2 and in 1.3, each with its reason in words. Beside each of them, a connection that is right has to succeed.

The second kind of test changes one bit. The server's bytes are counted, and then the connection is repeated, each time with a change at another place: 27 places in TLS 1.2 and 30 in TLS 1.3. All were noticed. How they were noticed differs, and shows a difference between the versions. In TLS 1.2 the certificates travel in the open, so a changed bit reaches the code that reads them. The errors are as different as the places: a signature that does not fit, a length that makes no sense, and once an issuer called "Pest root" in place of "Test root". In TLS 1.3 everything after the server's first message is encrypted, and with one exception every change gave the same answer: a piece has been changed on its way. The parser never saw the bytes.

The third kind is about the machine. An emulator for single programs runs the service on a processor without `RDRAND`, and on one without the instructions for AES. Both times it starts, answers questions, and refuses to open a connection. For the generator that is stuck, or that fails ten times, the test links a false one.

## 5. One real connection

A build for tests can tell the keys of its own connections. With it, one connection to the real server was recorded and taken apart:

| ms | From | Bytes | Content |
|---|---|---|---|
| 22.1 | | | TCP is connected |
| 23.8 | us | 217 | ClientHello: random bytes, the server's name, our half of a key agreement. Readable for everybody |
| 42.5 | server | 127 | ServerHello: the method, its half. The last readable message |
| 44.2 | server | 2,656 | encrypted: three certificates, a signature over all that was said, a sum |
| 53.9 | us | 91 | encrypted: our sum |
| 54.1 | us | 85 | the request |
| 167.6 | server | 302 | the answer: `404 Not Found`, as expected without a key |

The calculation took 1.7 ms before the first message and 9.7 ms after the server's. Those are one agreement on the curve X25519 and three signatures, on P-256 and P-384. A profile of a hundred such connections shows where the time goes: into the library's general arithmetic for large numbers, and a fifth of it into copying memory.

The laptop did the same with TLS 1.3 and AES-256-GCM. Medians of ten connections: 17.3 ms for TCP and 33.5 ms for the handshake, of which 10.7 ms were calculation. A name took 15.7 ms the first time and 0.12 ms from the service's memory.

Ten megabytes took 2.7 to 11.0 seconds over plain HTTP, seven times, and 2.6 to 14.0 seconds over HTTPS, six times. The medians are 3.7 and 4.3 seconds. The spread comes from outside the laptop and hides what the encryption costs. The number of pieces shows something else: more than 5,000 over HTTP, as the packets bring them, and about 650 over HTTPS, because a record of up to 16 KiB can be checked only when it is complete.

### 5.1 The first download froze the machine

The first download of ten megabytes stopped the whole laptop, without an error. The network code was the natural suspect. The simulator took the same download 60 times, also with delay and with lost packets, and nothing happened. The cause was elsewhere: a masked entry in the processor's interrupt controller carried the one vector that must never be used there, fired all the same, and blocked every other interrupt for good. Another part of the project found it by reading the manual, and a counter in the repaired kernel confirmed it.

The search in the network code found two real mistakes that had never been seen:

- The USB driver noted which buffer belongs to a transfer one line *after* it had handed the buffer to the controller. If the transfer ended in between, its completion was not recognized, and reception stopped for ever.
- When a script does not read for a long time, the peer asks with one byte whether there is room again. The kernel took the byte, had no place for it, and ended the connection.

The first one needs an interrupt within a few instructions, so it cannot be waited for. The test compiles the driver with `-finstrument-functions`, with which the compiler calls a function of the test at the end of each function. There a model of the controller ends the transfer at once. The old driver received 8 of 1,000 frames, as many as it had buffers, and the repaired one received all.

## 6. Correct, and four times too slow

The first measurements in the simulator were strange. For each 64 KiB of an answer, more time went into the encryption than into the network. The service alone, on the development machine, took 0.97 ms for 64 KiB. That is about 41 ticks of the processor's clock for a byte, with instructions that were made for this work.

The kernel and its programs are compiled with the flag `-ffreestanding`, which tells the compiler that there is no C library. One consequence is easy to overlook. The compiler then does not assume that a function named `memcpy` copies memory as the C standard says, and calls it like any other. Portable C reads a number from any address with a copy of eight bytes, and relies on the compiler to turn that into one instruction:

```c
uint64_t v;
memcpy(&v, p, 8);      /* one MOV, or a call */
```

The encryption does this several times for each 16 bytes. Each time our `memcpy` was called, which uses `REP MOVSB`, an instruction for large copies that needs a while to begin. Compiled as an ordinary program (`-fhosted`), the same library took 0.27 ms.

No test could have found this, since each result was right. It was found because the times of a download did not fit together, and because 41 ticks for a byte are far from what a processor with such instructions needs. It is worth looking for in every project that compiles libraries from others for a system without a C library.

## 7. What stays open

- **Withdrawn certificates.** A certificate that was withdrawn before its end is accepted. Browsers use lists for this that are larger than the whole system. Servers' certificates live for 90 days now, which limits the damage.
- **New keys within a connection.** TLS 1.3 allows a server to change its keys in the middle. Mbed TLS 4.1.2 does not support that and ends the connection. Servers do it after very large amounts of data.
- **The roots.** There are eight, for the four authorities that the needed servers use. A server that changes to another one is refused with the issuer's name in the error, and somebody has to add a file.
- **Rights.** Whoever knows a session's number can use it. The number has 128 random bits. A real division of rights between scripts is a later piece of work.

## 8. Rules that came out of it

1. Give a library with difficult input no abilities. If it wants to read and write, let it read and write memory.
2. Let the part that already owns a resource keep it. Then the end of a program cleans up as it always did.
3. When something necessary is missing, such as chance or the time, refuse and say what is missing. Do not go on with less.
4. Beside each test that expects a refusal, run the same thing in its right form.
5. Write down what a calculation should cost before it is measured. A result that is right and slow is not noticed otherwise.
6. After compiling somebody else's C with `-ffreestanding`, look for calls of `memcpy` with a small constant size.
7. An error message about a certificate should contain the computer's own time.
8. Whatever an interrupt handler needs to recognize an event has to be in memory before the device can cause the event.
9. If a simulator does not show a fault, ask whether it could. Ours takes the interrupt controller from the host's kernel, which never delivers a masked entry.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/user/tls/` | the service: `session.c` around the library, `machine.c` with chance, memory and time, the options, the roots |
| `book/kern/devloop/js/http.js`, `js/services/dns/service.js` | HTTP and the connection's two halves; names |
| `book/kern/devloop/kernel/sock.c`, `names.c` | the kernel's part |
| `book/kern/devloop/host/tlstest.py`, `host/httptest.py` | the tests of section 4, and those in the simulator |
| `book/kern/devloop/vendor/mbedtls/` | the library, unchanged, with checksums |
| `ttmp/2026/12/25/F12-TLS…/` | the guide with the rules for passing, the diary, the recorded connection |
| `notes/diary/2026-12-25-39-two-hundred-and-seventeen-bytes.md` | the connection of section 5, byte by byte |
| `book/src/ch18.html`, section 18.9 | the textbook's section on what such a connection needs from the machine |

Documents:

- [RFC 9846](https://www.rfc-editor.org/rfc/rfc9846), TLS 1.3, July 2026; it replaces RFC 8446. [RFC 5280](https://www.rfc-editor.org/rfc/rfc5280), section 6.1, for the chain of certificates, and [RFC 9525](https://www.rfc-editor.org/rfc/rfc9525), section 6.3, for the name.
- [Mbed TLS 4.1.2](https://github.com/Mbed-TLS/mbedtls/releases/tag/mbedtls-4.1.2) and its [security advisories](https://mbed-tls.readthedocs.io/en/latest/security-advisories/). [BearSSL](https://bearssl.org/).
- Linux 7.3: [kernel TLS](https://github.com/torvalds/linux/blob/v7.3/Documentation/networking/tls.rst), which moves only the encryption of the records into the kernel, after a handshake in a program.

Related: [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]], about the kernel, and [[PROJECT REPORT - F12-OS - Where the right answer comes from when a kernel tests its processor]], about the instructions for encryption and random numbers.
