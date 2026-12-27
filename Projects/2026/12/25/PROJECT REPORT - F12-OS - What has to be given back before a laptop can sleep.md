---
title: "F12-OS: What has to be given back before a laptop can sleep"
aliases:
  - F12-SLEEP report
  - F12-OS suspend to RAM, S0ix and power off
  - S3 in a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - acpi
  - suspend
  - power-management
  - usb-c
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What has to be given back before a laptop can sleep

At 13:24 a Framework Laptop 12 was told to sleep for twenty minutes. The kernel stopped its services, saved its log, parked seven of its eight processors and wrote the last number into the chipset. Nothing happened. The picture stayed on the screen, the light of the power button did not pulse, and no key had any effect. Forty minutes earlier the same laptop had slept three times without a fault.

The reason was a cable that somebody had pulled out before. It took eighty-four minutes and eight more orders to sleep to find it, because the last step into this kind of sleep is not the kernel's own. The firmware takes it, and a firmware that does not come back leaves no message.

F12-OS is a set of small kernels, written for this laptop and explained in a textbook. One of them, Glimmung, has a core in C and its services in JavaScript. This report describes how it learned to sleep: what it has to save, what it has to give back, what every device needs afterwards, and what the sleep costs.

> [!summary]
> - The sleep is a handover. The kernel loads a second copy of itself into memory, lets the firmware switch the machine off, and the copy starts when the machine wakes. No driver has a function for sleeping or for waking.
> - Thirteen orders to sleep were given on 25 December 2026. Ten slept and woke, the longest for 1,201 seconds. Three stopped in the last step.
> - All three stops had one state in common: the display engine was still sending a picture to a USB-C port whose plug had been pulled. With the picture switched off, the same situation slept. Intel's manual asks software to give such a port back before a sleep.
> - Twenty minutes asleep took 18 mAh from the battery, at most 0.69 W. Awake and idle on the battery, the laptop took 9.4 W.
> - Afterwards everything that was tested worked, except the screens. **The built-in screen stays dark until the next normal start. The code that should light it has done so once while the laptop was awake (26 December, section 8.4), and never after a sleep. No key wakes the laptop**, and the reason is unknown.

**Status.** One laptop, one firmware version (03.09), one day of sleeps; sections 4.3, 8.4 and 9.1 were added on the morning after. The sleep to memory is proved for the alarm and for the lid. The light rest S0ix was tried twice and reached only its first stage. Section 10 lists what is open.

## 1. Two ways to sleep

ACPI is the standard that divides this work between firmware and operating system. It numbers the states of the whole machine. Three of them matter here.

| State | What keeps its power | What a kernel finds afterwards |
|---|---|---|
| S0 | everything that the software does not switch off itself | itself |
| S3, "suspend to RAM" | the memory, which refreshes itself, and a small part of the chipset with the clock | its memory; everything else as after power on |
| S5, "off" | the small part of the chipset | nothing, a normal start |

There is also a rest inside S0, called **S0ix** or suspend-to-idle. The kernel keeps the machine and sends every part to its own state of rest. When nothing asks for a clock or a voltage any more, the chipset switches them off, and a counter in the chipset measures how long. The next instruction of the kernel runs when an interrupt comes.

Intel supports S0ix on this processor. Its data sheets for the processor and for the chipset in the same package do not list S3 for this model. The laptop's firmware offers both. So before any code was written, Ubuntu tried both on the same laptop, 30 seconds each:

| | S0ix | S3 |
|---|---|---|
| The clock of Linux stood still for | 30.1 s | 31.2 s |
| The chipset's own counter for the rest | 28.5 s | starts again at 0 |
| Last phase of bringing the devices back | 0.16 s | 8.0 s |

Both worked. This test was worth its two minutes: from then on, a failure of our kernel was a fault of our kernel, or something that it left out.

The decision was to begin with S3, although it is the unsupported way. S0ix needs every part of the machine at rest at the same time, among them the screen, which this kernel could not switch on again. S3 needs only things that the kernel could do already. It also answers in one attempt: the machine comes back, or it does not.

## 2. A sleep as a handover

Linux wakes up inside the same kernel that went to sleep. It has saved the processor's registers, and each driver has one function that puts its device to sleep and one that restores it. For Glimmung this would have meant such a pair for more than a dozen drivers, and each pair can be tested only by sleeping.

Glimmung had something else. During development it replaces itself many times a day. The running kernel loads the next one into a second place in memory, stops every device, and jumps. The new kernel finds the devices as if the machine had just been switched on, starts the services, and gives each service the state that its predecessor left. A normal handover takes about a second.

After S3 every device *is* as if the machine had just been switched on. So the sleep was built as a handover from the kernel to a fresh copy of itself, with the firmware and some seconds in between.

```mermaid
sequenceDiagram
    participant K as Kernel
    participant F as Firmware
    participant C as Chipset
    participant E as Embedded controller
    K->>K: load a fresh copy of itself, stop services and devices
    K->>K: note the settings, fill 2,048 pages with a pattern
    K->>F: leave the address of the waking code in a table
    K->>C: set the alarm of the clock
    K->>C: write "S3, now"
    C->>F: calls the firmware first
    F->>C: writes "S3, now" once more
    C->>E: line SLP_S3# goes low
    E->>E: switch voltages off, let the light pulse
    Note over C,E: asleep, the memory refreshes itself
    C->>E: the alarm: line SLP_S3# goes high
    E->>F: power is back, the processor starts
    F->>K: jump to the address in the table
    K->>K: the fresh copy starts
```

The embedded controller is a small computer of its own on the board. It owns the power switch, the voltages, the keyboard and the lights, and it is awake as long as there is current.

The price of this design is that a program loses what it had only in its own memory and did not hand over. The gain is that waking is no special case. The code that brings a device back after a sleep is the code that starts it, and that code runs every day.

## 3. What has to be ready before the power goes

### 3.1 The number and the register

The chipset has a control register, called PM1 control. Bits 12 to 10 hold a number for the state, and bit 13 is the order to go there. Which number means S3 is not in the standard. Each firmware says it in its tables, in an object named `\_S3`. Here it is 5, in the simulator QEMU it is 1. So the kernel reads it and never has it in its own text. The last steps of a sleep are:

```text
PM1 control := 5 << 10                 the state alone
WBINVD                                 write the caches to memory
PM1 control := 5 << 10 | 1 << 13       and go
```

### 3.2 The caches of the other processors

`WBINVD` writes changed cache lines back to memory. It reaches the caches of the processor that executes it, and the last cache, which all share. It does not reach the first two levels of the other processors. They were parked with whatever they had written last, and their caches lose their power like everything else.

The first version of the design had left this out. The fault would have been rare, and hard to find: now and then some line of memory would have had an old value after a sleep. In the version that ran, each of the seven other processors is started once more, executes `WBINVD` itself, and is parked again.

### 3.3 The address of the waking code

The firmware and the kernel share a table of 64 bytes, the FACS. The kernel writes an address below 1 MiB into it. After the sleep the firmware jumps there, and the processor is in *real mode*, the 16-bit mode in which every x86 processor begins.

The kernel already had code for that situation, because processors 2 to 8 start the same way when the first one calls them. The waking code goes the same path: a small segment table, 32-bit mode, page tables, 64-bit mode, a stack, a jump. Two additions came from reading Linux. It does not trust the segment registers that the firmware leaves behind. And it clears a bit in the register `IA32_MISC_ENABLE` that hides the protection against executing data, because switching on a hidden feature would cause a fault at a moment when no handler exists.

### 3.4 Goodbyes

Two devices want to be told. The SSD gets a shutdown notice, so that it can write down its own tables. The TPM, a chip that keeps measurements of the software that was started, gets the command `Shutdown(STATE)`. That is a different word from the one before a restart, and it tells the chip to keep its registers. After the longest sleep it still had them.

### 3.5 How to know afterwards that it was a sleep

The light of the power button pulses in S3. It pulses under Ubuntu in S0ix as well, so it is no proof. The rules for judging were written before the first run, and they use four witnesses that do not depend on each other:

| Witness | What it has to say |
|---|---|
| The chipset's status register | "was asleep and woke", and which event ended it |
| The battery-backed clock | the time that was asked for, within a few seconds |
| The TSC, a counter in the processor that starts at 0 with it | smaller than before the sleep |
| 2,048 pages all over the memory, each filled with numbers that depend on its address | unchanged |

The third one carries the most weight. A processor that only rested would have gone on counting.

## 4. The first sleep: 21 seconds

At 12:39 the order was given for 20 seconds. The person beside the laptop said that the light was pulsing, and a `ping` on another computer lost its answers. After 29 seconds they came back. The kernel that woke had these lines in its log:

```text
awake again: 21 s by the clock, 20 asked; PM1 status 8400, control 1400
TSC 1570428493199 at the last instruction before, 3805099034 at the first after, …
0 of 2048 pages all over the memory are not as before
```

The status `8400` has two bits set: "woke", and "by the alarm". The TSC counts 2,496 million times a second here. It had stood at 629 seconds, and it was at 1.52 seconds when our first instruction ran. The processor had begun again, and the second number is also the time that the firmware needed for the way back. The network needed 7.3 seconds more, nearly all of it for a USB hub and the adapter behind it, which had lost their power too.

One thing did not come back, as expected: the picture. At a normal start the firmware switches the screen on, and the kernel paints into the finished picture. On the way back from S3 the firmware leaves that out.

### 4.1 The lid

The lid has no connection to the chipset. The embedded controller sees it and pulls one wire, which ends at a pin of the chipset. The firmware had set this pin up in a way that would have made the sleep deaf to it: two bits select which reset brings the pin back to its first settings, and the selected reset happens at the start of every sleep. With other values in these bits the settings stay. The kernel writes them for this one pin, only when the lid is asked for, and the next kernel restores them.

With this change the lid ended a sleep of 60 seconds after 6. The status was `8000`, without the bit for the alarm.

### 4.2 The key that did nothing

In the third sleep somebody pressed the space bar twice. The laptop slept until its alarm.

The firmware of the embedded controller is public. Its list of events that may wake the laptop from S3 contains "key pressed", and from this the plan had concluded that a key would work. The conclusion was too quick. The list says what happens to an event once it exists. The controller's record after the sleep shows that no such event had been made.

A second reading followed every step from the switch under the key to the event, and found nothing that should stop it. Two explanations are left. The controller may have taken the laptop for a tablet, folded over, and switched the keys off. Or the chip that reads the keys has no supply in S3; the controller pulls a line at the start of the sleep, and only a circuit diagram would say what hangs on it. If the second is true, no operating system can be woken by a key from S3 on this laptop. This is not decided.

### 4.3 What the controller's record can say (26 December)

The embedded controller writes a console of its own, and it goes on writing while the processor has no power. The kernel reads it after each waking. After one of the short sleeps of 25 December, 21 seconds by the clock, it had these lines about it:

```text
[93270.286800 power state 3 = S3, in 0x003b]
[93270.288000 power state 8 = S3->S0, in 0x003b]
[93270.363000 event clear 0xf7ffffffffffef60]
[93270.370700 power state 4 = S0, in 0x003f]
[93270.752400 event set 0x0000000000000010]
[93271.200400 event set 0x0000000000000008]
```

The third line answers one question. On the way back the controller throws away all events that are outside its list of permitted ones, and prints the mask with which it does so. The complement is the list itself, `080000000000109F`. Bit 12, "key pressed", is in it. So the program that runs in this controller does permit the key, and not only the source that was published.

The first two lines were read wrongly at first. To name the cause of a waking, the kernel took all events between "S3" and "S3->S0". But the laptop had slept for 20 seconds, and these lines are 1.2 ms apart. The controller prints its state whenever one of its input signals changes, and one changes when the machine wakes. The line from the real beginning of the sleep is not there, because the console keeps only its newest text. A key would have been searched for in a window of about a millisecond.

The test of that code had passed. Its input had been invented by the person who wrote the code, with an event placed between the two lines. Test and code shared the same wrong idea of the record. The test now uses the recorded lines, the kernel takes the events of the last second before "S3->S0", and it also reports how far back the text reaches. Without that number, "there was no key" and "the text does not go back that far" look the same.

The last two lines are the charger's events. They come half a second and nearly a second after the waking, so they did not cause it.

## 5. The sleep that did not begin

The next order was for twenty minutes, on the battery, to measure what a sleep takes. For this measurement charger, monitor and card reader had been pulled out. This was the one that stopped.

### 5.1 What a stop can tell

After such a stop nobody can read a register any more. The screen shows the last line that the kernel printed. The first time that line did not name the step, so the kernel learned to say more before the next attempt: it now writes the number of each step into two bytes of the chipset that survive a reset, and prints a last line directly before the order.

```text
all is ready: PM1 status 0000, enable 4400, control 0001, battery flags 6; now SLP_EN
```

On the second stop this was the last line on the screen. A line for the case that the processor goes on after the order did not appear. So the processor had not come back from the write itself.

That is possible because the write does not go straight to the hardware. A bit in the chipset, `SMI_ON_SLP_EN`, diverts it. All processors stop what they do, and a program of the firmware runs in a protected mode that the kernel cannot look into. That program is expected to do its own work, take the diversion away and write the order once more. In two firmwares whose text is public, coreboot and one by Intel, the program does exactly this and then waits forever, because nobody returns from a sleep to that place. The firmware of this laptop is not public.

So there are two cases that look the same from outside. Either the firmware's program is stuck in its own work, or it has given the order and the chipset does not follow it. The controller's behaviour narrows it a little: it lets the light pulse when the chipset pulls the line SLP_S3#, and the light never pulsed. The chipset had not begun.

The chipset has a watchdog, a timer that resets a machine that hangs. In the first attempt the kernel had switched it off before the order, as Intel advises, without asking what happens if the sleep does not begin. In the second it was running, with 30 seconds. It did not end the stop within eleven minutes. Why not is unknown.

### 5.2 A control

The two stops had everything in common that the good sleeps did not have: no charger, no monitor, no card reader. The first suspicion was that the firmware needs one of them.

Then Ubuntu was started on the same laptop, all three were pulled out, and it slept for 20 seconds without a fault. So did our kernel, when the laptop had been started with nothing plugged in. The question had been wrong. Nothing was missing. **Something was left over from a plug that had been there before.**

### 5.3 Suspects that fit

A cause has to be present in every stop and absent from every sleep. With few attempts on record, many things pass this test. Two of them looked good.

The first was a byte in the memory that the firmware shares with the operating system. It says whether a charger is connected. When the charger is pulled, the embedded controller reports it, and Linux runs a small routine from the firmware's tables that corrects the byte. Our kernel does not. In the stops the byte said "charger", and there was none. There was a mechanism, a difference from Linux, and a wrong number.

The second was the controller's list of unread events. Linux reads it, our kernel does not, and in the stops the news about the charger and the USB-C ports were waiting in it.

Neither of these is evidence that it *was* the reason. The test was to look for the same state in a sleep that works. The kernel printed both before each order, the laptop was started with its charger, the charger was pulled, and the order was given. The byte was wrong, the events were waiting, and the laptop slept for 21 seconds. Both suspects were gone in one run. Later the byte turned out to say "charger" after every start, with or without one.

### 5.4 One plug at a time

The remaining runs changed one plug each. The last two differ in the driver alone. Both began with a normal start on the battery with a monitor plugged in, which the firmware lit. In both the monitor was pulled out and the order was given. In the first, the kernel's driver did not know that port and left it alone. In the second it knew the port, and switched the picture off when the plug went.

The numbers are from the display engine, read seconds before the order. A *pipe* is the part of the engine that puts a picture together. A *port* is the way out to one socket.

| Register | What it says | First run | Second run |
|---|---|---|---|
| 71008h | the pipe is on, and runs | `C0000000` | `00000000` |
| 64300h | the port is on, and its wires belong to the display | `80101C46` | `00000080` |
| | then the order to sleep for 20 seconds | **stopped** | **slept, 21 s** |

The prediction for the second run had been written down before: it sleeps, and the state is right if 71008h reads 0.

Seen from the kernel, a pipe that sends into an empty port is harmless. It goes on calculating 148.5 million points a second, and no rule in the hardware ends that when the plug goes. The engine sets a bit that says so and waits for software.

The runs prove that this state stops the sleep. They do not say which part of it does. The driver ends all of it together: the pipe, the port, its clock, its power, and the ownership of the wires. There was one more difference between the two runs, too. The better driver had put its own picture on the monitor before the plug was pulled. At the moment of the order nothing of that was left on, and it was counted as no difference. That is a judgement.

### 5.5 All thirteen

| Run | Pulled out since the start | The second pipe at the order | Result |
|---|---|---|---|
| 40, three times | nothing | sends to a monitor | slept |
| 42 | charger, monitor, card reader | sends to an empty port | **stopped** |
| 43, twice | nothing; the plugs went in later | off | slept, 21 and 71 s |
| 44 | charger, monitor, card reader | sends to an empty port | **stopped** |
| 45 a | nothing was ever plugged in | off | slept |
| 45 b | card reader | off | slept |
| 46 | charger | off | slept |
| 47 | monitor | sends to an empty port | **stopped** |
| 48, first | monitor | switched off by our driver | slept |
| 48, second | (after the first) | off | slept, 1,201 s |

The third column is not equally certain in each row. In run 47 the registers were read before the order. In run 44 nobody read them, but the monitor showed a picture as soon as its plug was back in, while the laptop stood still. In run 42 it follows from the program's text only.

This row of run 42 had cost the most time. In the first version of the table it said "switched off by our driver". It had been written from what the driver *can* do. The log had one line, "the plug is out", and that version of the driver wrote the same line whether it touched the hardware or not. It touched it only if somebody had asked for that, and nobody had. With the wrong entry the true cause was absent from one of the stops, and so it was ruled out. A cell in a table looks like a measurement, and each one needs a source.

There is a second trap in such a series. One register of the chipset has the value `90002033` after every normal start and `10002033` after every S3. So a second sleep in the same session is not the same experiment as a first one. All three stops were first sleeps. The two runs that decided, 47 and 48, were therefore each given a fresh start.

## 6. The rule that was there all along

Behind the USB-C sockets sits a small processor of its own, which Intel calls the IOM. It decides whom the wires of a socket belong to: USB, the display, or nobody. While the display holds them, the IOM has to wait for display software before it can take them away.

Intel's manual for the graphics of the 11th generation describes an *early disconnect*. Display software gives a port back although the plug may still be in, and then the IOM can act on a real unplug without waiting for anyone. The manual requires this before states in which software cannot answer for a long time, and it names S3, S4, S5 and the display's own deepest rest. There is no public manual for the 13th generation, which this laptop has. Linux gives these ports back before every suspend.

The steps are: switch off the pipe and the port, switch off the power of the port's side channel and wait until it is off, then give up the ownership of the wires.

This also suggests what the machine was waiting for. A real unplug had happened, the IOM needed an answer from the display's software, and that software was already gone. The way into S3 then does not go on before this part of the chip is at rest. **This is a guess.** It fits all thirteen orders, also the first three, in which the port was held but no plug had gone. No document that we have confirms it.

The kernel now follows the rule for S3 and for power off, whether the plug is in or not. Looking at the plug first would leave a gap, because people pull the cable just after they have sent a laptop to sleep. The driver is asked twice: when the order arrives, and again when everything else has been done. If a pipe sends to a port that the driver does not know, S3 is refused with a sentence that says why. A refusal can be read. The version with this rule has been tried in the simulator; on the laptop, run 48 showed the effect for the case in which the plug had already gone.

## 7. What twenty minutes cost

The processor counts the energy of the whole laptop, but in S3 that counter loses its power. What remains is the chip in the battery. It offers two numbers, and how each comes about decides what it can say:

- **The current** is an average over about a minute, with an allowed error that corresponds to 0.57 W. It is too coarse for an answer and good enough for a check.
- **The charge that is left** moves in steps of 1 mAh. In 20 seconds one step is worth 2.4 W, so a short sleep says nothing. In 20 minutes it is worth 0.04 W.

So the length of the measurement came from the size of the step. The rules were fixed before the run: the result is the one by charge, and the one by current must agree to within 0.8 W.

| | Charge | Current |
|---|---|---|
| Last look before the order | 3,737 mAh | 716 mA |
| First look, 1.5 s after the waking | 3,719 mAh | 72 mA |

18 mAh at 12.7 V in 1,201 seconds are 685 mW. The other way gives 585. By its steps alone the first number lies between 624 and 723 mW, and it contains two small things that are not the sleep: the 1.5 seconds in which the firmware brings the machine back, and a USB hub that was pulled only when the light was already pulsing. So the sleep itself takes at most about 0.69 W.

Awake and idle on the battery, the laptop took 9.4 W with its panel dark. (Corrected on 26 December 2026: this said "with its screen lit". The record of the run says that the panel was dark.) Asleep, a full battery of 4,387 mAh would last for 81 hours, and a night of eight hours takes a tenth of it.

The number is less good than it looks beside 9.4. Somebody else has measured 0.5 W for S0ix under Linux on the same model, in which no device forgets anything. Who takes the 0.69 W here has not been separated. The memory refreshes itself, the controller and a part of the chipset are awake, and the USB sockets may still give power.

## 8. What every device needs afterwards

### 8.1 The addresses

Before any driver can speak to a PCI device, the device needs to know which addresses it should answer to, and it has to be allowed to answer. Both are settings, and both were lost. The kernel had noted the settings of all 19 functions before the sleep. It compares them first thing after the waking, and writes back what differs. After the long sleep these were 16 registers of 13 functions.

Two kinds of difference showed up. Most functions had their address and were not allowed to use it: the command register read 0. For three I²C controllers the firmware had chosen *other addresses* than at the normal start:

| Function | Register | After the sleep | Before, and written back |
|---|---|---|---|
| 00:15.0, I²C | address | `01150004` | `01400004` |
| 00:15.0, I²C | command | 0 | 2 |
| 00:14.0, USB | command | 0 | 402 |

A kernel that trusted the firmware here would find these devices silent, or in the wrong place. The order matters as well: bridges come before the devices behind them.

The graphics function was found in the same condition and deliberately left alone. Before it may answer again, somebody has to be sure that its page table does not lead the console's picture into memory that belongs to a program.

### 8.2 The devices

The kernel that had woken from the twenty minutes then ran its tests, without a normal start in between.

| What it needs | Devices | How it is known |
|---|---|---|
| Nothing but its normal start by our driver | processors, clocks and interrupts, SSD, USB controllers and hubs, I²C, embedded controller, motion sensors, sound output, TPM | their tests passed; a person heard the tone. All 36 services ran again |
| The same, but only its identity was checked | touchpad, touchscreen, camera | they answer with the right descriptions. Nobody has put a finger on one or taken a picture |
| Its firmware, loaded again | Wi-Fi, Bluetooth | Wi-Fi took it and answered after 162 ms, Bluetooth after 1.6 s. Whether Bluetooth loses it in S3 is not known, because it had none before |
| All the work that the firmware does at a normal start | the built-in screen, a monitor, the graphics engines | they do not work after S3 |
| Not tried | the card reader, which had been pulled out; the microphones; the keyboard | |

One test of the TPM failed, and the test was wrong. It wanted a certain register to be empty, and since that morning the loader writes the checksum of the kernel there. The failure had a useful side. The register was not empty *after* the sleep, so the chip had kept its state, and that works only if both the kernel and the firmware had said the right words to it.

These tests were started by hand. A service called `waking` now does this with one command: it gives each of 16 devices a silent piece of work and counts for each how many sleeps in a row it has worked after. A device passes after ten in a row, one of them of twenty minutes. The command itself was first tried in a kernel that had *not* slept, so that its own mistakes would show, and it found nothing wrong that was right. It has not run after a sleep yet. The ten good sleeps of section 5.5 are therefore ten sleeps of the machine. They are not ten proofs for each device.

### 8.3 The screen

Lighting the built-in screen takes a long list of writes in the right order: power for the display engine, its clock, the supply of the panel, a clock generator, the electrical settings of the link, a training of that link, the timing, the picture, and last the lamp.

Copying the registers of the lit screen before the sleep would be shorter, and wrong in one place. The firmware tells the hardware to wait 0.1 ms after switching on the panel's supply, where the panel's own data ask for 200 ms. It probably waits by other means. A copied number would be right only together with a program that we do not have.

So the kernel calculates all numbers from what the panel says about itself. While the screen is lit, this can be checked without a single write, by comparing the results with the registers. Of 49 numbers 45 are the same, and the other four have an explanation. Every write goes through a guard that knows the panel's times and refuses, for example, to switch the supply on again within half a second. An imitation of the panel on another computer has gone through the whole list many times.

**On the day of the sleeps none of this had run on a dark screen.** The step that both screens share had run on the laptop only while everything was lit, where it correctly found nothing to do. After a sleep the laptop could be used over the network, and in no other way.

### 8.4 Dark and lit again, while awake (26 December)

Lighting a dark panel after a sleep puts two questions into one attempt: is the list of writes right, and is it complete? The two can be separated. If the kernel switches the panel off while the laptop is awake and then lights it with its own list, the display engine keeps its power. Every register that the list does not mention still has the firmware's value. Such a run tests whether the list is right, and nothing else.

It needs a second list first, the way to dark, whose order comes from the same data of the panel: lamp off, 200 ms with the picture still running, then the picture, then the link, and 50 ms later the supply. After that the supply has to rest for 500 ms before it may come on again.

The first run, on 26 December at 11:05, with a person beside the laptop:

```text
panel: dark: it was switched off
panel: lit by this kernel in 277 ms, try 1; its plug was seen 51062 us after its supply
```

The pipe sent 59.995 pictures a second before and after, counted over three seconds, where a single picture makes a difference of 0.33. It was the first picture on this panel that the firmware had not begun.

The second number, 51 ms, answers how long the panel needs between its supply and its first answer. There are now three values for this one time:

| Source | Time |
|---|---|
| the register, as the firmware leaves it | 0.1 ms |
| the panel's data in the firmware's table | 200 ms |
| this panel, measured once | 51 ms |

A driver that copied the register would ask the panel about fifty milliseconds too early. A driver that waited only for the panel's signal would have saved 150 ms on this morning. The kernel waits the full 200 ms and records the signal, because the table's value is meant for every panel that the maker installs, and one measurement says nothing about another panel or another temperature.

What is left for the attempt after a sleep is the second question. Three registers are known that the firmware or Linux writes and our list does not. If the picture has gaps, or the clock generator does not lock, they are the first ones to look at.

The complete way back has been written as five stops: the picture and its page table, the parts that both screens share, the monitor, the panel, the graphics engines. Between two stops the kernel waits until its log has left the laptop, and a stop that fails is the last one. It has not run after a sleep yet.

## 9. The light rest

S0ix was tried twice for 20 seconds, with the built-in screen and a monitor lit. The kernel stops its services as before a handover, sends 13 PCI functions into their state of rest, lets all processors wait in the deepest state, and starts its successor afterwards without the firmware.

The processor's package has states of rest from C2 to C10. Only in C10 does the chipset look at its own list of conditions and begin to switch off clocks and voltages. Its counter for that is the only proof that S0ix was reached.

| | Our kernel | Ubuntu, screen off |
|---|---|---|
| Length | 20.0 s | 30.1 s |
| Package in C2 | 19.999 s | 0.2 s |
| Package in C10 | 0 | 28.5 s |
| The chipset's counter | 0 | 28.5 s |
| The whole laptop | 18.4 W, against 22.1 W awake and idle | not measured |

This was the prediction, written before the run. A lit screen is fetched from memory sixty times a second. As the firmware leaves the display engine, that alone keeps the package in C2. The chipset also named seventeen conditions of its own that were not met, from a running main clock to a USB controller with power. They are not what stopped it here, since the chipset looks at them only when the package is in C10. They are the next obstacle behind the screen.

So the two unfinished parts meet in one place. S3 needs somebody who can switch the screen on again, and S0ix needs somebody who can switch it off and on again. A gap is already known there, too: the light rest does not give a monitor's port back yet, and Intel's rule covers the display's deepest rest as well.

### 9.1 A list of reasons that were none, and one that was missing (26 December)

The seventeen conditions were read by a processor, and a processor that runs needs the main clock, the crystal and the wires to the chipset. Ubuntu provides the control. Awake, the same laptop under Ubuntu has the same value in the word for the parts without power, bit for bit, and Ubuntu does reach S0ix. So most of the seventeen describe any laptop that is awake. Of these live words, only the rows about devices can be used, because a device in its state of rest is not woken by the question. The chipset keeps a second copy of the words from the moment in which the package reached C10. In our two tries it was empty, since there had been no such moment.

One real obstacle is not among them, and the kernel had built it itself. The chipset has an old timer of 3.58 MHz that runs from the crystal. The firmware of this laptop switches it off at every start. The kernel switches it on, because the watchdog counts with it. The source of coreboot says about the same switch that the timer "must be disabled, if S0ix is enabled". So a kernel with its watchdog running cannot reach S0ix, whatever else it puts to rest. That is derived from the source, not measured.

Here two aims exclude each other. The watchdog exists for a kernel that hangs, and a sleep is when that is most likely. In S3 the question does not arise, because the chipset takes the timer's power away and returns it. For S0ix the kernel now has an option that stops both, to be used only after an attempt with the watchdog has come back by itself.

### 9.2 Single devices

Single devices can sleep while the rest works. The SSD takes 0.27 W less in one state of rest and answers 4 ms after the next question, and 0.28 W less in a deeper one, with 48 ms. The sound controller went to rest and back ten times, and was awake again after 10.9 ms at the most.

## 10. What is open

- **The built-in screen after S3.** Everything is written, and the panel's own list has passed while awake (section 8.4). Nothing has been tried after a sleep, and somebody has to sit beside the laptop for it.
- **The monitor after S3.** Its driver can light it from nothing, but has never done so after a sleep.
- **A key does not wake the laptop**, and the reason is unknown.
- Which part of the picture's path stops the sleep, and who is waiting: the firmware's program or the chipset.
- Why the watchdog does not end such a stop. Until that is known, a person has to be near the power button.
- Power off by the kernel worked once. It goes through the same program of the firmware, and has not been tried with all plugs pulled out.
- Ten sleeps in a row with a check of every device after each one.
- S0ix with the screen off. Since these two tries the kernel has learned to let its processors rest deeply all the time, and to announce the rest to the embedded controller. Neither has been tried in a sleep on the laptop.
- An hour in S3 instead of twenty minutes, and a second number for each part that may take the 0.69 W.

## 11. What holds elsewhere

- **For any kernel that can replace itself while running:** S3 can be built as such a replacement. The drivers need nothing new. The kernel has to keep its own image, note the PCI settings, and have start code in real mode.
- **For any system with several processors:** each processor writes back its own caches before the power goes.
- **For any PC firmware:** what it restores after S3 is less than one would think. Compare the PCI settings with a copy, and write back the difference.
- **For Intel's processors with USB-C ports of this kind:** give the display's ports back before a sleep and before power off, plugged in or not. That breaking this rule stops the sleep is known for this laptop only.
- **For a last step that belongs to somebody else:** print the whole state directly before it, in the runs that work as well as in those that do not. The comparison is the only evidence there will be.
- **For a search with few attempts:** a suspect that fits all failures has passed half of the test. Look for the same state in a success. It is often the cheaper run.
- **For a table of attempts:** note for each cell whether it was read, seen or inferred.
- **For a test of a parser:** feed it recorded text. Invented text contains the author's idea of the record, and that idea is what has to be tested.
- **For a search in a log that keeps only its newest part:** state how far back it reaches. A missing line is a result only inside that range.

## 12. Where to look

In the repository: `book/kern/devloop/kernel/sleep.c` (the way into S3 and the report afterwards), `kernel/wake.S` (the waking code), `kernel/pcisave.c` (the settings of the devices), `kernel/wakepad.c` (the pin for the lid), `kernel/drain.c` (the battery), `kernel/s0ix.c` (the light rest), `kernel/dispcore.c`, `kernel/panel.c` and `kernel/wayback.c` (the screens, not yet tried after a sleep), `kernel/ecsays.c` (the controller's console), `js/services/waking/`; the ticket F12-SLEEP with its guide and diary; the records `notes/hw-runs/2026-12-25-cycle40-sleep-S3.txt`, `…-cycle47-gen0-stopped-at-SLP_EN.txt`, `…-cycle48-gen0-monitor-off-by-us-then-S3.txt`, `…-cycle48-gen1-sleep-S3-20-minutes.txt` and `…-cycle42-sleep-S0ix.txt`, `notes/hw-runs/2026-12-26-cycle50-gen127-screen-off-and-on.txt`; sections 19.6 to 19.9 and 17.6 of the book.

In this vault: [[PROJECT REPORT - F12-OS - What a kernel has to know to light a monitor on USB-C]] for the driver that gives the port back, [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]] for the states of the package, [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]] for the handover.

Outside:

- ACPI Specification 6.5a, sections 4.8.3 (the PM1 registers), 5.2.10 (the FACS) and 16 (sleeping and waking).
- Intel, *Tiger Lake Programmer's Reference Manual, Volume 12: Display Engine*, document 705833, "Disconnect Flow", page 408.
- Intel, *700 Series Chipset Family, Volume 2: Registers*, document 743845, for PM1 control and `SMI_ON_SLP_EN`.
- Linux 7.3, [`arch/x86/kernel/acpi/wakeup_asm.S`](https://github.com/torvalds/linux/blob/v7.3/arch/x86/kernel/acpi/wakeup_asm.S), [`drivers/acpi/sleep.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/acpi/sleep.c) and [`drivers/gpu/drm/i915/display/intel_tc.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/gpu/drm/i915/display/intel_tc.c).
- coreboot, [`src/soc/intel/common/block/pmc/Kconfig`](https://github.com/coreboot/coreboot/blob/f3f6db9d9a2934e2407db6ea383fdec18be029a2/src/soc/intel/common/block/pmc/Kconfig#L67-L74), for the timer.
- Framework, [`common/host_event_commands.c`](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/common/host_event_commands.c#L231-L236), for the events that are thrown away after a sleep.
- *Smart Battery Data Specification* 1.1, sections on the average current and the remaining charge.

## 27 December 2026 · The first picture after suspend to RAM

A reader at the laptop saw a black screen. A second reader, connected over the network, could ask the laptop how long it had slept. It answered **28,512 seconds**. These two observations locate the failure more precisely than either one alone. The processor was executing code, memory held a usable system, and a network service could receive and answer a request. What had happened between the first instruction after wake and the first visible pixel?

On 27 December we answered that question on the Framework Laptop 12. In run 52 the internal panel lit on the first attempt after S3. The person beside the machine saw the picture come back. A separate set of tests then submitted work to the graphics engines. We can follow one wake from the decision in JavaScript to the light on the panel.

### A wake can finish before a single pixel is sent

In S3 the memory chips keep their contents by refreshing them while the processor is off. The firmware has a shorter sequence for leaving S3 than for starting the computer from power off. On this laptop it returns control without running the graphics initialization that normally supplies the kernel with a working screen.

Glimmung starts another generation of the kernel on this path. The new kernel receives selected records from its predecessor. In run 51 it knew that the power button had ended the sleep. It found zero differences in 2,048 sample pages and heard from all 19 PCI functions it checked. A PCI device can answer questions about its configuration while the circuitry that sends pixels to a panel is off.

The decisive question was `display.way()`. For the picture, common display hardware, monitor, panel and engines, the answer was identical. All five said **“not tried”**. A failure during link training would have left evidence of earlier steps succeeding. Here the very first step had never begun.

The reason is visible in three places under `book/kern/devloop/`.

1. In `js/bench.js`, the low-level suspend operation defaults to leaving the screens alone on wake. Asking for screens sets bit 3 in the request.
2. In `kernel/sleep.c`, the kernel records how much graphics state the caller wants back. It distinguishes making the graphics function accessible from going on to light the screens. The next kernel reads the requested stopping point through `sleep_screens()`.
3. In `kernel/wayback.c`, `wayback_start()` returns immediately when that stopping point is zero. The service that arranged the overnight sleep had passed the wake events, battery threshold and network choice, leaving the screen option at its default.

This explains why restarting was necessary before the experiment. The driver needs a known working picture and settings to save. A second sleep from a black panel would have changed the starting conditions. We restarted through firmware and verified the lit panel both in the driver and by eye. The Ethernet hub and charger were connected. There was no external monitor.

### One alarm and five separate observations

The experiment asked for a single wake after twenty seconds.

```js
bench.suspend(20, "S3", { screens: true })
```

The battery-backed clock counted 21 seconds. The wake status was `0x8400`. Bit 15 records a wake, and bit 10 identifies the clock alarm. The overnight value, `0x8100`, had bit 8 instead, the power button. Both wakes preserved all 2,048 sampled pages. Neither sample can establish the integrity of every byte in memory.

| Step in run 52 | Time in the step | Evidence at the end |
|---|---:|---|
| Picture memory | 5.131 ms | The processor could write and read the picture |
| Shared display hardware | 0.744 ms | All 12 initialization steps completed |
| External monitor | 500.942 ms | No connected monitor required a picture |
| Internal panel | 283.686 ms | Pipe A and plane 1 were active at 1920 × 1200 |
| Graphics engines | 2.641 ms | Setup completed and clients could submit work |

The third row took longer than the fourth. How can an absent device take half a second? The monitor driver begins independently once power is available. The panel and monitor share hardware. Starting both programming sequences together could let one change a clock while the other is using it. The function `w_monitor()` waits at least 500 ms before inspecting the monitor driver's progress. An idle driver reporting no plug satisfies the condition. The measurement tells us the cost of that policy. It says nothing about how quickly an external monitor would light.

These durations measure the work inside each step. The firmware separately reported about 1.51 seconds on the way back. Between steps the kernel also gives the network time to deliver the log. Adding the rows would miss both intervals. We did not time the interval from alarm to visible picture.

### Why the first write needs a proof about memory

The graphics device had retained its configuration for locating device memory, but its PCI command register read zero. The kernel restored the previous value, seven. That enables access to the device and lets it initiate memory transactions. Resetting the whole graphics device would discard state that the next check depends on.

The processor writes the picture through a region of memory whose pages are selected by a table in the graphics device. A write can succeed electrically and still land on the wrong page. Before allowing the console to draw, `kernel/dispback.c` checks the destinations of 15,360 entries. At 4,096 bytes per page they cover 60 MiB. In this run **zero entries pointed elsewhere**. A mismatch would cause the driver to close access again.

Only then does `w_picture()` save the first word of the picture, write two complementary patterns in turn, check each readback and restore the word. The table check establishes where the writes go. The pattern check establishes that they take effect. Neither proves that the display is reading the picture.

The next two messages in the log illustrate the distinction.

```text
devloop: way back: stop 1 of 5, the picture: well, 5131 us
devloop: display: one picture, painted while it is shown: pipe A does not run
```

A display pipe reads pixels at the rate the screen requires. At this point the processor could already paint, and the pipe was still stopped. This is why the kernel can tell services how big the picture is before the panel emits any light.

### The panel signalled early

After the shared clocks, power domains and buffers were available, the panel driver enabled its supply. It observed the panel's presence signal **50.553 ms** later. The supply step took **211.4 ms**. The difference is deliberate.

In `kernel/pansteps.c`, `p_supply()` records when the signal first appears. It waits for both a hardware status value and the end of a 200 ms interval taken from this machine's panel timing data. The signal and the delay answer different questions. A connected receiver can assert its presence before the specified time for the first transaction on the auxiliary channel. Acting on the signal alone would have advanced that transaction by nearly 150 ms relative to the minimum.

The auxiliary channel lets the driver ask the receiver which rates and lane counts it supports. The driver then establishes a clock on the data lanes and checks that the receiver can distinguish the transmitted symbols. It starts sending the picture, waits for frames and enables the backlight. The panel driver reported 275 ms on try one. The containing step took 283.686 ms, including an examination of the active picture that took 8.307 ms. The two timers cover different work.

We also have the before and after values of the backlight period and duty registers. Both times the period was 96,000 and the duty was 16,224. That gives a duty fraction of 16.9 percent. Equal settings are useful evidence about the requested brightness. They cannot measure emitted light. The observer confirmed a visible picture.

### How to tell whether the graphics engines work

The processor can draw the desk without assistance from a graphics engine. A visible desk therefore leaves open whether the engine that copies pixels, the 3D engine and the video hardware can run. The driver compared 150 saved register values and found no differences. It wrote back none of those 150. It still had to initialize the queues used to submit commands.

The next check, `await services.waking.devices()`, made the distinction observable. In `js/services/waking/service.js` the graphics and 3D checks each submit work and check completion and filling. The decoder runs `graphics.grey`, the encoder runs `video.film`, and `display.path` checks the active plane, pipe, transcoder and port. The transcoder supplies the timing for the stream sent to the port.

**25 of 27 checks reported “works”.** The other two were untested. No external monitor was present, and the check for translation of device memory accesses requires a separate IOMMU test. This was one wake. The longer qualification sequence remains open.

### The change a person will use

The experiment asked the kernel directly. Ordinary timed and event-driven sleeps pass through `go()` in `js/services/asleep/service.js`. Commit `0cff765` adds one choice to its existing request.

```js
screens: how === "S3",
```

That condition matters. In S3 the firmware leaves the display disabled. In the other mode, S0ix, requesting screens also asks the kernel to take them down before the wait. That is a separate experiment. The change preserves the existing S0ix behavior and the low-level option to study a wake without graphics. The loaded service passed its trial period. The three tests of wake wishes, time calculation and wake decisions passed 27 assertions. They exercise policy without putting the computer to sleep. The observed hardware wake in generation 1 used the direct request.

### What the battery tells us about the night

The first morning symptom, a dark screen, also led to a second question. How much energy had the machine used? The battery gauge counts charge in whole milliampere-hours. To estimate energy, `drain_by_charge()` in `kernel/drain.c` multiplies the loss of charge by the mean of the two endpoint voltages. Dividing by elapsed hours gives average power. The voltage is an approximation because the gauge was not sampled throughout the sleep.

| Battery measurement | Run 48 | Run 51 |
|---|---:|---:|
| Time asleep | 1,201 s | 28,512 s |
| Charge before and after | 3,737 → 3,719 mAh | 4,199 → 2,811 mAh |
| Loss per hour | 54.0 mAh | 175.3 mAh |
| Estimated mean power | 0.685 W | 2.197 W |
| Ethernet hub | Removed once asleep | Attached throughout |

For the night, 1.388 Ah times about 12.54 V gives 17.4 Wh. The interval was 7.92 hours. A single count of charge corresponds to about 1.6 mW over that interval, compared with 38 mW in the shorter run. Rounding cannot account for a difference of **1.512 W**. Even before converting charge to energy, the overnight loss per hour was more than three times as large. The screen restoration code had never run during that sleep.

A hub drawing power from the laptop is one plausible cause. To account for the entire difference at five volts would require about 302 mA assuming lossless conversion. That is a prediction to check, not a measurement of USB current. The two runs differed in duration, initial charge and software as well. A single average also cannot distinguish a steady load from periods of higher consumption.

The useful comparison is two equal battery intervals with the same kernel, alarm, starting charge range and other peripherals. Keep the hub through one sleep and remove it once the light pulses in the other. Record the removal time and take the first gauge reading before reconnecting power. A difference near 1.51 W would support the explanation that leaving the hub attached accounts for most of the excess, including any circuitry it keeps awake. A small difference would direct the investigation toward changes over a long sleep. The charger was connected for run 52, so it supplies no third battery measurement.

### Where to check the result

The private project records are in ticket F12-SLEEP, sections 6.7 to 6.9 of its guide, and in section 19.9 of *The Whole Laptop*. The measurements are in `notes/hw-runs/`, especially `2026-12-25-cycle48-gen2-after-S3-20-minutes.txt`, `2026-12-27-cycle51-gen9-a-night-in-S3.txt` and `2026-12-27-cycle52-gen1-S3-panel.txt`.

The five steps are specific to this driver. The method applies to other machines. Check where a write will land, check that it takes effect, check that the display reads the pixels, and ask someone whether the panel shows them. Then give the engines independent work. Each observation rules out a different failure. Resuming interrupted programs at the instruction where they stopped remains a separate project, F12-RESUME.

## 27 December 2026 · Two presses of the same button and 7.68 seconds to a picture

The first press asked a running JavaScript service to put the Framework Laptop 12 to sleep. Eleven seconds later the second press woke a machine whose processor had stopped executing instructions. The internal display came back. The person who pressed the button asked why it took so long.

The driver reported that it lit the panel in 275 milliseconds. The kernel put the same message **7.683 seconds into the wake**. Both measurements are correct. To account for the difference we need to follow two things separately. One is the work the driver performs once the kernel calls it. The other is the decision about when to call it.

Run 52 established that Glimmung could restore a visible picture after suspend to RAM. Run 53 tested the ordinary sleep service on the same laptop and recorded the times of the individual log messages. That gives us a way to measure intervals that the driver’s own timers leave out.

### What receives the first press?

The embedded controller is a small computer on the laptop’s board. It observes switches and keys even when the main processor is occupied. The operating system receives its reports through several interfaces. Consider three actions a person can perform with one finger.

**Type a letter.** The built-in keyboard presents the interface of an 8042 keyboard controller. An interrupt handler in `kernel/i8042.c` collects bytes. Later, `kernel/keys.c` decodes key presses and releases, updates modifiers such as Shift, and chooses the queue for the text console or graphical desktop. The keyboard layout determines which character accompanies a key. In run 53 the layout was US and the setting that exchanges Caps Lock and Escape was on.

Routing matters even for a shortcut. If a program receives the press of a modifier and focus then changes, its release might go to another program. The first program would continue acting as though the modifier were held. When the kernel switches between the desktop and text console with Meta and Escape, it supplies releases to the side losing focus. The kernel can do that even when the application has stopped responding.

**Change the brightness.** The symbols across the top row look like one keyboard to the person using it. On this machine, several travel through a separate device described by the Human Interface Device standard, or HID, on an I²C bus. The service in `js/services/mediakeys/service.js` combines those reports with events from the keyboard driver. Programs can then listen for a named action such as `brighter` without knowing which interface carried it.

| Printed action | How it reaches Glimmung | What the software does with it |
|---|---|---|
| F1–F3, sound | Keyboard scan codes | The kernel publishes `keys.top`. The sound service handles mute and volume. |
| F4–F6, media transport | Keyboard scan codes | The media-key service publishes previous, play and next events for interested programs. |
| F7–F8, brightness | The controller’s separate HID device | The display service receives darker and brighter actions. |
| F9, monitor | The controller sends Meta and P | The kernel reports a monitor action and also delivers the keys, since a person could have typed the same combination. |
| F10, flight mode | HID radio report | The radio service toggles flight mode. |
| F11, print | Keyboard scan code | The recording service takes a panel screenshot or stops an active recording. |
| F12, settings | HID consumer control report | The settings service opens its page on the first press and ignores repeats. |

For external keyboards the HID service decodes device reports and passes the resulting key changes to the kernel. The built-in keyboard can keep working when that service is unavailable. These routes describe the implementation. Run 53 exercised the power button. It did not test every key in the table.

**Press power.** The controller reports event number 3. The kernel receives the controller interrupt and the service in `js/services/ec/service.js` publishes `ec.button`. That event describes what happened. A separate program decides whether to sleep, open a menu or do nothing.

For this test a temporary listener accepted one short press. It removed itself before requesting sleep, checked that the internal panel was lit and that no external monitor was active, then called the existing service.

```js
await services.asleep.until(wake.after("20 s").by("button"))
```

The twenty seconds provided a fallback alarm in case the second press failed. The listener checked its flag every 100 ms, so even before the service began there could be a fraction of a second of delay. The listener was consumed on use. A permanent power-button policy would require a choice about subsequent presses, including what to do during a transition. This run installed no such policy.

### Who receives the second press?

Once the processor has stopped, the JavaScript listener cannot run. Before entering S3, the kernel enables hardware wake sources and programs the alarm. The power button can now cause the platform to restart the processor. The firmware transfers control to the waking code that the kernel registered before sleeping.

Three observations in the saved log let us check the result.

| Observation | What it establishes |
|---|---|
| The battery-backed clock advanced 11 seconds, with 20 requested | The machine returned before the planned alarm. |
| The power management status word was `0x8100` | Bit 15 records wake and bit 8 records the power button. The alarm bit, bit 10, was clear. |
| The sleep service reported one sleep, ended by the button | The new service instance recovered the original request and decided to stay awake. |

The embedded controller also reported two button entries and charger events. An event list records occurrences. Counting two entries alone would not tell us which event caused the processor to start. The status word and the early return give us the stronger evidence. For comparison, the alarm wake in run 52 gave `0x8400`. The wake bit stayed set and the source bit changed.

There is another useful distinction in those numbers. Eleven seconds is the interval reported by the sleep accounting code. The next measurement uses the processor’s wake clock. Its origin is the processor restart. We have no external timestamp for the instant the finger made contact or a light sensor measuring the first visible frame.

### What survived the sleep?

S3 is **suspend to RAM**. The memory chips retain data by refreshing their cells while the main processor is off. The old kernel’s stacks, a program’s variables and the pixels of a picture can all remain in memory. The processor still needs instructions telling it which stack to use, which memory translations to install and where execution should continue.

Run 53 found no change in 2,048 sampled pages. All 19 PCI functions answered, and the comparison of 37 processor registers found no difference. These checks have deliberately limited meanings. Sampling leaves other pages unexamined. A device that answers a configuration request may still have lost its operating state. Matching selected processor settings says little about which thread should run next.

Glimmung already knew how to hand control to another copy of its kernel. The first implementation of S3 reused that ability. Before sleeping, it prepares a fresh copy in a second region of RAM and gives services an opportunity to hand over selected state. It places a wake entry point in the firmware’s ACPI control structure. On wake, `kernel/wake.S` restores the execution mode needed to enter the prepared kernel. This path needs neither another read of the kernel from storage nor an ordinary cold boot.

The difference between retaining data and continuing an execution is visible in the sleep service itself. Its saved plan identifies the kernel generation that requested sleep. In the next generation, `awake()` finds the plan, reads the wake result, updates the elapsed time and asks `wake.judge()` whether to remain awake. This is how a new instance could explain a decision made by its predecessor. In the same run, the kernel reported `resumed: null`. The previous program stacks had not been resumed.

| Question | Run 53, S3 with handover | S3 with the F12-RESUME path | Suspend to storage |
|---|---|---|---|
| Where does the working state survive? | Powered RAM, with selected state handed to new instances | Powered RAM, including the existing threads and stacks | A persistent image that can survive loss of RAM power |
| What executes after wake? | A fresh generation of the kernel | The previous kernel continues once the machine state is ready | A restore path would reconstruct the saved state |
| What has been demonstrated here? | A service-triggered sleep, button wake and visible panel | Continuation in the simulator. Hardware validation remains open. | No implementation in this project |

S0ix is a separate option. The platform tries to reduce power while remaining in the working state. It has different device requirements and a separate set of measurements. There is no need to implement it, or hibernation, to keep an application running across an S3 sleep while RAM has power.

### Reconstructing a wait that the driver never timed

The kernel keeps the starting time of each log line. The interface `bench.log.times()` associates a byte position in the log with milliseconds on the same clock as `bench.boot()`. The display recovery code also prints the elapsed microseconds inside each step. One timing tells us *when*. The other tells us *how long*. Together they give an estimate of when the work began.

Take the second step. At 3,222.863 ms the kernel announced that it would turn on the hardware common to both screens. At 6,251.754 ms it reported success. The step itself took 696 microseconds.

```text
Elapsed between messages       6251.754 − 3222.863 = 3028.891 ms
Time inside the step                                   0.696 ms
Interval before the step       3028.891 −    0.696 = 3028.195 ms
```

The computation uses the time of the completion message as an approximation to the end of the timed work. The small cost of recording the result and scheduling another turn is included in the residual. It would be a mistake to describe all 3,028 ms as time spent programming clocks.

| Display operation | Announced at (ms) | Finished at (ms) | Inside the step (ms) | Before the step (ms) |
|---|---:|---:|---:|---:|
| Check picture memory | Starts directly | 3,214.176 | 5.214 | — |
| Enable shared hardware | 3,222.863 | 6,251.754 | 0.696 | 3,028.195 |
| Wait for the monitor driver | 6,252.087 | 7,052.641 | 500.036 | 300.518 |
| Light and check the panel | 7,053.734 | 7,691.202 | 283.665 | 353.803 |
| Set up graphics engines | 7,691.223 | 8,004.567 | 2.657 | 310.687 |

The panel driver reported light at **7,682.736 ms**, about 8.5 ms before the end of the panel check. The observer confirmed the picture. The last row occurs after that point. Speeding up engine initialization alone would do nothing for the time to this first light.

The first three waits add to **3,682.516 ms**, about 48 percent of the elapsed time to the panel message. The 500 ms monitor interval is already inside the third step. Counting it as another wait between steps would count it twice.

### Why a display driver waits for the network

During initial hardware bring-up a failing register write could leave the machine unable to report what it had tried. The driver therefore announces the next operation while it can still send a log. It also records the step number in state that survives a reset. These choices made a failed experiment easier to diagnose.

The function `told()` in `kernel/wayback.c` checks whether the network log can leave the machine. After the condition becomes true, it allows another 300 ms for requests to retransmit missing lines. Losing readiness restarts the interval. If the network remains unavailable, a separate timeout allows the sequence to proceed without it. The picture-memory check runs immediately because services need the dimensions of the picture at startup.

The 300.518 ms interval in the monitor row is close to the explicit 300 ms delay. The first wait was much longer. Wi-Fi asked for an address at 5,806.984 ms, during that wait. The shared hardware completed at 6,251.754 ms. Wired Ethernet reported an address only at 7,055.414 ms. The order rules out the simple explanation that the display waited for wired Ethernet to finish. The code and timestamps locate the delay in the period when the kernel was waiting to proceed. They do not assign every millisecond to a particular network operation.

The earlier part of the wake also matters. On the boot clock, the kernel began at 1,552.202 ms and its initialization occupied 1,664.399 ms. USB initialization took 1,232.442 ms **within** that interval. Adding USB again would overstate the time. The firmware’s own performance table separately reported a return time of 1,535.924 ms. The firmware and kernel measurements overlap and use slightly different boundaries.

There are consequently two independent improvements worth testing. The kernel could preserve the last attempted step locally and let network delivery continue asynchronously. It could also begin the internal display work earlier, once the shared resources are safe to use. The simplest first experiment changes only the log wait. Leave the panel’s power timing and monitor coordination intact, and compare the same panel-lit timestamp with run 53. The 3.68 seconds locate an opportunity. They do not guarantee a saving of 3.68 seconds, since other work was progressing during those intervals.

### Why entering sleep also takes time

We have less timing information on the way in. The service shutdown took 49 ms. The trusted platform module acknowledged its preparation for sleep in 248,335 microseconds. The kernel saved the diagnostic log in firmware variables twice, once before asking the firmware to prepare and once after the trusted platform module had answered. The first save preserves evidence if the firmware call never returns. The second includes the outcome.

The kernel also calls `why_clock()`. Its helper `rtc_edge()` reads the battery-backed clock until it observes a change of second. Depending on when it begins, that measurement can consume much of a second. Its purpose is to establish a time reference across a reset. Finally the kernel drains the last log messages, stops controllers and coordinates the processors before requesting S3.

Run 53 contains no pair of timestamps bracketing each firmware write or the entire interval from button press to sleep. The two measured durations cannot explain the whole perceived delay. The next useful measurement would mark the first button event, both ends of each log save, the clock wait and the last instruction before sleep. The question is which diagnostic operations can leave the ordinary sleep path without losing the evidence needed after a failed entry.

### What would prove that an application continued?

The F12-RESUME design in `kernel/resume.c` stops each thread at a known scheduling point on its own stack, parks the other processors and quiesces devices. After wake it must reestablish the processor state, a usable clock and the device state before scheduling those threads. Until the first program runs again, the prepared fresh kernel remains available as a fallback.

The clock alone shows why retained memory is insufficient. In run 53 the processor’s time-stamp counter read 352,166,874,750 just before sleep and 3,874,132,485 at the first reading afterwards. A program subtracting those values as if they belonged to one continuous counter would calculate a nonsensical interval. A continuing kernel must reconcile the restarted counter with the time its programs have already observed.

The project’s playbook separates two tests. First check the pages in use and the processor state, then enter the fresh kernel regardless of the result. Once those checks pass on the laptop, suspend a running program that holds a JavaScript session variable equal to 41. On return the same execution must compute 42 without reconstructing the variable from saved service state. A later test combines that continuation with a visible desktop.

That distinction answers the original question about storage. An S3 wake with power maintained to memory can preserve the computation entirely in RAM. What remains to prove on this machine is that Glimmung can use that memory to continue the same computation safely.

### Evidence for this follow-up

The private F12-OS repository records the experiment in commit `5546daf`, file `notes/hw-runs/2026-12-27-cycle53-gen1-button-S3.txt`. It includes the one-use listener, the sleep result, the boot intervals and the timestamped display messages. The implementation paths below are relative to `book/kern/devloop/`.

- For keyboard routing, compare `kernel/keys.c` with `js/services/mediakeys/service.js` and `js/services/ec/service.js`. The separate input paths explain why a power-button policy can change without changing ordinary typing.
- For sleep entry and the choice of kernel, follow `js/services/asleep/service.js`, `kernel/kmain.c`, `kernel/sleep.c` and `kernel/wake.S`. The clock measurement is in `kernel/why.c` and `kernel/rtc.c`.
- For the timing calculation, read `begins()`, `ends()`, `told()` and `wayback_turn()` together in `kernel/wayback.c`. For the next experiment, see the F12-RESUME playbook, classes 2 through 4. The hardware evidence above stops at a visible service-triggered S3 wake.
