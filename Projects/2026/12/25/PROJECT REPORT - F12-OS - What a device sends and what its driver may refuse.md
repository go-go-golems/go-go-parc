---
title: "F12-OS: What a device sends and what its driver may refuse"
aliases:
  - F12-TOUCH report
  - F12-OS touchpad, touchscreen and pen
  - HID over I2C from JavaScript
tags:
  - project
  - operating-systems
  - hardware
  - input
  - drivers
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a device sends and what its driver may refuse

A pen was held over a touchscreen, and the screen showed nothing. Fingers worked, all tests of the driver had passed, and the same pen drew on the same laptop under Linux. The pen had been sending a report every few milliseconds. The driver threw each one away, because the report was longer than its own description said, and the driver believed the description.

A driver has to refuse something. Bytes that arrive are not always a report: they can be the leftovers of an older answer, or nothing at all. If the rule for refusing is too weak, a finger appears that is not there. If it is too strict, a pen disappears. This report follows the bytes from two wires to a finger's position in millimetres, and shows how such a rule is found, and why tests against a model could not find the mistake in it.

F12-OS is a set of small kernels for the Framework Laptop 12, explained in a textbook. In one of them, Glimmung, everything above the kernel is a *service*: a program with a name and with calls that others can use. The drivers of the touchpad and of the touchscreen are such services. They are written in JavaScript, run without the kernel's rights, and can be replaced while the kernel runs.

> [!summary]
> - Three devices of this laptop speak HID over I²C: the touchpad, the touchscreen with its pen, and the media keys. One bus driver, one parser and one loop serve all three.
> - A report descriptor says where each value stands. A driver that looks for fields by their meaning also reads a similar device with another layout.
> - The specification says how long a report is. The touchscreen fills every report up to its longest one. Linux never checks the difference; our driver did, and lost the pen.
> - A model that was written after the same page as the driver has the same mistake. What found the error was a program that recorded everything and judged nothing.
> - A driver that asks without being called sees leftovers. Their first byte could be explained exactly. A driver that waits for the device's own wire sees almost none, and takes 0.02 % of a processor at rest instead of 0.5 to 0.8 %.

**Status.** All of it has run on the laptop, on 25 December 2026. One person has drawn along the edges of the touchpad, clicked it, put five fingers on the glass, and used the pen. What the devices say of themselves was compared, byte by byte, with what Ubuntu reads on the same machine. Not measured is what a driver that waits costs while a finger moves. Where this report gives a reason that nobody can look up, it says so.

## 1. Three devices on three buses

I²C has two wires, one for the clock and one for the data. The host sends an address of seven bits, and the device with that address answers. Nobody announces itself: a host has to know the address. On a PC the firmware's tables have it.

| Device | Bus and address | Longest report | Report descriptor | What it says of itself |
|---|---|---|---|---|
| Touchpad, PixArt | I2C4, 2Ch | 32 bytes | 670 bytes | 111 × 69 mm, 1354 × 841 units, 5 fingers |
| Touchscreen and pen, ILITEK | I2C0, 41h | 66 bytes | 837 bytes | 262.7 × 164.2 mm, 10 fingers; a pen with 4096 steps of pressure |
| Media keys, from the laptop's embedded controller | I2C1, 50h | 5 bytes | 50 bytes | keys such as "brighter" |

The buses hang on DesignWare I²C controllers in the chipset. A program does not move the wires itself. It writes commands into a queue, and the controller makes the clock and the bits.

Two things had to happen before the controller answered at all. They show how much a running Linux hides:

- **It had no address.** The firmware leaves the field for the address of its registers (BAR 0) empty. The kernel has to choose a free range and write it there. The model from which the book's own exercise had been written had an address already, so the exercise would have stopped on the real laptop, without a message.
- **It was held in reset.** The block has a private register at offset 204h. After 0 and then 7 are written there, the type register reads 44570140h, which says "this is a DesignWare I²C controller".

## 2. One transfer, byte by byte

A HID-over-I²C device begins with a *HID descriptor* of 30 bytes. Its place is a register number, 20h for the touchpad. In the driver, the question is one line:

```js
await pad.write([0x20, 0x00]).read(30);
```

The driver turns this into 32 entries of the controller's queue. Bit 8 means "read a byte", bit 9 "end the transfer after this one", bit 10 "send a START again first":

```text
020          write 20h
000          write 00h
500          START again, read a byte
100  × 28    read a byte
300          read the last byte, then STOP
```

On the wires these are 34 bytes, because the address is sent twice, once for writing and once for reading. Each byte takes 9 clocks, eight bits and one acknowledgement. 306 clocks at 400 kHz are 765 µs. Measured were 819 µs for the touchpad and 778 µs for the touchscreen.

The answer begins like this:

```text
1e 00   00 01   9e 02   21 00   24 00   20 00   …   22 00   23 00   3a 09   39 02
30      1.00    670     21h     24h     32          22h     23h     093A    0239
length  version ├─ report descriptor ─┤ ├─ input ─┤  command data    vendor  product
                 length  register        register, longest
```

The numbers of the registers belong to the device. The touchpad takes requests at 22h, the touchscreen at 05h. So a driver must not contain them. It reads them.

### Is the clock what the table says?

Linux has a table that gives 133 MHz for the clock that feeds this controller. No register confirms it. The bus itself can. The time in which the clock wire is high is a count of that input clock, so one more count makes every bit longer by exactly one period. 400 more counts made a bit 4.01 µs longer on both buses. One period is therefore 10 ns: the clock has 100 MHz.

The consequence was harmless. With the counts that Linux computes for 133 MHz the buses run at about 310 kHz instead of 400, and the standard sets only an upper limit. The method holds elsewhere: a table of clocks is a claim about a chip, and a bus on which one parameter can be varied is an instrument that checks it.

### May the program pause?

An ordinary program can be interrupted at any moment, also between two commands of a transfer. The queue then runs empty. What does the controller do? Intel's two manuals disagree. One says that a STOP is sent, which would cut the transfer in two; the other says that the controller holds the clock wire low and waits. The choice was made when the chip was built, and no register tells it.

The laptop decided it. The program wrote the register number, waited, and only then queued the reads. After pauses of up to 1000 ms both devices still gave the right 30 bytes, and the status showed "clock held" and no STOP. So a program without special rights can drive this bus. It can even look at the first bytes of an answer before it decides how many more it wants. The next sections depend on this. On another chip it has to be tested again.

## 3. Where a value stands: the report descriptor

After the start the device sends *reports*, small packets that say what is happening now. The *report descriptor* explains them. It is a list of items such as "the next 16 bits are X, from 0 to 1354, which is 111 mm". Every value has a *usage*, a number with a meaning that is the same for all makers: page 0Dh, usage 42h is "Tip Switch", 1 while a finger touches.

It is tempting to look at one report, find X at byte 4, and write 4 into the driver. We parse the descriptor and ask by meaning. A driver writes down what it wants, and the parser finds the bits:

```js
const finger = (f) =>
  f
    .field("id", "Contact Identifier")
    .field("down", "Tip Switch")
    .field("x", "X", { unit: "mm" })
    .field("y", "Y", { unit: "mm" })
    .field("sure", "Touch Valid", { missing: 1 });

const Pad = hid
  .view("Touch Pad")
  .each("places", "Finger", finger)
  .field("count", "Contact Count")
  .field("time", "Scan Time", { unit: "ms" });

const read = Pad.on(pad.reports); // finds the bits, or says what is missing
```

There is a concrete reason. The larger sister of this laptop, the Framework Laptop 13, has a touchpad with the same name in the firmware's tables and another chip, whose reports have six bytes for each finger in another arrangement. The same view, laid on that descriptor, reads both. With fixed positions the driver would have shown wrong fingers there, and no error.

The unit is part of the question as well. A service that gives millimetres can say "a tap moves less than 3 mm" for the touchpad and for the glass. In raw units that would be a different number for each device.

### A setting that was already right

After a reset, a touchpad behaves like a mouse, so that any firmware menu can use it. It reports fingers only after the host has set *Input Mode* to 3. When our driver asked for the first time, the answer was 3 already, although nobody had set it:

```text
22 00 36 02 23 00      →   04 00 06 03     GET_REPORT, feature 6: the value is 3
22 00 00 01                                RESET
22 00 36 02 23 00      →   04 00 06 00     the value is 0
22 00 36 03 23 00 04 00 06 03              SET_REPORT: 3
```

Ubuntu had written it before the restart, and a warm restart does not take the power from the touchpad. A driver that forgets this step works after each restart from Linux, and fails after the laptop has been switched off. The general rule: a driver resets its device first and then sets everything that it needs, also what is already set. Otherwise it is tested in a state that somebody else has made.

## 4. Asking without being called

A device has a third wire for "I have something to say". On this laptop it ends at a pin of the chipset, and at first our kernel could not listen to pins. So the driver asked, 50 times a second at rest and 250 times while something touched. This is called *polling*. The specification does not provide for it: a host reads because the wire is low. So the specification does not say what comes if the wire is not low.

| Device | What it answers when there is nothing |
|---|---|
| Touchpad | the length 0, which by the specification means "I have just been reset" |
| Touchscreen | its last answer once more, but with a wrong first byte |

The first line means that a polling driver cannot recognise a reset by the length 0. It has to look at something that a reset changes, such as the Input Mode.

The second line looked like disorder. After the 30 bytes `1e 00 00 01 45 03 …`, the next question gave `03 00 00 01 45 03 …`. Since the first two bytes are the length, the driver saw invented lengths. A script then took all cases from two logs and tested one rule on them:

> A read begins with the byte that would have come next in the read before. Behind it stands the last answer, from its second byte on, and after its end again from the second byte.

Ten of ten cases fit. The probable reason is that a device must have the next byte ready before the host asks for it, and this one keeps the byte in its output when the host stops. That is a guess about the inside of the chip. The rule itself is an observation.

It has a use. Our driver first reads three bytes, the length and the number of the report. If they do not fit, it reads one more, because the controller can send a STOP only behind a byte. A question that finds nothing thus takes four bytes, and the next answer begins with the fifth byte of the old report. In a report of the pen the fifth byte is the low half of X. So one can say when a leftover will be taken for a new report: if that byte happens to be equal to a permitted length. How that is caught is in section 6.

## 5. The pen that was thrown away

The driver needed a rule to tell a report from a leftover. Its first one came from the specification, HID over I²C 1.0, section 6.1.2: the length counts its own two bytes, one byte for the number of the report, and the report.

| Report | For | Described bytes | Length by the specification |
|---|---|---:|---:|
| 4 | fingers | 63 | 2 + 1 + 63 = 66 |
| 13 | the pen | 14 | 2 + 1 + 14 = 17 |

So an answer counted if its length was exactly the described one. Fingers worked. The pen did not.

There were two explanations, and both were plausible. Linux reads a block of 256 bytes from such devices once, "to enable some devices", as its source says ([hid-multitouch.c, lines 601 to 604](https://github.com/torvalds/linux/blob/v7.3/drivers/hid/hid-multitouch.c#L601-L604)). We never did; perhaps the pen waited for that. Or the reports came and we dropped them.

To decide it, the judging had to stop. A probe took the place of the service. It noted every length and refused nothing. In a few minutes it wrote down 4,566 reports of the pen. All had the length 66, and not one had 17. This is one of them, taken while the pen was above the glass:

```text
42 00              length 66
0d                 report 13, the pen
10                 in range; the tip does not touch
3d 1d   17 12      X 7485 = 120.0 mm    Y 4631 = 79.2 mm
00 00              pressure 0
8a 09   dc 0d      leaning by 24.42° and 35.48°
64                 battery 100 %
44 92              the time of the scan
00 … 00            41 zeros
3b 00 2a 00 03 01 00     seven bytes that the descriptor does not describe
41                 a checksum
```

The controller has one size for everything. Its longest report has 66 bytes, and it fills all others up to that. The fingers' report is the longest one, so the driver's rule had been right for it by coincidence.

Linux had never met the difference. It refuses a length that is *greater* than the longest one that the device has declared ([i2c-hid-core.c, lines 565 and 566](https://github.com/torvalds/linux/blob/v7.3/drivers/hid/i2c-hid/i2c-hid-core.c#L565-L566)), and does not compare a smaller one with the description. The device does not follow the letter of the specification, and it works with an operating system that does not check it.

Why not take Linux's rule? Because Linux asks only after the wire has called, and our driver asked all the time. The leftovers began with lengths such as 61 and 117. The rule that serves both cases permits two lengths and no others:

```text
all    = the length that the device says
least  = 2 + 1 + the described bytes of report number n
accept if  all = least  or  (all > least and all = the longest length of the device)
then cut everything behind the described bytes
```

With this change eight strokes were drawn. Their greatest pressure lay between 16 % and 75 % of what the pen can report, and it leaned by up to 60°. The block of 256 bytes is not needed.

The pen's last byte could be explained as well. In all six reports that were written down in full, the 64 bytes behind the length add up to a multiple of 256. It is a checksum, which no description mentions. What the seven bytes before it mean is unknown.

```mermaid
flowchart TD
    S[specification: length = described bytes + 3] --> D[driver accepts 17 only]
    S --> M[model of the device sends 17]
    D --> T[tests: driver and model agree]
    M --> T
    G[real glass sends 66] --> X[refused, without a word]
    D --> X
    P[probe: records all, judges nothing] --> R[4,566 times 66, never 17]
    G --> P
```

### Why no test found it

There was a test with a pen in it. It ran against a model of a touchscreen, and the model had been written on the same evening, by the author of the driver, after the same page of the specification. The model sent 17 bytes because the specification says 17. The driver took 17 for the same reason. The test showed that the two agree. It could not show that they agree with the glass.

Two rules follow, and they hold for any driver:

- **A witness has to come from outside.** For the descriptors that was Ubuntu, which had read the same 670, 837 and 50 bytes with a program that shares nothing with ours. For the pen it was a hand.
- **Refusing is an event.** The driver now counts what it throws away, by reason, and keeps the last example. A page that says "4,566 answers refused, the last one with length 66 and number 13" would have shortened the search to one look. Silence and "nothing happens" are the same on a screen.

The model fills its reports now, too. This finds the same mistake if it comes back. It will not find the next one.

## 6. Being called

On the same morning the kernel learned to wait for the three wires. The way from the pin to a program, and the measurement that at first mostly measured itself, belong to the report [[PROJECT REPORT - F12-OS - What a kernel must announce before its firmware tells it anything]]. For the drivers it changed one loop:

```text
repeat
    wait until the wire is low, at most 1 s; 100 ms while something touches
    read a report; is it one, by the rule of section 5?
    are its bytes equal to those of the last report with this number?
        yes: count it as "repeated" and drop it
        no:  give it to everybody who follows this device
```

The third line removes the leftovers that pass the length by accident. Every real report of a finger or of the pen contains the time of its scan, so two equal reports are one report, read twice.

The wait has an end on purpose. A device that has lost its power never pulls its wire, and one that resets itself forgets its Input Mode. A driver that only waits would not notice either.

| At rest, part of one processor | Asking 50 times a second | Waiting |
|---|---:|---:|
| Touchpad | 0.56 % | 0.02 % |
| Touchscreen | 0.51 % | 0.02 % |
| Media keys | 0.76 % | 0.02 % |

The percentages are small in both columns. The difference that matters is the number of times that the processor is woken: 150 times a second before, about three times now. [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]] treats this.

The wire also corrected a number. When the driver was asking, the pen's reports seemed to come 3 to 12 ms apart. By the glass's own clock, with a driver that waits, they come every 3 or 4 ms, about 260 in a second. The larger distances had been ours.

## 7. From reports to what other programs hear

A report is a picture of one moment. Programs want to know what *began*, moved and ended. So the driver follows each contact. The device gives it a number that stays the same while the finger is down, and that is used again later. The driver adds a number of its own that is never used twice, so that a listener can tell a finger that stays from a finger that was lifted and put down between two reports.

A service offers an event for each change, a call for the present state, and a page that draws the touches. An event has positions in millimetres:

```js
bench.hear("touchscreen.fingers", ({ fingers }) => {
  for (const { id, x, y, down } of fingers) draw(id, x, y, down);
});
```

A tap is a *gesture*: something that follows from several events. It is built from the same part as a pen or a finger, a "follower" that gets events instead of reports. The laptop's own menu listens to it, so a tile can be tapped.

A touchscreen also reports the hand that holds the pen. The device has a bit "I am sure that this is a finger" and it is not sufficient. How the driver decides from time and place which contacts count, and what it does with a tap that comes shortly before the pen, has a report of its own: [[PROJECT REPORT - F12-OS - When a hand lies on the glass and a pen writes]].

### What a zero may mean

The pen's report has a field for its battery, 0 to 100. Under Ubuntu, a minute after the start, the pen's battery stood at 0 %, with the status "Unknown". The pen was not empty; it was not there. The descriptor has a way to declare that a value can be missing, and this device does not use it. A program that shows such a value has to keep "zero" and "never heard of it" apart by itself.

## 8. What was proved, and how

The conditions were written down before the first measurement. A rule that proved wrong later stayed in the document with a dated note.

| Question | Condition | Result on the laptop |
|---|---|---|
| Does the bus lose anything? | 500 transfers for each of two devices, no error, always the same 30 bytes | passed; 1,096 transfers in all, no error |
| Is the time right? | 0.95 to 1.25 times the calculated 765 µs | 1.07 and 1.02 |
| Who is it? | vendor, product and both descriptors as in Ubuntu | equal, 670, 837 and 50 bytes |
| Is the size right? | within 3 % of the size that the panel states | 262.7 × 164.2 mm against 263 × 164 |
| Silence | 60 s without a touch give no touch | passed |
| Edges of the touchpad | the path comes within 4 mm of each edge | 0.9 to 110.9 of 111 mm, 0 to 69 of 69 mm |
| Fingers | five at once, with five numbers | passed |
| Pen | seen before it touches; a light stroke below a quarter of the pressure, a firm one above a half | 0.158 and 0.750 |
| Tilt | changes by at least 20° | up to 60° |

More than five fingers have not been tried with a purpose. This matters, because the glass has room for five in one report and says that it can follow ten. The sixth comes in a second report, and that part of the driver has been tried only against a model.

## 9. What went wrong on the way

| Mistake | What showed it |
|---|---|
| The time of a transfer was first judged by how long a program waited for it: 966 µs, over the limit of 956. The program sleeps meanwhile and is woken a little later | the calculation from the number of clocks; the bus itself had needed 819 |
| The live page of the touches stood still after 127 events. For each event the web server's loop left a sleep behind that nobody waited for any more. The kernel allows a program 128 waiting promises, and an empty `catch {}` in the server swallowed the sentence that said so | counting the events, and then printing what had been caught |
| "The first byte of a repeated answer is not a copy of anything we know" stood in the diary | a rule that was tested against logs that we already had |
| The book said that this controller ends a transfer when its queue is empty | the pause of 1000 ms |
| The driver refused what its description did not allow, and said nothing | the pen, and a probe |

Three of the five are the same kind of mistake. Something was dropped, and whoever dropped it did not say so.

## 10. Open

- The processor's time while a finger moves, now that the driver waits.
- Six to ten fingers on the glass.
- The seven undescribed bytes, and whether they would tell which pen it is. This descriptor has no field for a pen's identity.
- Reports of 66 bytes cost 355 µs of processor time, because each byte is fetched by a slow register read. The glass's controller has a DMA engine that is not used; the touchpad's has none.

## Where it is

In the repository `2026-12-24--f12-os`:

- `book/kern/devloop/js/drivers/i2c.js` (the bus), `hid.js` (descriptors, requests, reports), `input.js` (the loop, fingers, pen, gestures); `js/services/touchpad`, `js/services/touchscreen`, `js/services/mediakeys`; tests in `js/tests/input.js`
- ticket F12-TOUCH in `ttmp/2026/12/25/`: the guide, 17 steps of diary, and `scripts/32-the-first-byte.py`, which checks the rule of section 4
- sections 15.1 to 15.6 of the book, with the pen's report byte by byte
- the logs `notes/hw-runs/2026-12-25-cycle31-touch-*.txt`, `2026-12-25-run33-gen9-pen.txt`, `2026-12-25-run33-gen9-hands.txt` and `2026-12-25-ubuntu-touch.txt`

Related: [[PROJECT REPORT - F12-OS - When a hand lies on the glass and a pen writes]], [[PROJECT REPORT - F12-OS - What a kernel must announce before its firmware tells it anything]], [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]], [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
