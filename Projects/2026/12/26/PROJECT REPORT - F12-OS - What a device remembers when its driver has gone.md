---
title: "F12-OS: What a device remembers when its driver has gone"
aliases:
  - "F12-OS bench: devices for scripts"
  - "Thirty-three losses of power, and a link that our own reset had slowed down"
  - "An NVMe driver in JavaScript, and how it ends"
tags:
  - project
  - operating-systems
  - drivers
  - nvme
  - pcie
  - dma
  - f12-os
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a device remembers when its driver has gone

At ten minutes to three in the night of 25 December 2026, a small program in JavaScript asked the internal drive of a laptop how it was. The drive answered with its temperature, its hours of work, and two numbers that nobody had asked for:

```text
starts: 35, cuts: 33
```

The drive counts how often it was switched on, and how often its power went away without a warning. It had been switched on 35 times, and 33 times nobody had told it before the end. It had worked for 26 hours in its life. The laptop's other system, Ubuntu, does tell the drive. So the 33 came from us: from the kernels of this project, which had restarted the laptop about thirty times without saying a word to a device that keeps a count.

F12-OS is a set of small kernels, written for one laptop, a Framework Laptop 12, and explained in a textbook. The newest one, Glimmung, has a small core and runs everything else as *services*, programs of their own in JavaScript or C. A running kernel can start its successor without a restart of the machine; this is called a *handover*. In this report a device gets a driver that is an ordinary program. Such a program can end at any instruction, and then the question of the title has to be answered: what does the device still know, and what will it do with it?

> [!summary]
> 1. The kernel gives a program a device's registers, memory that the device can reach, and an event after each interrupt. A driver for the internal drive is then a file of JavaScript, and it can be replaced while commands are under way.
> 2. A device that is held back does not forget. In a simulator a drive wrote three old answers into memory that had been emptied for the next driver. So memory that a device has once reached is given to nobody else.
> 3. A drive wants to be told before its power goes. After the kernel had learned this, the count of sudden losses stood still at 33.
> 4. The remedy for the second point, a reset, had a cost that nobody saw: it switched off a setting of the drive's link, and each small command after a pause took ten times as long. The book had already called this slowness a property of the laptop.
> 5. All four findings were made by asking a device more than was necessary, and one of them by reading an answer that nobody had requested.

**Status.** Built, and in use since 25 December 2026: steps B4 and B5 of ticket F12-BENCH, and the ten steps of its second diary, in which the textbook was corrected from what the drive had said. The numbers are from the laptop where the text does not say otherwise. The drive is only read; the kernel refuses every other command. Logs and source are in a private repository.

## 1. The three things that a driver needs

A *driver* is the program that knows how to talk to a device. Everything that it does comes down to three things.

**Registers.** A device has places that look like memory and are not. A read asks the device something, a write tells it something. They have physical addresses, and a program can only use an address that is in its page table. So the kernel puts these pages there. From then on a read is one instruction of the program and no question to the kernel. Whoever has not become the owner of the device gets the pages without the right to write.

**Memory that the device reaches.** For anything larger than a few numbers a device reads and writes the computer's memory by itself. This is called *DMA*, direct memory access. The device uses physical addresses and does not know the page tables of any program. The kernel therefore chooses the pages, empties them, and lends them to the program.

**Interrupts.** When a device has finished something, it says so by writing a number to a special address. The processor then leaves what it is doing and runs a function of the kernel. A program cannot be called in this way, because the function runs with all rights of the kernel. So the kernel only counts, and sends the program an event with the number.

```mermaid
sequenceDiagram
  participant P as driver, a program
  participant K as kernel
  participant D as drive
  P->>K: claim, and one page for DMA
  K-->>P: the page: one address for you, one for the device
  P->>D: register: "commands lie at this address"
  P->>D: register: "there is a new command"
  D->>D: reads the command from memory
  D->>P: writes its answer into the page
  D->>K: interrupt
  K-->>P: event: "one interrupt so far"
```

In JavaScript it looks like this:

```js
const ssd = pci.find({ class: 0x010802 });
const regs = ssd.bar(0);
regs.read(0, 64);            // anybody may read
ssd.claim();                 // from here on it is ours, or an error says whose it is
const page = ssd.dma(4096);  // page.address is for the device
ssd.interrupt((n) => log(n, "interrupts"));
```

One register costs 1.6 µs from JavaScript. The alternative would have been a question to the kernel for each access. Such a question exists too, for another kind of register, and costs 6.6 µs. The drive's name takes 0.42 ms from the command to the answer, and that contains the drive's own work.

### 1.1 Who may have what

A device has one owner. A second program that asks gets a refusal with a name in it: "it belongs to ssd".

Some devices nobody gets, and the kernel says why in each case. The chip behind which the firmware lies is one, bridges are others, and the memory controller, behind which the limits for power are. The internal drive holds the owner's data. The rule for it looks at where the *text* of the driver came from: only the service that was built into the kernel gets the drive. A text with the same name that arrives over the network gets this:

```text
Error: 01:00.0 (NVMe controller): it holds the laptop's data:
only the service ssd that came with the kernel may have it
```

There was another way, a list of commands that the kernel lets through. The kernel would then have to understand what a drive's commands mean, and each new kind of device would need a list of its own. For USB disks this way was taken later, because there anybody may bring a disk ([[PROJECT REPORT - F12-OS - What has to be true before a database may say saved]]).

The first attempt to show this rule proved nothing. The text that was sent had a misspelled word in its description and was refused for that. It looked like a success. Only the sentence of the refusal said that it was the wrong one.

## 2. A program ends in the middle of a command

This is the hard part, and it is not visible in the code of the driver. A program may end at any instruction: by a mistake, because a newer version takes its place, or because the kernel ends it. The drive does not notice. It has been told where commands lie and where answers go, and it goes on.

The kernel stops it in this order:

1. It clears a bit called *Bus Master*. Without it a device may not send requests to memory.
2. It switches the interrupts off.
3. It reads one register of the device. The answer to this read cannot overtake writes that the device sent before. When the answer is here, they have arrived.
4. It notes that nobody owns the device.

It is tempting to think that the device is now finished, and that its pages can be used for something else. The next section shows why not.

### 2.1 Three old answers in an empty page

An experiment in a simulator: a driver sends four read commands, gets one answer, and is ended. The next owner gets five pages, all empty, and does nothing at all except to receive them. After three seconds the pages are looked at again:

```text
next owner: … five pages, 0 of them not empty
after 3 s, and no register written: 1 not empty
  0x2cc4010: 00000000 00000000 00010004 00010071
  0x2cc4020: 00000000 00000000 00010004 00010072
  0x2cc4030: 00000000 00000000 00010004 00010073
```

These are the three missing answers. The device had been *held back*, and nothing had made it forget. The addresses were still in its registers. When the next owner received memory, the kernel gave the device the right to send requests again, and it continued where it had stopped.

Had those pages belonged to somebody else by then, they would have been overwritten, by a command that had been sent before that program existed. No check in any program would have found the cause.

The laptop's drive can do the same. Its registers, read while its driver was running, contained the physical addresses of the driver's pages in plain view. And the laptop had a stronger case. The Wi-Fi card, for which there was no driver of ours yet, still had its interrupts prepared: ten messages, in a form that only a running operating system sets up. They were Ubuntu's, from before the restart.

### 2.2 Memory that stays with its device

So the rule is: **pages that a device has once reached are given to nobody else while this kernel runs.** The next owner of the *same* device gets the same pages, emptied. If the device then writes an old answer, it writes it to its own driver, which has to expect this. A driver switches the device off before it takes memory, so that nothing is under way any more.

For a next kernel this is not enough. It does not know which pages these were. So before a handover every device that has had memory is reset. A *Function Level Reset* is a request to one function of a device to return to the state in which it was switched on. With it, the experiment above leaves five empty pages.

Two tests in the simulator say whether this holds. A driver was replaced a hundred times with 30 commands under way each time; the kernel and the programs together had 106,992 pages before, in the middle and after. And a handover while the drive was busy led to a next kernel that worked, with no wrong access recorded by the unit that watches them.

That unit, the *IOMMU*, is the stronger answer: a table that says which pages a device may reach, which the device cannot get around. It is the subject of [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]. The rule about pages is older, and it holds on machines without such a unit.

## 3. Thirty-three losses of power

Now to the two numbers of the beginning. The drive speaks *NVMe*, the common language for such drives. Its specification has a page with the state of the drive, and on this page a count of *unexpected power losses*. It goes up when the power goes and the drive had not said before that it was ready for it.

How does it get ready? A drive has memory of its own, which is empty without power. It may hold data that have been accepted and not yet written to the flash, and always a part of the table that says where each block lies. A driver therefore writes a value into two bits of a register, called SHN, "shutdown notification". The drive puts its things in order and answers in two other bits (shortened):

```js
.stop(async ({ disk }) => {
  const { CC, CSTS } = Nvme.on(disk.bar(0));
  CC.update({ SHN: 1 });
  await CSTS.until({ SHST: 2 }, "5 s");
})
```

The whole end of all services, with this answer in it, took 12 ms on the laptop. The next look at the count:

| When | Starts | Without a warning |
|---|---:|---:|
| 02:50, our kernel, before the change | 35 | 33 |
| 02:53, after a handover | 35 | 33 |
| 02:53:50, the goodbye, then a restart into Ubuntu, then a restart into our kernel | | |
| 02:55:56 | 36 | 33 |

A handover is no restart: the drive does not notice it. After two restarts the drive had one start more and no new loss.

### 3.1 Two kinds of restart that are called the same

One start more, after *two* restarts. So only one of them had taken the drive's power away. Which one?

The answer lies in the old numbers. Before this look there had been 29 complete runs of our kernels, and each of them had begun with a restart from Ubuntu. Ubuntu tells the drive. If its restarts took the power away, the drive would have counted 29 starts *with* a warning. In its whole life it had 35 − 33 = 2. So a restart by Ubuntu leaves the drive its power, and ours cuts it.

This is a conclusion from counts, and nobody has measured the voltage. It is worth something all the same, because the specifications suggest otherwise. One calls its reset "the logical equivalent to power cycling the system", the other calls a cold reset "tantamount to a system power cycle". Both describe what software sees. On this board, one of the two really switches the drive off.

For a kernel this means: a restart can be a loss of power for a device, although no person has touched a switch and the laptop has stayed on.

### 3.2 Who has to do it, and in which order

- **The firmware does it only before the operating system has taken over.** A driver in the firmware can register a function that runs before a reset, and the public implementation of UEFI has such a function for these drives. The specification says that the list of these functions is ignored after `ExitBootServices()`, the call with which a kernel takes the machine over. The source of this laptop's firmware is closed, but the drive's counts fit the rule.
- **A reset takes it back.** A drive that has said "ready" and is then reset is no longer ready. The kernel resets devices before a handover, and before a restart it must not. For this reason the two ends have different last steps.
- **It is not a promise about data.** Nowhere does the specification say that this notification writes the drive's cache to the flash. Whoever has written something sends the command for that first. (This kernel only reads the internal drive.)
- **It should be said even to a drive that nobody has used.** The count goes up if the power goes, whether or not a driver had started the drive.
- **A crash says nothing.** When the kernel itself fails, it resets the machine at once. The driver is a program, and in a crash programs do not run any more. Such an end still counts.

Services stop in an order: a service is told only when no other running service needs it any more. A battery's service asks the one for the embedded controller, and the database asks the one for the card. The kernel has to go on working meanwhile, because a service that says goodbye to a device needs interrupts and clocks.

Fifteen kernels in the book's exercises run on the laptop and switched it off without a word. Four of its chapters ended with the sentence "Everything but the variables is as it was once the laptop is powered off". The drive's counter had made that sentence wrong from the first run. These kernels have one more small file now, the same in each, which walks the bus, finds every drive and tells it. All fifteen were tested in a simulator that records the notification. On the laptop this file has not run.

## 4. A register that takes three quarters of a millisecond

The book explains why a driver should avoid reading registers: the processor waits until the answer has come back over the link to the device. How long is that on this laptop? One reads a register of the drive a few times and gets 1.1 µs. After a pause of a few milliseconds the same read took 775.

```text
silence before the read     lowest   middle   highest
   50 us                      1.0      1.1     762.3
   70 us                    782.1    814.4    1039.2
 1000 us                    699.2    757.7     799.4          microseconds
```

The step lies between 50 and 70 µs of silence. A link that has nothing to do goes to sleep to save power, and the deepest of its sleeping states, L1.2, switches off even the voltage that both ends share. Waking up means to build it again. The registers at both ends said that this state was allowed, after a threshold of 635 µs. And every small command to a drive at rest pays for one waking: three small questions together took 2.6 ms after a pause.

This was written into the book as a property of the laptop. It was measured three times, with the same step and nearly the same time, and it was correct each time. Less than an hour later it turned out to be misleading.

### 4.1 The state of the machine belongs beside the number

One detail did not fit. In this mechanism a device reports how long it can wait, its *latency tolerance*, so that the other end can decide how deep the link may sleep. In the port these reports were switched on, and in the drive they were switched off. Who had switched them off?

The next start of the laptop answered it, before any of our kernels had handed over to another one:

| Started by | Reports in the drive | Read after 70 µs or more of silence | Three small commands; the same again, twice |
|---|---|---:|---:|
| the firmware | on | about 37 µs | 0.30, 0.28, 0.27 ms |
| our kernel, after one reset | off | 700 to 800 µs | 2.6, 2.4, 2.4 ms |

The firmware switches the reports on. Our reset, the remedy of section 2.2, asked the drive to go back to the state in which it was switched on, and this state has them off. The kernel had written back the addresses of the registers and the right to use them, and nothing else. It had not known that there was more to write.

"Measured on the laptop" had been true, and the laptop had been one that we had changed ourselves. In the hours before, at each handover, the drive had been reset.

### 4.2 Everything that a reset takes

Only two registers were under suspicion. Instead of comparing two, a script saved the whole configuration space of all 19 functions, before and after exactly one reset. In the drive three settings were gone:

| Offset | Before | After | What it is |
|---|---|---|---|
| 98h | 400h | 0 | the bit that switches the latency reports on |
| 1A8h | 100F100Fh | 0 | the longest times that the drive may report |
| 0Ch | 10h | 0 | the size of a cache line |

The third one had been in nobody's mind. The kernel now reads all such settings before a reset, compares afterwards, writes back what differs, and says how many that were. On the laptop, since then: `pci: 01:00.0: reset; settings that it took, now back: 3`.

The order of writing back matters, because the two ends of the link have to agree about its sleep at each moment. One part of this order concerns settings that this drive does not lose, so neither the laptop nor the simulator would ever run it. A test therefore uses a model: a device that forgets everything it is allowed to forget and refuses each step in the wrong order, filled with the laptop's own recorded values. The kernel's real function has to work against it for all 19 functions. Its first run failed, and the kernel was wrong, in a line that was older than all this: it left out one kind of address, which the display uses. Then seven mistakes were built in on purpose, and all seven were found.

There is a trap in checking such a repair. The kernel that resets is the *old* one. If a repaired kernel is started by one without the repair, it finds the settings gone and carefully keeps zeros. The test has to begin with the repaired kernel as the first after a start.

## 5. A fallback without a counter

The driver waits for an interrupt after each command. An interrupt can get lost, so after 20 ms the first version looked by itself, just in case. In the simulator everything worked, and each command took 20 ms.

There were no interrupts at all. The simulated drive sends none for a queue that was made while interrupts were off, and the driver had switched them on too late. The book describes this case; its author had not looked. The fallback had turned a fault into slowness, and it was found because somebody happened to look at a time.

Two things have changed. The driver asks for its interrupts first. And it counts how many answers it has found by looking: 0 of 134 on the laptop. A fallback without a counter hides the fault that it was made for.

## 6. Mistakes, and what found them

**A zero that was taken for an answer.** The first driver reported that the drive had its sleeping states switched off: `{ state: 0, sleeps: [], borrows: 0 }`. This stood in two logs. A later look at the code showed that the service took every such number for 0, whatever the drive had said. A dated note stands beside the old sentence now. What the drive says about its sleep is part of [[PROJECT REPORT - F12-OS - Three steps from waiting to resting, and two meters that disagree]].

**Another person's laptop.** A section of the book with the title "The laptop's drive" described a drive that is in another owner's machine of the same model. A reader who had run the program would have doubted their own result. The real one is in the table now, and the other one has stayed as a second column, because the difference teaches something: a rule in Linux passes over the deepest state of one drive and only just accepts a state of the other, at its limit of 15,000 µs.

**A device with the name "0".** `pci.find("01:00.0")` is the first thing that everybody types. The function expected an object, took the text for one, and complained that a device has no property "0". If something is the obvious thing to write, it should work.

**A limit chosen so that it never disturbs.** The first test of the processor's clock from JavaScript passed and printed "measured 2494.943 MHz, and it says 2496.000 MHz". The clock was 0.04 % fast, 34.6 seconds a day, and the test allowed 0.1 %. How the error arose and what a limit should be made from is told in [[PROJECT REPORT - F12-OS - What it takes to say that each of 52 pieces of a laptop works]]. What belongs here is the search for its relatives. The message named the kits of eight chapters. A search for the variable's name would have found those. A search for the *mistake*, a division by 1,000,000, found it in five more places, under other names.

**Six sentences that said more than their sources.** "A drive writes only when it answers a command" was one of them, and it is wrong for a drive that has borrowed memory from the computer. They were found by opening every cited line once more after the text was finished.

## 7. What holds elsewhere

- **Bus Master off is not a reset.** This holds for each PCI device. Whoever gives pages back to general use after a driver has ended needs a reset, an IOMMU, or a list like the one here. Linux clears this bit for all devices only when it starts another kernel by itself; for other restarts it trusts the firmware, and on this laptop the Wi-Fi card showed that the trust is not always justified.
- **The answer to a read pushes earlier writes before it.** This is an ordering rule of PCI and the ordinary way to know that a device's last writes have arrived.
- **NVMe's shutdown notification** and its counter are in every such drive. Under Linux, `smartctl` shows the count as "Unsafe Shutdowns". Whoever writes a small system for real hardware can look at it before and after a test.
- **A Function Level Reset takes settings of the link**, not only of the device. Linux saves and restores them. A small kernel that resets a function should do the same, or at least compare.
- **Only for this laptop** hold the 37 and 750 µs, the threshold, the drive's three lost settings, and that our kind of restart cuts the drive's supply.

## 8. Limits and open questions

- That one restart cuts the supply and the other does not is concluded from counts.
- No saved log after that night was found that has the drive's count. Crashes and power cuts have followed, so it should have grown.
- "The link sleeps in L1.2" is concluded from registers and times. No register that our manuals describe says in which state the link is, and to read one of the drive's own would wake it.
- Between the two complete listings of configuration space, some request to the drive was refused; one bit at each end says so. It is unexplained.
- A program that owns a device can still make it write to any address as long as the IOMMU is off, and in daily use it is off. Its switch has been built and is being tried.
- The small file with the goodbye in the fifteen exercises has run in a simulator only.

## 9. Working rules

- Read the whole answer of a device, and not only the field that was needed.
- Before giving memory back, ask which device still has its address.
- Write the state of the machine beside a measurement: who started it, and what has been reset since.
- When a repair takes something away on purpose, compare everything before and after once. The suspected registers are only the ones that somebody has thought of.
- Give each fallback a counter, and show it.
- When a mistake is found, search for its form and not for its name.

## Sources

In the private repository:

| Where | What |
|---|---|
| ticket F12-BENCH, design 02 | the contract between kernel, scripts and devices |
| the same, diary 01, steps 13 to 15 | devices for scripts; the drive's name; the clock |
| the same, diary 02, steps 1 to 10 | what the book learned from the drive; the goodbye; the link |
| `book/kern/devloop/kernel/devices.c`, `js/pci.js`, `js/services/ssd/service.js`, `host/resettest.c` | the code |
| the same ticket, scripts 25, 41, 44, 49 to 52, and their results | the experiments |
| logs of 25 December: generation 26, cycle 31 (devices, what stays), generation 11 (the link), run 32 (before and after one reset) | the numbers |

Outside: NVM Express Base Specification 2.4, sections 3.1.4, 3.6.1 and 5.2.12, figures 42 and 213; UEFI 2.10, sections 8.5.1 and 39.2.2; EDK II, `NvmExpressHci.c`; ACPI 6.5, section 4.8.3.6; Linux 6.8, `Documentation/PCI/msi-howto.rst`, `drivers/pci/pci.c`, `drivers/nvme/host/core.c`; Linux 7.3, `drivers/pci/pcie/aspm.c`; Zheng and others, "Understanding the Robustness of SSDs under Power Fault", FAST 2013.

## Related notes

- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
- [[PROJECT REPORT - F12-OS - Where a question waits while its service is replaced]]
- [[PROJECT REPORT - F12-OS - What has to be true before a database may say saved]]
- [[PROJECT REPORT - F12-OS - What it takes to say that each of 52 pieces of a laptop works]]
- [[PROJECT REPORT - F12-OS - Three steps from waiting to resting, and two meters that disagree]]
