---
title: "F12-OS: What it takes to say that each of 52 pieces of a laptop works"
aliases:
  - F12-HARDWARE report
  - The hardware table of the Framework Laptop 12
  - What counts as proof that a device works
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - drivers
  - testing
  - measurement
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What it takes to say that each of 52 pieces of a laptop works

On 24 December 2026 a small kernel was made to stop on purpose, with interrupts off, on a Framework Laptop 12. A timer in the laptop's chipset was supposed to notice this and restart the machine after 30 seconds. The laptop came back after 262 seconds. The test script on the other computer looked through its list and printed `OK: 0 checks failed`.

The timer had not run at all. The laptop's owner had waited, and had then pressed the power button. The script had checked that the timer was armed and that the laptop came back, and both were true.

F12-OS is a set of small kernels, written for this one laptop and explained in a textbook. Its subject is the hardware: everything the machine has, and the smallest program that shows for each piece that it works. The case above led to two things that the project had lacked until that evening. The first was a complete list of the pieces. The second was a rule for the word "works". This report is about both: how the list was made, what counts as a proof, in which order the pieces were done, whose help they needed, and what is still open. The pieces themselves are described in some twenty special reports, which are linked where they belong.

> [!summary]
> - The list has 52 pieces. It was made from what another kernel finds in the machine, not from what an operating system needs, and this difference brought up four groups of abilities that the book had never mentioned. Several things stand in no list of devices at all, among them the abilities of the processor and the pins behind a device.
> - A piece counts as proved when our own kernel has used it on the laptop and something that does not depend on our driver confirms the result. 44 pieces are proved, 7 partly, and 1 not yet.
> - Four pieces had a first result that was wrong. A test passed because a person had helped, a limit was so wide that it hid an error of 35 seconds a day, a driver and its test shared one wrong assumption, and a test failed although the device had obeyed.
> - Sixteen pieces were proved in one night by tests that need no hands. At least twelve others needed a hand, an eye or an ear.
> - "Proved" is a statement about one use on one laptop. After a deep sleep, for example, everything that has to do with the picture stays off until the firmware starts the machine again.

**Status.** The table was begun on 24 December at 20:44 and had 44 proved pieces on 25 December at 18:03. The number has not changed since. Several of the partly proved pieces have come further, and the text says where. All results are from one laptop with firmware version 03.09.

## 1. Where a list of pieces comes from

The book had chapters before it had a list. An earlier review had compared them with what an operating system needs and proposed about twenty more. This way of looking has a gap: it finds what is missing for a purpose, and it cannot find what the machine has and nobody asked for.

So the list was made from the machine. Ubuntu, with Linux 7.3, was running on the laptop. One script read over the network what this kernel had found, and changed nothing (`2026-12-24-linux-inventory.txt`). It asked in several places, because there is no single list:

| Source in Linux | What it named | What it cannot name |
|---|---|---|
| `lspci`: functions on the PCI bus | 19 functions, 15 of them with a driver | how many pieces one function contains |
| `lsusb`: devices on USB | camera, Bluetooth radio, card reader, hubs, network adapter | what a device does behind its own controller |
| ACPI and platform devices: what the firmware's tables describe | the three touch devices, the pin controller, the TPM, thermal participants, and names without a driver | whether anything stands behind a name |
| inputs, sensors, lights, sound codecs, screens, batteries | 18 inputs, 3 sensor devices, 7 lights | what the embedded controller keeps to itself |
| the processor's flags | encryption, random numbers, shadow stacks, protection keys, virtualization | how well or whether they work |

Comparing this with the book's text found the gap at once. Virtualization, the instructions for random numbers and encryption, shadow stacks, and the recorder called processor trace appeared nowhere in it. Linux lists all of them for this processor.

### One function, several pieces

A PCI function is a unit of addressing. It says where registers are. It is a poor unit for a proof, because very different machinery can lie behind one address. Function `00:02.0` of this laptop is the graphics device. In the table it is seven pieces: the panel as the firmware left it, the panel's planes and brightness, the monitor, the engine that copies rectangles, the video decoder, the 3D engine and the video encoder. Each needed a driver part of its own, and each has another witness. Function `00:1f.3` is three pieces: speakers, microphones, and a signal processor that our sound goes past.

The opposite happens too. The keyboard, the lights, the fan, the battery, the motion sensors and the USB-C ports are six pieces and no PCI function at all. All of them are behind the embedded controller, a second small computer on the board.

### What no list names

- **The abilities of the processor** appear as flags, not as devices. A flag says that an ability exists. It does not say how to switch it on.
- **The memory module** answers on a bus of its own, SMBus. Linux showed the controller of that bus, not the module.
- **The contents of the firmware's flash** can be read through one PCI function, whose name says only "SPI Controller".
- **Pins.** A touchpad reports through a wire that ends at one of 277 contacts of the chipset. Which one it is stands in the firmware's tables, in a method that has to be executed.
- **Ways of working.** That a device answers at the start says nothing about pulling its plug, letting it sleep, or resetting it after an error. The laptop's owner asked for these the same evening. They became a second list with ten entries, from DMA to power off (section 9).

The list also grew while the work went on. On 25 December the 3D engine got a line of its own, because the piece called "graphics engine" had been proved with the copy engine alone. Minutes later the video encoder and the audio signal processor followed. All three belong to functions that had been in the inventory from the beginning. So the inventory had named them and the list had not: somebody still has to decide what a piece is.

One gap was found only while this report was written. Function `00:14.2`, a block of shared memory in the chipset, has no driver in Linux and no line in our table. Our kernel lists it and does not use it.

## 2. What counts as proof

The rule was written down before any further test:

> A piece is **proved** when our own kernel has used it on the laptop, and something that does not depend on our driver confirms the result.

The first half excludes the simulator. The second half excludes a driver that praises itself. Three weaker statements are easily taken for it:

- **"It was found."** Our kernel had read the camera's name and its settings at every start. It had never received a picture. The questions go through a small channel that every USB device has, the pictures through another one with other rules.
- **"It runs in the simulator."** The simulator had accepted a USB driver from which a step for hubs was removed that real controllers may need. [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub|The report on hubs]] tells that story.
- **"The test says OK."** The script of the first section had said so.

What may confirm a result? Six kinds of witness were used:

| Witness | Example from the table |
|---|---|
| another kernel on the same laptop | Ubuntu's values for the battery, the ACPI tables, the TPM's registers |
| a second device that measures the same | the clock of the chipset for the clock of the processor; the charger chip for the energy counters |
| somebody else's calculation | published examples for AES and SHA; ffmpeg's checksums of decoded films |
| arithmetic before the run | a loop of *n* rounds is 2*n* + 7 instructions; a triangle's points |
| another computer | a camera picture opened there; the network log |
| a person | a tone, a light, a line of text, a pen's stroke |

They are not equally strong. For the abilities of the processor there is often no second device to ask, and the witness is a prediction, for example that a program with a changed return address must be stopped. Why such a prediction can still be a proof, and when it is not, is the subject of [[PROJECT REPORT - F12-OS - Where the right answer comes from when a kernel tests its processor|the report on the processor's abilities]].

From then on, the rule for passing was written before the run. This turned out to be worth more than expected, because a rule can be wrong too, and only a written rule shows it. The motion sensors were expected to give 10 samples a second and gave 25. The firmware's source explains why: the sensors' chip cannot do 10, takes the next higher rate, and the counter counts both sensors (`2026-12-25-gen9-tests.txt`). Register 7 of the TPM was expected to equal Ubuntu's and did not. The difference could be calculated: Ubuntu's boot program adds one event, and our value extended with this event is Ubuntu's, in all 32 bytes. In both cases the laptop was right and the rule was not. Without a rule, both numbers would have passed as "about what one would expect".

## 3. Four pieces whose first result was wrong

### 3.1 The watchdog: a pass by a person, then a pass that came too early

A watchdog is a counter outside the processor. A working kernel sets it back again and again. When a kernel hangs, the counter reaches zero and the chipset restarts the machine.

**First result, run 23:** pass, as told above. The counter had accepted every setting and never counted, because the firmware stops its clock to save power. [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count|An earlier report]] describes the search. The rule was missing a sentence: *nobody has touched the laptop*.

**Second result, run 26:** the counter now ran. The kernel hung, and the laptop came back after 52 seconds. Pass again, since the limit was 90 seconds. Then somebody calculated. The log had promised a restart 30 seconds after the last sign of life. The clocks of both computers showed that it had come after 16.8 seconds at the most (`2026-12-24-cycle26-udp.txt`, `…-cycle26-clocks.txt`). Two more stops, with 60 seconds promised, ended after about 30. The rule had an upper limit and no lower one. A watchdog that comes too early is also broken: it cuts off a test that needs 40 seconds and believes that it has 60.

**The proof, run 38.** The chipset restarts the machine only when the counter has reached zero twice. The driver had reckoned with two countdowns of equal length and had set half the time for each. But on this laptop a register asks for the firmware at the first zero, and Intel had advised authors of firmware in 2002 to set the counter to its smallest value then and to wait. So a kernel has one countdown, and the second belongs to the firmware. To test this, a healthy kernel stopped setting the counter back and watched it:

```text
watchdog: 27.850 s: count 2, TCO_STS 0000 0000, SMIs 145
watchdog: 28.435 s: count 1, TCO_STS 0000 0000, SMIs 145
watchdog: 28.935 s: count 1, TCO_STS 0000 0000, SMIs 145
```

This is the end of the log (`2026-12-25-cycle38-udp.txt`). The zero was due at 29.02 s, and a line for it would have followed a millisecond later. It never came, because the processor was taken away at that moment. The machine restarted 2.4 s later. Afterwards a register of the chipset named its watchdog as the cause (`2026-12-25-cycle38-why-reset.txt`).

Two independent witnesses confirm the result: the battery's clock, which runs through a restart, and the register with the cause. The same run also corrected the rule once more. One step of the counter is not 0.6 seconds, as the data sheet says with the word "approximately", but 0.586. The last line had been expected between 29.4 and 30.6 s, and by the letter of the rule the run had decided nothing. The window was moved afterwards, which is only acceptable because the forty lines before the zero give the length of a step on their own.

### 3.2 The clock: a good measurement, a bad division, and a limit that hid it

The processor has a counter that goes up some two and a half thousand million times a second. A kernel has to find out how fast. Ours compares it for a tenth of a second with a timer of the chipset whose rate is fixed by a standard. In run 25 the result was 2,496,003,056 Hz. Linux says 2,496.000 MHz. This was one of the first seven proved pieces, and the proof holds to this day.

The clock that the kernel made from it was wrong by up to 35 seconds a day. For speed, the code used whole ticks per microsecond:

```c
tsc_per_us = hz / 1000000;      /* 2495997473 / 1000000 = 2495 */
return t * 1000 / tsc_per_us;
```

If the measurement came out a little below 2,496 million, the division dropped almost a whole tick of 2,496, which is 400 parts in a million. In 40 of 58 starts it did.

A test had seen this and had passed. It compared the two clocks over 200 milliseconds and allowed 200,000 ns of difference. On two starts of the same evening it wrote 79,362 ns and 1,095 ns (`2026-12-24-cycle30-bench10.txt`, `…-bench13.txt`). A later test in JavaScript said "measured 2494.943 MHz, and it says 2496.000 MHz" and passed too, because it allowed a tenth of a percent (`2026-12-25-cycle31-tests.txt`).

The repair keeps the rate as a multiplier with ten digits. The better lesson is about the limit. It should come from what can go wrong in the measuring and from nothing else. If one clock is read twice and the other in between, half the distance of the two readings is the largest possible error. With this limit, and 25 millionths on top, the test would have failed on the first evening. After the repair the two clocks were 389 and 652 ns apart.

All these clocks are inside the laptop, and most of them count the same crystal. Compared with a clock outside, it is 7.8 millionths too slow, known to about 6. No comparison inside the machine could have shown that.

### 3.3 The pen: a driver and its test with the same author

The touchscreen describes its own reports, and for the pen it announces 17 bytes. The driver took reports of this length and refused all others. Its tests had a model of a touch controller, and in it the pen sent 17 bytes. All tests passed. When a person put the pen on the glass, nothing appeared.

A probe in place of the driver showed why. The controller fills every report with zeros up to the length of the longest one, 66 bytes. In the probe's log there are 4,566 reports of the pen with 66 bytes and none with 17 (`2026-12-25-run33-gen9-pen.txt`). Fingers had worked, because theirs happens to be the longest report.

The model and the driver were written by the same author on the same evening from the same page of the specification. They agreed with each other, and both were wrong about this device. A test against one's own model shows that the driver does what its author thinks. Whether that is true, only the device can say, or somebody else's knowledge of it. Linux, for instance, refuses only reports that are too long.

After one changed line the pen gave between 16 and 75 % of its greatest pressure and an inclination of up to 60° (`2026-12-25-run33-gen9-hands.txt`). [[PROJECT REPORT - F12-OS - What a device sends and what its driver may refuse|The report on touch devices]] has the details.

### 3.4 The SSD at rest: a test that failed while the device obeyed

This case goes the other way. A drive can be told to enter a state in which it takes less power. The test gave the command, asked for the state, waited seven seconds, and asked again:

```text
FAIL ssd.rest: state 3: it says 0, and after 7 s 0; state 4: it says 0, and after 7 s 0
```

Six explanations were written down, five of them about the drive. The sixth was that the answer had been read wrongly. It could not be excluded, because this word had been 0 for every question ever asked: "state 0", "never sleeps by itself", "borrows no memory". Each of these zeros had looked sensible, and they stood in the book.

The way out was a question whose answer is known from another place and is not zero. A drive has a temperature at which it warns, and it tells this number in two ways. In the simulator, the first way gave 343 kelvin and ours gave nothing. One line passed on an object with a number inside, instead of the number. In JavaScript, taking the lowest five bits of an object gives 0 without any message (`2026-12-25-ssd-zeros-that-mean-nothing.txt`). The test had passed in the simulator before, because the imitated drive put its answers in behind this line.

The proof then avoided questions altogether, since a question might wake the drive. A drive that sleeps cannot read a block at once:

| Seven quiet seconds in | First block afterwards, three rounds | The whole laptop |
|---|---|---|
| state 0 | 0.29, 0.26, 0.31 ms | 21.80 to 21.82 W |
| state 3 | 3.83, 3.64, 3.65 ms | 21.53 to 21.55 W |
| state 4 | 47.87, 48.09, 47.79 ms | 21.51 to 21.54 W |

These are from `2026-12-25-cycle35-bench0.txt`. The time and the power are two witnesses, and neither depends on what the drive says about itself. In run 37 the repaired question gave the states 3 and 4 too. Seven seconds later the drive said 0 instead of 4. Probably another of our own services had woken it, which asks for its health every ten seconds. That is a guess.

### What the four have in common

| Piece | First result | What was wrong | What would have shown it |
|---|---|---|---|
| watchdog | pass | the event had another cause; then no lower limit | a record of the cause; limits on both sides |
| clock | pass | a limit chosen for comfort | a limit derived from the measuring |
| pen | pass | the model had the driver's assumption | a report from the real device, kept as a test |
| SSD at rest | fail | every answer was read as 0 | one question with a known answer other than 0 |

None of these was a mistake in the use of the hardware that the hardware itself could have reported. In each case the machine did what it had been told, and the statement about it was wrong.

## 4. The order in which a machine is brought up

Four rules gave the order. What other tests need comes first. What an operating system needs comes before what is merely there. Reading comes before writing, and sleep comes last. One restart carries several tests, since a restart by way of Ubuntu takes about 50 seconds.

```mermaid
flowchart TD
  A["start by the firmware, memory map (15)"] --> B["paging, interrupts, clocks (3, 5, 6, 7)"]
  B --> C["PCI Express (21)"]
  C --> D["USB controllers and hubs (23)"]
  D --> E["a log over the network, while the kernel runs"]
  E --> F["one kernel starts the next: a new test in seconds"]
  B --> W["watchdog (20)"]
  W --> F
  F --> G["ACPI and embedded controller (16, 27)"]
  G --> H["lights, fan, battery, hinge, USB-C (29, 33 to 36)"]
  G --> I["I²C and pins (25)"]
  I --> J["touchpad, touchscreen, media keys (28, 31, 32)"]
  C --> K["SSD, sound, radios (22, 37, 38, 46, 47)"]
  C --> L["display, then monitor and engines (41 to 44, 50, 51)"]
  H --> L
  K --> S["sleep and waking (48)"]
  L --> S
  J --> S
```

An arrow means "had to work first". Some of them are less obvious than others:

- **The first real driver is the one for the log.** Before it, a run gave one screen of text and what fitted into a firmware variable. On this laptop the log needs the USB controller, a hub and a network adapter, so USB comes before the SSD, although the SSD is simpler.
- **The embedded controller comes before the monitor.** The monitor's plug is seen by a chip behind that controller. The display engine does not know which socket has a screen.
- **Sleep needs every driver.** In S3 nearly every device loses its state. Each driver must be able to set its device up again, and [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep|must give back what it holds]] before. Three attempts to sleep stopped because one display pipe was still sending to a socket whose plug had been pulled.
- **Speed of trying is itself a tool.** When a running kernel could start its successor, a test no longer cost a restart. This step is described in [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]].

![How many of the pieces were proved, partly proved and not yet proved, from the evening of 24 December to the evening of 25 December](_assets/f12-hardware-table-over-time.png)

The figure counts the states in the table as it stood at each change. It shows that the plan was not followed to the letter, and why. The watchdog and the IOMMU stood in the first step, because everything later is safer with them. They were proved at 12:30 on the second day, among the last. Both can leave a machine that does not come back, and a person had to be near the power button. The night went to what needs nobody: between midnight and 07:15 sixteen pieces were proved, most of them by comparison with Ubuntu, with published values or with arithmetic. The steps at 07:51 and 11:11 are two sessions with a person.

## 5. Who and what was needed

### A person

At least twelve of the 44 proofs contain something that only a person could do or notice: a line typed on the keyboard (28), lights that change (29), a finger (31), five fingers and a pen (32), the hinge moved and measured by eye (33), the sound of the fan (35), a charger's plug pulled (36), a tone from the speakers and in headphones (37), the press that allows the microphones and the camera to be opened (38, 39), text read from the panel (40), and random words read from the monitor (42).

Two rules made these minutes count. Every test that needs a person was collected into sessions, and each step could stand alone. And where a person's judgement is the result, the test did not tell the expected answer. The monitor showed random words, while the laptop's panel showed others as a trap. A bar on the screen was painted torn or whole by lot.

### Programs of the makers

A driver may be complete and the device still do nothing, because it waits for a program that its maker has signed.

| Piece | Needs | State |
|---|---|---|
| Wi-Fi (46) | Intel's firmware for the radio, 1,735,904 bytes, and a second file with data for each kind of card | loaded by our driver; it answers 162 ms after its start |
| Bluetooth (47) | Intel's firmware, 746,916 bytes | loaded in 1.65 s |
| Audio signal processor (52) | firmware signed by Intel | not begun. Speakers and microphones work without it |

Equally useful is the list of those that turned out *not* to need one, although Linux loads one: the engines for copying, video and 3D. On this laptop Ubuntu gives work to the graphics engines through a small processor with Intel's program. The older way, a ring of commands in memory for each engine, still works, and JPEG, H.264 and VP9 are decoded without it ([[PROJECT REPORT - F12-OS - What a video engine has to be told about a film]]).

## 6. Where no public document exists

For much of a PC there are good public documents: the processor's manual, NVMe, USB, HD Audio, HID over I²C, ACPI, the chipset's datasheet. For some pieces of this laptop there is none, or only one for a relative. In each case something stood in for it, and each substitute has a limit of its own:

| Piece | What is missing | What stood in | What it cannot say |
|---|---|---|---|
| Embedded controller (27, 28 to 30, 33 to 36) | a description of its commands on this board | Framework's published firmware source, at the very commit that the controller names in its version | nothing about intentions; but it is the program that runs |
| Graphics (41 to 44, 50, 51) | Intel's manual for Alder and Raptor Lake | the manuals for the relatives Tiger Lake and Alchemist, for meanings; Linux 7.3 for which registers this chip has | where two manuals disagree. The laptop decided two such cases |
| GNA (45) | any manual of its registers | a driver that Intel proposed for Linux and that was never accepted; Intel's library with a printed example | how it behaves after an abort; that had to be measured |
| Wi-Fi (46) | the interface between host and firmware | the drivers of Linux and OpenBSD, read side by side | why a step is needed, only that both do it |
| What the firmware does at the watchdog's first zero (20), or when sleep begins (48) | the laptop's firmware is not public | Intel's note AP-725; coreboot and Intel's published code for other boards | what this firmware does; only its effects were measured |
| Pins and sound codec (25, 37) | the board's wiring | coreboot's port for this board, and what the devices say about themselves | nothing essential was missing |
| Touch controller (32) | that it fills reports; its last bytes | a log of raw reports | the meaning of seven of the bytes |

A driver in another system is a good source for *what* to write and a poor one for *why*. For that reason a register was taken from Linux, its meaning looked up in the nearest manual, and the result confirmed on the laptop. Where only one of the three was available, the text of the book says so.

## 7. The 52 pieces

The connection is how our kernel reaches the piece. "EC" is the embedded controller. The last column is the state on 26 December 2026.

| # | Piece | Connected by | What proves it | State |
|---|---|---|---|---|
| 1 | all eight processors, two kinds | local interrupt controllers | all start, work and stop; numbers and kinds as in Ubuntu's list; three top speeds as the limits say | proved |
| 2 | speed control | model-specific registers | the same work timed at two settings and on both kinds of core | proved |
| 3 | paging and protection | processor | five forbidden accesses of the kernel and seven of a program, each with the predicted error | proved |
| 4 | vector registers | processor | four programs keep theirs over 20,000 changes each | proved |
| 5 | interrupt controllers | memory at `FEE00000h`, `FEC00000h` | 1,000 of 1,000 to each processor; messages from USB and SSD | proved |
| 6 | clocks: processor and ACPI timer | instruction; I/O port | each other, Linux, and a clock outside the laptop | proved |
| 7 | clocks: HPET, deadline, battery clock | memory; registers; I/O ports | 20 of 20 alarms each; 2 to 3 millionths apart | proved |
| 8 | rest states, energy, heat | model-specific registers | the charger's chip sees 1.20 to 1.22 times what the package counts; the package rests in C3 | partly |
| 9 | IOMMU | memory at `FED90000h`, `FED91000h` | a wrong write of the SSD is refused, and the log goes on | proved |
| 10 | virtualization | processor | a small guest leaves for the predicted reasons in the predicted order; since then Linux runs in it | proved |
| 11 | random numbers, AES, SHA | instructions | 11 published examples, and our C code | proved |
| 12 | shadow stacks, branch tracking, keys | processor | a changed return address is stopped, an honest one never | proved |
| 13 | counters, processor trace | model-specific registers; memory | 2*n* + 7 instructions; a record equal to the function's path | proved |
| 14 | microcode, weaknesses, machine checks | model-specific registers | 19 of 19 answers as Ubuntu | proved |
| 15 | UEFI | the firmware's calls | more than 30 starts, also from our own card without Ubuntu | proved |
| 16 | ACPI tables and methods | memory | 34 tables as Ubuntu; the battery's method equals our reading 20 times | proved |
| 17 | TPM | memory, command buffer | 33 repeated events give all eight registers | proved |
| 18 | management engine | PCI `00:16.0` | version and 13 clients as Ubuntu | proved |
| 19 | firmware flash | PCI `00:1f.5` | borders as coreboot's; the microcode in it is the one that runs | proved, read only |
| 20 | watchdog | I/O ports of the chipset | section 3.1 | proved |
| 21 | PCI Express | memory-mapped configuration | 19 functions, as Ubuntu | proved |
| 22 | SSD | PCI `01:00.0`, NVMe | checksums of Ubuntu's own files against its signed packages | proved, read only |
| 23 | USB controllers and hubs | PCI `00:0d.0`, `00:14.0` | the live log of all runs | proved |
| 24 | USB storage | USB 3, card reader | 6,070 rows read again by later kernels, also after a loss of power | partly |
| 25 | I²C and pins | PCI `00:15.0`, `00:15.1`, `00:19.0` | 500 transfers without an error; a reset makes each device pull its pin | proved |
| 26 | SMBus | PCI `00:1f.4` | the memory module's size as in the firmware's tables; its thermometer climbs under load | proved |
| 27 | embedded controller | I/O ports | 20 of 22 values equal to Ubuntu's | proved |
| 28 | keyboard | EC as an old keyboard controller; I²C for the top row | a given line of 79 characters, typed by a person | proved |
| 29 | lights | EC | a person saw both change and go back | proved |
| 30 | power button, volume, lid | EC | state read; the lid gives an event | partly |
| 31 | touchpad | I²C | a finger along all four edges | proved |
| 32 | touchscreen and pen | I²C | section 3.3; five fingers at once | proved |
| 33 | motion sensors, hinge | EC | gravity is 1 g; Ubuntu's angle; three positions seen by a person | proved |
| 34 | battery | EC | charge, capacity and voltage as Ubuntu | proved |
| 35 | fan, temperatures | EC; model-specific register | from 4,147 to 2,500 turns a minute and back, heard | proved |
| 36 | USB-C power | EC and two port chips | 20 V and 3 A as Ubuntu; plug pulled and put back | proved |
| 37 | speakers, headphones | PCI `00:1f.3`, HD Audio | a tone, heard from both | proved |
| 38 | microphones | the same function and codec | silence −50.7 dB, our own tone −33.2 dB | proved |
| 39 | camera | USB 2 | a picture of 1920 × 1080 points on another computer | proved |
| 40 | panel, as the firmware left it | memory | a person read the kernel's text | proved |
| 41 | panel: planes, brightness | PCI `00:02.0` | 13 tests; no torn picture in 10 s | partly |
| 42 | monitor on USB-C | PCI `00:02.0`, EC | lit from nothing; four random words read | proved |
| 43 | copy engine | PCI `00:02.0` | 29,197 points filled, 226,803 beside them unchanged | proved |
| 44 | video decoder | PCI `00:02.0` | 75 of 75 pictures with ffmpeg's checksum | proved |
| 45 | GNA, a unit that multiplies | PCI `00:08.0` | Intel's printed example; 1,000 requests as the processor calculates | proved |
| 46 | Wi-Fi | PCI `00:14.3` | joined to a network; 94.2 Mbit/s to the laptop; another computer reads our pages | partly |
| 47 | Bluetooth | USB 2 | firmware runs; hears devices nearby; has sent nothing | partly |
| 48 | sleep and waking | ACPI, chipset | S3 ten times, the longest 1,201 s; 2,048 of 2,048 pages unchanged | proved |
| 49 | heat limits, telemetry, crash log | PCI `00:04.0`, `00:0a.0`; registers | the values that Ubuntu reads | proved |
| 50 | 3D engine | PCI `00:02.0` | triangles whose points equal the calculated ones | partly |
| 51 | video encoder | PCI `00:02.0` | a film that ffprobe counts and ffmpeg decodes | proved |
| 52 | audio signal processor | PCI `00:1f.3` | nothing yet | not yet |

## 8. What is not proved, and why

The eight open lines have four different reasons.

**A person is missing.** For the panel (41) somebody has to say that the brightness changes in steps and that the picture is in one piece, without knowing which of two is shown. For the power button and the lid (30) somebody has to press and close. For Bluetooth (47) the radio has never sent anything. The code for pairing is built, and it waits for the owner's word and a device to pair with.

**A test would do harm if it fails.** For USB storage (24) the open question is the most interesting one: a reader that is pulled out in the middle of writing. It is done with a card whose contents may be lost, and it needs somebody at the plug. For the 3D engine (50) it is a reset while a program runs, which can take the picture away.

**The witness is not good enough.** Rest states and energy (8) work, and the package reaches C3 in the running system. But the laptop's counter reads about 10 % more than the battery did, and for two steps two counters contradict each other. [[PROJECT REPORT - F12-OS - Three steps from waiting to resting, and two meters that disagree|A report of its own]] treats this. As long as the third meter has not decided, the piece stays partly proved.

**Something has not happened yet.** Wi-Fi (46) has carried all of the laptop's traffic while no cable was in. It has been watched for 70 minutes in one mode and for 61 minutes in a faster one, and nothing was lost. The second time the cable was in, and the radio had little to do: 667 frames of its own in the whole hour. In both the access point never changed the key that all its stations share (`2026-12-25-cycle50-gen16-one-hour-joined.txt`, `2026-12-26-cycle50-an-hour-with-ac.txt`). The driver has code for this, and it has never run on a real network. The same is true of joining again after S3.

**The audio signal processor (52)** is the only piece that nobody has begun. It runs only programs that Intel has signed. Whether it is worth the work depends on whether the laptop takes less power while it plays and all processors rest.

## 9. What "proved" does not say

**Not every ability has been used.** One use has been tried, with one witness. Eight abilities of proved pieces stand in a list of their own, for example a lower refresh rate for the panel, sound through the monitor's cable, or several queues of the SSD.

**It does not say that the device can be used in every way.** Ten ways of working are listed beside the pieces. Only power off and restart are fully proved there. DMA, interrupts, hotplug, the sleep of single devices, the sleep of the laptop and recovery after an error are partly proved. Two are not begun: several processors that use one device at once, and memory that is lent to a device and taken back in batches.

**It may not hold after a sleep.** In S3 nearly every device loses its state. After the first long S3 most pieces worked by themselves, because our drivers set them up at each start anyway. The picture did not. Panel, monitor and the engines for copying, video and 3D stayed off, since only a start by the firmware switches the graphics function on (`2026-12-25-cycle48-gen2-devices-after-S3.txt`). The project's rule is now that a piece is finished only when it also works after S3. By that stricter rule, the number would be smaller than 44.

**It says nothing about other machines.** There is one laptop, with one firmware, and one of each device.

## 10. What holds elsewhere

- A list of pieces should be made from the machine, with another operating system as the instrument. It finds what no list of features contains.
- The unit of the list should be "what needs a driver part and a witness of its own", not "what has an address".
- An independent witness is nearly always available if one looks for it before writing the test: another kernel on the same machine, a published example, a second clock, the charger.
- A device's firmware can be a better source than a manual, if it is published and if the device names the commit from which it was built.
- The order from log to sleep holds for any computer without a serial port. What changes is the first link of the chain, whichever device can carry a log.
- The special values, such as 2.4 seconds at the watchdog or 66 bytes from the glass, belong to this laptop.

## 11. Limits and open questions

- The states were set by the people and programs that did the work. No outsider has repeated the tests.
- The witness "Ubuntu says the same" is weaker than it looks where our driver was written after reading Linux. Both may then share a mistake. For values that Linux only passes on from a device, this matters little. For values that it calculates, it does.
- The count of 52 depends on where one draws the lines. It is a measure of progress on this list and cannot be compared with another project's.
- What is `00:14.2` for, and does it belong into the table?
- Which of the 44 proofs would survive the four questions of section 3, if they were asked of each? Only some have been looked at again.

## 12. Working rules

1. Write the rule for passing before the run, with limits on both sides, and name the witness.
2. Derive a limit from the error of the measuring. Do not choose one so wide that it never bothers anybody.
3. When something happens, ask for its cause. That it happened is not enough.
4. Before trusting a reading of 0, read something from the same place that is known not to be 0.
5. Keep raw data from the real device as a test. A model of one's own repeats one's own assumptions.
6. When a result breaks a rule, first find out whether the rule or the machine is wrong, and write down which it was.
7. Collect what needs a person, and do everything else while nobody is there.
8. Put the risky step where somebody can press the power button, even if the plan wanted it earlier.

## 13. Added on 26 December, noon: two pieces that lost their "proved"

This report said 44 of 52. Since the morning of the same day the table has 42 proved pieces, 9 partly proved, and 1 not yet. Nothing had broken. Two states had been given with a rule that was too mild, and they were taken back.

**Sleep (48).** Ten sleeps in S3 had passed: the clock, the memory's sample pages, all functions on the bus, the network. By the row's own condition that was enough. But the table has a second rule, set on 25 December and quoted in section 9: a piece is finished only when it also works after S3. After each of those ten sleeps the screens stayed dark, and so did the engines behind them. A laptop whose memory survives and whose picture does not has not come back. The row says "partly" again, with what is open: the picture after S3, and the lighter kind of rest that Intel calls S0ix.

**The unit that checks the memory accesses of devices, the IOMMU (9).** Its proof was good. In two runs the domains were on, everything worked, and a wrong write of the drive was refused. Then daily work went on, and there the unit is off. A protection that has been shown and is not used protects nobody. The row now asks for more: the unit is on in the usual state of the system, every device works under it, and it stays on over a handover. The switch for this exists, and the trial is described in [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]].

Both cases have the same form. The proof answered "does it work?", and what the reader of the table wants to know is "can I rely on it?". Between the two lies the usual state of the machine: after a sleep, after a day, with everything else running.

The numbers in sections 1 to 12 are those of the night and were left as they were. Three other rows have moved without changing their state:

- **Wi-Fi (46)** has carried 310.3 Mbit/s to the laptop and 168.9 from it with a channel of 80 MHz, against 106.3 and 82.7 with 20 MHz in the same run. It stays "partly", because a change of the shared key has still not been seen, and because the wide channel has not been watched for a day.
- **The audio signal processor (52)** is no longer a piece that nobody has begun. The code that loads its firmware is built and off by default. When the table was written at 10:44, it had not run on the laptop, so the state is still "not yet".
- **The video decoder (44)** starts a film with the right speed from its first four pictures.

A table of this kind is worth something only if a state can also go down. In the two days before, it had only gone up.

## Sources

All logs are in the project's repository, in `notes/hw-runs/`. The table with a log for each line is the analysis of ticket F12-HARDWARE, section 3; its script `23-the-table-over-time.py` made the figure from the table's own history. Reference 02 of the same ticket has the tests that need a person.

- **The list:** `2026-12-24-linux-inventory.txt`.
- **Watchdog:** `2026-12-24-cycle23-driver.txt`, `2026-12-24-cycle26-udp.txt`, `2026-12-24-cycle26-clocks.txt`, `2026-12-24-cycle27-udp.txt`, `2026-12-25-cycle38-udp.txt`, `2026-12-25-cycle38-why-reset.txt`. Intel, *700 Series Chipset, Volume 2* (743845), section 31.1.5; Intel AP-725, page 20.
- **Clock:** `2026-12-24-cycle30-bench10.txt`, `2026-12-24-cycle30-bench13.txt`, `2026-12-25-cycle31-tests.txt`.
- **Pen:** `2026-12-25-run33-gen9-pen.txt`, `2026-12-25-run33-gen9-hands.txt`. Linux 7.3, `i2c-hid-core.c`.
- **SSD:** `2026-12-25-run34-gen6-sleep.txt`, `2026-12-25-ssd-zeros-that-mean-nothing.txt`, `2026-12-25-cycle35-bench0.txt`, `2026-12-25-cycle37-bench0.txt`, `2026-12-25-run33-gen9-ssd.txt`.
- **Rules that were wrong:** `2026-12-25-gen9-tests.txt`; for the TPM, the ticket's design document 03, section 11.
- **Radio:** `2026-12-26-cycle50-wifi-ac-judged.txt`, `2026-12-25-cycle50-gen16-one-hour-joined.txt`, `2026-12-26-cycle50-an-hour-with-ac.txt`, `2026-12-25-run34-gen3-wifi-load.txt`.
- **After sleep:** `2026-12-25-cycle48-gen2-devices-after-S3.txt`, `2026-12-25-cycle40-sleep-S3.txt`.
- **By hand:** `2026-12-25-run34-gen29-by-hand.txt`, `2026-12-25-cycle36-gen0-plugs.txt`, `2026-12-25-run34-gen30-monitor-cable.txt`.
- **Engines:** `2026-12-25-run34-gen30-graphics-results.txt`, `2026-12-25-cycle49-gen31-h264.txt`, `2026-12-25-cycle49-gen24-video-film.txt`, `2026-12-25-cycle36-bench1.txt`.

## Related notes

One report for each group of pieces, by the numbers of section 7:

- 1 and programs on several processors: [[PROJECT REPORT - F12-OS - How a kernel for one processor lends seven more to its programs]]
- 2, 8, 49: [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]], [[PROJECT REPORT - F12-OS - Which program takes the watts when no meter sees a program]]
- 9: [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- 10: [[PROJECT REPORT - F12-OS - What Linux needs to find in a computer that a program plays]]
- 16, 28, 30: [[PROJECT REPORT - F12-OS - What a kernel must announce before its firmware tells it anything]]
- 23 and hotplug: [[PROJECT REPORT - F12-OS - What has to come back when a cable does]]
- 24: [[PROJECT REPORT - F12-OS - What a disk from a stranger may claim and what our own must keep]]
- 27, 29, 33 to 36: [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]]
- 31, 32: [[PROJECT REPORT - F12-OS - When a hand lies on the glass and a pen writes]]
- 37, 38: [[PROJECT REPORT - F12-OS - Which sample is being heard now]]
- 39: [[PROJECT REPORT - F12-OS - What a camera may be asked before anybody has pressed]]
- 40 to 42: [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - What a kernel has to know to light a monitor on USB-C]]
- 43, 44, 50, 51: [[PROJECT REPORT - F12-OS - What a 3D engine asks of a kernel without a graphics driver]], [[PROJECT REPORT - F12-OS - Decoded, drawn, shown and seen]]
- 45: [[PROJECT REPORT - F12-OS - What a unit that multiplies waits for]]
- 46, 47: [[PROJECT REPORT - F12-OS - What a Wi-Fi driver must know before a laptop can drop its cable]], [[PROJECT REPORT - F12-OS - Who answers when a host asks a Bluetooth radio]]
