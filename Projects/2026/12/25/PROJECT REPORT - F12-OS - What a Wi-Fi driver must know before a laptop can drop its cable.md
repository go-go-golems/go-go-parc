---
title: "F12-OS: What a Wi-Fi driver must know before a laptop can drop its cable"
aliases:
  - F12-WIFI report
  - Joining a WPA2 network from a kernel of our own
  - A kernel that arrives over Wi-Fi
tags:
  - project
  - operating-systems
  - wifi
  - wpa2
  - firmware
  - networking
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a Wi-Fi driver must know before a laptop can drop its cable

Glimmung is a small kernel for one laptop, the Framework Laptop 12. It is changed many times a day, and each new version starts from the running one, without a restart of the machine. Until 25 December 2026 every new kernel, every line of the log and every web page went through a network cable. That morning the laptop's Wi-Fi card had not yet run a single instruction for us. In the evening the cable was gone, and the next kernel came through the air.

This report follows that way: a card that needs a program from Intel before it does anything, a WPA2 connection whose keys we calculate ourselves, an address, a new kernel received by radio, and the question of what happens when that new kernel is bad and nobody is near. The driver is about 4,900 lines of JavaScript in seven files. In the kernel, one new file of 167 lines in C makes a network interface whose driver is a program.

One difficulty returns in almost every section. Three times our code was wrong although all tests had passed, and each time for the same reason: the test had its knowledge from the same place as the mistake. How that was found, and what helps against it, is the part that holds for other drivers too.

> [!summary]
> - The card has no program of its own after power-on. The driver lays Intel's file into memory, writes down where the pieces are, and gives one start signal. Reading a register to find out which card it is must be followed by a reset, or the firmware stops.
> - Joining is 15 steps, each with its opposite. Before each frame a separate function reads it once more from the memory from which the card will fetch it, and refuses what is not on a short list.
> - A test that was written from the same understanding as the code confirms the understanding, not the code. A second source found each mistake: the card's own error report, another function of Linux, the numbers in a refused frame.
> - A frame that arrives twice is not a replayed one. The access point repeats what it got no acknowledgement for. This has to be recognised before the packet number is compared.
> - A new kernel of 7.1 MB comes over Wi-Fi in 4.7 s and answers 5.8 to 7.7 s after the handover begins. With the oldest kind of data frame the speed is 9 to 13 Mbit/s between two computers that share the same air. The processor is idle for 70 % of the time, so it does not limit it: a driver with half of the processor time was not faster.
> - With 802.11ac in a channel of 20 MHz it is 78 to 97 Mbit/s to the laptop and 67 to 72 from it, with the other computer on a cable. Two omissions had made it slower than the old kind, or no faster: the driver did not say how wide it listens, and the list from which the card takes frames was too short for groups. Neither gave an error.
> - In a channel of 80 MHz it is 310 Mbit/s to the laptop and 169 from it, 2.9 and 2.0 times as much as with 20 MHz in the same run. To the laptop one processor is then the limit and no longer the air. Ten minutes at this speed found a mistake that slower use had not shown: our own program threw away good frames, and no file was damaged by it.
> - While a file comes or goes, everything else waits 0.12 to 0.16 s. In one direction the queue stands in the access point, in the other it is ours.
> - If the new kernel has no network after three minutes, it goes back to the last good one by itself, once.

**Status.** On the laptop: the firmware, a passive scan, joining, data in both directions, joining again after flight mode and after a new kernel, a cold start without the cable, new kernels received by radio, and the way back to the older kernel after a loss of the network that was ordered. Also on the laptop, switched on by a call: 802.11ac at 20 MHz. It has also stayed connected for an hour, almost without traffic, and has carried four minutes of full load with the same memory at the end (6.4). Every start asks for it since then, and it came by itself after a start, after flight mode and with a kernel received by radio. 80 MHz is switched on by a call and has carried ten minutes of full load, at the second attempt (6.5, 6.6). Built and not run on the laptop: looking at a stopped card again without a person (4.4), and resting between two beacons as Linux does it (4.5). Not seen yet: a change of the group key, and joining after a sleep. The code is in a private repository; short excerpts are shown here.

## 1. The card is a computer that has no program

### 1.1 Who does what

A Wi-Fi card has to acknowledge a received frame 16 millionths of a second after its end. No driver on the main processor can promise that. So the card, an Intel AX211, has processors of its own. Intel names two of them: the *LMAC* works close to the radio, and the *UMAC* talks to the driver. Their program is the *firmware*, a file of 1,735,904 bytes that Intel supplies for each kind of card. The card loses it when it has no power.

What remains for us is everything that is not in such a hurry:

```mermaid
flowchart TD
  P["page and service <b>wifi</b><br/>which network, stay or leave"] --> S["<b>station</b><br/>15 steps, frames, staying"]
  S --> W["<b>wpa</b><br/>password to keys, four messages"]
  S --> M["<b>mvm</b><br/>commands of the firmware,<br/>last look before sending"]
  M --> I["<b>iwl</b><br/>the card: memory, rings, interrupts"]
  I --> C["AX211: Intel's firmware, the radio"]
  S <--> N["kernel: a second network interface<br/>ARP, DHCP, TCP"]
  style C fill:#ddd
  style N fill:#d0fa3b
```

A *ring* is a list in memory that both sides know. The driver writes entries and then a register, the *doorbell*, with the place of the last one. The card fetches the entries by itself. Commands, frames to send and empty buffers for received frames all go this way.

### 1.2 One start

The driver does not copy the firmware into the card. It puts the pieces of the file into the laptop's memory, writes a table with their addresses, tells the card where the table is, and writes one bit. From then on the card reads everything by itself:

| | Time after the start signal |
|---|---|
| the pieces lie in memory (before the signal) | 1.9 ms of copying |
| the card's loader has taken them | 15.0 ms |
| the message *ALIVE*, with the firmware's version | 157.3 ms |

Between the signal and the end of the loader, our program reads a register again and again without a pause. This looks like a mistake and is a repair. The card's first program, which nobody can change, does not tell the chipset how long it can wait for memory. In a pause the chipset would go to sleep, and the loader would wait too long for its data. The comment that explains this stands in Linux's driver, beside the same loop.

### 1.3 The question that stopped the firmware

The first two starts did not end with ALIVE. After about 85 ms the card reported that its program had stopped, with a number that Linux has no name for. Our driver printed three words of the report:

```text
UMAC: 2000005Dh, 20000000h 80448562h
```

I looked for the cause in what others had written about this number, found a setting in Linux's history that fitted, wrote down the prediction "without this setting ALIVE comes", and was wrong. But before that second start the driver had learned to write down the *whole* report, also the words whose meaning I did not know. The next word was `40D03030h`. Its lower part, `D03030`, is the address of a register, and one that our own driver writes. It has to: to read which radio module is connected, a driver must first set bit 31 there.

Linux does the same. The difference was the order:

| Linux 7.3 | Our driver |
|---|---|
| | resets the card |
| sets the bit, reads the numbers | sets the bit, reads the numbers |
| **resets the card** | |
| starts the firmware | starts the firmware |

With a second reset after the question, ALIVE came. To be sure of the cause, one more start was made that was meant to fail: the same driver, with only this write added again. It failed with the same four words. By the end of the morning it was three failures with the write and three good starts without it.

One part stayed open, and it is worth telling because it shows a false proof. I had read the register back before the good start, found 0, and had noted "the register is 0, as predicted". Later I read it directly after writing the bit: also 0. In this state it does not show what was written to it. Reading something back proves something only if one has seen it read differently.

**What holds elsewhere:** whatever a driver writes in order to find out what a device *is* belongs to the state that the device's firmware will find. Between the question and the start there should be a reset.

## 2. Joining a network

### 2.1 Sending is different from computing

A wrong value in memory can be corrected a moment later. A wrong frame has left the antenna, and everybody near receives it. So the rules for sending were written before the code: only to one access point, the one that a person has chosen; only on the channel where it was heard in the last ten seconds; no question to unknown networks, ever; no unencrypted data after there are keys.

A rule helps only if something enforces it that does not trust the rest. In our driver that is one function. When a frame lies complete in the memory from which the card will fetch it, `sending()` reads it from there again and compares:

```js
if (!goal.limited) no("nobody has said how strongly the card may send");
…
if (!kind) no(`${h(frame[0])} is not in the list of frames`);
if (!same(frame.subarray(4, 10), goal.network))
  no("it is not for the access point that was chosen");
if (!same(frame.subarray(10, 16), ours)) no("it does not come from us");
```

If it refuses, the doorbell is never rung. The code that builds frames can then have a mistake without the neighbours noticing it.

The first line of the excerpt was missing in the first version of the rules. They said to whom, where and when, and nothing about *how strongly*. A laptop's maker measures how much power its antennas may use next to a human body, and puts the result into tables of the laptop's firmware. Linux reads them and passes them on to the card. We found this gap while reading the rules once more before the first frame. Since then no frame goes before the card has accepted a limit. We take the lowest value of the laptop's tables, 13.5 dBm, for everything.

### 2.2 Fifteen steps, each with its opposite

The firmware knows nothing about "joining". It has objects that must be made in the right order, and each refers to earlier ones:

| Step | What the card is told or what is sent |
|---|---|
| ourselves, link, power | who we are, one connection, how much the card may sleep |
| channel, active | a channel, and that our connection uses it |
| strength | the limit for sending |
| hold | stay on this channel for a while, also without traffic |
| access point, ring | the other side, and a ring for frames to it |
| **sign in**, **associate** | the first two frames, and their answers |
| member, ring for data | we are accepted; a ring for data frames |
| **keys**, open | the four messages; from now on data may go |

Each step in the code has a second half that takes it back. Leaving, a failure in the middle, and a lost connection are then the same: the steps that were done are taken back, last one first. There is one exception. The goodbye to the access point has to be sent *before* anything is taken back, because it needs all of it. The first version took the steps back strictly in reverse order and told the card "we are no member" before the goodbye was sent. A step can now have a *farewell* that goes first.

Because of this shape one can also rehearse. `rehearse("active")` goes only through the first five steps, which send nothing. This was the first thing that ran on the laptop, and it stopped at the third step.

### 2.3 Forty bytes that were twenty

The firmware ended with an *assert*, a check that its programmers had written into it. This time the whole report could be read:

| Word | Value | Meaning |
|---|---|---|
| last command | `000E01A9h` | group 01, number A9: how much power the card may save |
| second datum | `28h` | 40 |
| third datum | `14h` | 20 |

Our command had 20 bytes, and the firmware wanted 40. Linux's header has two structures for this command. The one with the plain name is for version 3 of the command; the one with `_v2` in its name is for versions 1 and 2. Our file wants version 1. I had taken the plain name.

Two checks should have caught this. A script compiles Linux's structures and compares each of our 44 layouts with them, byte by byte. It had passed, because it compared with the structure that *I had named*. Our imitation of the card checks the length of each command. It had passed, because it demanded the length that *I had written*. There were two checks, and both got their knowledge from the same decision.

What helps is a source that the mistake has not passed through. Here there were two: the comment behind each structure, which names its versions, and the function with which Linux sends the command, because there somebody had to choose the structure. The script asks both now.

### 2.4 Showing that one knows a password

After two frames the access point has accepted us as a member, and still knows nothing about our right to be there. The password cannot simply be sent. And the access point has something to prove as well, because anybody can put up a radio with the same name.

From the password and the network's name both sides calculate a key of 32 bytes, the *PMK*. The calculation (PBKDF2) repeats itself 4,096 times and takes 217 ms on the laptop. This is intended: whoever has recorded the messages and tries passwords pays the same price for each guess. The PMK never leaves the laptop. For each connection both sides derive fresh keys from it and from two random numbers, the *nonces*:

```mermaid
sequenceDiagram
  participant A as access point
  participant L as laptop
  A->>L: 1: its nonce
  Note over L: fresh keys from PMK and both nonces
  L->>A: 2: our nonce, check sum with a key
  Note over A: the same keys; is the check sum right?
  A->>L: 3: the key for frames to everybody, encrypted, check sum
  Note over L: it knows the password too
  L->>A: 4: check sum
  Note over A,L: from here on all data are encrypted
```

A wrong password looks different from what one expects. Nobody says "wrong password". The access point calculates another check sum than the one in message 2, throws the message away and asks again, once each second. The radio's *acknowledgement* still comes for each of our frames, because it says only that a frame arrived undamaged. After four rounds the driver reports that the password *may* be wrong. It can see the silence, not the reason.

All these calculations were finished before the card sent anything, because they have published results: the examples of three RFCs, and a public recording of a connection whose password everybody may know. What is proved there cannot be the reason when an access point stays silent later.

On the laptop the whole way, with a kept PMK, takes 105 to 126 ms from the first command to "open".

## 3. Data, and three ways to misread a frame

### 3.1 The number in each frame

Each encrypted frame (the method is called *CCMP*) has eight bytes between its head and its contents. Six of them are the *packet number*, which the sender raises by one for each frame:

```text
| head, 24 bytes | PN0 PN1 -- key PN2 PN3 PN4 PN5 | contents, encrypted | check, 8 |
```

It protects against a simple attack. Somebody can record a frame without understanding it and send it again later. It would decrypt correctly. So a receiver remembers the last number for each key and drops each frame whose number is not higher. The card decrypts by itself, but this comparison is the driver's work.

### 3.2 Eight bytes too far

In the first real connection the router's answers did not arrive. The counters said: seven frames refused, because their number was old. There were three plausible explanations, and each suggested another repair. One repair would have "worked" at once: to leave the check out.

Instead the driver learned to write down what it refuses. One more connection of ten seconds was enough. Six different frames all had the number `00080000AAAA`. No counter says 34 billion after one second. Put back into the order of the frame, the bytes are

```text
AA AA .. .. 00 00 08 00
```

and every IPv4 packet in a Wi-Fi frame begins with `AA AA 03 00 00 00 08 00`. The driver had read the beginning of the contents, eight bytes too far.

The card gives a record with each frame, and one field says how long the frame's head is. For an encrypted frame it says 32, because it counts the eight bytes as part of the head. The driver added them once more. Linux has the same field and never uses it. It calculates the length from the first two bytes of the frame. That was the sign, and I had read past it. Our imitation of the card gave encrypted frames as well, more than a hundred of them, and it filled the field with 24, because it was written with the same belief as the driver.

The corrected imitation says 32. With it the *old* driver fails and prints exactly the number from the laptop, `00080000AAAA`. This was the proof of the cause, before the laptop joined again.

### 3.3 Repeated is not replayed

With the right bytes the check worked, and an address and data came. Later, during big transfers, its counter rose: 412 refused frames beside about 101,000 accepted ones. By the rule that we had written, "0 old numbers", the connection had failed.

The driver keeps the first 32 frames that it refuses. All 32 had the *retry bit* set, and the same packet number as the frame before. Two of them, 6 ms apart, had the same sequence number.

A radio sends a frame, waits for the acknowledgement and, if none comes, sends the same frame again. If the *acknowledgement* was what got lost, the receiver has the frame twice. The second copy is the same encrypted frame, so it has the same packet number. Nobody has recorded anything.

So there are two reasons for the same observation, and they need different treatment:

| | Repeated by the sender | Replayed by somebody |
|---|---|---|
| packet number | the same as before | the same, or older |
| retry bit | set | whatever the attacker likes |
| sequence number | that of the last frame of this class | probably another |
| what to do | drop it, count it as normal | drop it, count it as an alarm |

Linux makes this distinction in `iwl_mvm_is_dup()`, before it looks at the packet number, and our driver now does it the same way:

```js
if (mine && b[1] & AGAIN && serials.get(line) === serial)
  return void count.twice++;         // the access point has repeated it
if (last && !larger(f.number, last)) {
  count.old++;                       // somebody else may have
```

Both are dropped in any case. An attacker who sets the retry bit gains nothing. What changes is the meaning of the alarm: it can be zero again in normal life, and only then does somebody look when it is not. The evidence is a sample: 32 of the 412 were looked at, all from the first 44 seconds.

### 3.4 What is not for us

A fourth misreading was one of our own making. While joined and idle, the laptop's processor was interrupted about a hundred times a second. We had asked the card for the beacons of all networks, which a scan needs and a member does not. One bit less in a filter, and it was 9.7 interrupts a second: the beacons of our own access point, one every 102.4 ms. An option that only saves work shows no error when it is wrong. It was found by counting the frames by kind and by the reason for which they were passed on.

## 4. Two links, one laptop

### 4.1 Which way out

For the kernel, the radio is a second network interface beside the cable. Its driver is a program: `net.attach("wifi", address, send)` makes the interface, and frames go back and forth in groups, because each question to the kernel costs a change between program and kernel.

At first the new interface could only answer. An answer leaves through the interface through which the question came. But whatever began on the laptop left through the cable, by a rule that I had written to protect the log. On the first evening without the cable, a web page on the laptop could be read from outside, and the browser on the laptop found no name server.

Now one function chooses for everything that begins here: an interface in whose own network the goal lies; otherwise the preferred one; otherwise the first with an address. This is what a routing table would say for two links and no routes set by hand.

An open TCP connection cannot change its link. The other side knows it by two addresses and two ports, and over Wi-Fi the laptop has another address. If the cable goes while Wi-Fi is there, the connection waits three seconds, because somebody may only be moving a plug, and then it ends with an error, so that the program can begin again.

### 4.2 A bit that did no harm on a cable

Of the 7.7 seconds that the first kernel over Wi-Fi needed, 2.2 were spent on getting an address. Two of the four messages of DHCP had been sent twice, one second apart each time.

A DHCP client may set a bit called BROADCAST: "send your answers to everybody, because I cannot receive anything for me yet". We had set it. On a cable it costs nothing. On Wi-Fi a frame to *one* station is acknowledged and repeated if necessary; a frame to *everybody* is acknowledged by nobody, and when it is lost, it is lost. RFC 2131, section 4.1, says that a client that can receive such answers should clear the bit. With the bit cleared, the next three kernels had their address after 15, 20 and 17 ms. This fits the explanation and does not prove it, because one kernel had also been lucky with the bit set.

### 4.3 Staying

A connection ends in many ways: the router sends us away, or is silent; flight mode; a new kernel; a sleep. In the service all of them lead to one state, "the card is ready and in no network". So there is one place that decides about joining again. It asks what the person wanted last (joined by hand, or left by hand), waits 1, 2, 5, 15, 60 and then 300 seconds between attempts, and listens before it sends.

The pauses were needed on the first evening. After six switches of flight mode within 25 seconds, two attempts failed after the access point had accepted us. The third attempt, after five seconds, worked. The log said that the access point "has not begun with the keys". That was what the waiting part of the driver had missed, and not necessarily what had happened: the same words appeared when the access point had sent us away meanwhile. The driver now says which of the two it was, with the number that the access point gives as its reason. A refused password ends the attempts at once, because a repetition cannot change that answer.

After flight mode the laptop is back in the network after 2.1 seconds. After a change of the kernel nobody types anything.

### 4.4 After a sleep, and after a card that has stopped

In the sleep state S3 the memory keeps its power and the Wi-Fi card does not. Glimmung's kernel begins anew after S3, with the same image in the same memory. For the card such a sleep is a start like every other: it has no program, gets both files, and the service joins the network of last time.

Reading that path step by step, and asking at each step what happens if it fails, showed one state without an exit. When the card stops with an error, or does not start, the service is `stuck`. Nothing happened after that until a person pressed a button on a web page, and that page comes over the network that is gone. With a cable this had been a nuisance that nobody noticed.

The service now resets the card and starts it again by itself, 5, 60 and 300 s after the stop, and then waits for a person. It does so only if somebody has joined by hand and flight mode is off. The number of attempts is limited because a card that fails at the same place each time would otherwise start and stop without end. The three times are guesses; no card has needed them here yet.

This was tested without the laptop: the real services with a real SQLite database, against an imitated card and an imitated access point. The test goes through a sleep, a network that is away when the laptop wakes, a card that starts only at the second attempt, and one that never starts. The first version of that test stood still after the first stop. The imitated card had kept the queues of the session before. A real card loses them with the reset.

### 4.5 Resting between two beacons

A joined card that transfers nothing costs 1.15 W more than one that is ready and in no network. A part of it has probably gone since the card no longer passes on foreign beacons (3.4); nobody has measured it since.

802.11 has a rule for resting. The member says with one bit in an empty frame that it rests. The access point then keeps the member's frames and names it in the list that each beacon carries. The member wakes for the beacons only. On this card the firmware carries this out, and the driver sends permission: 40 bytes with, among others, the time without a frame after which it may rest, 100 ms in each direction in Linux. A transfer is therefore not slowed down. The first frame after a pause waits for the next beacon.

Two further savings change what the driver can know:

| Saving | What the driver loses | What takes its place |
|---|---|---|
| the card keeps our network's own beacons to itself while nothing in them changes | it can no longer count beacons to see whether the network is there | the card reports missing beacons; after 30 s without any frame the driver asks |
| one of two receivers is off until something comes | two streams cannot be received at that moment | the access point is told first; it asks before it sends two streams |

The order matters in the second case. *Tell, wait for the acknowledgement, switch off*; and on the way back *switch on, then tell*. In any other order the access point may send two streams while one receiver listens, and those frames are lost.

All of it is compared with Linux's structures field by field, and off until somebody switches it on. A shorter form had lost a few of a hundred pings on 25 December. Four settings that Linux sends were missing in it. Whether that was the reason is not known. With them no ping was lost.

On 26 December each state was measured twice, for a minute, in one order and then in the opposite one:

| State | laptop | processor's package | interrupts a second | a ping from outside, middle |
|---|---|---|---|---|
| in no network | 14.94 W | 5.28 W | 0 | |
| joined, nothing saved | 15.69 W | 5.49 W | 81 | 4 ms |
| without the neighbours' beacons | 15.32 W | 5.30 W | 9.9 | 5 ms |
| and resting between beacons | **14.70 W** | 5.26 W | 8.3 | 66 ms |
| and without our own beacons | 14.64 W | 5.23 W | 0.4 | 70 ms |
| and with one receiver | 14.63 W | 5.23 W | 0.3 | 67 ms |

Resting saves 0.63 W, 4 % of what the laptop takes with a lit screen. The processor's own meter shows nothing of it: the card takes less. The two further savings bring no watts that this meter sees, although the last interrupts disappear. Twenty times fewer interrupts and not one measurable watt: a count of events is no measure of energy. So the driver keeps its own beacons and its second receiver.

The price is time. A packet that comes from outside after a pause waits until the card listens again, 66 ms in the middle and 0.37 s in the worst of 600 cases.

## 5. A kernel by radio

### 5.1 The way there

`bench.py kernel` on the development machine sends the file in pieces of 2 MB to the laptop's own web server, then a checksum over all of it, then the request to start it. The old kernel looks at the file before it ends anything: is it a program for this processor, does it fit, does it carry our mark? If not, it says so and goes on. If yes, it answers, waits 0.3 s so that the answer can leave, sends the goodbye to the access point, and hands the machine over.

| Kernel over Wi-Fi | Answers after |
|---|---|
| the first | 7.7 s (2.2 s for the address) |
| the second and third | 5.8 s, 5.9 s |
| the fourth | 7.7 s (it missed the one beacon that it had listened for) |

The fourth led to another small repair. The new kernel listens on the channel where the network was last heard, for a little longer than one beacon interval. If that one beacon is lost, it hears nobody. It now listens up to three times before it gives up.

### 5.2 The way back

With the cable there was always a second way to the machine. Without it, a kernel whose Wi-Fi does not work is a kernel that nobody can reach. Three things together take care of that.

*What is on the memory card is good.* A kernel is kept on the card only when somebody asks for it, and only after it has run for a minute. The one before stays beside it.

*The loader counts.* At a cold start it notes which kernel it starts, and the kernel deletes the note after a minute. If the loader finds the note for the second time, it takes the older kernel. Somebody can therefore reach the older kernel with nothing but the power button.

*The kernel goes back by itself.* This is for the time when nobody is near. Three minutes after its start, a kernel that came by a handover asks whether it has an address. If not, it hands over to the kernel on the card. The hard part is to know when *not* to do it:

| It stays, because | Why |
|---|---|
| the setting is off | a person has decided |
| the loader has started it | the loader's count is responsible |
| it did not come as a new kernel | also the case for the kernel that has just come back this way, so it happens once |
| the kernel before had no network either | the new kernel is not the cause |
| flight mode is on | no network is what was asked for |
| somebody has left the network by hand | the same |

One distinction is easy to miss. A refused password and a person who has pressed "leave" both switch off joining by itself. But a refused password can be the fault of the new kernel, for example of a mistake in its cryptography. So the service keeps the two apart, and only the second is a reason to stay.

If the router is switched off for everybody, a new kernel goes back as well. It cannot know the difference. That costs one unnecessary change of the kernel and no more.

In the simulator, with the virtual cable pulled out, the card's kernel took over 183 seconds after the new one had started, said why it was running, repeated the last lines of its predecessor's log, and stayed.

On the laptop we gave the order to be without a network, and shortened the three minutes to ten seconds. Nobody touched the machine:

| Time | What happened |
|---|---|
| 0 s | a new kernel runs, received by radio; the line `alone(10)` answers "in 10 s the kernel on the card takes over" |
| 10 s | the log says `no network: the kernel on the card … takes over` |
| 15 s | the kernel from the card answers over Wi-Fi, gives the reason "no network after the start", and all its services run |

After that the new kernel came once more by radio, ran for its minute and was kept on the card. This shows the handover from the card and the joining after it. It does not show the three minutes with a network that is really gone. That has run in the simulator only.

## 6. How fast it is

The connection uses the oldest kind of data frame for its band: one frame, one acknowledgement, at most 54 Mbit/s on the air. Measured from the development machine, which is on the same Wi-Fi, so that each byte uses the air twice:

| | Contents, first driver | Programs | Contents, now | Programs | of these, the Wi-Fi driver |
|---|---|---|---|---|---|
| to the laptop, 1 connection | 12.9 Mbit/s | 38 % | 13.2 Mbit/s | 21 % | 16 % |
| to the laptop, 8 connections | 12.8 Mbit/s | 44 % | 12.2 Mbit/s | 22 % | 17 % |
| from the laptop, 1 connection | 10.1 Mbit/s | 45 % | 9.4 Mbit/s | 20 % | 16 % |
| from the laptop, 8 connections | 10.3 Mbit/s | 45 % | 10.5 Mbit/s | 20 % | 17 % |

One run each. "Now" is the driver with the faster frame code described below, and with packets of 1500 bytes. The programs need half of the processor time that they needed before, and the speed is the same. The differences of up to 0.7 Mbit/s go in both directions and are within what one run can say. That is the plainest proof that the processor was not the limit. The air is: about one in ten of the frames that arrived at the highest speed carried the retry bit.

The numbers of this table are for two ways through one air. With the other computer on a cable, the same kind of frame brought 14 to 15 Mbit/s in each direction (one run, 26 December).

The first two columns have a history. Their first version showed a negative share for the kernel. I explained it with a guess: programs run on other processors at the same time, so our JavaScript must be what limits the speed. I passed this on as a fact. It was wrong. Programs run on one processor in this kernel. The script had divided the times by the kernel's own time instead of the time that had passed. Divided correctly, the processor rested half of the time. A negative share is a statement about the script.

Why not simply send faster? One full frame at 54 Mbit/s needs this much time on the air (calculated):

```text
wait 34 + 67.5    begin 20 + data 232    pause 16    acknowledgement 28    = 397 µs
```

Only 232 of the 397 µs carry data. A signal ten times as dense would shorten these 232 and nothing else, and the result would be less than three times as fast. So several frames have to go in *one* transmission, with one answer that has a bit for each of them. That is what 802.11n and ac brought: aggregation, block acknowledgements, and a receiver that has to sort, because a repeated frame now arrives after later ones. It also changes section 3: the packet number may only be compared after the sorting, or every sorted-out frame looks like a replayed one.

At a higher speed our own code would have become the limit, at about 34 Mbit/s if one simply extrapolates. The cause was a convenience. Each message of the card is described once, as a list of fields, and a general function read the bytes by walking through that list, for every frame. Now the driver makes a specialised function from each description, once:

| In the simulator, per frame | Before | After |
|---|---|---|
| reading a received frame's record | 136 µs | 5 to 18 µs |
| the whole received frame | 779 µs | 15 to 38 µs |
| writing the command to send | 74 µs | 8 to 10 µs |

A test compares both forms for 41 descriptions, with valid and with invalid values.

On the laptop the gain is real and much smaller. At 13.2 Mbit/s 1,130 full frames arrive in a second, and the driver takes 16 % of it: 141 µs for each frame that arrives, including TCP's confirmations that go the other way, the interrupts, and the calls into the kernel. The table above has only the parts that were made faster. What is left is the rest. By the same simple extrapolation the whole kernel would be busy at 46 Mbit/s. That is a rough number, because a processor that is mostly idle does not run at its full speed. But it says that a faster way of sending will need frames to be handled in groups as well.

### 6.1 What waits behind a file

The pieces that TCP has sent and that nobody has confirmed yet are on the way. Linux, as the sender, raised their number until 423,000 bytes were on the way. At 13.2 Mbit/s these take 0.26 s to pass. Whatever uses the same queue has to wait behind them. To find the queue, three pings ran beside the file. One was marked as voice: a Wi-Fi sender has a queue for each of four classes and lets voice pass before the normal one.

| Median of 45 pings, ms | laptop | laptop, as voice | router |
|---|---|---|---|
| nothing else | 5.6 | 5.5 | 2.8 |
| a file to the laptop | 161 | 23 | 19 |
| a file from the laptop | 124 | 119 | 9 |

What each answer would mean was written down before the run. Towards the laptop only the normal ping waits, so the queue stands in the access point, in front of its slowest way. From the laptop the mark does not help: the queue is ours, which has no classes. In our kernel, the driver and the card up to 124 frames can wait, and at this speed they take up to 0.14 s.

The receiver could shorten the first queue by allowing fewer bytes on the way. That has a price here. With 44,000 bytes on the way the ping fell to 31 ms, and the speed fell by 22 %. The second queue is ours to repair. The plan is to give the card 10 ms of frames, counted at the present speed, and not a fixed number.

### 6.2 A faster kind that was slower

The code for 802.11ac with block acknowledgements first existed on a branch, tested against the imitation of the card. On the laptop it joined at once, lost nothing, and brought 8 Mbit/s where the old kind brings 15. The other computer is on a cable from here on, so a byte uses the air once.

The sender of a frame chooses its speed among numbered *steps*. Towards the laptop the sender is the access point, so our driver could only look at the result: the steps 0 and 1, the two slowest, 14 Mbit/s on the air, with a strong signal and few repeated frames. Groups held 4 to 5 frames. That was a consequence: one transmission may last about 5.5 ms, and at 14.4 Mbit/s these are 9,900 bytes, six packets.

What holds a sender at its slowest steps? Its choice depends on what the receiver said about itself when it joined. This access point uses a channel of 80 MHz, and our driver listens to 20 MHz of it. The request to join has an element for each kind of Wi-Fi:

| Element | What it can say about the width | What we said |
|---|---|---|
| 45, for 802.11n | "20 MHz only", or 20 and 40 | 20 MHz only |
| 191, for 802.11ac | one of three values, each of which includes 80 MHz | the one for 80 |

Element 191 has no value for "20 MHz only". Linux does not offer 802.11ac on such a connection at all (`net/mac80211/mlme.c`, line 6587 in version 7.3). There is a second way: element 199, *operating mode notification*, one byte with the width and the number of streams. With it, and without a bit that claimed a short pause for frames of 80 MHz, the next run brought this:

| Towards the laptop, one run | On the air | Frames in a group | TCP |
|---|---|---|---|
| the old kind | 53 Mbit/s | 1 | 15.0 Mbit/s |
| 802.11ac, element 191 alone (the run before) | 14 | 4.4 to 4.6 | 8.2, 8.3 |
| 802.11n, "20 MHz only" | 141, 142 | 14 to 15 | 55.1, 57.9 |
| 802.11ac with element 199 | 170, 172 | 16 to 18 | 62.1, 65.8 |

What the access point did before is a guess: it may have sent wide frames that nobody heard, and gone down until it tried narrow ones. No counter on our side shows a frame that was too wide for our receiver.

### 6.3 A list that was long enough to work

From the laptop nothing changed: 13 Mbit/s, every frame alone. A sender needs an agreement with the receiver before it may send in groups. With this firmware the driver does not ask for it; the firmware does, when it wants to. It never wanted to, and it did not say so.

What we give to the card was compared with Linux field by field. One difference was left. The card takes our frames from a ring, a list in memory that is used again from the beginning. Ours had 128 places. Linux names two minimums for this family of cards: 128 for any ring, and 1,024 for a ring "used for aggregation" (`iwl-config.h`, lines 168 to 170; `cfg/ax210.c`, lines 57 and 59). We had read the first.

Only the ring was made longer. The rule stood before the run: more frames in groups than alone, and the ring was the reason; otherwise not.

| From the laptop, 802.11ac | Alone / in groups | Frames in a second | Each on its way | TCP |
|---|---|---|---|---|
| 128 places | all alone | 1,031 | 28.4 ms | 13.0 Mbit/s |
| 1,024 places | about 50 / 28,000 | 5,314 to 5,726 | 4.5 to 5.0 ms | 67.0, 71.2, 72.4 |

Three files of 7 MB arrived with the right checksum in each direction. Linux itself gives only 256 places when the access point does not speak 802.11ax. Whether 256 are enough here has not been tried, and why the firmware wants more than 128 is not known.

The memory hardly grows. Only the list has to be long; the frames themselves need room for as many as are on their way at one time.

**What the same run corrected.** The way to the laptop rose too, to 78.4, 94.2 and 97.0 Mbit/s, because TCP's confirmations now travel in groups. That had been predicted. A second prediction was wrong: the time there and back should have fallen below 60 ms, and it was still 155 to 183. Our confirmations need about 20 ms of it. The rest most likely waits in the access point, as section 6.1 found for this direction with the old kind.

The wrong prediction came from a wrong inference. TCP may have 2,000,000 bytes on the way, and these divided by the time there and back gave the measured speed. So I took the window for the limit. But when a sender always fills its window, this division gives the speed in any case, whatever holds the bytes up. The equation is true and says nothing about the cause.

**The processor.** In one-by-one sending each frame cost our driver 152 µs. In groups it costs 66: the interrupt, the card's answer and the waking of the program are shared. The driver then takes 38 % of one processor, which rests for 55 % of the time. The extrapolation in section 6, a full processor at 46 Mbit/s, was wrong for the same reason. It multiplied the price of a frame that comes alone.

### 6.4 Which kind a connection begins with

802.11ac, since the morning of 26 December. Until then every start began with the old kind, and two tests had to come first. The first was an hour with 802.11ac: one connection, 185 looks at it, none of our 667 frames lost. But the laptop's traffic went over its cable, and in the whole hour the radio carried 1,455 frames in both directions. At full speed that is a fifth of a second. The hour shows that the connection stays. It does not show that it carries a load, and the rules written for it had not asked for one. The access point did not change the group key in this time.

So the next test was ten minutes under full load, with the rules fixed before it: one connection, no refused frame, the last third as fast as the first within 20 %, and at most 0.1 MB more memory after the first seconds. Five million frames went through, at 106 Mbit/s to the laptop and 77 from it. The connection held, none of the frames for us was missing, and 0.18 % of ours were lost. The rule for the memory failed: 0.65 MB more. So the old kind stayed the usual one.

The number behind that rule was the wrong one. The JavaScript engine puts small things of one size together in blocks of 4 KB and gives a block back only when nothing in it is used any more. What a program *holds* is therefore what it *needs* and the empty places beside it. The kernel could only say the first. In the same engine on another computer, with the imitated card, both can be counted. What the driver needs rises by 1.1 to 1.2 MB when each of the 1,024 places of the ring has been used once, and then it stays, over 20,000 frames and over ten quiet minutes. So the driver has no leak there. The rest of the 0.65 MB were most likely empty places. The kernel of that run could not say it. The next one could: under load its empty places grew from 0.59 MB to as much as 1.26, while what it needed stayed the same. In the imitation they grow by 0.1 MB only, so it shows less of this disorder than the laptop has.

Counting also showed waste. For each place of the ring the driver kept four small objects, and three of them described memory that repeats every 128 places. With 128 notes it needs 1 MB less. The kernel now says what is needed for every service, and the new rule asks for that: over four minutes of load, the last third of the readings may be at most 0.3 MB above the first. One byte lost for each frame would be 1.3 MB. The failed rule stays failed; only a new run could pass the new one.

That run has taken place and has passed. In four minutes 2.3 million frames went through, at 115 Mbit/s to the laptop and 95 from it. The driver needed 2.831 MB after the first turn and 2.835 MB after the last of 28; between the first and the last third it grew by 0.006 MB. 560 of 982,000 frames of ours were lost, none for us was missing, and the six files sent afterwards were right. The higher speed from the laptop has a second reason: the card may now have 64 of our frames at one time instead of 32, which gave 20 % more in a run that compared both.

So 802.11ac is the usual kind since then: every start asks for it. On the laptop it came by itself each time that was tried: after a start, one second after flight mode, and two seconds after the first answer of a kernel that had come by radio, 6.3 MB in 0.9 s. That is one run with one event of each kind; that every start does it is a conclusion from the code. One failure is enough to bring back the old kind, and it stays until somebody asks again: 802.11ac cannot join where the old kind can, the router does not answer for ten seconds, the connection ends within a minute, or for the third time in half an hour, or the card stops. Wi-Fi may be the only way to this laptop, so a second try with the way that has just failed is worth less than a slow connection. These ways back have run against the imitation only.

### 6.5 A channel four times as wide

A signal of 802.11ac consists of many carriers that carry data at the same time: 52 in 20 MHz, 234 in 80 MHz. With two streams that makes 173.3 and 866.7 Mbit/s for a single frame. Before the first frame of that width three things have to be known.

**Where the channel lies.** The access point says it in element 192 of its beacons, five bytes. In `01 9b 00 00 00` the first byte means 80 MHz, and `9Bh` = 155 is the number of the middle. Channel numbers count in steps of 5 MHz, so the four parts are at -6, -2, +2 and +6: 149, 153, 157 and 161.

**Which part is the main one.** Beacons and slow frames use only one of the four. The firmware has to know it, and counts the parts from the lowest to the highest as 1, 0, 4 and 5: two bits for the distance from the middle, and bit 2 for "above the middle" (`iwl_mvm_get_ctrl_pos()` in Linux 7.3).

**Whether it is allowed.** The card has a list of channels for the country. The driver takes 80 MHz only if all four parts are on it, all have the mark for 80 MHz, and none may be used by a radar. The same function is asked twice, before joining and again when the order for the channel goes to the card. A mistake in the code between the two cannot open a wider channel.

The measurement compares 80 MHz with 20 MHz before and after it in the same run, with a computer on a cable at the other end. The limits, 1.5 and 1.3 times, had been written down before.

| Middle of the turns | To the laptop | From the laptop |
|---|---|---|
| 20 MHz, six turns | 106.3 Mbit/s | 82.7 Mbit/s |
| 80 MHz, three turns | 310.3 | 168.9 |
| a single frame on the air, with 80 MHz | 571 to 599 | 676 to 809 |
| the processor rests, with 80 MHz | 7 to 8 % | 21 to 26 % |
| expected by calculation | about 250 | about 180 |

*Why not five times as fast?* To the laptop, the processor is the limit. 26,700 frames arrive in a second, and each takes 35 µs, of which 31 belong to the driver in JavaScript. That fills 92.7 % of the time.

*Why was the calculation wrong by a fifth?* It took the price of a frame from a run at 97 Mbit/s, 46 µs, and assumed that it stays the same. A frame becomes cheaper when more of them come. The cause is not the size of the groups on the air, which stayed at 46 to 50 frames. A straight line through one measured point is a first guess and no prediction.

*And from the laptop?* The processor rests for a quarter of the time, and the air is taken for about 40 %. On average 38 frames are under way, of 64 that may be. What they wait for is unknown.

80 MHz is not yet what a connection begins with. Ten minutes of load come first (6.6), because the card's 256 empty buffers last for only 9.6 ms at this speed, and then a day of use. In that day one question needs a person: whether the pointer still follows the hand while the driver takes 83 % of the first processor.

The way back works in steps, because three things can be on trial at the same time and a silent router does not say which was wrong. Each failure takes back one, the newest first: the additional resting, then the width, then 802.11ac. It notices a connection that dies. It does not notice one that is only slower, and at a weak place 80 MHz may be slower, since the noise that a receiver hears grows with the width.

### 6.6 One place for two frames

The ten minutes under load had five rules, written before the run. The first run met those for the speed, the losses and the files: 281 Mbit/s to the laptop, 154 from it, the last third as fast as the first. It broke the rule that no frame may be refused as old. 129 of 7.0 million were.

Two parts of the driver decide about a received frame, one after the other. The first puts frames into order. A sender packs many of them into one transmission, and only the damaged ones are sent again, so they arrive in another order than they were sent. The driver keeps a *window* of 64 places. A frame with the number *n* waits in place *n* mod 64 until all before it have come. The second part is the check of 3.1: the packet number of the encryption must be higher than the last one that was accepted.

A frame may also never come. After some attempts the sender gives it up, and goes on. Take the case in which frame 100 is given up, and 101 to 163 wait for it:

```text
frame     100   101  102  ...  163
arrives   no    yes  yes       yes
place     36    37   38        35

now comes 164:  164 mod 64 = 36
```

Frame 164 has the place of frame 100. That is allowed, because with 164 the window has moved on, and nobody waits for 100 any more. But the order of two steps matters. Our driver did this, in short:

```js
places[n % 64] = frame;                    // 1. put it away
if (before(next, from)) release(from);     // 2. let out what is behind the window
```

Step 2 starts at 100, looks into place 36, finds a frame there and gives it out. It is 164. Then come 101 to 163, all of them with a lower packet number than 164. The check behind the window refuses each, 63 good frames for one that was lost on the air. With the two lines exchanged, step 2 finds place 36 empty and gives out 101 to 163, and only then 164 is put away. Linux has this order in `ieee80211_sta_manage_reorder_buf()` (`net/mac80211/rx.c`, version 7.3).

*Why had no test found it?* There was a test with a frame that never comes. Its imitated access point always said that it gives up, with a frame made for this purpose, a BlockAck request. Then the window moves before the next frame arrives, and the mistake does no harm. The case without this message was missing in the imitation, because it was missing in our understanding.

*Why had nobody noticed it?* Because nothing was damaged. TCP misses a segment and asks for it again, so all files arrived with the right checksum, only a little later. A counter that must be 0, and a rule that says so, was the only trace.

A new test on a desk computer has a sender, a card with a window of its own, our window and the check. For one gap of ten frames with 54 behind it, the old order refuses all 54, and the new one none. In 40,000 frames with losses and repetitions it is 2,308 and 0.

Then the ten minutes ran again on the laptop, with this result:

| | First run | Second run |
|---|---|---|
| refused as old | 129 | 0 of 7.2 million |
| given up by the access point | 16 | 0 |
| to the laptop, middle of 70 turns | 281.4 Mbit/s | 284.6 Mbit/s |
| from the laptop | 153.6 Mbit/s | 152.6 Mbit/s |
| more memory needed at the end | 0.01 MB | 0.04 MB |

All rules are met. The second line of the table limits what this proves. In these ten minutes the access point gave no frame up, so there was no gap, and the old order would have refused none either. Three statements have to be kept apart. The old order is wrong; that is certain, because one can calculate it. The new order does its work at full speed, and with an invented gap on the laptop itself; that is measured. That the 129 frames were lost in this way fits all counters, and is not shown: it needs a run with frames given up and none refused. The program that watches a whole day writes both numbers down.

The rule had been "none refused, *with frames missing*". Without the second half, which was written down before the run, a 0 would have looked like a proof.

### 6.7 What a wide channel costs while nobody uses it

A laptop is joined and idle for most of the day. If the card's receivers need more current when they listen to 80 MHz, that is paid all day long, and the few fast minutes do not make up for it. So one question stands between "it works" and "it is the usual way": how many watts more, at rest?

The answer that matters is small. The laptop takes about 15 W with a lit screen, and 1 % of that, 0.15 W, was fixed as the limit before the run. Differences of this size disappear in slow changes: the machine gets warmer, a clock is drawn anew. The order of the measurements takes care of that. One minute of rest with each width, in the order 20, 80, 80, 20, 20, 80, 80, 20. Each pair of neighbours gives one difference, and a change that goes on evenly raises one pair and lowers the next.

A change that comes *at once* is another matter, and one came:

| Minute of rest | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| width, MHz | 20 | 80 | 80 | 20 | 20 | 80 | 80 | 20 |
| laptop, W | 14.59 | 14.63 | 15.18 | 15.57 | 15.49 | 15.44 | 15.42 | 15.35 |
| the processor rests, % | 97 | 97 | 97, then 92 | 92 | 92 | 92 | 92 | 92 |

In the middle of the third minute something began to work and went on until the end. It was very probably our own screensaver, which begins five minutes after the last key and paints for nobody. It costs some 0.85 W, almost six times the limit.

The four differences are +0.05, −0.39, −0.05 and +0.07 W. The second one lies across the step. Taken together they give −0.08 ± 0.21 W, and the rule is met. Without the second pair they give **+0.02 ± 0.07 W**, and it is met more clearly. So the wide channel costs nothing at rest that this meter can see. The −0.39 W would have been easy to report as a saving.

For the same data 80 MHz is cheaper: 36.1 J more than rest for 100 MB to the laptop, against 39.5 with 20 MHz, and 65.3 against 74.4 from it. The processor works harder, for a shorter time.

The program that measures now switches the screensaver off before each minute, and prints the three programs that worked most. The number that had shown the fault, how much the processor rests, was already on each line. It had been written down for another reason.

## 7. What the imitation can and cannot do

The imitation of the card and of an access point has, with its tests, about 2,000 lines. It runs on the development machine in seconds, needs no radio, and can do what no real access point does on request: be silent, repeat message 3, refuse a password after a good connection. Without it the driver would not exist.

It has let three mistakes pass, and in the same way each time:

| Mistake | What the imitation did | Which source knew better |
|---|---|---|
| no reset after the question (1.3) | accepted our order of steps | the fourth word of the card's report |
| 20 bytes instead of 40 (2.3) | demanded 20 | the function of Linux that sends the command |
| eight bytes too far (3.2) | filled a field as we understood it | the bytes of a refused frame |

Section 6 adds two of another kind. The imitation read element 191 as we had written it, and it sent groups from a ring of 128 places. In both the driver was correct by its own understanding, and only slow. The imitation has no opinion about speed.

The scripts that judge the real laptop have the same weakness. The first run of the test for "by itself" reported that nobody answered. The laptop had answered some forty times, with `SyntaxError: unexpected end of string`. The question was JavaScript inside a Python text, Python had replaced `\n` by a real line break, and the script counted every answer that it could not read as silence. It had been tried before with an invented laptop, which gave prepared answers and never read the question. A test of a distant machine has three results: right, wrong, and "could not ask". The script now stops with the machine's own words in the third case, and each question is put once to a real kernel in the simulator before it goes to the laptop.

Later the invented laptops were made to collect the questions, and node reads each one without running it. A question that is wrong on purpose shows that this check can fail.

A test can also be weak because the imitation is too generous. The imitated access point changed the group key, and the test passed. But the imitated card opened every encrypted frame, whichever keys it had been given, and frames to everybody did not carry the number of their key. A driver that stored the new key under the wrong number would have passed as well. The imitated card now opens a frame only with a key that it holds.

The conclusion is not to test less against it. It is to know what such a test shows: that the code does what its author means. Whether the author is right needs a source that the author has not written. In practice three habits came out of this:

1. **Correct the imitation before the driver.** The old driver has to fail with it, and in the same way as on the real card. Then the cause is known and not only gone.
2. **Write down what was refused or not understood.** A counter says that something happened. The number `00080000AAAA` said what.
3. **Predict before each run on the real machine.** The prediction of section 1.3 was wrong, and because it was written down, no excuse could keep the wrong cause alive.

A fourth habit belongs to them since section 6.6: **write down what a good result would have to contain to mean something**, before it is there.

## 8. Known, likely, unknown

- **Measured on the laptop:** the times in sections 1, 2, 4 and 5, the counters in section 3, the speeds and the waiting in section 6, one run each.
- **Calculated, and not seen on the laptop:** that the order of two lines refused the 129 frames of 6.6.
- **Likely, not proved:** that lost answers to everybody caused the slow DHCP; that all 412 refused frames were repetitions like the 32 that were looked at.
- **Shown only without the laptop:** the way back after three minutes with a network that is really gone, a silent router, and the return to the old kind after a failure of 802.11ac.
- **Measured with 802.11ac at 20 MHz, on 26 December 2026:** the tables of 6.2 and 6.3, one run for each row. **Guessed:** what the access point did when it was told the wrong width, and that the bytes now wait there. **Unknown:** what the firmware does with the length of the ring.
- **Unknown:** why the register of section 1.3 reads 0 after it was written; what really leaves the antenna, because no second receiver has listened; why the access point once sent us away 16 ms after it had accepted us.
- **Seen later, with another kernel:** after a transfer with 96,078 frames received, 162 were counted as repeated and none as older than the last one. So the distinction of section 3.3 holds outside the test.
- **Watched for 70 minutes, once a minute:** the laptop was in the network at all 71 looks. The driver's counter `lost`, frames of ours for which the card reported no acknowledgement, stood at 0 after some 2,700 more frames. This is what the driver counts. It says nothing about frames on the air that nobody received, or that had to be sent more than once. Of our access point's beacons about 96 % arrived, and never so few in a row that the driver had to ask whether it is still there.
- **Not seen yet:** a new group key during a connection. None came in these 70 minutes. Whether this access point ever changes it is not known.
- **True for this card only:** the reset between question and start, the field that counts 32, the layouts. **True for every WPA2 network with CCMP:** the four messages, the packet number, the difference between repeated and replayed.

## 9. Next steps

- A shorter queue for what the laptop sends with the old kind: at most 10 ms in the card, and a ping under 30 ms beside a file, for at most 5 % of the speed.
- A day without the cable: the address has to be renewed after 24 hours, and a change of the group key has not been seen yet with either kind. Then joining again after a sleep.
- 80 MHz for a day of use, with a person who watches the pointer while a large file comes, then as the usual width. The watts at rest and a pen beside a file have passed (6.7): 99 of 100 reports of the pen were followed within 0.15 ms, as many as without the file.
- The kernel asks for more time before the lease of its address ends. It runs on the laptop, and the kernel knows its lease of two days there; the question itself, after one day, has been seen in the simulator only.
- Resting between beacons as the usual way: first a transfer with it switched on, to see that it is not slower, and then the same day of use as for 80 MHz.
- WPA3: it is built, compared with the standard's own values and with a recorded connection of other devices, and off after each start. It has not spoken to a real access point.

## Related

- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]], section 14: who keeps the firmware's files
- [[PROJECT REPORT - F12-OS - What a received byte costs a small kernel]]: the same kernel with a cable, at 932 Mbit/s
- [[PROJECT REPORT - F12-OS - Who answers when a host asks a Bluetooth radio]]: the other radio on the same card

In the repository: ticket `F12-WIFI` with six design documents, the drivers in `book/kern/devloop/js/drivers/`, the service in `js/services/wifi/`, the logs in `notes/hw-runs/`. Sources outside: Linux 7.3, `drivers/net/wireless/intel/iwlwifi`; RFC 2131, 2202, 3394 and 6070.
