---
title: "F12-OS: What a listener must not learn from a proof"
aliases:
  - F12-WIFI report, WPA3
  - SAE from JavaScript
  - Protected management frames
tags:
  - project
  - operating-systems
  - wifi
  - cryptography
  - security
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a listener must not learn from a proof

Glimmung is a small operating system for the Framework Laptop 12. Its drivers are written in JavaScript. Since the morning of 26 December 2026 its Wi-Fi driver can join a network with WPA3, the successor of the method that most home networks use today.

This report is about one question. Two sides know the same password and want to convince each other of that by radio. Everybody nearby hears each byte. What must the messages look like so that a listener learns nothing that helps to find the password? The answer is short, and one can check it with school algebra. More work was in what surrounds it: a time that gave something away although every byte was right, a refusal that has to be ignored and can still be true, and a way back that works against the very thing it protects.

> [!summary]
> - WPA2's proof depends only on the password and on things that are sent in the open. One recording is enough to test guesses for years.
> - WPA3's proof contains two secret random numbers of each side. A guess of the password leaves them unknown, so there is nothing to compare the guess with. Only who takes part in an exchange can test a guess, one for each exchange.
> - Our first version would have told an access point something by the *time* of a correct answer. No test looks at the time of a correct answer unless somebody has thought of it.
> - Protection against forged goodbyes needs a second mechanism, because an access point that has lost its keys can only say so without protection.

**Status.** Built, and **nothing of it has been sent by radio yet.** The calculations agree with the values that the standard prints and with a recorded connection of others. Joining, protection and all ways back were tried with an imitated card and an imitated access point on a desk computer. WPA3 is switched off after each start of the kernel.

## 1. What is wrong with today's proof

With WPA2 the name of the network and the password give a key of 32 bytes, the PMK, by 4,096 rounds of a check sum function. The same two always give the same PMK. When a computer joins, both sides send a random number in the open. Then the computer sends a check sum:

```text
key       = F(PMK, both addresses, both random numbers)
check sum = HMAC(key, the message)
```

Everything here except the PMK can be heard. So a listener takes a guess, calculates a PMK, a key and a check sum, and compares it with the recorded one. The access point is not needed for that and does not notice.

The many rounds make each guess more expensive. They do not change the principle: the recording contains a value that follows from the password and from known things alone.

## 2. A proof with two unknowns

### 2.1 Points

WPA3 calculates with points of the curve P-256: pairs (x, y) of numbers with 256 bits that satisfy one equation modulo a prime. Two points can be added, and the sum is a point again. `n·P` means P added to itself n times. With doubling this takes about 256 steps for the largest n. No fast way back from P and n·P to n is known. This is the only assumption on which the method stands.

There is a number q with q·P = 0 for every point, so the factors are calculated modulo q.

### 2.2 The exchange

The method is called SAE, *simultaneous authentication of equals* (IEEE 802.11-2020, clause 12.4). Both sides turn the password into the same point PWE (section 3). Each side draws two random numbers and sends a *commit*:

```text
rand, mask                              secret, new each time
scalar  = (rand + mask) mod q           sent
element = −(mask · PWE)                 sent

K = rand · (scalar' · PWE + element')   the other side's values have a stroke
```

Substituting shows why both get the same K:

```text
scalar' · PWE + element' = (rand' + mask') · PWE − mask' · PWE = rand' · PWE
K = rand · rand' · PWE
```

Now take the listener's place. They have both scalars, both elements, and a guess of PWE. They need `rand`. The scalar gives them the sum `rand + mask`, one equation with two unknowns. The element would give `mask`, if they could find a factor from two points. They cannot, and so *every* guess of PWE fits what they have heard: for each there are a `rand` and a `mask` that would have led to exactly these messages. The recording does not contain the information that they look for.

After the commits each side sends a *confirm*, a check sum over both commits with a key made from the x of K. Only here a wrong password shows. Whoever took part with a guess has tested this one guess and nothing else.

The PMK also comes from K. So it is new for each connection, and who learns the password later cannot read what was recorded before.

### 2.3 In bytes

This is a commit from a recording that the Wireshark project publishes for its tests:

```text
03 00            method 3, SAE
01 00            step 1, commit
00 00            status 0: the older way to the point
13 00            curve number 19, P-256
13 40 5c f6 …    scalar, 32 bytes
1f 7a a6 50 …    x of the element, 32 bytes
48 b4 81 50 …    y, 32 bytes
```

The four messages about keys that follow keep their form from WPA2, with other functions inside: AES-CMAC for the check sum, and a key derivation with SHA-256.

One of our tests lets our driver finish this recorded connection. It gets the access point's messages and the random number that the recorded computer used in message 2, and has to produce that computer's bytes. This finds a kind of mistake that test values for single functions cannot find, namely right functions that are put together in the wrong way.

## 3. From a password to a point

The older way, *hunting and pecking*, hashes the password, the two addresses and a counter to a number and looks whether the curve has a point with this x. About every second number has one, so on average it succeeds at the second try. How many tries are needed depends on the password. The standard therefore demands at least 40 rounds, whatever happens before. In 2019 Vanhoef and Ronen showed that the time still told enough on real devices to sort out guesses.

The newer way, *hash to element*, uses a formula that gives a point for every number. Two hashes of name and password give two points, and their sum is called PT. For one connection PWE = v·PT, where v is made of the two addresses.

PT does not depend on the addresses, and this has a practical side. It can be calculated once and stored. A stored PT lets its owner into the network, as the stored PMK of WPA2 does, and does not tell the password.

It also has an unpleasant one. An operating system that has stored only the PMK of WPA2 cannot derive PT from it. Before it can use WPA3 it needs the password again. Our service now makes the point whenever somebody types the password, also when it joins with WPA2 this time.

## 4. The time of a correct answer

JavaScript's large numbers are not made for secrets. A division takes longer for some values than for others, and leading zeros are dropped. So before writing the code I made a table of all places where the time of a calculation depends on a secret, and asked for each who could measure it. For the point of the password the table said: nobody by radio, because the point is finished before the first frame is sent.

That was wrong. The formula for K contains the point again:

```text
K = rand · (scalar' · PWE + element')
```

`scalar'` comes from the other side. Whoever plays an access point chooses it, sends a commit, and receives our confirm after the time that `scalar' · PWE` takes. They can do that as often as we try to join, with numbers of their choice.

All tests were green, because all results were right. I found the mistake while writing the function that waits for the commit: its next line was the calculation, and the line after it was the sending.

A cryptographic library in C is written so that the sequence of instructions and memory accesses does not depend on the numbers. That cannot be promised in JavaScript. The remedy is therefore at the place where the time becomes visible. The confirm waits for the next multiple of 100 ms after the commit:

```js
const took = now() - from;
await sleep(100 * Math.ceil(took / 100) - took);
```

The calculation takes 6.4 ms in the kernel's own JavaScript engine (in a simulator, on a desk computer), so all answers leave at 100. The remedy has limits. It protects this one answer, and not against another program on the same machine, which could observe the processor's cache.

The test for this came last, and not by foresight. At the end I planted mistakes in copies of the drivers, one at a time, and looked whether a test noticed. One of the fourteen was to take this waiting out again. **No test noticed it**, on the same day on which I had written about it. The imitated access point now does what an attacker would do: it notes when its commit has gone and when our confirm comes.

The general point: a list of secrets is not enough. For each secret one has to list every *use*, and ask for each use what can be observed after it.

## 5. A refusal that must be ignored and may be true

### 5.1 Forged goodbyes

With WPA2 a frame "goodbye, reason 7" with a copied sender address ends a connection. WPA3 demands *protected management frames*: after the keys are there, goodbyes and agreements between two stations are encrypted like data, and those to everybody carry a check sum made with a third key, the IGTK. An open one is dropped.

An access point that was switched off and on has lost all keys. It hears data of a computer that it does not know, and must tell it. It has no key to encrypt the message with. So the open goodbye that has to be ignored is also the only one that this access point can send.

The two cases cannot be told apart by the frame. They can by a question:

```mermaid
sequenceDiagram
  participant S as laptop
  participant A as access point
  A-->>S: goodbye, open
  Note over S: not believed, counted
  S->>A: SA query with a random number, encrypted
  alt it has our keys
    A->>S: the same number, encrypted
    Note over S: the goodbye was forged: stay
  else it has lost them
    Note over S: no answer for 1,000 ms: join again
  end
```

Our driver repeats the question every 201 ms, as the program hostap does. The question is asked at most once in ten seconds. Otherwise a forger could make the laptop send without end.

### 5.2 The same in the other direction

When the laptop's kernel crashes, it leaves without a goodbye. After its restart it asks to become a member while the access point still has keys for its address. The access point cannot know whether this is the old member or somebody who wants to have it thrown out. It answers with status 30, "come back later", and asks the old connection by an SA query. Nobody answers, and after about a second the next request succeeds. Whoever adds WPA3 to a system and knows only WPA2's statuses will take the 30 for a refusal, and will see it only after a crash.

### 5.3 Cutting a bit out of a beacon

An access point announces in its beacons, which are not protected, whether it knows the newer way to the point. Somebody could forge beacons without that bit, to make a computer use the older way. Therefore the third of the four messages about keys repeats the announcement, now protected by a check sum. The computer compares it with the beacon that it has heard and leaves if they differ. The WPA2 handshake does the same with its announcement of ciphers. Each negotiation in the open needs such a comparison after there are keys.

## 6. A way back that weakens what it protects

The Wi-Fi connection can be the only way to this laptop. So everything new in the driver goes back by itself: if it does not join, if the router falls silent, if the card stops, the older setting is used, and the page says why.

Three new things exist now: WPA3, a channel of 80 MHz, and the faster kind of Wi-Fi. A failure does not say which of them was the reason. The service tries without the newest one first and blames it only if the connection then works. With a wrong password both attempts fail, and nothing is blamed.

For WPA3 this has a price. Whoever disturbs the first frames long enough makes the laptop go back to WPA2, and can record the weaker proof. While we are finding out whether our code works with a real card, the way back is worth more than this protection. Afterwards it has to be removed for each network that was once joined with WPA3. This is written down as a condition for making WPA3 the usual way.

## 7. How it was tested, and what the tests cannot show

| Test | What it can find | What it cannot |
|---|---|---|
| values printed in the standard | a wrong function | wrong use of right functions |
| a recorded connection of others | a wrong composition | everything after the four messages |
| an imitated access point | wrong order, missing cases, no way back | a misreading that both sides share |
| planted mistakes | tests that notice nothing | mistakes that nobody has planted |

The imitated access point uses our own SAE code for its half. If this code had misread the standard, both halves would agree. The first two rows exist for that reason.

Of fourteen planted mistakes the tests noticed eleven at first. Besides the waiting of section 4 nobody saw a driver that ignored how long it should stay away after status 30: the imitated access point had refused once and then accepted, whatever the time was. And nothing would have shown that the point of a forgotten network stays in the table. The three tests are sharper now.

Two failures of tests are worth keeping. The recorded connection seemed to prove our driver wrong. In fact I had noted the wrong key from the list that Wireshark publishes; trying all keys of the list showed one that fitted exactly. And one check reported a mistake where the driver had rightly refused: I had given it the point of the other way. In both cases the first impulse was to look for the fault in the driver.

What only the card can show: whether it encrypts and decrypts the network's own frames when they are ordered as Linux orders them, and whether it accepts the third key.

## 8. The first run, decided before it

Seven rules were fixed before anything is sent. The first asks the driver what the beacons of the network say, and sends nothing. If the network does not offer WPA3, this is the result, and the script ends. The others ask for three of three joinings, ten answers to ten questions about the keys, protected agreements about groups of frames, at least 80 % of WPA2's speed measured just before, and a return to WPA2 by itself after the time is over.

## Working rules

- Ask of a proof what it would look like if the guess were wrong. If a listener can calculate that, the proof tells them the password.
- List every use of a secret, not only every secret. A right answer can tell something by its time.
- When a message must be ignored because it might be forged, build the question that finds out whether it was true.
- Compare after the keys what was agreed before the keys.
- If a check and a program disagree, both are suspects.
- A way back belongs to the trial. Write down when it has to go.

## Related

- [[PROJECT REPORT - F12-OS - What a Wi-Fi driver must know before a laptop can drop its cable]]: the card, joining with WPA2, speed
- [[PROJECT REPORT - F12-OS - Who answers when a host asks a Bluetooth radio]], section 7: the same curve, for pairing with a mouse
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]]

In the repository: ticket `F12-WIFI`, design document 07, the drivers `sae.js`, `wpa.js` and `station.js` in `book/kern/devloop/js/drivers/`. Sources outside: IEEE 802.11-2020, clause 12.4 and annex J.10; RFC 7664; hostap 2.11, `src/common/sae.c` and `wpa_supplicant/sme.c`; Linux 7.3, `net/mac80211/rx.c`; Vanhoef and Ronen, "Dragonblood", 2019.
