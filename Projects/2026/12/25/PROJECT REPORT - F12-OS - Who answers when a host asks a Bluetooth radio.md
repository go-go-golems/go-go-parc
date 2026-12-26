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

Pairing with a mouse or a keyboard, which needs sending, is a later piece of work and is not described here.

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

## Working rules

- Write down that you wait for an answer before you send the question.
- Repeat the statement of an error message, and nothing more. Then ask the device.
- Measure a time also when it is better than expected.
- Let the device enforce the limits that must hold when the program is gone.
- Decide what a sensor may tell before it is switched on.

## Related

- [[PROJECT REPORT - F12-OS - What a Wi-Fi driver must know before a laptop can drop its cable]]: the other half of the same card
- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]], section 14: how the radios get their files without a person
- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]

In the repository: ticket `F12-BLUETOOTH`, the drivers `hci.js`, `ibt.js` and `gap.js` in `book/kern/devloop/js/drivers/`, the service in `js/services/bluetooth/`. Sources outside: the Bluetooth Core Specification 7.0; Linux 7.3, `drivers/bluetooth/btusb.c` and `btintel.c`.
