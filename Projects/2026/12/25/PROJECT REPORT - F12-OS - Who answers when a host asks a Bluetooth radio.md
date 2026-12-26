---
title: "F12-OS: Who answers when a host asks a Bluetooth radio"
aliases:
  - F12-BLUETOOTH report, firmware and listening
  - HCI over USB from JavaScript
tags:
  - project
  - operating-systems
  - bluetooth
  - usb
  - firmware
  - privacy
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who answers when a host asks a Bluetooth radio

Glimmung is a small kernel for the Framework Laptop 12. It has no code for Bluetooth. In the night to 25 December 2026 a program in JavaScript, about 2,200 lines with its drivers, took the laptop's Bluetooth radio over, gave it its firmware and listened to the devices nearby, without sending anything.

This report follows one command to the radio and its answer back. The command is a wrong one on purpose. The same question got two different answers on the same morning, and to understand why, one has to know which program inside the radio was speaking. After that come three moments in which the order of messages, or their absence, meant something else than it seemed. The last part is about what a listening program should *not* tell.

Pairing with a mouse or a keyboard, which needs sending, is a later piece of work. Section 7, added on 26 December, describes what is built for it. Nothing of it has been sent over the air yet.

> [!summary]
> - A Bluetooth radio is a computer. After a restart of the machine it runs a small boot program that knows a few commands of its maker. Everything else is in a file that the host must send.
> - Commands and answers travel over different USB endpoints. Only the repeated command number joins them, so the driver needs a list of what is under way, and must write on it *before* it sends.
> - A failed USB transfer says that nobody answered three questions. It does not say that the device is broken. Ours had just started its new program.
> - USB promises no order between two endpoints. A later message can arrive first. Whoever waits for it must begin to wait before causing it.
> - What a radio hears says who is near. What may leave the driver was decided before it listened for the first time.

**Status.** Everything here ran on the laptop on 25 December, except where the text says otherwise. The rules for "it works" were written before the first command, fourteen of them. Twelve are met. One needs a person with a phone, the other a comparison under Ubuntu. The code is in a private repository; short excerpts are shown here.

## 1. A command and its answer

### 1.1 The parts

When two Bluetooth devices talk, the answer to a packet normally begins 150 µs after its end. The way between the laptop's processor and the radio is too slow for that. So the radio has a processor and a program, and does by itself what is in such a hurry. The specification calls it the *controller* and our side the *host*. The language between them is *HCI*, the host controller interface.

The host sends *commands*. Each kind has a number, the *opcode*. The controller sends *events*. Most of them answer a command; some come by themselves, such as "I have heard a device".

The radio is a USB device inside the laptop. A USB device has *endpoints*, numbered ends with a stream of packets each:

```mermaid
flowchart LR
  H["host: hci.js"] -- "commands: endpoint 0" --> C["controller:<br/>the radio's program"]
  C -- "events: endpoint 81h,<br/>asked once a millisecond" --> H
  C -- "data, and events of the boot program:<br/>endpoint 82h" --> H
  H -- "data: endpoint 02h" --> C
  style C fill:#d0fa3b
```

On USB a device cannot begin to speak. The laptop's USB controller asks endpoint 81h once a millisecond whether there is something to fetch.

### 1.2 A command that does not exist

Opcode 13FFh belongs to nobody. Its right answer is known before anybody asks, a refusal, so it is a good first test. On the wire:

```text
to endpoint 0       ff 13 00               the opcode, low byte first; nothing follows
from endpoint 81h   0f 04 01 01 ff 13
```

| Byte | Meaning |
|---|---|
| `0f` | the event *Command Status* |
| `04` | four bytes follow |
| `01` | the status; error 1 is "Unknown HCI Command" |
| `01` | so many commands may be under way now |
| `ff 13` | the command that this answers |

The last row carries the whole connection between question and answer. The two came over different endpoints, and nothing in USB joins them. So the driver keeps a list of the commands that are under way and looks up the opcode of each answer.

This decides about the order of two lines in the driver:

```js
// on the list before it goes: its answer can be here before we hear that
// the transfer has ended
underway.push(c);
c.begun = now();
```

The driver learns from one stream that its command has been taken, and from another what the answer is. With the lines in the other order, a quick answer would find no command on the list.

The whole way took 1.18 ms. Most of it is waiting for the next question of the USB controller. Twenty identical commands took between 0.53 and 1.01 ms, nineteen of them between 0.95 and 1.01. Such a number describes the endpoint's interval and not the radio.

The fourth byte is a flow control. The controller says how many commands it will take, and the host may not send more. The number can change with every event, also while a transfer is still running. So only one loop in the driver sends, and it looks at the number again before each command.

## 2. The same question, two answers

Earlier that morning the same radio had answered the same three bytes differently:

```text
0e 04 20 ff 13 01      at 04:48
0f 04 01 01 ff 13      at 06:38
```

`0e` is another event, *Command Complete*. It has the same facts in other places: first the number of commands allowed (20h = 32), then the opcode, then the status. A driver that knows only this form would read the later answer as "you may send one command, and this belongs to command FF01h". It never sent an FF01h, so it would wait for ever. The specification allows both forms and leaves the choice to the maker (Core Specification 7.0, volume 4, part E, section 4.5.1).

The answers differ because two different programs gave them. At 04:48 the radio ran its *boot program*. This program knows a few commands of Intel's, and refuses even the standard question for its version. One of Intel's own commands says which program runs and which file it wants. Here it was `ibt-0040-0041.sfi`, 746,916 bytes.

**What holds elsewhere:** if a device answers in another form than expected, ask first which of its programs is speaking.

## 3. Giving the radio its program

The file contains a key, a signature and 3,016 commands. The driver sends it in 3,013 pieces and waits for an answer to each. Then the radio checks the signature by itself and says by an event whether the file is right. One more command starts the new program.

| | Our second and third loading | Ubuntu's kernel |
|---|---|---|
| 3,013 pieces | 1,645 and 1,672 ms | 1,563 ms, for a newer file |
| from "start" to "I am running" | 16.3 and 16.0 ms | 16.0 ms |

Ubuntu's own line says "1526315 usecs". These are not microseconds: the code divides nanoseconds by 1,024. A number in a log has a unit that somebody has calculated, and this can be checked.

### 3.1 An error that was true, and a conclusion that was not

The first loading ended like this:

```text
state: stuck. 1-10 (class 0xe0): broken: USB Transaction Error
```

All pieces had arrived and the signature was right. At the moment of the start, USB reported an error. The driver decided that the radio was gone, closed everything and reported a broken device. Three minutes later I asked the radio which program it runs. It was the new one. It had been running all the time.

While the radio changes from one program to the other, nobody in it answers on USB. The USB controller asks three times and then reports a *Transaction Error*. This is a true statement about three questions without an answer. "The radio is broken" was an addition of the driver.

Linux adds nothing. In `btusb_intr_complete()` it submits the transfer again after every error, except when it has cancelled it itself. I had read this function for its handling of the bytes, and had not looked at what it does with an error. Our driver now begins again as well, and gives up when the device is gone or when nothing has worked for two seconds. At the second loading there was exactly one such error, and the driver went on after it.

The error uncovered a second mistake. After a failed transfer the USB controller stops the endpoint until the driver resets it. Our kernel did this for endpoint 0 only after a refusal by the device, and not after silence. One such failure at the wrong moment, and no command to that device would ever have been answered again. The mistake was in every kernel of our book that can speak USB, and had never struck.

### 3.2 The answers that came too early

The radio answers each of the 3,013 pieces, and the driver sends the next piece only after the answer. Endpoint 81h is asked once a millisecond. So the loading must take at least three seconds. It took 1.65.

So the answers came another way. A comment in Linux says that the boot program may also use the endpoint that is meant for data, 82h, and that one is asked as often as there is room. Counting at the next loading showed exactly that:

```text
"over": {"81h": 13, "82h": 3013}
```

A time that is too *good* deserves the same question as one that is too bad.

### 3.3 Less than nothing

The same loading had one more number. After the last piece the radio checks the signature and reports the result. The time from the answer to the last piece until this report was

```text
"check": -0.0487 ms
```

The report came over 81h, the answer over 82h. USB promises no order between two endpoints, and the later message was here first. At the loading before, it had come 0.28 ms *after* the answer.

This decides how such a driver has to be written:

```text
wrong                              right
-----                              -----
send the last piece                begin to listen for the report
wait for its answer                send all pieces, wait for each answer
wait for the report                wait for the report
```

The left form works as long as the report is slower. When it is faster, the program waits for something that has already been there. Our driver had the right form from the beginning, and for this reason nobody noticed at the first loadings.

### 3.4 When is the file needed?

| What happened to the radio | What runs afterwards | Seen |
|---|---|---|
| the machine was restarted | the boot program | after four restarts |
| one of our kernels started the next one | the firmware, unchanged | five times |
| the laptop slept (S3) | unknown | |

At a change of the kernel the USB controller is reset and the radio gets a new address. It forgets nothing. Once this happened while it was listening, and the new kernel received 39 events for which it had never asked.

For the sleep we once believed that we knew: after each sleep the boot program had answered. But it had answered before each of these sleeps, too, because nobody had loaded the file. To say that something was lost, one has to know that it was there. The driver therefore assumes nothing. It asks, each time.

## 4. Listening

### 4.1 Without sending

Many devices send the same few bytes again and again, to everybody: "I am a keyboard", or something that only products of the same maker understand. This is called *advertising*. A radio can listen in two ways. In an *active* scan it asks each device for more. In a *passive* one it only receives; the specification says that it "shall not send any packets" (Core 7.0, volume 6, part B, section 4.4.3.1). Ours is passive. That nothing left the antenna is read in the specification and not measured, because this needs a second radio.

### 4.2 A limit that outlives the program

A scan should end after ten seconds at most, also when our program has crashed in the meantime. The older commands of HCI say "begin" and "stop", and a crashed program never says "stop". The commands of version 5.0 carry a duration, and the radio counts it by itself. I started ten seconds of listening and removed the program after two. The radio ended 10,004.9 ms after the beginning, without anybody.

A limit belongs to the part that will still be running when the limit is needed.

### 4.3 What may leave the driver

A list of who has sent something, and when, is a list of who was near the laptop. The people around have not been asked. So this was decided before the first scan:

- Whole addresses stay inside the program that listens. Outside, a device has the first half of a public address, which names the maker, and a number. The number is drawn anew at each start of the service.
- Names are counted. They go only to a page that somebody is looking at. The page forgets them when it is no longer visible. No log and no file has them.
- Nobody can listen for more than ten seconds at once, and it never begins by itself.

A test looks for violations of these rules in the log and in the answers of the service.

The devices protect their owners only in part. Some use an address that changes, at least every 15 minutes if they follow the recommendation. In our first scan about two thirds of the addresses were of kinds that do *not* change in this way, so they can be recognised the next day.

Two limits of what one can say from such a scan. It counts addresses, and one device may send under several, so the number of addresses is an upper bound for the devices. And the signal strength is a poor measure of distance: of the devices that were heard at least five times, half changed by 7 dB or more within five seconds, that is by a factor of five in power.

## 5. How the driver was tested

QEMU, our simulator, has no Bluetooth any more. So an imitation of the radio took the place of the claimed USB interface. It has both programs, the boot program and the firmware, takes the real file of Intel's in 3,013 pieces, and can be told to lie, to be slow or to allow no commands.

It could not show the error of section 3.1, because it was never silent. I had not known that a radio is silent at this moment, so the imitation did not know it either. After the run on the laptop it learned this, and the old driver fails with it.

One of its tests had passed for a wrong reason. A file without its last command was meant to be refused because it does not say where it starts. It was refused because it was too short. An error test has to look at *which* error comes.

## 6. Known and unknown

- **Measured on the laptop:** all times and bytes above.
- **Read, not measured:** that a passive scan sends nothing.
- **Unknown:** whether the radio keeps its program through S3; why a restart of the machine takes it away; what happens with an event of exactly 64 bytes, which fills one USB packet completely. None has come so far.
- **Still to be shown by a person:** that a phone laid on the keyboard is the strongest device in the list, and falls when it is carried away.
- **True for this radio:** Intel's boot program, its file, the answers over 82h. **True for every radio with HCI:** the list of commands under way, both forms of an answer, the flow control. **True for every USB device:** no order between endpoints, and a transaction error that means silence.

## 7. Added on 26 December 2026: pairing, built and not yet sent

Sections 1 to 6 are about a radio that listens. A mouse needs more: a connection, a key that both sides know and nobody else, and then a report for each movement. In the evening and night of 25 December the code for this was written, seven drivers, a service and its page.

**Nothing has been sent over the air.** No mouse and no keyboard has taken part. Everything below was tried on a desk computer against a program that plays the radio and the mouse. Only one value comes from the laptop, the limits for sending in section 7.5, and reading it sends nothing. The first real mouse waits for a repaired kernel (section 8.6, the fifth lesson), and then for the laptop's owner, who has to give the permission and hold the mouse.

### 7.1 How two devices get a key while somebody listens

A mouse and a laptop that meet for the first time have nothing in common that a listener does not hear, too. Afterwards both must have the same 128-bit key, and the listener must not have it.

Bluetooth's protocol for this is the *Security Manager Protocol*, SMP. Its newer way, *LE Secure Connections*, begins with a calculation. Each side draws a secret number and multiplies a fixed point of an elliptic curve, P-256, with it. The result is a second point, its *public key*, and may be heard by everybody. Now each side multiplies the *other's* public key with its own secret number. Both get the same third point, because it does not matter in which order the two multiplications are done. From the two public points alone nobody can calculate the third in any useful time.

```text
laptop                                                  mouse
Pairing Request   01 01 00 0d 10 00 02  ───────────>
                  <───────────  02 03 00 09 10 00 02    Pairing Response
public key A                            ───────────>
                  <───────────                          public key B
                  both calculate W from the two
                  <───────────                          confirm value for its random number
random number Na                        ───────────>
                  <───────────                          random number Nb
check over all that was said            ───────────>
                  <───────────                          the other check
the radio encrypts with the new key
```

Two bytes of the first message decide what follows. The second one, `01`, says "I have a display and can say yes or no". The fourth, `0d`, has three bits set: keep the key, please prove who you are, use Secure Connections. The mouse answers `03`, it has neither a display nor keys, and does not set the bit for the proof.

The mouse sends its confirm value *before* it knows the laptop's random number. This value fixes its own random number without telling it. If it could choose the number later, somebody between the two could try numbers until the six digits of the next section agree by chance.

The check at the end covers the bytes of the first two messages as well. Somebody who changes the `0d` on its way, to make both use a weaker method, gets two checks that differ, and the pairing ends.

### 7.2 A key with whom?

The calculation protects against a listener. It does not say who the other side is. Somebody who stands between the two can do one pairing with the laptop and one with the mouse.

A mouse can do nothing about that. The specification calls its method *Just Works*, and the page therefore says "Paired, without proof". A keyboard types passwords, so more is asked of it, and it has keys to give the proof. The laptop draws six digits and shows them, the person types them on the keyboard, and the exchange of confirm values and random numbers is repeated for each of the 20 bits of this number. In each round both sides fix one bit before the other shows it. Who does not know the number has to guess each bit, with one chance in two. For all 20 bits that is about one in a million.

One case is left: a device that calls itself a keyboard and claims to have no keys. It gets a key only after the person has agreed to a sentence on the page that says what is missing.

### 7.3 A lock at the last place

A radio reaches the neighbours' devices as well. The rule of the project is that a device is sent something only if a person has named it, and that nothing at all is sent before a person has pressed "may send". It is a rule about the code, so there has to be one place in the code that enforces it.

The first version had this place in `central.js`, the driver that makes connections. Each of its functions asked first whether sending was allowed. While I wrote down what a second reader should check, I found the way around it:

```js
radio.send(0x2043, bytes); // LE Extended Create Connection, by its number
```

The function `send` belongs to the driver below, `hci.js`. It takes any command by its number, and asked nobody. The service was the only user of the radio, so nothing would have gone wrong that day. But the check saw only the calls that went through `central.js`.

The lock is now in `hci.js`, in the function that hands a command to USB, and it asks right before the bytes leave:

```js
if (QUIET.has(number) || (SENDS.has(number) && lock.isOpen()))
  return undefined; // it may go
```

`QUIET` holds 27 command numbers that were looked at one by one: resets, questions, lists, the passive scan, Intel's commands for loading, and "disconnect". `SENDS` holds five. Every other number is refused, also with the lock open. This is a list of what is allowed and not of what is forbidden, and the difference matters for a command that nobody has thought of: it stays here.

The moment of the question matters, too. A radio takes one command at a time, so others wait in a queue. If the question were asked when a command enters the queue, one that was allowed then would still go after somebody has shut the lock. A test sends every number from 1 to 65,535, with the lock shut and open, and looks at what arrives at USB. It also shuts the lock while a command waits.

The lock is shut after every start and after F10, the key for flight mode. Ending a connection is one of the quiet commands, so it still works then. The lock prevents mistakes of our programs. It does not prove that a person has pressed the button, because a program could call the same function. The kernel could give such a proof; that is not built.

### 7.4 A mouse that is a program

The drivers were tested against a model that plays the mouse and the radio's side of USB. It can cheat: send a point that is not on the curve, return our own public key, change a check, fall silent.

A model of this kind has a weakness that no number of tests removes. The same person wrote it and the driver, so both can contain the same misunderstanding. Two things from outside reduce this. The calculations are compared with the test values of the specification and with a second implementation, OpenSSL. And the order of the messages stands in the specification as drawings, against which another reader can hold both. The first real mouse will be the first independent witness.

What the tests found was often not in the driver:

- **A test that depended on the load of the computer.** Of 25 repetitions, 4 failed with "the device has not sent its public key". The test gave the model 60 ms for each answer. One multiplication on the curve takes about 20 ms there, and more when other programs run. The driver itself waits 30 s, as the specification says.
- **A model that knew too little.** Pairing over the page ended with a wrong check. The addresses of both sides go into the calculation of the key. The service had drawn an address, as it should, and the model used a fixed one.
- **A search that could not find anything.** After a round, a script looks for secret keys in the log and in all answers. It said "nothing found". It ran after the button "Forget" and took the list of keys from the table, which was empty by then. Now it remembers each key that has existed, and it plants one to see that it is noticed.
- **A word that came too early.** The service said "connected" as soon as the connection was encrypted. At this moment the mouse's reports were not switched on yet, and a movement in between was lost.
- **A key that would have stayed pressed.** If the radio itself disappeared while a key was held down, nobody released it. This was found by reading, and has a test now.

With these repaired, 108 checks pass in the real service with an imitated radio. The 17 tests of the drivers pass as well, also in the JavaScript engine that the kernel uses.

### 7.5 How strongly may it send?

The maker of a laptop knows where the antennas are and how close a person's body gets to them. If the radio should send less than it can, the maker writes this into the ACPI tables, which are data and small programs that the firmware gives to the operating system. For Intel's Bluetooth radios the method is called `BRDS`. Linux runs it after loading the radio's firmware and turns the answer into settings.

Our service does the same each time before the lock opens. If the answer has a shape that Linux would not expect, the lock stays shut. On 25 December at 22:09 the laptop was asked for the first time:

```text
[0, [18, 0, 0, 0, 0, 0, 0, 0]]      224 µs, 0 writes
```

18 names the kind of device, Bluetooth. The next number is a switch, and it is 0: the limits do not apply. The six numbers after it are zero, too, and it would be a mistake to read them as "0 dB". They stand behind a switch that is off. So **this laptop asks for no limits**, Linux sends the radio no settings in this case, and our service sends none either. How strongly the radio then sends is decided by its own firmware. We have not measured it.

### 7.6 Known and unknown

- **Calculated and compared with foreign values:** all functions that make the key.
- **Shown with a model only:** pairing with and without digits, coming back after an absence, forgetting, flight mode, the reports of a mouse and a keyboard, the page.
- **Read on the laptop:** the method `BRDS` and its answer.
- **Not known:** whether a real mouse accepts any of this; how long the calculations take on the laptop; how strongly the radio sends; how soon a mouse works again after it was switched off.
- **Refused on purpose:** the older way of pairing, which gives no protection against a listener.
- **Planned only, not built on 25 December** (built on the 26th, section 8)**:** headphones. They belong to the older kind of Bluetooth, where a device is normally found by calling out to everybody nearby, and this needs a decision of its own.

The next step is a round of 15 minutes with a mouse. Its steps, and what to do when one of them fails, were written before the first packet.

## 8. Added on 26 December 2026, afternoon: headphones, built and not yet sent

Section 7 left headphones out, because they belong to the older half of Bluetooth. The code for them exists now: finding, pairing, coding, sending at the right moment, volume, buttons, and the switch from the loudspeakers and back. **The laptop's radio has sent nothing of it.** Everything in this section was tried with headphones imitated in JavaScript, and the sound that they received was decoded by ffmpeg. What this can show and what it cannot is the subject of 8.6.

### 8.1 What is different in the older half

Bluetooth consists of two radio systems that share a chip, a command interface and a name. *Low Energy* carries mice and keyboards. The older one, BR/EDR or "classic", carries music. For a driver three differences matter:

- **A classic device does not announce itself.** Whoever looks for one sends an *inquiry*, a short code that every device in pairing mode nearby answers. That is a transmission to strangers. In our driver it needs a permission of its own, beside the general "may send"; the permission ends after one use or after 60 seconds. Many headphones also announce themselves by Low Energy, and then no inquiry is needed.
- **The radio agrees on the key, not the host.** For Low Energy our own code calculates the key (7.1). Here the controller does it and only asks: do you have a key for this device? What can you show to a person? Do these six digits match? Headphones have no display, so nobody can compare anything, and the pairing protects against listeners but not against somebody who stands between the two.
- **The radio's fixed address goes through the air unencrypted** whenever a link begins (Core Specification 7.0, volume 2, part B, section 6.5.1.4). Low Energy can use changing addresses; classic cannot. The page tells the owner so before the first use.

On the link lie channels, each opened by a number for its purpose: 1 for "which services do you have", 23 for volume and buttons, 25 for the music. Channel 25 is opened twice, once for the agreement about the stream and once for the sound itself.

### 8.2 One packet of music

All Bluetooth headphones for music know the coder SBC. It takes 128 stereo samples, 2.67 ms at 48 kHz, splits them into 8 bands and shares a fixed number of bits out among the bands: 115 bytes instead of 512. Ours is a C function of the kernel without memory of its own, called from JavaScript. In 20 settings and with 5 sounds its result, decoded by ffmpeg, was never more than 0.44 dB behind that of ffmpeg's own coder.

Five coded frames go into a message:

```text
5 frames of 115 bytes              575
number, time stamp, count           13
head of the channel                  4
                                   ---
                                   592   of 679 that fit into one packet on the air (2-DH5)

640 samples / 48,000 a second = 13.33 ms:  75 messages a second
```

A sixth frame would need a second packet on the air for itself.

### 8.3 Nobody asks for the next packet

A sound chip reads memory at its own speed and interrupts the processor when it needs more. Headphones do nothing of this kind. They have their own clock and a small store of sound, the host has another clock, and no message says "more, please". The sender alone decides when a packet goes, so it alone needs rules for what goes wrong.

```text
every 10 ms:
    while a packet is due (its time minus 40 ms has come)
        if 4 packets are still in the radio:       stop. The air is full
        if the sound is older than 150 ms:         leave it out, and let the time stamp jump
        if the program's sound is not here yet:    send silence, and drop that sound when it comes
        send
    if the radio has finished nothing for 2 s:     the headphones are away
```

"Still in the radio" is known because the controller reports each message that it has sent. When a person walks out of reach, these reports stop. In the test the air was full for 600 ms: 467 ms of sound were left out, the time stamps jumped by the same amount, and afterwards no packet was more than 60 ms late. Without the second rule all later sound would have stayed late.

### 8.4 A delay of 220 ms finds a mistake in the mixer

The first test with the real sound service had gaps everywhere, although each part had passed its own tests. In 3 seconds a program lost 0.68 seconds.

A program may write its sound up to 200 ms in advance, and the mixer tells it how much room is left. The mixer calculated this room from the sample that is *heard* now. With the laptop's own codec the ear is less than a millisecond behind the engine that reads the samples, so nobody could notice which of the two was meant. The imitated headphones reported a delay of 180 ms, and our own store adds 40. With the ear 220 ms behind, a program that is 200 ms ahead of the ear is 20 ms behind the engine. Each block came too late, was dropped, and was replaced by silence.

The rule is general: **count what is written in advance from the last place at which it can still be changed.** The time at which it is heard is a second value with another use, for example to show a film's picture at the right moment.

### 8.5 Volume is a matter of safety

Newer headphones accept a volume from 0 to 127 and apply it themselves. The host then sends samples at full strength, so that no bits are lost. Older ones ignore the message, and the host has to make the samples smaller. If a program confuses the two cases, it sends full strength to headphones that change nothing about it.

- The driver finds out which case it has before the first sample goes out.
- It begins at 16 of 127, or at −36 dB if the mixer has to do it. Only a person makes it louder.
- The loudspeakers have a level of their own. When headphones leave in the middle of a piece, the loudspeakers continue at the level that they had, and a test watches this through all changes.

### 8.6 Tests that agree with their author

Two more faults were found where parts met. The sound service declared that it listens to the Bluetooth service, on which it does not depend; our grammar for services refuses such a text, and on the laptop there would have been no sound at all, not even from the loudspeakers. And a radio that disappeared from USB and was back at once stayed "not there" for ever: the event "it came" arrived while the old connection still existed, and when that ended, nobody looked again. The service now looks at the list of devices when a connection ends. An event says that something has changed; what is there now has to be looked up.

The third lesson came from mistakes planted on purpose: 50 of them, one at a time in a copy of the code, and each time the question whether a test complains. In the first run of 46, nobody noticed 14. Two of those changed nothing about the program and were bad plants. The other twelve were almost all about messages that come from outside without having been asked for: a stranger who wants to pair, a request that says that it is longer than it is, a second channel with the same number, headphones that stop the stream themselves. The imitated headphones had been written to try out the program, so they never did anything at the wrong time.

The tests that were added for this found a fault in the program at once. Some headphones stop the stream when a person takes them off and start it again afterwards. The program answered both requests with "yes", and after the second one it sent nothing. Now all 50 mistakes are noticed.

The fourth lesson came from the first start in our own kernel. In node, on a desk computer, every test passed. In the kernel the same tests stopped with "128 promises are waiting already". A question with a time limit is usually written as a race between the answer and a `sleep()` of some seconds. The answer wins after milliseconds, and the sleep goes on, because nobody can end it. The kernel keeps a list of at most 128 for each program. A keyboard whose questions may take 30 seconds each had 111 of them in the model, so a few attempts to connect would have stopped the service with an error that says nothing about the reason. All time limits of a program now wait in one place that sleeps once, for the earliest of them, and the tests on the desk computer have the kernel's limit as well.

The fifth lesson came last and was the most expensive one. **For a day, nothing could have been paired with the laptop at all**, and every test had passed.

Paired devices are kept in the system's database, a program of its own around SQLite. The Bluetooth service asks it to make three tables when it starts. A request is a list of statements, and each statement is itself a list, of a text in SQL and the values for it:

```js
run([["create table t (a)", []]])   // what the database expects
run(["create table t (a)"])         // what the service sent
```

The database takes a request apart with SQLite's functions for JSON. For the second form it asks for the first element of `create table t (a)`, and that text is no JSON. The answer is "malformed JSON", the service writes it into the log, and goes on without paired devices, because listening does not need them.

Three things kept this hidden:

- **The stand-in accepted more than the original.** On the desk computer the tests used an imitated database. It had a line of its own that ran a bare text as well.
- **An empty answer looked like a good one.** The script that looks at the laptop reported "0 paired devices are known". The call gave an empty list if there were none, and also if none could be read.
- **The log said it once.** The line stood in a record of the night before, and nobody had a reason to search for it.

It was found by asking the records a new question: has the real radio accepted the settings that come before pairing? They could not answer, and the search for an answer brought up the line. The imitated database now takes a request apart with the same two lines of SQL as the real one, which it reads out of the real one's source. A small program reads the texts of all services and follows each statement to the place where it is written; it found this mistake and no other. The service's page says why nothing can be paired. And the functions that keep the keys have been tried with the real database in a simulated machine: with the old text it gives the laptop's words, and with the new one an invented mouse and invented headphones come back byte for byte.

What remains is the weakness of every such model: program and headphones have the same author, who read the same pages. Only ffmpeg, which decodes the sound, is independent.

### 8.7 The radio's program after a sleep

Section 3.4 asked when the radio needs its file. The parts that answer it, the service that keeps the file and the service for the radio, had only met imitations of each other. They have now been joined in one test, over an imitated radio that forgets its program: at a start, after a sleep, when it leaves USB while it listens, in the middle of music, and while the program is being loaded. In each case the program came back once, the lock was shut again, paired devices were still known, and nothing had been sent. After three times in one start the service gives up, so that a radio with a fault is not loaded again all night.

Whether this laptop's radio does forget its program in the sleep state S3 is not known. A script that only reads will tell after the next sleeps.

### 8.8 Known and unknown

- **Compared with a program of others:** the coder, by ffmpeg.
- **Shown with a model only:** everything else in this section.
- **Not known:** whether real headphones accept this order of messages; how much sound they keep; whether 40 ms are enough while Wi-Fi uses the same antenna; whether the sound of two clocks has to be adjusted within an evening.
- **Left out on purpose:** the microphone, which needs another kind of link; coders other than SBC; headphones that call the laptop.

The next step on the laptop is a look: with the repaired kernel the service has to say that it is prepared. Then something can still be learned without headphones. Linux's own Bluetooth programs can be the other side, first through an emulated radio and then with the radio of another computer. Their authors have read the same specification independently, which is what our own model cannot offer. After that comes a round of 20 minutes with one pair of headphones that its owner has named. The rules for passing it were written before the code.

## 9. Added on 26 December 2026, evening: two programs that have read the same specification

Section 8.6 ended with a weakness. The drivers and the imitated headphones have the same author. If that author has misunderstood a page of the specification, both sides contain the same mistake, they agree with each other, and every test passes. More tests of this kind do not help. The other side has to be written by somebody else.

Linux is such a side. Its Bluetooth consists of three parts by authors who know nothing of our drivers: the kernel, which has the lower protocols and the pairing for low energy; the daemon `bluetoothd` from the project BlueZ, which has the services, the stream's negotiation, volume and buttons; and a separate program that decodes the music. What was missing was a connection between the two that needs no radio, because nothing may be sent before the laptop's owner has named a device.

### 9.1 An imitated controller, twice

BlueZ brings a program for its own tests, `btvirt`. It does not imitate devices. It imitates *controllers*, the chips, at the interface where commands go in and events come out. Several of them run in one process and are kept in one list, so that a call from one reaches the others.

```
  our drivers, under node             btvirt                      Linux 7.3 and BlueZ 5.88
  phones.js, mates.js … hci.js ─────► controller A ◄───► controller B ─────► kernel, bluetoothd,
                          a socket                            /dev/vhci      a decoder that writes a file
```

One controller is given to the Linux kernel through the device file `/dev/vhci`; Linux treats it as a USB radio. Another one waits at a socket in the file system. The packets there are those of the specification with one byte in front that says what follows: 1 for a command, 2 for data, 4 for an event. About a hundred lines make this socket look like the claimed USB interface that the drivers expect. The drivers themselves were not changed.

Everything ran in a virtual machine whose files lie in memory, on a computer where nothing was installed for it.

### 9.2 What counts is what the other side says

The rules were written before the program. Each one asks Linux, and not the driver, whether something has worked:

| Question | Who answers | Result |
|---|---|---|
| Are they paired? | Linux's own list, and the key in its file | paired and bonded; the same 16 bytes |
| Does it know what we are? | the services that `bluetoothd` has read from us | exactly the three that we offer, and one that it adds itself |
| Has the music arrived? | the decoder's file | 10.00 of 10 s; one tone on each side, 68 and 65 dB above everything else; no jump of the wave |
| Do both have the same volume? | the number in `bluetoothd` | 40 set here is 40 there, 77 and 78 set there are heard here |
| Does a paired mouse work? | the key in Linux's file, and the reports that arrive | the same key; 100 of 100 reports, in order |

The third row needs an explanation. A tone that is present proves that music arrives, and not that all of it arrives. If one packet is lost, 13 ms are missing, and the tone after the gap is as pure as before. But its wave no longer continues where it was. So the file is cut into pieces of 10 ms, the phase of the tone is calculated for each, and two neighbours may differ by at most half a sample. A packet that was left out on purpose was found this way.

### 9.3 Two mistakes, both after a failure

Everything that belongs to success worked at the first attempt or was a mistake of the test. The two mistakes in the drivers were elsewhere.

**Waiting without a pause.** For a paired mouse the radio is told to wait until the mouse calls. It can happen that the radio hears the call and loses the device before the first packet. The specification has an error for it, 3Eh, "Connection Failed to be Established". After it the radio no longer waits, and the program has to say again that it should. Ours did so at once. `btvirt` cannot wait for a list of devices and answered every time with 3Eh, so our program sent 183,000 commands in eight seconds. The program now pauses for 0.2 s, and twice as long after each further failure, up to 5 s. On a real radio the loop would have been slower, because each failure there needs a call from the mouse; nobody knows how often that happens. The imitated radio of our own tests had never given this error, because its author had not thought of it.

**A sentence about digits that nobody had seen.** Headphones can lose their key, for example when they are reset. When the laptop comes back and shows its key, the radio may go on to a new pairing and ask whether two numbers are equal. The driver says no, which is right: a new pairing needs a person. But it also told the person "The digits are not the same", and the person had seen no digits. The sentence is now that the headphones do not know this laptop any more, and what to do about it.

**Who found them?** Neither Linux's kernel nor `bluetoothd` complained of anything in either case. The sentence was found by the rule that compares what a person would read. The loop was found by no rule at all. One rule said that the mouse had not come back, and beside it the script printed how many commands had been sent; the number was too large to be overlooked. A number that is printed and has no limit is no test, so there is now a limit: a whole run needs 82 commands, and more than 500 are a failure.

### 9.4 Rules that could not fail

Mistakes were then planted in the drivers on purpose, ten in the end, at least one for each rule. One of them made the laptop claim to be headphones. The rule about the services passed all the same: it asked whether our services were on Linux's list, and Linux adds "Audio Source" to that list by itself as soon as somebody opens a stream. The rule now asks for exactly the right list. Without the planted mistake it would have stayed a rule that reports success under all circumstances.

The new limit for commands was the second case. With the pause taken out it still passed, because the script had changed meanwhile: Linux's mouse now called before the laptop began to wait, so the error 3Eh never came. The script now makes `btvirt` give this error for one second. Without the pause that second contains 22,170 commands.

### 9.5 Known and unknown

- **Shown with a program of others:** pairing with headphones and with a mouse, the services, the stream and its coder, volume, buttons, reports, the way back with a kept key.
- **Different from a radio:** `btvirt` uses the same key in every classic pairing. That both sides had the same one shows that it is stored in the right order, and nothing about how it is made. The calculations for the mouse's key were made by OpenSSL, because `btvirt` refuses them.
- **Not tested by it:** waiting for several devices at once, changing addresses, the end of a scan by the radio itself.
- **Outside of what it can show,** because there is no radio: how long anything takes on the air, lost and repeated packets, distance, Wi-Fi on the same antenna, and the firmware of the laptop's own controller, which answers the same commands in its own way. The habits of single devices belong here, too.

## Working rules

- Write down that you wait for an answer before you send the question.
- Repeat the statement of an error message, and nothing more. Then ask the device.
- Measure a time also when it is better than expected.
- Let the device enforce the limits that must hold when the program is gone.
- Decide what a sensor may tell before it is switched on.
- Put a check where every way passes, and ask at the last moment (section 7.3).
- Show that a search can find something before you believe that it found nothing (section 7.4).
- Count what is written in advance from the last place at which it can still be changed (section 8.4).
- After an event, look up what is there now (section 8.6).
- Let a stand-in accept less than the original, and never more (section 8.6).
- When a call answers "none", let it also be able to say "I could not look" (section 8.6).
- Let somebody else's program be the other side before a person has to be it (section 9).
- After a failure, wait before you try again, also if you have never seen the failure (section 9.3).
- Plant a mistake for each rule, and look whether the rule fails (section 9.4).

## Related

- [[PROJECT REPORT - F12-OS - What a Wi-Fi driver must know before a laptop can drop its cable]]: the other half of the same card
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]], section 14: how the radios get their files without a person
- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]

In the repository: ticket `F12-BLUETOOTH`, the drivers `hci.js`, `ibt.js` and `gap.js`, for pairing also `central.js`, `smp.js`, `p256.js`, `btkeys.js`, `gatt.js`, `hogp.js`, `l2cap.js` and `mates.js`, for headphones `classic.js`, `channels.js`, `sdp.js`, `avdtp.js`, `a2dp.js`, `avrcp.js`, `phones.js` and `farsound.js`, in `book/kern/devloop/js/drivers/`, the service in `js/services/bluetooth/`. Sources outside: the Bluetooth Core Specification 7.0; Linux 7.3, `drivers/bluetooth/btusb.c` and `btintel.c`; BlueZ 5.79, `emulator/btdev.c`, `main.c` and `server.c`. The comparison of section 9 lies in the ticket's `scripts/52-bluez/`.
