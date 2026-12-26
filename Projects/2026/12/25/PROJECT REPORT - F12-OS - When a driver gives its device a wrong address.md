---
title: "F12-OS: When a driver gives its device a wrong address"
aliases:
  - F12-DRIVER report
  - F12-OS IOMMU, interrupt remapping and driver restart
  - DMA protection for drivers in ring 3 on a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - iommu
  - device-drivers
  - interrupts
  - fault-isolation
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a driver gives its device a wrong address

The driver of an SSD writes 64 bytes into a ring in memory. They are a command: read this block and put it at that physical address. The drive reads the command and does what it says. If the address is wrong by one page, the drive overwrites whatever is there, perhaps the kernel. No page table is asked, because the write does not come from a program. It comes from the device.

F12-OS is a set of small kernels, written for the Framework Laptop 12 and explained in a textbook. In one of them, Glimmung, the drivers of the SSD, the sound and the touch devices are programs in ring 3. If one fails, the kernel ends it and starts it again. This report is about the part that was missing until 25 December 2026: what it takes to keep such a driver's mistakes away from everybody else's memory, how to switch that on in a running machine, and what was still broken when the memory was safe.

> [!summary]
> - Intel's remapping unit (VT-d) judges each request of a device by its sender and by the page. Every device that a program owns gets a table of its own, with only the pages that it was lent. A wrong write was refused on the laptop, the driver was ended, and 238 ms later a new instance had read its first block.
> - An interrupt is a memory write too, and the same tables do not check it. Before the second table was on, a program could make the drive send the processor a message that the kernel had never allowed. With the table, three kinds of false interrupts were refused.
> - After a refused *read* the memory was safe as well, but no new driver could start the drive until the laptop was restarted. "Is the memory safe?" and "Can the device be used again?" are two questions. The unit answers the first.
> - The simulator could not show four of the things that mattered: a cache that nobody flushed, two of the three false interrupts, a masked interrupt that arrives all the same, and a drive that does not come back.

**Status.** All parts have run on the laptop, most of them in a single kernel. One problem is not solved: after a refused read the drive needs a restart of the laptop, and three kinds of resets did not help. The last change, more patience with the drive's controller, has run only in the simulator. The protection is switched on by tests and is not yet the usual state of the system. Sections 14 to 17, added on 26 December, describe the switch that can make it so, a fourth reset, a cheaper way to take pages back, and a unit that does not go off when it is told to; none of them has run on the laptop yet, except for one look at the pad of section 15.

## 1. Two ways into memory

A program in ring 3 reaches memory through the page tables that the kernel wrote for it. A device reaches memory by itself, which is called direct memory access, DMA. It uses the addresses that its driver gave it.

```mermaid
flowchart LR
  D[driver, a program] -->|load, store| P[page tables of the processor]
  P -->|allowed| M[(memory)]
  P -->|forbidden: page fault| K[kernel]
  D -->|a command with an address| S[SSD]
  S -->|read, write| U[remapping unit]
  U -->|allowed| M
  U -->|forbidden: a record| K
  style U fill:#f6d5d5,stroke:#b00
```

Without the unit in the lower path, a driver outside the kernel is confined for about half of its mistakes.

| Mistake | Driver in the kernel | Program, no unit | Program, unit on |
|---|---|---|---|
| its own wrong pointer | may destroy anything | page fault, the program ends | the same |
| a wrong address for the device | may destroy anything | may destroy anything | refused, the program ends |
| an endless loop | the kernel stands still | others get their turns | the same |
| a wrong block number | wrong data are read or destroyed | the same | the same |

The last row does not change. The unit knows pages and senders. It does not know what a block is.

Could the kernel check each address before the device hears it? It would have to understand every command of every device, which is the work of a driver. So the check has to stand where all requests pass, whatever their reason was.

## 2. How the unit decides

A request on PCI Express carries the number of its sender: bus, device and function, 16 bits. The unit uses it to find a table, and the address to find an entry in it.

1. The bus number chooses an entry of the *root table*. It names a *context table*.
2. Device and function choose an entry there. It names a *domain*, that is, a tree of page tables.
3. The address goes down this tree, nine bits at each level. The last entry says whether the page may be read and written.

One example from the simulator shows every step. The driver, on purpose, told the drive at 00:04.0 to write to `0675c000`:

```text
0x4d2000   root table, bus 0      0x0 0x4d3001     context table 0x4d3000
0x4d3200   context table, 4.0     0x301 0x385c001  domain 3, 3 levels, the first at 0x385c000
0x385c000  level 3, entry 0       0x385d003        table 0x385d000
0x385d198  level 2, entry 51      0x0              nothing
```

The function 04.0 is 20h, or 32, and an entry has 16 bytes, so its entry stands at 4d3000 + 200h. Bits 29:21 of the address are 51, which leads to 385d000 + 51 · 8 = 385d198. This entry is empty. Nothing within 2 MiB of that address belongs to the drive.

The write is thrown away, and the unit fills a record of 128 bits: `80ffff0500000020 000000000675c000`. It says: a fault, reason 5 (this device may not write there), sender 0020h, page 675c. The record names the page and not the byte.

The laptop has two units. One serves only the graphics, the other one everything else. This helps, because the firmware asks for one region that must stay reachable, and it is the picture of the graphics. The kernel uses the second unit and leaves the first one off. The price is stated in section 9.

## 3. Lending a page and taking it back

When the driver asks for memory for its device, the kernel takes pages, clears them, and enters them in the device's domain. When a page is to have another owner, its entry has to go. Neither is one store:

```text
lend(domain, page):                    take_back(domain, page):
    entry = page | read | write            entry = 0
    flush the entry's cache line           flush the entry's cache line
                                           tell the unit to forget the page, with drain
                                           wait until the unit has confirmed it
                                           only now may the page get a new owner
```

**The flush** is needed because this unit does not look into the processor's caches when it reads its own tables. A bit in its registers says so. Without the flush it may read an old entry from memory. In QEMU there is no cache between the processor and the memory, so a kernel without the flush works there every time. In an earlier version of the project's textbook the text asked for the flush, and nine programs that went with it left it out. Every one of them had passed its test.

**The wait** is needed because two old things can still be on their way: a translation that the unit remembers, and a write that it has already let through. The drain bits in the request cover the second. Lending needs no wait, because this unit does not remember that something was absent.

On the laptop, lending one page took 146 ns and taking it back 1,804 ns. With the unit off the same two calls took 169 and 199 ns. The difference in the second case, about 1.6 µs, is the wait.

This is why Linux does not wait by default for its own drivers. It collects the pages and lets the unit forget many at once, and until then a device keeps rights that it should have lost. Glimmung avoids the question: a driver asks for its pages once, uses the same ones until it ends, and copies the data from there. For a fast drive the copy costs a part of one processor.

### 3.1 A harder machine than a simulator

Because the simulator forgives these mistakes, the code runs first against a model written for the purpose. The kernel's own file `iommu.c`, 1,017 lines, is compiled as an ordinary Linux program. Around it stands a machine that is worse than a real one:

- The processor's cache and the memory are two arrays. A store reaches the second only by a flush.
- The unit remembers every entry that it has ever used.
- Devices send requests at every moment, also between two stores of one function.

A script then plants one mistake after the other into a copy of `iommu.c`, 72 in all, and expects the model to complain about each. It does. The interesting ones were those that it did not find at first, because each of them showed something that the model had not described.

## 4. Switching it on in a running machine

Most systems switch their units on before any device works. Here the controller that carries the kernel's log over the network sits behind the same unit. If the tables are wrong for it, the log ends, and nobody learns why. So the kernel starts without the unit, and a test switches it on, with a person beside the laptop.

Two decisions made this possible.

**Every page keeps its address.** A domain could give each page a new address, and that would have advantages: buffers could be put together from pages anywhere in memory. Here the address that a device uses is the physical one, with the unit on and off. So at the moment of the change every ring and every list in every device stays right.

**There is a state in the middle.** From "off" to "each device in its own domain", two questions would be asked at once: are our tables right for this unit, and does the kernel know every page that a device needs? If the network stopped, nobody could say which answer was no. In the state between them all devices share one domain that contains everything. It protects nothing and answers the first question alone.

After each change there is a trial of 200 ms. The kernel asks the USB devices questions whose answers it knows. If one answer is missing, or a driver's request is refused, the unit goes off again.

The unit was switched seven times in that kernel. Each change took 15 to 267 µs. The 243 questions of a trial had 243 right answers, and nothing was refused.

### 4.1 What this did not prove

A first report said that SSD, card reader, Bluetooth and touch had each worked in a domain of their own. That was wrong, and the way it was wrong is typical:

- The card reader and Bluetooth are USB devices. The unit does not see them. It sees the USB controller.
- The touch devices' controller sends no requests at all. Its driver reads every byte from a register. It works under any tables.
- The sound had a domain and did not play.
- Wi-Fi was not in use.

What had been shown was the SSD and two USB controllers. "It still works with the protection on" is evidence only for a device that used memory in that time.

## 5. One wrong address, and 238 milliseconds

What should happen after a refusal? The drive noticed nothing. A memory write on PCI Express is *posted*: it is sent and nobody answers. The drive reports the command as done, in the simulator and on the laptop.

The kernel knows device, page and kind of access. It does not know whose mistake it was. One thing is certain, though: from now on the driver's picture of its device is wrong. A driver with a mistake is the last one to ask about it, so the kernel ends it. The way to end a program at any instruction and to begin again exists already for other reasons.

The order in which things are taken away matters:

1. Bus Master off: the function may send no more requests.
2. Its interrupts off, then one read from the function. The answer cannot overtake what the function has sent before.
3. The domain's context entry is emptied, the unit forgets it, and the kernel waits.
4. Only then the pages of the tables are free. The unit reads tables, and a table that has become somebody's data is a domain with random pages in it.
5. The pages that were lent stay with the device. Its next owner gets the same ones, cleared.

On the laptop:

| After the call with the wrong address | |
|---|---|
| the kernel has seen the refusal | 1.2 ms |
| the caller has its error, with the reason | 5.7 ms |
| the new instance of the driver runs | 236.2 ms |
| the first block is there, with the same bytes as before | 238.8 ms |

200 ms are a pause that the kernel makes on purpose, so that a driver that fails at once does not use up the machine. About 30 ms are the start of the program. The drive's reset, its rings, 262 pages and one block take 2.6 ms. The limit was fixed before the run: 1,000 ms. During this time another service had to answer each question within 50 ms, and did.

A second test asked the same of a USB controller. It was told to write 18 bytes into a page of the kernel. None arrived, and the controller reported success. With everything allowed, the same request changed 18 bytes. Without this second half the test would have proved little, since a request that is never sent also changes nothing.

## 6. The drive that did not come back

The other direction is a read. The drive gets a command whose list of pages lies at an address that was not lent. It has to read there. On the laptop the unit refused this after 1.5 ms, the memory was safe, and the driver was ended as before. Then came the difference:

```text
devloop: service ssd: ended: its start() was not done after 10 s
devloop: service ssd: ended: its start() was not done after 10 s
```

Six instances tried and failed. A restart of the laptop cured it.

My first explanation was that the drive waits for data that never came. It was plausible and wrong. The drive's configuration space, read a minute later, told something else: bit 13 of the status register was set, *received master abort*, and no request was open. A refused read does get an answer, "unsupported request", and the drive had received it. What a device makes of such an answer is its own affair, and this one could not be started again by the ordinary way, clearing the bit `CC.EN`. At which step the new driver waited is not known. Nobody had read the two registers that say it, and the kernel's limit of ten seconds had cut off the error that would have named one.

The NVMe specification foresees that a controller does not recover, and names stronger resets.

| Reset | How | What it reaches |
|---|---|---|
| of the controller | `CC.EN` = 0 | the controller; its PCI registers stay |
| of the function (FLR) | a bit in the PCI Express Device Control register | the function with its PCI registers; settings of the firmware have to be put back |
| of the link | Secondary Bus Reset in the bridge above | everything behind this bridge |
| of the subsystem | the register `NSSR`, if the drive has it | all controllers of the drive |

We let the kernel do the second one itself after a refused read, before the next owner got the device. In the simulator it worked, but the simulator's drive never had the fault. On the laptop it made things worse. The drive now read as ones everywhere, in its PCI registers and in its own, while the bridge above it said that the link was up. Again a restart brought it back.

Linux knows this picture from a Samsung drive. A comment in `drivers/pci/quirks.c` says that the controller can "enter a fatal state after FLR where config space reads from the device return -1", and that this seems to be avoided if the controller is disabled first. So Linux clears `CC.EN`, waits until `CSTS.RDY` is 0, and only then resets the function. Our drive is not in Linux's list. That it behaves alike is a guess.

The run showed two more mistakes of ours:

- The kernel's function for writing to PCI configuration space reads back after each write. For the write that begins a reset, this asks the device something at the very moment from which nobody may ask for 100 ms.
- Ones have a meaning in every register. The kernel read the power state of the missing drive, found 3, took it for asleep, and "woke" it for each new driver. The vendor number has to be read first: ffffh means that nobody answers.

The kernel then went in three steps. It stopped the controller while the drive could still reach its own pages. Then it reset the function. If nobody answered for a second, it reset the link, but only if the drive was alone behind the bridge and no program owned it, and put back the settings of both ends.

The laptop's answer has two parts. With a *healthy* drive the reset of the link works: the controller stopped after 0.44 ms, the drive answered after 153 ms, and all settings came back. After a *refused read* nothing helped:

| Step | What the kernel saw |
|---|---|
| `CC.EN` = 0 | `RDY` still 1 after 10 ms, and after 400 ms |
| reset of the function | no answer for a second |
| reset of the link | the link did not come up |

The memory was safe, the other services went on, and the drive needed a restart.

It would be easy to write that the controller was dead from the refused read on. The run does not show that. The drive says in its register `CAP` that it may take 30 s to stop, and the limit of 400 ms was mine, taken from a healthy drive. So the function was reset with the controller on, once more. The kernel now waits as long as the drive allows itself. Whether this helps is not known, and to try it may cost another restart.

Linux 7.3 has the same parts, by its source. The IOMMU's fault becomes a line in the log, and no driver hears of it. If the command does not end by itself, its time is up after 30 s, an Abort follows, and after 60 s the controller is switched off. If `RDY` does not change within the drive's own limit, Linux resets the function and tries again, and then gives the drive up.

One stronger reset is left: the slot's own reset line, `PERST#`. The processor's port has no power controller for the slot. But coreboot's list for this board names a pin of the chipset, `GPP_F20`, as the SSD's reset. Nobody has tried it here.

What a system should learn from it: the unit protects the memory from the device, and not the device from its driver. The lists that such a drive reads must be right before the doorbell rings. The refusal is the last net below that.

For a drive that is written to, every one of these resets is an event for the file system above it. A command without an answer may have been executed, partly executed, or not. A write that was answered may still be in the drive's own cache, unless a flush has confirmed it. The safe assumption is that a reset is a loss of power: only what a flush has confirmed is certain. Glimmung does not write to the SSD, so today nothing is lost. A file system will need this rule before it needs speed.

## 7. An interrupt is a write, too

A PCI Express device interrupts by writing four bytes to an address that begins with `fee`. In the old format the four bytes contain the interrupt's vector, and the address chooses the processor. The unit lets a write to this range pass without a look into the domain. So a driver that controls four bytes of what its device writes can call any handler of the kernel.

The remedy is a second table, *interrupt remapping*. A message names an entry of the table, and the kernel's entry names the vector, the processor and the only sender that may use it. The old format is refused.

The difficulty is the change while devices are working. If the old format were refused at once, all interrupts would be lost until each source had been changed. The unit has a switch for this time:

```text
fill the table with empty entries, tell the unit, wait
let the old format pass (CFI)
switch the table on, wait              both formats pass from here
for each source:
    fill its entry                     it must exist before it is used
    change the source                  now it names the entry
    read a register of the source      its last old message has arrived when the answer is here
stop letting the old format pass       from here it is refused
```

Three details:

- The message of an MSI source stands in three registers, and an interrupt may be sent between two writes. In the new format the unit ignores the data, so the address goes first on the way there. On the way back it goes last.
- The unit does not track messages in the old format. The read from the source is what makes sure that none is under way.
- The status bit of CFI means something only while the table is on. A first version waited for it earlier, and the model refused the next command.

Six sources were changed while the network carried the log, the SSD with MSI-X among them, and two inputs of the I/O APIC. Both formats passed for 160 µs. Nothing was lost.

Then the drive was told to send false interrupts. A harmless one exists: vectors below 16 are not allowed for such messages, so the processor's interrupt controller throws them away and sets an error bit, which shows that the message arrived.

| The drive sends | Laptop | QEMU 8.2.2 |
|---|---|---|
| the old format, before the table is on | arrives | arrives |
| the old format, with the table on | refused, reason 25h | **arrives** |
| an entry that is empty | refused, 22h | refused, 22h |
| an entry that belongs to another device | refused, 26h | **arrives** |

The first row is the hole on a real machine. The two marked fields are places where the simulator is kinder than the hardware. Whoever tests this protection only there will either miss that it works, or, worse, believe that something was shown which was not.

## 8. The freeze that had nothing to do with it

Between the two runs a kernel stopped in the middle of a download. The screen stood still, and the watchdog restarted the laptop a minute later. The unit was off. The suspicion fell on the changes of that morning, and one of them was mine.

The test of the false interrupts needs an error bit that stays 0 when nothing happens. The kernel masked its timer after each use by writing the entry with vector 0, which on real hardware sets that very bit. So the entry needed a legal vector while it was masked. I took ffh, the one for spurious interrupts. A masked entry delivers nothing, I thought, so the choice is free. The manual forbids it in one sentence. The handler for spurious interrupts does not acknowledge. If a real interrupt arrives with this vector, it stays "in service", and all others wait behind it for ever.

Do masked entries deliver? No document gave a number. The repaired kernel gave each masked entry a vector of its own, with a handler that acknowledges and counts. The laptop counted three in seven and a half minutes.

Three are too few to choose between two orders of writes, so a test aimed at the moment. It started the timer for 3,746 ns and stopped it again, 20,000 times for each way of stopping, each time 0.09 ns later:

| How the timer is stopped | Interrupts from the masked entry | These were stopped |
|---|---|---|
| masked, then the count to 0 | 33 | 3,709 to 3,770 ns after the start |
| the count to 0, then masked | 0 | |
| only masked | 41 | 3,718 to 3,766 ns after the start |

A mask has a window of about 60 ns in which the interrupt still comes, and it comes with the vector that stands in the entry *now*. With the count set to 0 first, the entry still has its old vector while the last interrupt gets away, and the timer's handler ignores it. None in 20,000 does not mean never, so both remain: the better order, and a vector whose handler acknowledges.

Linux masks first. It is safe for another reason: the masked entry keeps the timer's own vector, and that handler acknowledges at once.

The simulator could not have shown this either. KVM looks at the mask in the moment in which it delivers.

## 9. What a driver can still do

The list is the most useful part of such a design, because it says where the next wall would have to stand.

- Read, change or lose all data that pass through its device. Checksums and encryption help the clients; the kernel cannot.
- Give a valid command with a wrong meaning. A small driver that can do little is the best protection. In this one a single function makes the commands for data, and its number for the command is the constant for reading.
- Interrupt without an end. The kernel limits this for its USB controllers, not yet for the devices of programs.
- Keep the device and do nothing.
- Use the graphics: its unit is off. The graphics can reach all memory, and its driver is therefore part of the kernel. No program may touch the device.

The mechanism should be named by what it does. It keeps a driver's mistakes away from the memory of everybody else, and says who made them. A hostile driver is a different and larger problem. Linux, for example, hands out devices only in groups that the hardware promises to keep apart, and this kernel does not follow that rule for the sound.

## 10. What it costs

Before the measurement we calculated: if the unit read all its tables from memory for every address of a command, this would add less than 2 µs to a command of about 74 µs. We expected to see nothing.

| Reading from the SSD, MiB/s | Unit off, first | Everything allowed | Own domains | Own, and the interrupts' table | Unit off, last |
|---|---|---|---|---|---|
| 4 KiB, one at a time | 49.8 | 51.3 | 50.0 | 50.2 | 49.2 |
| 4 KiB, eight at a time | 78.3 | 76.3 | 79.8 | 77.6 | 74.7 |
| 128 KiB, eight at a time | 2,468.9 | 2,514.3 | 2,470.6 | 2,541.8 | 2,455.2 |

The rule for judging was also fixed beforehand: a difference counts if it is larger than the one between the two measurements with the unit off. By this rule three differences count, and all three say that the drive is *faster* with the unit on. There is no reason for that. The rule was bad. Two measurements do not show how much a number varies by itself. A better plan alternates the states at least five times and compares the spread within a state with the distance between the states.

What remains: in no state was the drive slower than in the slower of the two measurements without the unit. A cost of one or two percent could hide in these numbers.

## 11. Mistakes, and what found them

| Mistake | Found by |
|---|---|
| nine programs without the flush that their text asked for | comparing the text with the code, line by line |
| the kernel left interrupts of two USB controllers on for its successor | writing down the way back in a document |
| vector ffh in masked entries | a freeze on the laptop, then one sentence in the manual |
| a test that called a success a failure, because it counted its waiting time from the wrong moment | comparing its verdict with the log |
| "each device worked in its own domain" | asking of each device whether it had used memory at all |
| "the drive waits for an answer" | bit 13 of its status register |
| a reset of the function while its controller was on | the laptop: the drive vanished. The warning had been in our own book |
| a missing device taken for a sleeping one | a log line that repeated itself for ever |
| a healthy drive's time taken as the limit for a sick one | reading the drive's own register while writing the report |
| a rule for speed that could show an effect without a cause | using it |

## 12. What holds elsewhere

- **AMD-Vi and Arm's SMMU** do the same work with other registers. The sender's number chooses the tables, and a change is done only when the unit has confirmed it.
- **A refused write is silent for the device.** Somebody has to read the record and act. In seL4 the driver is expected to correct the cause and try again. Linux writes a line into its log and does not tell the driver. Fuchsia's units go into a fault state, until the driver has silenced its device.
- **A place for one record is too few to count with.** This laptop's unit has one. It can say that something was refused, not how often.
- **Pages that a device has been told about need an owner after their program.** Fuchsia keeps them in quarantine; Glimmung leaves them with the device.
- **Masked entries of a local APIC** need a vector whose handler acknowledges. This holds for every x86 kernel.

## 13. Limits and open questions

- After a refused read neither the reset of the function nor the reset of the link brought the drive back. Whether its controller would stop if it got the 30 s that it allows itself is unknown. So is whether the pin `GPP_F20` reaches the slot's reset.
- Own domains have to work in five kernels in a row before they become the usual state, with Wi-Fi, sound, camera and a person at the touch screen. One refusal that nobody provoked begins the count again.
- Lending eight pages took seven times as long with the unit *off*. The kernel does the same work in both cases. The reason is unknown.
- That vector ffh stopped the kernel is very probable. Nobody has seen the register that would prove it.
- All numbers come from one laptop, and most from one kernel.

### 13.1 Working rules

- Ask of every protection test: what would it show if the protected request was never sent?
- Ask of every device that "still works": did it use the protected way in this time?
- Between "off" and "fully on", build a state that answers one question alone.
- Write down what the simulator forgives, and build a model that does not.
- After an error, treat "nothing was damaged" and "it can be used again" as two results, and test both.
- A timeout should say what it was waiting for, and what it saw last.
- Fix the rule for judging before the measurement. If the rule turns out bad, say so and leave the numbers.

## 14. Added on 26 December 2026: the protection as the usual state

> [!warning]
> Everything in sections 14 to 16 is written, built and started once in a simulator. **None of it has run on the laptop.** The rules for judging the runs on the laptop are written down already and are given here with it.

### 14.1 What "usual" needs

Until 25 December two tests switched on own domains and the table of interrupts, for the kernel in which they ran. Glimmung changes its kernel many times a day without a restart of the laptop. Each new kernel began with the unit off, and afterwards nobody could tell in which kernels it had been on. Three things were missing: one switch for both tables, the wish in the next kernel, and numbers that decide whether the switch may stay on.

```js
bench.guard()                              // how it is
bench.guard(true)                          // on, now and in the next kernels
bench.guard(false)                         // off, now and in the next kernels
bench.guard({ on: true, next: false })     // on, in this kernel only
```

No driver had to change for it. A reading of every place where the kernel gives a device a physical address showed that all of them end in the same function, which enters the page into the device's table whether the unit is on or not. A page is lent under its own physical address, so a driver sees the same number in both states. The touchpad and the touchscreen need no domain: the processor moves each of their bytes. The graphics unit stays outside, because it has a remapping unit of its own that this kernel leaves off.

### 14.2 On before the first device

The order at a start decides what the protection is worth. The kernel now switches on both tables before it touches the USB controllers, which are the first devices that it drives. At this moment the tables are empty. A device that the firmware has left at work is refused from here on, until its driver has reset it and has lent it pages.

An earlier plan wanted to switch on the table of interrupts only after the last source had got its interrupt. That order would have been needed in a running system, where existing entries must change from the old format to the new one. With an empty table there is nothing to change, and each source gets its entry when it is made.

What is refused before the controllers have been reset is counted apart. It is a mistake of the kernel before or of the firmware, and a rule that says "nothing was refused" must not count it as ours.

### 14.3 From one kernel to the next

A kernel that starts its successor has to leave the unit in a state that the successor can work with. There are two ways. The unit can stay on, with an empty table that the next kernel takes over. Or it goes off at the end and on again at the start.

The first way has no gap, but the table then has to lie in memory that the next kernel does not overwrite, and an older kernel that knows nothing of it would overwrite it. Glimmung uses the second way. Before the unit goes off, every device that has a driver loses its right to send requests (bit 2 of the PCI command register). The gap is measured with the time-stamp counter. In the simulator it was 384 to 417 ms.

```mermaid
flowchart TD
  A["kernel A: guard on"] --> B["each driven device: Bus Master off"]
  B --> C["a page 'guard' for the next kernel:<br/>on, kernels in a row, time"]
  C --> D["unit off"]
  D --> E["kernel B starts, finds the page"]
  E --> F["empty tables, unit on,<br/>then the USB controllers"]
  X["a crash, a reset by the watchdog,<br/>a start by the firmware"] --> Y["no page: guard off"]
  style F fill:#d6f5d6
  style Y fill:#f5e6d0
```

The wish itself is one page of memory in the list that a kernel hands to the next one. It is deliberately not a file. If the protection should ever stop the kernel, there is no orderly end, so there is no list, and the next start is without it. Nobody has to remember to remove a setting from a machine that does not start.

The same page has a counter. A kernel adds one if the protection was on from its first moment to its end and nothing was refused, and writes 0 otherwise. The rule for making it the default asks for five kernels in a row. If a person kept that count, a bad kernel could be left out. The kernel itself cannot do that.

### 14.4 The unit that was left on

The specification warns that a kernel can find a remapping unit switched on by whoever ran before. Switching it off is then dangerous, because a device whose requests were refused until now reaches all of the memory in the same moment. The project's book had asked since 25 December that every device loses its right to send requests before such a unit is switched off. None of our kernels did it. The new code does.

On this laptop the case has not occurred, and the logs say how close it is. The kernel prints the status of the unit at its start. In 37 of 37 logs of a kernel that the firmware had started, the value is `40000000h`. Bit 31, translation, is 0. Bit 30 is 1: a root table has been set, and only a reset clears this bit. So the firmware prepares the unit or uses it, and switches it off before it starts another program. The value had been in the logs for two days, and I had read only "off".

Linux 7.3 does the same as we do at an orderly change of kernels: it switches off translation in every unit. After a crash it does something else. The new kernel copies the old tables and goes on with them, because nobody has stopped the devices (`drivers/iommu/intel/iommu.c`, `copy_translation_tables`). Glimmung does not need this: after a crash the watchdog or the firmware resets the machine.

### 14.5 The rules, written before the runs

| Rule | What runs | Met, if |
|---|---|---|
| G1 | one test on a kernel in use, with a person at the power button | on in one step; every device with memory reaches exactly this memory; every source of interrupts is checked; nothing refused in 3 s; the SSD reads the same block as before |
| G2 | eight phases of 60 s with the unit off, on, on, off, on, off, off, on; power by least squares with a term for time | the difference with its margin is below 0.1 W, and no sleep state of the package changes by 2 points |
| G3 | 16 rounds in the same kind of order | a read of 4 KiB takes less than 2 µs longer, and reading in large pieces is less than 2 % slower, margins included |
| G4 | five kernels in a row, ten minutes each | nothing refused; all tests of the devices as good as without the unit; every kind of device was in use, and one service was started anew |

The scripts can also answer "undecided". With made-up numbers and a price of 0.2 W, the script for G2 found it in 300 of 300 trials at a noise of 0.02 W; at a noise of 0.3 W it said "undecided" in 280 of 300. In the simulator, which counts no energy, it first said "met", because the difference between 0.00 W and 0.00 W is small. A script that judges has to know when it has measured nothing.

## 15. Added on 26 December 2026: a wire for the drive that does not come back

Section 6 ended with a drive that only a restart of the laptop brought back. A restart does one thing that the three resets of section 6 do not. Those go through a register of the drive or through the link, so some part of the drive must still listen. A restart pulls a wire of the slot low, `PERST#`, and the drive begins anew whether it listens or not.

The firmware's own tables name the pad of the chipset that moves this wire: `GPP_F20`. They name a second pad for the drive's supply, `GPP_D14`. The laptop's list of pads shows that the output of the second one is switched off. So nobody can cut the supply on this board, although the firmware's method for it, `_OFF`, exists and can be called. Under Linux the state "D3cold" is here a reset with the clock off. This is read from the tables and the registers, and not tried.

The kernel can now pull the wire. The order matters at both ends:

```text
may it?   this board; only the drive behind the bridge; the pad is ours,
          its output on, its level high and not locked
begin     the bridge gives up its link (Link Disable), then the pad goes low
hold      100 ms, and the kernel's loop goes on meanwhile
let go    the pad goes high, then the bridge looks for its link again
then      up to 1 s for the link, 100 ms, and the question "who are you?"
```

If the link vanished under the bridge, that would be an error for it ("surprise down"). If the bridge looked for its link while the wire was still low, it would find nobody. The model has a planted mistake for each, and it notices both, and all 38 others.

In the model a deaf drive comes back 671 ms after the refused read. The laptop will say whether the pad really reaches the slot: a healthy drive first, then a refused read, then twenty of them. Until then the switch is off in each new kernel, and the sentence of section 6 stands.

## 16. Added on 26 December 2026: the page waits, not the processor

Section 10 measured 1,804 ns for taking one page back, and about 1.6 µs of it are spent waiting for the unit's answer. The kernel need not stand still in this time. What must not happen is that somebody else gets the page before the answer. So a driver can now give a page up and go on, and the page belongs to nobody until the unit has forgotten it.

```c
struct iowait w = iommu_give_up(d, page, 1);   /* cleared, flushed, asked for; returns at once */
if (!iommu_waits(w)) …                         /* the unit has answered: it may have a new owner */
```

If pages come back faster than the unit answers, they are collected, and one answer covers all of them. No clock is needed: if nothing is on its way, a command goes out at once; otherwise the next one waits for the answer. Linux makes a different choice in its default setting. There the page can have a new owner at once, and what waits is the address.

Two mistakes with the numbers of the answers are possible, and simple tests do not show them:

- **A later answer does not imply an earlier one.** A wait command is complete when the commands between it and the wait command before it are complete (VT-d 4.1, section 6.5.2.11). Its fence bit, FN, keeps the unit from beginning with anything behind it. As long as a kernel has only one wait command on its way, it does not need the bit.
- **A number can be given to somebody else's command.** A collected page waits for the next number. If another part of the kernel then sends a wait command, the unit confirms a page that it has never been told to forget. So every wait command has to take along what was collected before it.

The simulator's unit does each command at once, so nothing is ever on its way there. The model of section 3.1 was therefore given units that delay, reorder and answer early as far as the specification allows. It notices all 94 planted mistakes. Four of the new ones it did not notice at first: one of them was harmless, one pointed at code that existed twice, and for two the model had to be made less friendly.

The unit also accepts one command for a block of 2^AM pages, and eight neighbouring entries share one cache line. The kernel now uses both, which makes the immediate way cheaper as well. The rules for the laptop, written before the run: 256 aligned pages in less than a quarter of 41,784 ns, and lending plus giving up one page in less than 487 ns, a quarter of today's 1,950 ns. If the second is not met, waiting pages are worth their trouble only for blocks.

## 17. Added on 26 December 2026: a command that nobody follows

A kernel switches the unit off by clearing bit 31 of its command register, `GCMD`. The unit says in bit 31 of its status register, `GSTS`, when it has done so. Glimmung had written "off" into its own notes before it sent the command, and nobody looked at the answer. No unit has ever refused. But if one did, the protection would fail without a word, in two ways. A page that a driver gives back would be free at once, while the unit still lets the device write to it. And at a change of kernels the new one would take the memory in which the unit's tables lie, and the unit would read whatever is written there as entries, each of which leads somewhere.

The note now comes from `GSTS`. What the kernel does follows from what is still true:

| What stays on | Consequence |
|---|---|
| translation, by our tables | the unit counts as on; drivers go on, and returned pages wait for it as before |
| translation, by tables that somebody else left | no function behind this unit gets memory or a driver |
| the table of interrupts | the sources get their entries back, or their interrupts would be refused |
| the command queue | the unit is not switched on again |

Two details are easy to miss. A command that was given up still stands in the register, and a unit that is only slow would follow it later, when the kernel has noted "still on". So the kernel writes the old value back. And `GCMD` cannot be read, so the kernel's own copy of it has to go back as well; otherwise the next command, about something else, carries the refused bit along.

At a change of kernels there is no good way to go on. Telling the next kernel which pages to avoid would make it live beside a unit that nobody can command. So there is no next kernel in this case: the machine restarts through the firmware, because a reset switches the unit off without asking it. The reason is kept in a variable of the firmware, since the network has ended by then. Linux 7.3 stops the whole system instead, `panic("DMAR hardware is malfunctioning")` (`drivers/iommu/intel/iommu.h`, lines 358 to 369). It also has an exception: on nine generations of processors, this laptop's among them, it never switches off a unit that serves only the graphics (`iommu.c`, lines 971 to 989 and 4070 to 4089). The source does not give the reason.

On the laptop nobody can provoke this. The model of section 3.1 has units now that do not follow the command for the translation, the interrupts or the queue, that follow it much later if it still stands, or that an earlier kernel has left on. In 3,000 machines a unit did not go off 2,345 times, and after each step the test compared the kernel's note with the unit's register. It found one mistake that has nothing to do with disobedience: the kernel read the list of refusals only from units that translate, and a unit that only checks interrupts refuses, too. All 108 planted mistakes are noticed. In a simulator, a kernel built without the command said that the unit does not go off, let its drivers go on, and restarted the machine instead of starting the next kernel; the new one found the unit with status 0.

The rule behind this section holds for every device: what software notes about hardware should be what the hardware says, and a command without a check of its answer is a wish.

## Sources

Files are in the project's repository, `/home/manuel/code/wesen/2026-12-24--f12-os`.

- **Design and diary**: ticket F12-DRIVER in `ttmp/2026/12/24/`. The guide is in `design-doc/`; section 16 has the design as built, the results and the four resets. `reference/01-diary.md` had eleven steps on 25 December; steps 14 to 16 belong to sections 14, 15 and 17 here, and ticket F12-IOMMU-BATCH in `ttmp/2026/12/25/` to section 16.
- **Code**, in `book/kern/devloop/`: `kernel/iommu.c`, `kernel/devices.c`, `kernel/refusals.c`, `kernel/apic.c`, `js/tests/iommu.js`; `kernel/guard.c` and `kernel/slot.c` for sections 14 and 15; the models `host/iommutest.c` and `host/resettest.c`; the planted mistakes, `scripts/02-break-the-iommu.py` in the ticket.
- **Logs**, in `notes/hw-runs/`: `2026-12-25-run34-gen31-log.txt`, `2026-12-25-run34-gen32-why-reset.txt`, `2026-12-25-cycle35-gen0-masked-interrupt.txt`, `2026-12-25-cycle36-bench1.txt`, `2026-12-25-cycle36-kernel.txt`.
- **The book**: chapter 21; sections 6.4 for masked interrupts, 11.6 to 11.9 for the unit, the flush and the return of a device.
- Intel, *Virtualization Technology for Directed I/O, Architecture Specification*, revision 4.1: sections 3.14 and 3.15 for posted writes and interrupts, 5.1.4 for both formats at once, 6.5 for invalidation and drain, 11.4.7.6 for the record.
- Intel, *Software Developer's Manual*, volume 3A: sections 13.5 and 13.9.
- *NVM Express Base Specification*, revision 2.4: sections 3.7.2 and 9.5.
- Linux 7.3: `Documentation/driver-api/vfio.rst`, `drivers/iommu/intel/dmar.c`, `arch/x86/kernel/apic/apic.c`, `drivers/pci/pci.c`. Linux 6.8: `arch/x86/kvm/lapic.c`. QEMU 8.2.2: `hw/i386/intel_iommu.c`, `hw/nvme/ctrl.c`.
- *seL4 Reference Manual* 17.0.0, section 8.2.3; Fuchsia's documentation of `bus_transaction_initiator`.

## Related notes

- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
- [[PROJECT REPORT - F12-OS - When a display engine reads the picture]]
- [[PROJECT REPORT - Framework Laptop - A GPU Hang That Froze the Kernel Through the IOMMU - A Technical Deep Dive]]
