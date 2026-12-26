---
title: "F12-OS: What a kernel must announce before its firmware tells it anything"
aliases:
  - F12-ACPI report
  - F12-KEYS and F12-BATTERY-LOW report
  - F12-OS firmware methods, events, keys and limits
tags:
  - project
  - operating-systems
  - hardware
  - firmware
  - acpi
  - power
  - testing
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a kernel must announce before its firmware tells it anything

On this laptop the key F8 has a sun printed on it and should make the screen brighter. Under our kernel it was F8 for a whole day, with the Fn key held or not. The keyboard worked, the driver for the media keys was loaded, and both said that nothing was wrong. The cause was one bit in one byte. An operating system has to set it, and ours had not. The program that would have set it is part of the laptop's firmware. Our kernel had run this program at every start, had refused its write, and had put the refusal on a list that nobody read with the right question.

A laptop is not finished when the kernel starts. Its firmware waits to be told that a system is running, and it has answers that exist only as programs which the system must run. Until both happen, function keys mean nothing, a touchpad's interrupt has no known pin, the lid and the power button report to somebody else, and the battery can end the machine without a warning. This report is about these two halves, *running* and *announcing*, and about what a kernel takes over with them.

F12-OS is a set of small kernels for the Framework Laptop 12, explained in a textbook. In one of them, Glimmung, everything above the kernel is a *service*: a program with a name and with calls that others can use.

> [!summary]
> - Some facts about a PC exist only as programs in the firmware's tables. They can be run by a program without rights: it asks the kernel for each byte that it wants to read, and the kernel has no code that writes for it.
> - A refused write is information. The missing announcement stood in our own list of refusals from the first start.
> - One bit changes the behaviour of the embedded controller: media keys, events, one more temperature and the battery's alarm all wait for it.
> - An event line that is active by level has to be silenced by its handler before anybody can deal with the cause. Every cause needs an owner, also the unknown ones.
> - The controller switches a laptop off by its own rules, 30 seconds after the battery falls below 3 %. A system's own limits have to lie above that.
> - A measurement can repeat within a few percent and still show mostly the program that measures. This happened here with the delay of an interrupt.

**Status**, 25 December 2026. On the laptop: the firmware's methods, the interrupts through pins, the announcement, the arrival of four keys of the top row, the limits for heat. In a simulator with an imitated controller only: light and volume that follow the keys, the events of button, lid and charger by interrupt, the end at an empty battery, and the keys that rest when the screen is folded round. Each of these needs a person at the laptop, and that has not happened yet. The text says at each point which kind of knowledge it is.

## 1. Who decides what

Four parties take part, and each has a processor or a program of its own.

```mermaid
flowchart TD
    EC[embedded controller<br/>keyboard, fan, battery, lid, hinge] -->|I/O ports, a wire| CH[chipset<br/>pins, events, power]
    TB[ACPI tables<br/>data and byte code] -->|read at the start| K[our kernel]
    CH -->|interrupt line 9 or 14| K
    CH -->|if SCI_EN is 0| SMM[the firmware's own program<br/>in System Management Mode]
    K -->|one bit: a system runs| EC
    K --> S[services: aml, ec, mediakeys, battery, reserve, heat]
```

- The **embedded controller** is a small computer on the mainboard. It scans the keys, runs the fan, and talks to the battery. How a kernel asks it, and which questions are safe, has a report of its own: [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]].
- The **chipset** collects wires and turns them into interrupts.
- The **ACPI tables** are left in memory by the firmware. Most are lists of numbers. A few contain a tree of names, and some names are small programs, called **methods**, in a byte code named AML.
- **System Management Mode** is a mode of the processor in which a part of the firmware goes on living after the start. It can be called at any time, and the operating system does not see it.

## 2. A fact that has to be calculated

A device on an I²C bus cannot be found by looking. The bus answers only to an address, and the wire with which the device calls ends at one of the chipset's 277 pins. The standard asks the firmware for a method with the name `_CRS`, "current resources". For the touchpad it joins two pieces of data and returns them. The second piece describes the wire:

```text
8C 20 00 01 00 01 00 12 00 01 00 00 00 00 17 00 00 19 00
23 00 00 00 03 00 5C 5F 53 42 2E 47 50 49 30 00 79 00
```

`8C` means "a connection to a pin". Byte 4 is 0: the pin is for an interrupt. Byte 7 is 12h: a level counts, not a change, and the active level is low. Bytes 23 and 24 are the answer that was wanted, `03 00`: pin 3. The text from byte 25 on is the name of the pin's controller.

Why must a program be run for this, if the bytes stand in the table? Because other devices show the reason. The method of the laptop's media keys gives a pin only if a variable named `OSYS` holds at least the year 2012. Another method fills this variable at the start, by asking which versions of Windows the system claims to be compatible with. A kernel that reads the bytes without running the programs is told of an interrupt that does not exist.

## 3. Somebody else's program without the kernel's rights

Linux and Windows run these methods inside the kernel, with all of its rights. They have to, because some methods switch devices off or prepare the machine for sleep. Our kernel only wanted answers, so it could choose otherwise. The interpreter is an ordinary program, the service `aml`. It can touch nothing. The rules:

| What a method wants | What happens |
|---|---|
| Read hardware | The program asks the kernel. The kernel compares the address with a short list, reads, or refuses |
| Write hardware | Nothing. There is no code for such a request in the kernel. The program writes down who wanted to write what, and the method goes on |
| Write the firmware's memory | The bytes go into a private copy, and later reads see the copy |
| Wait | No waiting; only the method's own clock moves on |
| Run for ever | It ends after a million turns of a loop, and the kernel ends a program that calculates for 2 s |

After each run the program puts its memory back as it was after the start. So an answer depends on the hardware and on the arguments, and never on what somebody ran before.

Which addresses belong on the list? Guessing from the standard would have made it far too wide. The tables say it themselves. All methods that only answer a question were run on another computer first, with every read answered by 0, and their wishes were written down. Of 633 methods, 291 read nothing, 318 read only the firmware's memory, and 16 wanted the controller's window. On the laptop 726 methods then made 1,999 reads, and none of them tried to write to the hardware.

The answers were checked against a second way. The method `_BST` gives the battery's state; our service `ec` reads the same numbers directly from the controller. In 20 of 20 comparisons the four numbers agreed. The status of 42 devices is the one that Ubuntu gives on the same laptop.

Showing a method's steps turned out to be as useful as running it. The system's page lists each statement with what it has read. For somebody else's program, that is the difference between an answer and an answer that can be examined.

### Six terms too few

The first load on the laptop left out six parts of the tree. Two reads had been refused, because their addresses were not on the list. That is what a list is for. But a refused read should cost the one statement that needed it, and here whole branches were missing.

The log named an offset for each skipped part, and at that offset stood a statement that was in perfect order. The failed one was directly *before* it. When the interpreter gave up on a statement, its position had already moved to the next; then it "skipped one", which was the next. The same mistake was in the textbook's own interpreter and in six copies of it.

How much had it cost? The laptop had 7,678 objects, and a load of the same tables on another computer had 7,900. The difference, 222, was reported as the damage. It was wrong. The tables look into the machine while they are loaded, and define other devices depending on bits in memory. On the other computer these bits had all been 0. The two loads had different input. A second try let the laptop answer each read over the network:

| Loader | The two reads | Objects | Devices | Methods |
|---|---|---:|---:|---:|
| with the mistake | refused | 7,678 | 317 | 1,982 |
| corrected | refused | 7,892 | 325 | 2,059 |
| corrected | allowed | 8,083 | 334 | 2,165 |

So the mistake had cost 214 objects, and the refused reads another 191. The corrected kernel counted 8,083 on the laptop, as predicted. **When two runs of a program are compared, everything that the program reads belongs to its input**, also the memory that one of them had filled with zeros.

## 4. A wire that calls until it is answered

With pin 3 known, the kernel could let the touchpad call instead of asking it 50 times a second. All 277 pins share one interrupt line, number 14. The line is active as long as any pin has both a *status* bit, set by the chip, and an *enable* bit, set by the kernel. It is a level and not a pulse.

This has a consequence. The wire goes back only when the device's report has been read, over a slow bus, by a driver that is a program and has to be woken first. If the interrupt handler only says "seen", the line is still active, the interrupt comes again at once, and the driver never gets its turn. So the order of steps is fixed:

```text
a program waits for the pin:   clear the status bit; set the enable bit
the wire goes low:             status and enable are 1, line 14 is active
the handler:                   take the enable bit back; read it once, so that the write has arrived
                               wake the program; end the interrupt
the program:                   read the report; the device lets go of the wire
                               wait again, from the top
```

Nothing is lost between two waits. If another report is there, the wire is still low.

Other pins in the same registers are outputs. By the list that the coreboot project has for this board, one of them holds the SSD in reset. A wrong bit there would do harm. So the kernel can set two bits for each of four pins, and has no code that writes to any other word. The test for this file runs against a model of the registers that ends at a write to any foreign bit.

A device answers the order RESET by pulling its wire, so this could be proved without a finger: 15 of 15 times the interrupt came. What waiting saves is in [[PROJECT REPORT - F12-OS - What a device sends and what its driver may refuse]].

### A measurement that measured its own reading

How long does a touchpad need from the order to the wire? Five measurements gave 1.28 to 1.34 ms, and this went into the project's table as a property of the device. Then the same was measured for a pin that was low already, where the interrupt comes at once. That took 614 µs, far too long for a short handler. The registers of the pins sit in the chipset, and one read takes 26 to 42 µs; the first version read 22 of them for each interrupt, to check settings that never change. The second version reads them once:

| | First version | Second version |
|---|---:|---:|
| A wait whose interrupt comes at once | 614 µs | 134 µs |
| RESET to the wire, touchpad | 1.28 to 1.34 ms | 0.51 to 0.55 ms |
| RESET to the wire, touchscreen | 1.12 to 1.15 ms | 0.35 to 0.42 ms |

The first numbers repeated so well *because* they were mostly our own constant cost. A small spread says that a measurement can be repeated. It does not say what was measured. What helps is to change the cost of the measuring program and see whether the result moves.

## 5. The announcement

Now the keys. A key does not know what it means. The embedded controller decides for each press of the top row what it sends, and it asks three questions in this order:

1. Does an operating system run? If not, F8 is F8, whatever else is held.
2. Is the Fn lock on?
3. Is Fn held?

The first question is bit 0 of a byte at the I/O port F00h. A firmware's menu wants F2 and F12 and knows no media keys, so the bit begins with 0. In the controller's public source it is called `ACPI_DRIVER_READY`. On this laptop the firmware's method `EC0.ECDR` sets it, called by `_REG`, the method with which a system says that it can now serve the controller. That is a write, so our interpreter refused it, at every start, as it should.

The search for the reason went wrong first. The record of the keyboard showed plain F7 and F8. In the controller's source the function for the F keys looks at the Fn lock, so a person was asked to press Fn and Esc, and nothing changed. The answer stood in the same file, in the function that *calls* the one that had been read:

```c
/* If still in preOS, pass through everything unmodified. */
if (!is_acpi_driver_ready())
	return EC_SUCCESS;
```

The bit was then set by hand, and what depended on it could be watched. Before, the media keys had reported nothing for a day. Within the next seven minutes, in which somebody pressed the row, they reported 68 events.

| What waited for the bit | How we know |
|---|---|
| The media keys on the row F1 to F12 | seen on the laptop: brighter, darker, F6 and F11. F1 to F5, F9, F10 and F12 have not been seen one by one |
| The processor's own temperature in the controller | seen: it appeared within 12 s, 69 °C |
| Events for a system: lid, charger, battery, port | read in the source: the mask is filled within 250 ms of the bit |
| The battery's alarm at a chosen charge | read in the source. The imitated controller was built after it, and there the first alarm did not come, because the kernel had taken the bit back too early |
| A short press of the power button | read in the source: with the bit it becomes an event; without it, a press ended the kernel through the firmware, which was seen twice |

The kernel now makes the announcement at each start, and takes it back before it ends. The next program that asks for F12 may be the firmware's own menu.

Two lessons are general. **When a function depends on conditions, its caller has to be read as well.** And a list of refusals needs a reader who asks for each entry: who is waiting for this? The entry "`ECDR` wants to write 1 to F00h" had been there since the first load. Its author had filed it as harmless, because the refusal did no harm. The silence behind it did.

### One key, two ways, one owner

"Brighter" does not even come through the keyboard's old interface, which has no code for it that every system knows. The controller is a second input device as well, on an I²C bus, and reports `02 6f 00`: report 2, usage 006Fh, "Display Brightness Increment". Volume comes through the old interface, as `e0 30`. If each program had to deal with both, each would have mistakes of its own, and a program that hangs would take the volume with it. So the kernel takes its part of the row out before any program sees it, and one service, `mediakeys`, says one event for all twelve keys.

What a key *does* belongs to somebody else again. The service that owns a value describes how a person may change it:

```js
service("display").setting("light", (s) =>
  s
    .label("Light")
    .value(() => display.light().percent)
    .levels(({ steps }) => steps())
    .key("darker", ({ darker }) => darker())
    .key("brighter", ({ brighter }) => brighter()),
);
```

The page of settings, the sign on the screen after a press, and the keys are all made from such descriptions. None of the three knows a service by name.

Flight mode needed more care than a switch. The promise is that nothing turns a radio on again. So a call that uses the air is marked as such where it is defined, and is refused while flight mode is on. After a start there is a moment in which nobody knows yet what was set, because the storage has not answered. Then the reply is not "off" but a wait, of 15 s at most.

## 6. Events, and who owns them

A press of the power button may last a tenth of a second. A service that asks five times a second misses about every second one. The controller keeps a list of 64 bits of what has happened; the button is number 3, the charger's plug number 4, the lid 1 and 2. When something is new, it gives a pulse on a wire, and the chipset records "general event 13h".

Who is called then depends on one bit of the chipset, `SCI_EN`. With 0, the firmware's program in System Management Mode runs, and the kernel learns nothing. With 1, the processor gets an interrupt, on line 9. On this laptop the bit is 0 when our kernel starts. The way to change it is again an announcement: a number from the ACPI tables, A0h, written to port B2h, asks the firmware to hand the events over. On other machines the numbers can differ, and the simulator's firmware has the bit set from the start.

What changes hands was worked out before the switch, from the enable bits that the laptop really has. Two causes change their owner: the general event 13h and the button's own bit. And one thing is lost: until now the firmware switched the laptop off when somebody held the button for 4 s. Now the kernel only reports it. At 8 s the chipset does it by itself, without any program, so there is always a way out.

Line 9 is a level as well, and here several causes share it, some of them unknown. The rule of section 4 becomes stricter: *the handler never leaves a cause as it found it.*

| Cause | What the handler does |
|---|---|
| The controller's event | takes its enable bit away. The kernel's loop asks the controller for the numbers, and gives the bit back |
| The button's bit | clears it, and notes "held" |
| Any other enabled cause | takes its enable bit away for good, and writes its name into the log |
| No cause at all, 1000 times | masks the line and says so |
| The controller, more than 100 times in a second | is not heard any more, and the service asks by itself again |

The handler does not ask the controller itself. An answer can take milliseconds, and during an interrupt nothing else runs.

What was on the list before the kernel began to listen is written into the log, and is no event. Otherwise a lid that was closed an hour ago would switch the light off now.

All this has run in a simulator, which has the chipset's part and a power button; the controller was an imitation. One press gave one interrupt and one event. The simulator could not show the most important step: its firmware leaves `SCI_EN` at 1, the laptop's at 0. So on the laptop the events stay off until a person stands beside it and types one line. The gain will not be power. By our own estimate a timer of 0.2 s costs about 0.007 W, too little for the battery's meter to show. The gain is that nothing is missed.

## 7. Where the firmware has nothing to say: heat

It would be reasonable to expect the limits for heat in the tables as well. ACPI has "thermal zones", with methods for the temperature at which a system should slow down, start a fan, or switch off. This laptop has five zones. Their limits are constants, 160 °C and 170 °C. The processor slows itself down at 100 °C, so these numbers never matter. No zone says anything about the fan, and the controller has no event for heat.

The real limits are elsewhere: in the controller, which runs the fan and, by its source, slows the processor down at 75 °C and switches the machine off at 85 °C, measured by a sensor beside the processor; and in the processor itself. They can be read. They are never changed by us; our own limits only stand beside them. A service says at which temperature it wants to do something, and at which lower one to stop:

```js
service("film").use(
  heat
    .limit("film", { above: 80, below: 74 })
    .over(({ slower }) => slower())
    .under(({ usual }) => usual()),
);
```

On the laptop a limit of 63 °C was crossed under load once, and told once, at 74 °C. The processor had climbed 11 degrees within the 2 s between two looks. So such a limit is late by that much, and a number close to 100 °C would be useless. This is worth measuring for every limit that is watched by asking.

One mistake here came from a source that was correct and did not apply. The design said that the fan stands still in a light sleep, with file and line of the controller's source. That file is not compiled for this laptop. The one that is compiled says the opposite. The controller's source is written for many boards, so before a line is cited, the build files have to say that it is part of this firmware.

## 8. When the battery is nearly empty

A gauge in the battery counts the charge, the controller reads the gauge, and the kernel reads the controller. The controller does not only pass numbers on. Its source says what it does near the end:

```text
critical = the gauge says less than 3 %, or the voltage is 9,000 mV or less,
           and no charge is flowing in
critical begins:        send one event, start a clock of 30 s
critical ends:          forget the clock
30 s have passed:       take the power away from the processor
```

It waits for no answer. For the system this is the same as a pulled plug. So the limits of our own have to lie above 3 %. One percent of this battery is about half a watt-hour, which lasts 79 s at 22 W, and 35 s with all cores busy.

| At 5 %, all cores busy | |
|---|---|
| until the gauge says less than 3 % | 70 s |
| until the controller switches off | 100 s |
| what we need: three readings, a countdown of 60 s, our own end | 6 + 60 + 9 = 75 s |

So a small service, `reserve`, says it at 10 %, counts down at 5 %, and switches off at 4 %, with everything saved. Ubuntu's service for this acts at 2 % if nobody has changed it. If the controller does what its source says, that is too late on this laptop.

Three details of the source changed the design:

- **"Charged" is not "plugged in".** The controller looks at the direction of the current. A charger of 15 W on a laptop that takes 20 does not stop the clock. So the service looks at the current, too.
- **One reading decides nothing.** A gauge corrects itself, and a failed reading can be 0. Three readings, two seconds apart, have to agree before the laptop is switched off. In the other direction one is enough.
- **A higher voltage is not a charge.** When the processor rests, a weak battery's voltage rises again. The first text of the rules let the warning disappear then. Now a level only goes up, until a charger comes.

To test this without an empty battery, a charge can be invented. All services then take it for the real one, which is what makes the test worth something. The question what happens if somebody forgets the invented charge was asked late, while writing the text for the person who would use it. The answer was that the battery would say 60 % for ever, the real one would run empty behind it, and nobody would warn. **The tool for testing the protection could switch the protection off**, and all nine test cases passed, because none of them asked. An invented charge now ends by itself when the real battery is at 12 % or the controller calls it critical.

Six mistakes were put into copies of the service, to see whether the tests would find them. They found three. For the others the tests were made stronger.

This part has run only in the simulator. Two of its numbers are guesses: the voltages 9.9 and 9.5 V at which it acts without regard to the percent. The curve of this battery near its end has never been recorded by our system.

## 9. The screen folded round

The laptop's screen turns round to its back. Then the keys lie underneath, and hands press them. The controller knows the angle from two motion sensors and says it over a wire, pin 300, and with event 29. By its source it stops scanning the keys itself above 200°, and scans again below 160°.

It seems that nothing is left to do. One line of the source shows otherwise: once the scan is off, a change of a key is dropped. A key that is *held* while the screen goes round is therefore never released. A system that repeats held keys would repeat it for ever. So the kernel, when the keys begin to rest, sends the release of each key that is down.

One service joins the wire, the lid and the angle, and says one word: closed, laptop, tent or tablet. The kernel drops the keys, and the touchpad's driver leaves its device alone meanwhile and starts it anew afterwards.

A lock on a keyboard is dangerous in itself. If the program that set it dies, nobody can type. So the kernel believes the lock for 5 s only, and the service has to say it again. If the service ends, the keyboard comes back by itself.

### A pause that never arrived

The test for this failed now and then, and the busy computer was blamed. Then the test wrote down how long each change took to be noticed: 995, 996, 1007 and 988 ms. A busy computer gives scattered numbers. These lay on a grid of one second, and the service was meant to look every 0.2 s.

The language of our services has a word `every`, which takes a pause or a function that calculates one. The function was called through a wrapper that catches errors. The wrapper awaited it and did not return its value. No value meant one second. For a few hours every calculated pause in the system had been one second, and no test had failed clearly, because everything still worked, more slowly. After the correction the changes were seen after 161 to 225 ms. The first reaction to the failing test, a longer time limit, had made it pass. It would have hidden the mistake for good.

## 10. What went wrong on the way

| Mistake | What showed it |
|---|---|
| The Fn lock was blamed for the silent keys | the caller of the function that had been read |
| 222 lost objects, from two loads with different input | a load in which the laptop answered each read |
| 1.3 ms as a property of the touchpad | the same measurement with nothing in it |
| The interpreter skipped the statement behind the failed one | the offset in the message, looked up in the bytes |
| A test for events caught every error and said "no controller answers", also for a misspelled word | the test failed where the controller was present |
| A fan "stands still", from a file that is not compiled | the build files |
| The page that shows the keys showed none on the laptop. The stand-in for the service in the simulator had allowed a call that the real one refuses | the first look at the real page |
| A script made for the simulator was run against the laptop and changed the volume | reading the script to its end, too late. It now refuses every address but its own computer |

## 11. What holds elsewhere

- Every x86 laptop with ACPI has methods that must be run, and an embedded controller of some kind. The names `_CRS`, `_BST` and `_DSM` and the byte code are standard. The bit at F00h, pin 3, line 14 and event 13h are true for this laptop. That *some* announcement is expected is usual: ACPI has the method `_REG` for it, and a kernel that does not run it, or refuses what it writes, has to find out what it would have said.
- A system that wants to *use* the methods for power, and not only ask, has to let them write. Private copies and refused writes are right for questions only.
- A line that is active by level needs an owner for every cause that can hold it, before it is opened.
- A firmware that protects the hardware has limits of its own. They have to be read before a system chooses any.

## 12. Open

- With a person at the laptop: light and volume by their keys; the switch of the events to the kernel; five presses, the lid and the charger, each counted; the round with the folded screen; the countdown at an invented 5 %, and once a real discharge.
- What the firmware's own program did at each short press of the button.
- F1 to F5, F9, F10 and F12, one press each.
- What the power button should do. An event only says that it was pressed, and a person has to choose.
- About once in 240 interrupts of the pins, the handler finds nobody who has called. Probably the line has not gone back yet when the interrupt ends. This is a guess. It does no harm and is counted.

## Where it is

In the repository `2026-12-24--f12-os`, under `book/kern/devloop`:

- `user/aml/` (the interpreter's program), `kernel/acpiguard.c` (what may be read), `kernel/pins.c`, `kernel/events.c`, `kernel/keys.c`, `kernel/ecreport.c`
- `js/services/ec`, `mediakeys`, `settings`, `battery`, `reserve`, `heat`; `js/drivers/acpi.js`, `pins.js`, `heat.js`
- the tickets F12-ACPI, F12-KEYS and F12-BATTERY-LOW in `ttmp/2026/12/25/`, each with its guide, its rules for passing and its diary
- the book: chapter 10 (the byte code and its interpreter), section 13.5 (the top row), 13.6 (nearly empty), 13.7 (fan and heat), 15.3 (the interrupt through a pin), 15.7 (the hinge)
- the logs `notes/hw-runs/2026-12-25-run34-gen{1,3,4}-acpi.txt` and `2026-12-25-cycle49-gen2-the-controller-knows.txt`

Sources outside: the [ACPI specification 6.5, chapter 6](https://uefi.org/specs/ACPI/6.5/06_Device_Configuration.html) for the bytes of section 2, and [coreboot's list of pins for this board](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/mainboard/framework/sunflower/gpio.c).

Related: [[PROJECT REPORT - F12-OS - What a laptop's second computer answers and what it waits for]], [[PROJECT REPORT - F12-OS - What a device sends and what its driver may refuse]], [[PROJECT REPORT - F12-OS - What has to be given back before a laptop can sleep]], [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]]
