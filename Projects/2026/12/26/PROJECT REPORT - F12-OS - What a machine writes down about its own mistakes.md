---
title: "F12-OS: What a machine writes down about its own mistakes"
aliases:
  - F12-ERRORS report
  - Machine check banks and PCI Express AER on a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - machine-check
  - pcie
  - fault-isolation
status: active
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a machine writes down about its own mistakes

A cache reads a bit wrongly, notices it, and repairs it. A packet arrives damaged at an SSD, and the bridge above the drive sends it again. No program notices anything. Whether such a thing happens once a year or once a second is the difference between a healthy machine and a part that is about to fail, and only the hardware knows. It writes these events into registers. This report explains the two places where a PC keeps them, what a kernel may conclude from them, and what a small kernel had to change so that an error in one program is not the end of the whole machine.

F12-OS is a set of small kernels for the Framework Laptop 12, explained in a textbook. Glimmung, the one meant here, runs its drivers and services as programs in ring 3 and starts them again when they fail.

> [!summary]
> - The processor has banks of registers, and PCI Express devices have the registers of Advanced Error Reporting. Both keep a report until software clears it, some of them over a warm restart.
> - Reading and clearing are different decisions. Without clearing, a second error of the same kind cannot be seen. With clearing, the evidence is gone for whoever comes next.
> - An uncorrected error goes to all processors on this machine. A processor that rests without being prepared for it shuts down, and that restarts the laptop, whatever the first processor would have decided.
> - Of 128 combinations of the facts that a kernel can ask for, one lets it go on.

**Status.** Built on 26 December 2026. The decoding is tested on a desk computer; reading, noting and the exception were seen in a simulator that can plant errors. On the same afternoon the laptop has read all banks and all devices for the first time (section 9). The exception and the reports of devices have not run there. A real machine check cannot be provoked there without damaging something, so that part will stay proved in the simulator only.

## 1. A bank of the processor

`IA32_MCG_CAP` says how many banks a processor has; on this laptop's first processor the low byte is 16h, so 22. Each bank has four registers: which errors may raise an exception, the status, an address, and more details. The status is one number of 64 bits:

| Bits | Name | Meaning |
|---|---|---|
| 63 | VAL | the bank holds a report |
| 62 | OVER | another error came before this one was read |
| 61 | UC | it was not corrected |
| 60 | EN | it was allowed to raise the exception |
| 58 | ADDRV | the address register is valid |
| 57 | PCC | the processor's own state may be damaged |
| 15:0 | | what kind of error |

The simulator was told to plant `0x9400000000000135`. Bits 63, 60 and 58 are set: a valid, corrected report with an address. The code `0135h` fits the pattern `0000 0001 RRRR TTLL` for caches, with RRRR = 3 (a data read), TT = 1 (data) and LL = 1 (first level). The kernel's line has the sentence and the number, so that the sentence can be checked:

```text
processor 0, bank 4: corrected: cache, data read, data, level 1; at 0x3f2a1000; status 0x9400000000000135
```

## 2. A device on PCI Express

Every PCI Express function has four bits that say *that* something happened. A function with Advanced Error Reporting (AER) also says *what*, with one bit for each kind, and for an uncorrected error it keeps the first 16 bytes of the packet. These name the kind of request and the function that sent it.

On this laptop two functions have AER, the SSD and the bridge above it. Everything else says only that there was something.

One bit needs an explanation, because it looks worse than it is. When software searches for devices, it reads from functions that do not exist. The answer is "unsupported request", which counts as an uncorrected error, although the one who asked expects it. PCI Express calls this an *advisory non-fatal error*, and the device reports it among the corrected ones, as bit 13.

That bit had been in our files for a day. In every register dump taken after one of our kernels had started the next, it is set in the SSD; in the dump of the kernel that the firmware had started, it is not. So something in the change of kernels makes the drive note an error. The cause is still unknown, and one of the planned runs looks for the step.

## 3. Note, but do not clear

A report stays until somebody clears it. This gives two policies, and each loses something:

| | Never clear | Clear after noting |
|---|---|---|
| a second error of the same kind | invisible | visible, and counted |
| evidence for the next kernel, or another tool | kept | gone |
| writes to devices | none | one for each report |

The kernel reads once a second and clears nothing by default. What still stands there is not a new event, so it is one note and not one per second. `errors.watch(true)` changes the policy for as long as somebody wants to count, and it is off again in the next kernel.

One detail is easy to miss. A device that has disappeared answers every read with ones. As an error status, that reads "every error at once". The code therefore reads the device's identity again *after* the status, and throws the status away if the device is gone.

## 4. The exception that reaches everybody

An uncorrected error raises exception 18, the machine check. On this processor it cannot be limited to the one logical processor that has the error: all of them receive it.

```mermaid
flowchart TD
  X[uncorrected error on one processor] --> A[exception 18 on all]
  A --> R1[running processor: reads its own banks]
  A --> R2[resting processor, CR4.MCE = 0: shuts down]
  R2 --> Z[the machine restarts]
  R1 --> Q{a valid error of mine?}
  Q -->|no| W[another one's: go on]
  Q -->|yes| V{the five questions}
  V -->|one answer is bad| H[stop, and leave the bank as it is]
  V -->|all are good| P[end the program, the kernel goes on]
  style R2 fill:#f6d5d5,stroke:#b00
  style Z fill:#f6d5d5,stroke:#b00
```

The red path is a trap for a kernel that lets most processors rest. A processor in a waiting loop with interrupts off seems to need no exception table. But if its bit `CR4.MCE` is 0 when a machine check arrives, it shuts down, and the shutdown of one processor restarts the machine. Linux starts every processor once for this reason, including those that the user has excluded (`kernel/cpu.c`, version 7.3, lines 694 to 698).

In Glimmung the resting loop lies in one page below 1 MiB, where the next kernel can find it. That page now holds a small exception table with one working entry, number 18, whose handler clears the "in progress" bit and jumps back to the loop's beginning. All processors share its 16 bytes of stack at the same time. That is allowed here because nobody reads what was pushed there. The table is used only with `errors.watch(true)`, because it changes how processors rest and the laptop has not tried it.

## 5. May the kernel go on?

```text
verdict(banks, MCG_STATUS, came from ring 3):
    no valid, uncorrected, enabled error   stop: nobody explains it
    PCC in one of them                     stop: the processor's state is damaged
    OVER in one of them                    stop: at least one error was lost
    RIPV clear                             stop: there is no place to return to
    the kernel was interrupted             stop: it may have read a wrong value
    otherwise                              end the program; the kernel goes on
```

This follows Intel's text for processors without software recovery. The last line differs from Linux, which would let the program continue. Glimmung ends it, because a service starts again by itself, and one that continues with a wrong value could save it.

When the kernel stops, it leaves the banks alone. They survive a warm restart, so the next kernel finds the report, notes it as "from before", and so gives the reason for the last one's end.

## 6. What the tests found

- A test program calls the decoder with every bit and the verdict with all 128 combinations, 400 checks in all. A script then plants 29 mistakes into the code, one at a time. The first round missed one, the device that disappears between two reads, and that is how section 3's rule got into the code.
- The kernel's table and the service had the same name. The service could not start, and every question to it waited a minute. No test of the decoder could have seen that; the first start in the simulator did.
- To avoid waking sleeping links, the kernel asks the bridge every second whether a device behind it has reported something, and asks the device only then. In the simulator the device had its error and the bridge knew of nothing. A report passes three switches: four bits in the device, bit 1 of the bridge's *Bridge Control* register, and four bits of the bridge as a sender of its own. The kernel had set only the first. The second was found in Linux's source and taken for the whole cause, until the next start failed in the same way; the third was found in the simulator's source, and the start after that failed as well. Both are needed, and neither was the cause: the simulated network card has the four bits of the first switch, but they cannot be written. A device that can report, and a printout of all three switches before and during the test, settled it. Two true explanations had delayed the question that mattered, whether the first step had worked at all. The laptop's firmware has set the last two, so the mistake would have stayed unnoticed there. The desk test had not found it either, because its imitated bridge heard everything. A test double that is more helpful than the real part hides exactly the mistakes that matter.
- The simulator stores the logged packet with the bytes of each word in the opposite order from a real device. The kernel named a sender that does not exist. The example in Linux's documentation settled which side was right, and the kernel stayed as it was. Changing it until the simulator agreed would have made it wrong on the laptop.

## 7. What holds elsewhere

- The layout of the status and of the AER registers is architectural: any x86 machine with machine-check banks, any PCI Express device with AER.
- That a machine check reaches all processors holds for Intel processors without local machine checks. A kernel for others has to ask bit 27 of `IA32_MCG_CAP`.
- That only the SSD and its bridge have AER is this laptop's property. Servers usually have it almost everywhere.

## 8. Open questions

- What do the banks of the other seven processors hold? Those of the first one were read on the laptop on 25 December: ten of 22 are switched on, and no error stood in them. The first rule reads all eight processors.
- Which step of a change of kernels makes the drive set bit 13?

## 9. Added on 26 December 2026: the first answers of the laptop

**The processors.** All eight have read their banks. Each has 22, and no bank holds a report. The word that says which banks are switched on is `1ECFh` on the four processors of the large cores, ten banks, and `1ECBh` on the four small cores, nine: bank 2 is off there. Reading all banks of one processor takes 23 to 27 µs on a large core and 12 to 13 µs on a small one. So a kernel that knows only the first processor's banks knows neither how many the others have in use nor what is in them.

**Bit 13.** Section 8 asked which step of a change of kernels makes the drive set it. The answer is: none that we have now. The bit was 0 before anybody cleared it, and it stayed 0 after ten seconds of nothing, after a new start of the drive's service, and after a change of kernels.

So the question had contained a conclusion. It rested on two pairs of dumps. In each pair the first dump, from the kernel that the firmware had started, showed 0, and the second, from the next kernel, showed the bit. Between the two lies a change of kernels, and also *the first dump itself*. It reads all 4,096 bytes of the drive's configuration space, most of which no table describes, and it reads the status at `110h` before most of the others. An error that is caused by one of the later reads becomes visible only in the next dump. Whether that is what happened is not known. There is a step for it now, which clears the bit, reads everything again and looks after each 256 bytes.

A measurement that is repeated has an effect on what the second one finds, even if it "only reads". Whoever compares two of them has to put the first one on the list of possible causes.

## Sources

- Intel, *Software Developer's Manual*, volume 3B, chapter 18: 18.3.2.2 (status), 18.10.2 (compound codes), 18.11.1 and 18.11.4.1 (recovery, and who receives it).
- Linux 7.3: `arch/x86/kernel/cpu/mce/severity.c`, `mce/core.c`, `kernel/cpu.c`, `drivers/pci/pcie/aer.c`, `drivers/pci/probe.c` (`pci_configure_serr`), `Documentation/PCI/pcieaer-howto.rst`.
- In the repository: ticket F12-ERRORS, `book/kern/devloop/kernel/errors.c` and `errdecode.c`, sections 11.4 and 20.8 of the book.

## Related notes

- [[PROJECT REPORT - F12-OS - When a driver gives its device a wrong address]]
- [[PROJECT REPORT - F12-OS - What a device remembers when its driver has gone]]
