---
title: "F12-OS: What a unit that multiplies waits for"
aliases:
  - F12-GNA report
  - Intel GNA from JavaScript
  - Gaussian and Neural Accelerator in a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - neural-networks
  - fixed-point
  - dma
  - energy-measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a unit that multiplies waits for

The processor of a Framework Laptop 12 has a small unit that can do one thing: multiply matrices of whole numbers and add up the products. Intel calls it the *Gaussian and Neural Accelerator*, GNA. It appears in the list of devices as PCI function 00:08.0. Linux has no driver for it, no public manual describes it, and Intel no longer maintains the software for it. On 25 December 2026 it calculated Intel's published example for a driver written in JavaScript, and all 32 numbers were right.

F12-OS is a set of small kernels for this laptop, with a textbook that explains them. One of the kernels, Glimmung, has a core in C and its drivers in JavaScript. This report explains how such a unit is used, how one can work safely with a device that has no manual, how fast it is and why, and how sure one can be about the energy that it saves. It ends with three test failures in which the unit was right each time.

> [!summary]
> - Three published sources together replace the missing manual: Intel's driver for Linux that was never accepted, Intel's library, and the datasheet of a sister processor.
> - The unit has page tables without a sign for "nothing is here". The driver therefore maps all 65,536 virtual pages, and those that a network does not use lead to one guard page.
> - It makes exactly 64 multiplications in each cycle in which it does not wait, at 399 MHz. With large layers it waits 93 % of the time, because its weights come from memory at 3.6 GB/s.
> - One core with the instruction `VPDPWSSD` is eleven times as fast. The unit needed 14 to 39 % less energy for a layer, in two phases that differ too much for a number.
> - A model of the unit hid three mistakes. It repeated in each case what its author believed, and not what a source says.

**Status.** Proved on one laptop, with an i3-1315U (Raptor Lake) and GNA generation 3.0. All rules that were fixed before the measurements have passed, except one that has not been tried: the first use after another kernel has used the unit.

## 1. A neuron in whole numbers

A **neuron** multiplies each of its inputs by a weight of its own, adds the products and a constant, the **bias**, and bends the sum with a function, the **activation**. Many neurons that look at the same inputs are a **layer**, and the outputs of one layer are the inputs of the next. The weights come from training, which happens elsewhere. Running a network is therefore almost only multiplication: a layer with 1,024 inputs and 1,024 outputs needs 1,048,576 of them.

A multiplier for whole numbers of 16 bits is much smaller than one for floating point. So the unit knows only whole numbers, and whoever prepares the network chooses which number stands for 1.0. With 2,048 for inputs and weights, the neuron 0.5 · 0.8 − 0.25 · 0.4 + 0.1 becomes

```text
1024 · 1638 − 512 · 819 + 419,430 = 1,677,414
```

A product of two scaled numbers is scaled twice. In the sum, 1.0 is therefore 2,048 · 2,048 = 4,194,304, the bias has to be scaled in the same way, and the result means 0.39993. The exact answer is 0.4.

The activation cannot be calculated with a multiplication, if it is a curve such as tanh. The unit gets a table of up to 128 straight **pieces**. Each has a beginning x, an output y at this place, and a slope:

```text
output = ((sum − x) · slope) / 2^shift + y        shift: 8, 16, 24 or 32; rounded down
```

The slope has 16 bits, and the shift decides what remains of it. For the piece of tanh between 0.25 and 0.5 the exact slope is 0.006787. With a shift of 8 it becomes 1.7, rounded 2, which is 15 % too steep. With 16 it becomes 445, which is right to a thousandth. With 24 it would be 113,872 and does not fit. So the driver takes for each piece the largest shift with which the slope still fits.

## 2. A device without a manual

| Source | What it gives | Does it name this unit? |
|---|---|---|
| Intel's driver for Linux, fifth version, October 2022, only on the mailing list | registers, page tables, the course of a request | yes, as Raptor Lake, generation 3.0 |
| Intel's open library, version 3.0 | the 128 bytes that describe a layer, the limits, the arithmetic, an example with its answer | no; it has a table for each generation |
| Datasheet of the 13th generation, desktop version | configuration space, power states, reset | no; ours is the mobile version |

The sources disagree with themselves in one place. A comment in the library says that code 1 stands for weights of 16 bits and code 2 for 8. The program does the opposite. We followed the program, because Intel's own software ran with it. The published example decides it: with the wrong reading, completely different numbers come out.

Intel's library was read and never run. The bytes that we send to the unit are derived by reading. The last witness is the unit itself, and for this the example is valuable: its answer was made by somebody else.

## 3. One request

```mermaid
flowchart LR
  A[JavaScript describes a network] --> B[driver writes 128 bytes for each layer,<br/>weights, inputs, pieces]
  B --> C[driver compares every entry of<br/>the unit's page tables]
  C --> D[register B0h: the page to begin with<br/>register 84h: 1521h, start]
  D --> E[unit reads by DMA,<br/>calculates, writes the output]
  E --> F[interrupt]
  F --> G[register 80h: finished, or which error]
  G --> H[abort, to be ready for the next request]
```

The number `1521h` is read from the right: bit 0 starts, bits 5 and 6 choose neural networks, bit 8 asks for an interrupt at the end and bit 10 for one after an error, and the 1 at the top lets a second counter count the cycles in which the unit waits.

In our API the same description goes to the unit or to the processor, and the answers can be compared number by number:

```js
const soft = gna.network("two neurons")
  .inputs(8, { one: 2048 })
  .layer(2, (l) => l
    .weights((out, i) => [[0.5, -0.25], [-1, 1]][out][i] ?? 0, { one: 2048 })
    .biases([0.1, 0])
    .activation(Math.tanh, { from: -4, to: 4, pieces: 33, one: 32767 }));

const a = await unit.run(soft, x);
gna.same(a, gna.calculate(soft, x));   // every number equal?
```

## 4. What keeps a wrong address from doing harm

A device that reads and writes memory by itself does so without asking the processor. On this laptop the IOMMU, which can check such requests, was switched off when the driver was written. What remains is the unit's own translation: a layer contains virtual addresses of 28 bits, and the unit translates them with two levels of tables that the driver makes. An entry is the number of a page and nothing else. It has no bit for "present". Intel's driver writes 0 into entries that it does not use, and 0 is the number of a real page.

So our driver leaves no entry empty:

- Every one of the 65,536 virtual pages leads to memory that belongs to this device. Those that the network does not use all lead to the same **guard page**, which is full of the byte A5h.
- Every part of a network, inputs, weights, output, begins on a page of its own with the guard page behind it. After each request the driver looks whether the guard page is unchanged.
- Before each start, the driver compares every entry with the list of pages that the kernel has lent it, writes the register that says where the tables are, and reads it back.

Two tables of 4 KiB are enough for this, because 63 of the 64 entries of the upper level can lead to the same lower table. A test plants four kinds of wrong numbers into the tables. The driver refused each time, and the start bit was never written.

## 5. The end of a request, and the end of the driver

**An abort whose success cannot be seen.** Intel's driver writes the abort bit after every request and waits until the bit "finished" in the status register is 0. After a request that has finished, this makes sense. But while a request still runs, "finished" is 0 already. The wait is over at once and proves nothing. Our driver waits 10 ms in this case, and a test looks at the memory: 1,000 large layers were ended after 5 ms, and in the 100 ms after the driver had waited, no output changed. The laptop also showed something that no source mentions. The start bit of the *control* register reads 1 while the unit works and 0 after the abort, although the abort itself writes a 1 there. It may be the missing sign. Whether it falls when the unit has stopped, or already when it has read the abort, is not known.

**A driver that dies.** A program can end while the unit calculates for it. The kernel then takes three steps. It clears the bit in configuration space that allows the device to make requests. It reads a register of the device, because the answer cannot overtake writes that are still on their way. And it removes the device from the IOMMU's tables, if the IOMMU is on. In our test it was, and it reported afterwards:

```text
iommu: fault: a device: from 00:08.0, a read at 4cbe000, reason 2, the context entry is not present
iommu: more faults than the unit can record: some were lost
```

The unit was still asking for memory. Either these reads had been sent before the bit was cleared, for the ordering rule speaks of writes and not of reads, or the unit finishes some work without regard to the bit. The log cannot tell. What follows for a kernel is the same in both cases: **clearing the bit does not make the memory free.** Glimmung keeps the pages with the device until it has been reset. Without an IOMMU, a late read would have found the unit's own old pages.

The unit's reset is an old one. It has no PCI Express capability, so the usual Function Level Reset does not exist for it. It offers the capability "Advanced Features", number 13h, instead. A kernel that only knows the first way finds no reset here.

## 6. How fast it is, and why

A network of 1,000 layers, each with 1,024 inputs and outputs and all with the same weights, gave this line:

```text
591.3 ms, 235911608 cycles, 219527608 waiting
```

Three facts are in it.

- **The clock.** 235,911,608 cycles in 591.3 ms are 399 MHz. The library reckons with 400.
- **The width.** The difference of the two counters is 16,384,000. The layers have 1,048,576,000 multiplications. The quotient is exactly 64, the number that the library gives for this generation.
- **The limit.** The unit waited in 93 % of its cycles. The weights of a layer are 2 MiB. To keep 64 multipliers busy, memory would have to deliver 51 GB/s. It delivered 3.6.

With 1,024 outputs a layer took 187,600 cycles in another test, in which the IOMMU was off, and 235,457 in the race below, with the IOMMU on and with an activation. If the second translation of each address is the reason, it costs 93 cycles for each page. This has not been measured alone.

For a small network, neither number matters. Intel's example has 512 multiplications and takes 731 cycles, 1.8 µs. From the start to the answer, 58 µs passed: the way of the interrupt through the kernel to the script.

### 6.1 The race against a core

Newer cores have an instruction for the same work. `VPDPWSSD` multiplies sixteen pairs of 16-bit numbers and adds the products to eight sums. The race is one network of 500 equal layers. Each layer divides its sums by 512 and gives them to the next, so one wrong sum changes the end, and one checksum is enough. All the ways below gave the same.

| Who | Time for a layer |
|---|---|
| the unit | 590 µs |
| one core, C with `VPDPWSSD` | 52 µs |
| one core, C with AVX2 | 67 µs |
| one core, C, one multiplication after another | 509 µs |
| one core, JavaScript in an interpreter, written to be read | 34.4 ms |

The prediction, written down before, was 100 to 300 µs for the unit and 50 µs for the core. The 2 MiB of weights fit into the core's caches. The cycles in which the unit waits suggest that it fetches them again for each layer.

## 7. How sure is "less energy"?

The processor counts the energy of its package. The race ran in phases of ten seconds: rest, unit, core, rest, core, unit, rest. What a phase needs beyond the mean of the rests, divided by its layers, is the energy of a layer. For the first phase of the unit:

```text
(77.44 J − 6.917 W · 10.08 s) / 17,000 = 454 µJ
```

| | First phase | Second phase |
|---|---|---|
| the unit | 454 µJ | 632 µJ |
| the core | 732 µJ | 748 µJ |

The rule for judging had been fixed before the run: a difference counts if it is larger than the noise, and the noise is the largest difference between two rests. That is 67 µJ for a layer on the unit. The two closest phases, 632 and 732, are 100 µJ apart. By the rule, there is a difference.

But the two phases of the unit did the same work and are 178 µJ apart. Equal things differ by more than the difference that was to be proved. The rule was too kind, because it measured the noise at rest, and a package at work varies more. The honest result is weaker than the rule allows: the unit needed less in both phases, 14 % at the least and 39 % at the most. That it is cheaper is likely, and the number is not known. A better plan would have at least five phases of each kind in turn, and would take the spread of equal phases as the noise.

The share is also small. For 17,000 layers the unit added 8 to 11 J in ten seconds, the core would add 13 J, and the package needs 69 J in this time at rest. The unit was built for a laptop whose cores sleep deeply while a small network listens to a microphone. In that case the rest needs much less, and the unit's advantage would count. We have not measured it.

## 8. Three failures, and what they have in common

Before the laptop, the driver ran against a **model**, a program that plays the unit's part: it receives the write to the start register, walks the tables, reads the 128 bytes and calculates. All tests passed with it. On the laptop three failed.

| What the test said | What was wrong | What the model had done |
|---|---|---|
| "128 promises are waiting already" | the driver started a sleep for each request, to watch the time limit, and the kernel allows 128 | it was slow, so the sleeps never piled up, and it had no limit |
| "500500 interrupts" for 1,000 requests | the kernel reports the sum since the start, and the driver added the sums: 1 + 2 + … + 1,000 | it always reported 1 |
| "JavaScript: differs at 0" | the test read the sums of a layer with an activation at an address where the unit does not leave them | it had put them there |

The third one looked the worst, since it seemed to say that the unit calculates wrongly. The way out was a second witness. The race's 500 layers, calculated in JavaScript on another computer, gave the unit's checksum. A wrong first layer cannot lead to the right end after 500, so the comparison had to be at fault. The library calls the field an "intermediate output sum array", and we had read a promise into this name.

The arithmetic in the model was made from Intel's sources, line by line, and it was right. What surrounded it, the kernel's limits, its way to count, and a field with a suggestive name, was filled in from memory. In these places the model did what the driver expected, because both had the same author.

Each repair therefore began with the model. It was changed until the *old* driver, or the old test, failed under it in the way of the laptop. Only then was the mistake corrected.

## 9. What holds elsewhere

- **The software has ended before the hardware.** Generation 3.0 is in the 12th and 13th generation of Intel's Core processors. Meteor Lake was announced as the last with a GNA, but the datasheet of the later Core Ultra 200H and 200U still lists one. OpenVINO 2023.3 was the last version that supported it. The successors are the neural processing unit and instructions such as `VPDPWSSD`.
- **Real uses are few and hard to find.** The most instructive one is a microphone filter for Linux on a GNA 3.5, `gna-poconetlike`. Its measurements agree with ours in kind: 58 ms for a piece of sound instead of 10 ms on the processor, 2.0 W beyond rest instead of 3.7, and values that vary from 1.1 to 5.8 W.
- **The pattern remains.** A description in memory, one address in a register, one bit to start, an interrupt, a status with reasons, and an abort whose end must be proved: NVMe drives, graphics processors and neural processing units are used in the same way.
- **An arithmetic unit is as fast as the memory that feeds it.** Two counters, all cycles and waiting cycles, are enough to see on which side the limit is.
- **Page tables in a device need a defined answer for "nothing here".** If the format has none, map everything, and let the unused part lead to a page that can be checked.
- **Clearing Bus Master is one step of several.** The memory is free after a reset, or when an IOMMU has confirmed that the device's entry is gone.

## 10. Open questions

- What does the unit write to the place for the sums, if a layer has an activation?
- Does the start bit show when an aborted request has really stopped?
- Were the late reads sent before Bus Master was cleared?
- How much energy does the unit save, and how much while all cores sleep?
- How does it behave in a kernel that takes over from one that has used it? The next owner always resets it, so nothing new is expected.

### 10.1 Working rules

- Take an example whose answer somebody else has made. It checks what your own model cannot.
- Write down for each part of a model whether it comes from a source or from memory. Mistrust the second kind.
- When a test on the hardware fails, make the model fail in the same way before you repair anything.
- Fix the rule for judging before the measurement. If equal phases differ more than the rule's noise, say so, and claim less.
- Ask of each status bit what it says *before* the event that you wait for.

## Sources

Files are in the project's repository, `/home/manuel/code/wesen/2026-12-24--f12-os`.

- **Design and diary**: ticket F12-GNA in `ttmp/2026/12/25/`. The guide is in `design-doc/`, with the results in section 11.1; `reference/01-diary.md` has seven steps; `scripts/01-by-hand.mjs` calculates the numbers of section 1, `scripts/04-same-layers.mjs` the race's layers on any computer.
- **Code**, in `book/kern/devloop/`: `js/drivers/gna.js`, `js/services/gna/`, `js/tests/gna.js` with the model, `user/layer.c`.
- **Logs**, in `notes/hw-runs/`: `2026-12-25-run34-gen31-log.txt`, `2026-12-25-cycle35-gen0-by-myself.txt`, `2026-12-25-cycle36-bench1.txt`.
- **The book**: section 22.11, with a playground for one neuron; sections 11.4 and 11.9 for resets and for the end of a driver.
- Intel's driver for Linux, version 5: <https://lore.kernel.org/dri-devel/20221020175334.1820519-1-maciej.kwapulinski@linux.intel.com/>
- Intel's library: <https://github.com/intel/gna>, among others `src/gna-lib/LayerDescriptor.cpp`, `HardwareCapabilities.cpp` and `samples/src/sample01`.
- Intel, *13th Generation Core datasheet, volume 2* (743846), chapter 9.
- Intel, *Core Ultra 200H and 200U datasheet, volume 1* (842704, revision 002), chapter 8.
- The noise filter: <https://github.com/Ravino/gna-poconetlike>, `docs/power.txt`.
- OpenVINO 2023.3, *GNA Device*: <https://docs.openvino.ai/2023.3/openvino_docs_OV_UG_supported_plugins_GNA.html>

## Related notes

- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]]
- [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]]
