---
title: "F12-OS: Who holds a key when several keyboards are there"
aliases:
  - "F12-OS input: one service for every keyboard and mouse"
  - "USB keyboards and mice in a small kernel"
tags:
  - project
  - operating-systems
  - usb
  - hid
  - input
  - drivers
  - f12-os
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who holds a key when several keyboards are there

A person holds Shift on a laptop's own keyboard. Beside it lies a second keyboard on a USB cable, and somebody types one capital letter there: Shift down, A down, A up, Shift up. The first person has not moved. The next letter that they type should be a capital one. In a kernel that passes on each message as it comes, it is a small one, because the last thing that the kernel heard about Shift was "up".

The kernel in this report is Glimmung, the newest one of F12-OS, a project that builds small kernels for one laptop, a Framework Laptop 12, and explains them in a textbook. Glimmung has a small core and runs everything else as *services*: programs of their own, most of them in JavaScript, that send each other messages. On 26 December 2026 it learned to use keyboards and mice on USB. By then four services and the kernel itself knew what an input device means, and each had its own idea of which keys were down. This report explains how a device describes itself, what a held key is, how the four ideas became one, and what that costs.

> [!summary]
> 1. An input device of the class HID brings a program in bytes that says what each bit of its reports means. USB, Bluetooth and I2C carry the same bytes, so one reader is enough for all.
> 2. "Shift is down" is no property of a keyboard. It is a set of devices that hold Shift. A key goes down when this set gets its first member, and up when it loses its last one. A device that is pulled out leaves the set, and that releases its keys.
> 3. The work is divided between *carrying* and *understanding*. A small service for each kind of wire carries descriptions and reports. One service, `hid`, understands them. If it fails, the carriers understand for themselves until it is back.
> 4. A report of a keyboard is what a person types. It travels as a call with one receiver and never as an event that others can hear, and no log contains a key.
> 5. One program more on the way costs time. Whether the pen may take this way is decided by a rule that was written before the first measurement.

**Status.** The part for USB (sections 1 to 3) is on the laptop since 26 December, 11:18, but nobody has plugged a keyboard in there yet. The service `hid` (sections 4 to 7) runs on the laptop since the afternoon, and the cost of the way to it has been measured there. No device takes this way yet: each kind is switched off until a person has tried it. With two keyboards and a mouse it has run in a simulator, and with recordings of the touchpad, the glass and the pen in a test on the desk computer. The page for the USB-C sockets (section 8) has named what is in all four on the laptop. The code is in a private repository; short excerpts are shown here.

## 1. A device that says what its bits mean

A keyboard does not send letters. It sends *reports*, a few bytes each time something changes. A common one has eight:

```text
02 00 04 00 00 00 00 00
```

The first byte has a bit for each of the eight keys Control, Shift, Alt and Meta, left and right; `02` is the left Shift. The last six bytes are the keys that are down, as numbers from a table: `04` is the key that has an A on a US keyboard. The report says *which keys are down now*. It does not say what has happened. A driver has to compare it with the one before.

This is only one of many forms. A keyboard with keys for the volume has a second kind of report, and a mouse has buttons, steps to the side and down, and a wheel. For all of these the standard *Human Interface Devices* (HID) has one solution. The device brings a *report descriptor*: a small program in bytes that says for each bit of its reports what it means. For the mouse of our tests it begins so:

```text
05 01   Usage Page (Generic Desktop)
09 02   Usage (Mouse)
a1 01   Collection (Application)
 …
09 30     Usage (X)      09 31  Usage (Y)     09 38  Usage (Wheel)
15 81     Logical Minimum (-127)              25 7f  Logical Maximum (127)
75 08     Report Size (8 bits)                95 03  Report Count (3)
81 06     Input (Data, Variable, Relative)
```

The words *Usage*, *Minimum*, *Size* and *Count* set values, and *Input* makes fields out of them. Here it makes three fields of 8 bits, with the usages X, Y and Wheel, each a signed step since the last report.

The result of reading such a program is a list of fields: where the bits are, their range, their sign, and a *usage*, a pair of two numbers. A driver never asks "is this a Logitech mouse?". It asks "which field has the usage X?". That is why one driver can use devices that did not exist when it was written.

There is a second, simpler way, the *boot protocol*: a keyboard and a mouse may offer the eight-byte form and a three-byte form, for firmware that cannot read descriptors (HID 1.11, appendix B). We use it when a description cannot be understood. The mouse then has no wheel, and the keyboard no volume.

### 1.1 Reading strangers' programs

A descriptor comes from a device that anybody can plug in. It can be wrong or malicious: fields that lie beyond the end of the report, a count of four billion, collections that never end. The reader has limits for each, and a report that is too short does not press anything.

We own two or three such devices, which is too few to know what the world looks like. A public collection, the *USB HID Device Report Corpus* of Steve Chamberlin, has the descriptions of 181 real ones, and recorded reports of some. A test reads all of them, 359 descriptions, in a few seconds. A device that calls itself a keyboard has to have keys, one that calls itself a mouse has to have a pointer, and a report of zeros may hold nothing down. Where the collection has recorded reports as well, each is read a second time by other code, by fixed places, and both readings have to agree. That second reading is the important part. A test that uses the same reader on both sides would confirm any mistake that the reader makes.

## 2. From the wire to a letter

```mermaid
flowchart TD
  KB["USB keyboard"] -->|"interrupt endpoint"| C["USB controller<br/>32 buffers wait here"]
  C --> K1["kernel: usb.reports()"]
  K1 -->|"event with the raw reports"| U["service usbinput"]
  U -->|"report(at, bytes)"| H["service hid"]
  H -->|"keys.put(code, down)"| K2["kernel: keys.c"]
  OWN["the laptop's own keyboard"] --> K2
  K2 --> T["text prompt"]
  K2 --> D["desk"]
  H -->|"event hid.pointer"| D
```

A keyboard on USB cannot send when it wants to. The controller asks it at a fixed interval, 1 to 10 ms for most devices, and the keyboard answers with a report or with "nothing new". The controller does this by itself, as long as it has a buffer into which the next report can go. If it has none, it does not ask, and how many reports the device keeps meanwhile is its own affair.

So the number of waiting buffers decides whether keys can be lost. A program in JavaScript may be busy for some milliseconds. A mouse for games reports 1,000 times a second, and the service gives a pointer's movement on at most every 8 ms. That makes 8 buffers. The kernel keeps 32 at the controller, and hands all that have arrived to the service in one event.

**What the kernel keeps for itself.** Two combinations of keys switch between the text prompt and the desk. They have to work when every service has failed, so the kernel looks at each key before any program gets it. The keys of a USB keyboard therefore go back into the kernel, through a call `keys.put(code, down)`, and take the same way from there as those of the laptop's own keyboard. The exchange of Caps Lock and Escape, which this laptop's owner wants, happens there as well, once for all keyboards.

Whoever may call `keys.put` can type as if they were the person. So the kernel accepts it only from services on a short list, and only while such a service runs the text that came with the kernel. A changed version of the service, sent over the network to be tried out, may not type.

**A held key repeats.** The laptop's own keyboard sends the code of a held key again and again by itself. A USB keyboard sends one report when the key goes down and nothing more. So the kernel repeats the last key that went down, after 250 ms and then every 33 ms, which are the numbers that Linux uses. This makes a lost release worse than a wrong letter: the letter never stops.

## 3. A set, and not a bit

It is natural to store for each key a bit: down or up. With one keyboard this is right. With two it is not, and the example at the beginning shows it. The remedy is to store *who* holds the key:

| What happens | The set of holders of Shift | What the programs hear |
|---|---|---|
| the laptop's Shift is pressed | {laptop} | **down** |
| the USB keyboard's Shift is pressed | {laptop, USB} | nothing |
| the USB keyboard's Shift is released | {laptop} | nothing |
| the laptop's Shift is released | {} | **up** |

```js
function press(device, key, down, tell) {
  const who = holders.get(key) ?? new Set();
  if (who.has(device) === down) return;       // it has said that already
  down ? who.add(device) : who.delete(device);
  who.size ? holders.set(key, who) : holders.delete(key);
  if (who.size === +down) tell(down);         // from 0 to 1, or from 1 to 0
}
```

The last line does both directions. With `down` true, `+down` is 1, and the set has one member only if this press was the first. With `down` false it is 0, and the set is empty only if this release was the last.

Four other questions have the same answer:

- **A keyboard is pulled out while a key is held.** For each key that this device holds, `press(device, key, false)`. If another keyboard holds the same key, it stays down.
- **A report may have been lost.** The next report says everything that is down, so nothing is lost for ever, but until it comes nobody knows. The device's keys are released, and those that are really held go down again with the next report.
- **A service ends while one of its keyboards has a key down.** The kernel has a set of bits for each of the programs that may type. When the program is gone, its keys go up.
- **Num Lock is switched while a key of the number block is held.** The same key means "4" when it goes down and "left" when it goes up. The release has to be of the meaning that was pressed. So the meaning is stored with the press and taken from there at the release.

The table exists twice. The service has one for all devices that come through it. The kernel has one for its sources: the laptop's own keyboard, and each program that may type. The second is needed because the laptop's own keyboard has to work without any service.

### 3.1 Two tables that look alike

This laptop's kernel has a third set of bits, and joining it with one of the others would have been a mistake. While a guest system asks for a password, the laptop's keyboard is *lent* to one program for one line. During that time the keys that are pressed must not reach the prompt or the desk. So one table says what is physically down, whoever gets it. Another says what the prompt or the desk has been told. When the loan ends, a key may be down in the first table and not in the second, and its release must not be told to a program that has never heard of the press.

Two changes, made by two authors in the same hours, each added one of these tables for a purpose of its own, and the merge put them side by side. The test that checks them presses keys on two keyboards, begins a loan in the middle and ends it with keys down.

## 4. Where to cut

At that point five programs understood input: the kernel for the laptop's own keyboard, two services for the touchpad and the touchscreen, one for USB, one for Bluetooth with tables of its own, and a small one for four special keys of the laptop. Held keys had one truth per program again, and the desk had to listen to an event for the pointer under three names.

A device has a wire and a meaning. There are three places to cut:

| Cut | What it gains | What it costs |
|---|---|---|
| A. A common library, and each service understands for itself | no message more | held keys and the pointer's button stay divided |
| **B. The services carry, one service understands** | one table, one state. A new kind of wire is a short program | one message more for each report, and one program on which all depend |
| C. The services understand, one service joins the events | one name for each event | one message more as well, and the tables stay divided |

B was chosen, and Linux has the same cut: `i2c-hid`, `usbhid` and `uhid` carry, and `hid-core` reads. In Linux all of them are parts of one program, the kernel, and the step between them is a call of a function. Here it is a message to another process, which makes the two costs real. Sections 5 and 6 are about them.

The protocol between a carrier, called a *way*, and `hid` has four calls:

```text
hello({ at, name, id, descriptor })   a device is there; the answer: taken, or not
report(at, [[ms, bytes], …])          what it has said, and when
again(at)                             something may have been lost
gone(at)                              it is not there any more
```

A device is known by the program that speaks and by the place where it is plugged in, such as `1-3.2/0`. There are no numbers that both sides would have to keep. If `hid` has been started anew, it does not know the place and answers `false`, and the way says `hello` again. That one answer is the whole protocol for a new beginning.

**Why `report` is a call and not an event.** In this kernel any program may listen to events. The reports of a keyboard are what a person types, and that includes passwords. A call has one receiver. For the same reason the service counts how many keys were pressed and released, and stores nowhere which. The page that lists the devices can show that a keyboard works without showing what was typed.

## 5. When the one program is gone

A crash of `hid` would silence every keyboard except the laptop's own. Three rules make this short.

1. **An error stays with its device.** Each device has a reader of its own. If a descriptor leads the reader into an error, this device is ended, with the reason in the list, and its keys go up. The others do not notice.
2. **A way can still understand.** It has the same library. It gives its reports to `hid` only after `hello` was answered with "taken". When a call fails, it understands for itself from the next report on.
3. **The new one asks everybody.** When `hid` begins, it sends the event `hid.ready`, and each way says `hello` for each of its devices.

```mermaid
sequenceDiagram
  participant W as way (usbinput)
  participant H as hid
  participant K as kernel
  W->>H: report: B is down
  H->>K: keys.put(B, down)
  Note over H: ends
  K->>K: its keys go up
  W-xH: report
  Note over W: no answer: decode here
  W->>K: keys.put(B, down), keys.put(B, up)
  Note over H: begins again
  H-->>W: event hid.ready
  W->>H: hello(descriptor)
  H-->>W: taken
```

In the simulator `hid` was stopped while a key was down. The key went up, three presses arrived by the other way, and after the new start the keyboard was in the list again. Five presses before that had been counted on both sides: ten reports sent, ten followed, five keys down and five up.

The difficult part lies in the middle of this picture. A way does not wait for the answer to one report before it reads the next, so up to eight calls are under way when `hid` ends. They fail one after another. The first failure has to switch the way over, and the seven others must not do it again.

The same mechanism is the way back for people. `hid.takes("usbinput", false)` lets the USB service understand by itself again. Every step of this change can be undone with one line, while the kernel runs.

## 6. What one hop costs

The strictest device is the pen. The glass reports it every 3.8 ms, and a person sees the distance between the tip and the line. In an earlier measurement on the laptop half of all reports were in the picture 0.2 ms after the driver had them. A question from one service to another and its answer take 24 to 29 µs there. With the reading of the bytes this suggests 50 to 100 µs for the additional step, and that is a guess.

So a rule was written before there was any number: **half of the reports within 0.15 ms and 99 of 100 within 0.6 ms**, from the moment at which the way has the report to the moment at which `hid` has understood it. If the rule fails, the pen keeps its own way, and `hid` only lists it.

The measurement needs no person. The reports of a page that somebody had written by hand were kept from the earlier work, with their times. A script sends them through `hid` in the same rhythm. In the simulator, on a computer that many other programs were using, half took 0.297 ms and 99 of 100 took 13.6 ms. None of 2,000 was lost. These times fail the rule and do not decide it, because the simulator's processors are not the laptop's. They do show that a guess would have been a bad reason to move the pen.

On the laptop the same 2,000 reports passed: half took 0.106 ms, 99 of 100 took 0.433 ms, and none was lost. The longest took 5.256 ms, which is longer than the pause between two reports, so at least one of the 2,000 was understood after the next one had already been read. The service used 2.8 % of one processor meanwhile.

### 6.1 What the understanding side has to know about time

With the rule met, the touchpad, the glass and the pen could be given the same way. For a keyboard the cut between carrying and understanding is clean, because every change is a report. For a touch it is not. Some devices say nothing when a finger is lifted; the reports just end. The driver takes 100 ms without a report as the end of the touch. It also decides with this knowledge how soon it asks the device again. So the side that understands needs to know that *time has passed and nothing came*, and only the carrying side can know that.

The carrier could decide by itself that the finger is gone, but then it would have to know what a finger is. It sends an empty report instead. Every report carries the time at which it was read, and an empty one means: asked at this time, and nothing was there. The understanding side compares these times and never its own clock. A message that arrives late can then not be mistaken for a finger that was lifted.

The driver was one loop that asked the device and understood the answer. It is two functions now, `sense`, which understands, and `carry`, which hands over. Both offer the same calls to the loop around them, and the loop can exchange one for the other while it runs. If that happens in the middle of a touch, the side that gives up ends all touches first, and the other one sees the finger as a new one at the next report.

How does one test that nothing has changed? The meaning of a report depends on the pauses, so a test that gives reports to a function one after another skips the part that is most likely to be wrong. This test replaces the clock. `now()` and `sleep()` belong to it, and the time jumps to the next moment at which somebody wants to be woken. The real texts of three services run in it, with all their waiting, and five minutes of recordings take a few seconds. Four recordings and six series by chance, 37,084 reports together, are sent through both ways, and every event is compared, with its time. They are the same. Then the old driver, as it was before the cut, takes the place of the new one, and the comparison is made again.

The second comparison found one difference, and it was an old mistake. Whenever the glass went away, the old driver had sent one more event, which said that nothing touches, at the time *infinity*. The new one says it only if a touch was still waiting for its decision.

If each message is given a delay of 3 ms, the events are no longer all the same. A short touch waits a moment, because a palm beside it may still arrive and make it invalid. That decision is now sometimes made by the clock just before the report that would have made it. What becomes of each touch stays the same, and that is what the test compares in this case.

**One service was left outside on purpose.** One of the laptop's special keys is the flight mode, which silences the radio. It should depend on as few programs as possible, and its key shares no state with any keyboard.

## 7. A fragment that disappeared

Services are described with a small grammar in JavaScript, and parts of a description can be put together from *fragments*. A fragment for an input device contributes the need for the bus, and a function that starts the reading:

```js
service("mediakeys")
  .use(input.device({ … }))     // brings a start of its own
  .start(async () => { … })     // and here is another one
```

The second `.start` replaced the first. The service ran, reported no error, and read nothing. This cost two builds of the kernel on the laptop before it was found. Assignment is the obvious way to write such a method, and it is right as long as each property has one author. Fragments exist so that there can be two.

There were two possible repairs: to refuse the second start, or to run both. Refusing would have been simple, but then the author of a service has to know what is inside each fragment. So all starts run now, in the order in which they are written, and all stops in the opposite order, also if one of them fails.

The other lesson was about where such mistakes are found. A service that describes itself wrongly was refused by the kernel at its start, on the laptop. The description needs no hardware at all. A test now lets every service describe itself on the desk computer, with the kernel's own checks, in one second.

## 8. Four sockets, three ways to count

The same work had a second question: what is plugged in at the laptop's USB-C sockets? The laptop has four of them, two on each side. Three parts of the machine know something, and each has a number of its own. For one socket on the right, the embedded controller calls it port 1 and knows volts and amperes. The display engine calls it TC2 and knows the picture. The USB controller calls it 1-3 and knows the devices.

A service, `usbc`, joins the answers and writes one sentence for each socket, for example: *A monitor with a picture of 1920 × 1080. It also gives the laptop 20 V × 3 A, 60 W, and the battery is being charged.* It holds no hardware and decides nothing. Joining is a function without side effects, so each case can be tested on the desk computer: a weak charger, two chargers, one behind a hub.

**When is a charger too weak?** A limit in watts would be wrong in both directions. 15 W fill the battery of a laptop that sleeps, and 45 W may not be enough while all processors work. The battery has the answer: a charger is too weak when it is in use and the battery is being emptied all the same.

**Which number belongs to which socket?** For the two on the right, runs on the laptop had shown it. For the left side the first version of the table claimed the same. The run that it cited had shown that two of the *USB* numbers belong to one socket. It had not shown the embedded controller's number. The table now has a field for how each number is known, and the page says "read, not tried" where nobody has measured.

The first run on the laptop then found a mistake that the tests could not find, because they had been written from the same table. A card reader was plugged in, and its socket said only *A device.* The table gave the SuperSpeed ports as 1 to 4 of their controller. Port 1 of that controller is one of USB 2, so the four are 2 to 5, and the reader at port 5 belonged to no socket. With the right numbers something else appeared: on the left side the order of the USB 2 ports crosses the order of the SuperSpeed ports. The remaining question, which of the embedded controller's two left ports is which, can be answered only while one of the two sockets is empty. The service now notices that moment by itself.

At the second look all four sentences were right: nothing, a charger with 60 W, a hub with a network adapter, a card reader. It is tempting to take this as the answer, and it is none. The devices come from the USB controller, and the number in front of them comes from the table. The embedded controller gives the same 14 bytes for both left ports, a device without a contract that takes 5 V. With the two numbers exchanged, the page would have shown the same four lines. A result is evidence only if the wrong assumption would have given another one.

## 9. From a place to a character

A keyboard says only *where* a key is. The key right of T has the same number on every keyboard; an American one has Y printed there, a German one Z. The table that turns places into characters is the layout, and until midday of 26 December four programs of this system had one of their own: the text prompt, the browser, the program that lends the keyboard to a guest, and the driver of the built-in keyboard, whose table nobody read any more.

The first plan kept the tables outside the kernel. A program would ask the service `hid` for the layout, and an event would tell it about a change. Writing this down showed the gap. Between the change and the moment at which a program has read the event, it still translates with the old table, and two programs can disagree about the same key. The gap is short, but every program that reads keys has to be right about it.

The second plan has no such moment. The kernel looks up the character when it puts a key into the queue of the program that will read it, and the number of the key carries the character:

| Bits | Meaning | Right Alt and Q on a German keyboard, which is `@` |
|---|---|---|
| 0–8 | the place | `0x10` |
| 9 | the key goes down | `0x200` |
| 14 | for the text prompt: Caps Lock is on | 0 |
| 15 | the right Alt has chosen the character | `0x8000` |
| 16–30 | the character in Unicode, or 0 | `0x40` |

Together this is `0x00408210`. The place stays in the number, because a game or a guest system wants places and not letters. Bit 15 exists because Alt has two uses. Held with a letter it is a shortcut in most programs. If it has just chosen a character, it has done its work, and a program that still saw Alt would take `@` for a command.

Two details are easy to get wrong.

- **Caps Lock is not Shift.** It changes letters and leaves digits alone. No list of letters is needed to tell them apart: the two characters of a letter key differ by 32, in ASCII and from U+00C0 to U+00FE. That includes ö and Ö, and leaves out ß, whose key has a question mark above it.
- **Each queue has its own held keys.** The character depends on the Shift that is held *for the program that reads*, and not on the one that is held on the desk. The keyboard that is lent to a guest has a Shift of its own.

The American table is compiled into the kernel, because the prompt has to work when no service runs. The other five (British, German, French, Spanish, Italian) are data of `hid`. They were not typed by hand: a script asks libxkbcommon, the library behind the layouts of Linux desktops, for each key and each level. It also compares the kernel's American table, and at the first run it found two differences, both on the key beside the left Shift that an American keyboard does not have.

The kernel accepts a layout from one service only. Whoever says what the keys mean can make a person type something other than what they read on the keys.

What is missing: dead keys, which wait for a second key and give one character for both, and a layout for each keyboard. All keyboards share one.

## 10. What is known, and what is not

| | How it is known |
|---|---|
| 181 devices are read correctly | tests with a public collection, on the desk computer |
| two keyboards and a mouse behind a hub, pulled and plugged | simulator |
| ready 186 to 208 ms after the plug | simulator, 26 December 2026 |
| `hid` ends and comes back | simulator, and tests with models |
| Bluetooth keyboards through `hid` | a model of the radio only |
| any real USB keyboard on the laptop | **not yet**: `hid` runs there, and nobody has plugged one in |
| touchpad, glass and pen through `hid` give the same events | recordings and series by chance, on the desk computer; **not yet** with a hand on the laptop |
| the cost of the hop on the laptop | half 0.106 ms, 99 of 100 within 0.433 ms, the longest 5.256 ms, of 2,000 reports; none lost. The rule allows 0.15 and 0.6 |

The layout (section 9) has passed 58 checks on the desk computer. In the simulator the same eight places were typed under four layouts, and three more under the German one, on the built-in keyboard and on one at USB, and all nine lines on the text screen were right, also after the service `hid` was started again. The first run showed one gap: the text screen has a font of its own, and ö and ß appeared as question marks although the keys were right. It has 28 more letters now. The service `hid` and its American layout have been on the laptop since the afternoon of 26 December. A USB keyboard has not.

### 10.1 Working rules

- Store who holds something, if more than one can hold it. A bit has room for one opinion.
- When a device disappears, release what *it* held, and nothing else.
- A release has to undo the press as it was then, and not as the same key would be understood now.
- Let the part that can fail answer "I do not know you" instead of keeping a numbering in step on both sides.
- What a person types goes to one receiver. Count it, and do not store it.
- Give a message the time at which its content was true. The time of its arrival says something about the way only.
- Before a right result counts as a proof, ask what the wrong assumption would have shown.
- Write the limit before the measurement. Then the number decides, and not the wish for one tidy picture.
- If two authors can set the same property, assignment is a silent loss.

### 10.2 An order for building it again

1. The reader of descriptors, with a public collection of recordings, before any device is touched.
2. The set of holders, with a test for each row of the table in section 3.
3. One kind of wire, which understands for itself.
4. The four calls, and the same tests through them: what comes out has to be the same, line for line.
5. The end and the new beginning of the common service, tested with a key down.
6. Only then the second kind of wire.

## Related notes

- [[PROJECT REPORT - F12-OS - What has to come back when a cable does]]: how the kernel notices a plug at all.
- [[PROJECT REPORT - F12-OS - When a hand lies on the glass and a pen writes]]: where the pen's limits come from.
- [[PROJECT REPORT - F12-OS - Who answers when a host asks a Bluetooth radio]]
- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]

## Sources

- *Device Class Definition for Human Interface Devices*, version 1.11: sections 5, 6 and 8, appendix B; *HID Usage Tables* 1.7.
- Steve Chamberlin, *USB HID Device Report Corpus*, <https://github.com/steve-chamberlin/usb-hid-device-report-corpus>, fetched on 26 December 2026.
- *HID over GATT Profile Specification* 1.0, section 4.8.1; *HID over I2C Protocol Specification* 1.0.
- Linux 7.3: `drivers/hid/hid-core.c`, `drivers/hid/hid-input.c`, `drivers/input/input.c` (`input_dev_release_keys()`, and the times of the repetition).
- In the private repository: tickets F12-HID and F12-HOTPLUG with their guides and diaries; `js/drivers/hid.js`, `hidinput.js`, `hidhub.js`, `hidway.js`, `kernel/keys.c`.
