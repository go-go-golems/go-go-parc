---
title: "F12-OS: Where the right answer comes from when a kernel tests its processor"
aliases:
  - F12-PROCESSOR report
  - F12-OS processor abilities
  - Shadow stacks, protection keys, counters and a guest in a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - x86
  - testing
  - performance-counters
  - shadow-stacks
  - virtualization
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Where the right answer comes from when a kernel tests its processor

The processor in a Framework Laptop 12, an Intel Core i3-1315U, says that it can keep a second copy of every return address, in memory that the program cannot write. It says so with a single bit. An operating system that wants to use this must prepare a page of memory, set two switches, and save two registers whenever programs change. If it makes a mistake in one of these steps, often nothing happens. The programs run as before, because no return address in them is wrong, and the protection looks as if it worked until the day when it is needed.

F12-OS is a set of small kernels, written for this laptop and explained in a textbook. One of them, Glimmung, had used only what a kernel cannot do without: privilege levels, page tables, interrupts and a clock. In the night of 25 December 2026 it learned to use five more groups of the processor's abilities. These are instructions for encryption and random numbers, counters for events together with a recorder for the path of a program, protection for a program's own pages and return addresses, hardware for running a second system, and the processor's statements about its own errors and weaknesses. This report describes how each of them was proved. Its order follows the question that most of the work went into: how do we know the right answer before the test runs?

> [!summary]
> - A processor's list of abilities says what may be switched on. An ability counted as proved here when something had happened that cannot happen without it.
> - The right answers came from six places: published results, arithmetic, the code of the tested program, an action that has to fail, a list of reasons predicted in their order, and another kernel on the same machine.
> - On the laptop, eleven tests pass. A loop of n rounds is 2n + 7 instructions, exactly, on both kinds of core. A return to a changed address is stopped before one instruction at the wrong place has run. A second system of twelve instructions gives the processor back for the five predicted reasons, and one way out and in again takes 201 ns.
> - One test crashed the kernel at its first run on the laptop. The simulator had left it out, because it lacks the ability. The mistake was visible in the source, and the build now looks for its kind.
> - Another test had measured the speed of two functions and never looked at what they computed. This was found while the report was being written.

**Status.** All results come from one laptop and one night. Every test has passed there in at least three rounds. The abilities are proved and not yet used for the kernel's ordinary work, apart from one counter that guards against a hang. The comparison that was missing at first (section 3.1) has run there since.

## 1. What a bit says, and what it leaves open

A program can ask an x86 processor what it is able to do. The instruction `CPUID` takes a number, called a *leaf*, and returns four registers of facts. For leaf 7, the register ECX of this laptop is `984007AC` in hexadecimal. The last two digits are 1010 1100 in binary. Bit 3 is set: the processor has protection keys. Bit 7 is set: it has shadow stacks, which is Intel's name for the second copy of the return addresses.

Two more steps lie between this bit and a benefit. The ability has to be switched on, by a bit in a control register such as CR4 or by a *model-specific register* (MSR), a numbered register that only the kernel can access. And it has to be used, by an instruction or by marks in the page tables, which translate a program's addresses and say what it may do there. A mistake in these steps has an appearance of its own, and most of them are quiet:

| Ability | Reported by | Switched on by | What a mistake looks like |
|---|---|---|---|
| Instructions for AES and SHA, `RDRAND`, `RDSEED` | CPUID leaves 1 and 7 | nothing | a result that looks like any other |
| Performance counters | leaf 0Ah | MSRs 38Dh, 38Fh and 186h, which have to agree | the count stays at 0 |
| Processor trace, the recorder | leaves 7 and 14h | MSR 570h | an empty record, or memory overwritten somewhere else |
| Protection keys | leaf 7, ECX bit 3 | CR4 bit 22 | every access goes through |
| Shadow stack, tracking of indirect jumps | leaf 7, ECX bit 7 and EDX bit 20 | CR4 bit 23, MSR 6A0h | no program is ever stopped, or an honest one is |
| Virtualization, VT-x | leaf 1, ECX bit 5 | MSR 3Ah, by the firmware; CR4 bit 13 | the start fails, with a number for the reason |
| Error banks and known weaknesses | MSRs 179h and 10Ah | the firmware | silence, which has two meanings (section 8) |

Only virtualization fails with an explanation. For the others, a test needs an outcome that is known before it runs and that cannot be explained without the ability. Six sources of such outcomes were enough:

| Where the right answer comes from | Used for |
|---|---|
| Results that others have published | AES and SHA |
| Arithmetic | the counters |
| The code of the tested program | the recorder |
| An action that has to fail | protection keys, shadow stack, tracking |
| A list of reasons, predicted in their order | the second system |
| Another kernel on the same machine | the known weaknesses |

The rules for passing stood in the ticket's design document before anything was measured. A number without a rule was written down and decided nothing.

## 2. Three places to run, and four ways to end

An x86 processor has privilege levels. The kernel runs in *ring 0*, where every instruction is allowed. Programs run in *ring 3* and ask the kernel for everything else through *system calls*. Glimmung gives its system calls the numbers that Linux uses. The same program file therefore runs in our kernel and under Linux, and this gave the tests a third place to run:

- **Linux on the development machine.** The processor there, a Core i7-1165G7, is two generations older and has most of the same abilities, and its kernel has been used by many people for years. If one of our programs fails there, the first suspect is the program.
- **The simulator**, QEMU with KVM on the same machine. Here our own kernel runs. The real processor carries out its instructions, but the kernel sees only the abilities that KVM passes on. With its usual settings, [KVM in Linux 6.8](https://github.com/torvalds/linux/blob/v6.8/arch/x86/kvm/cpuid.c#L629-L665) passes on neither the recorder nor the second stack nor the tracking of jumps.
- **The laptop.** It has everything, and nobody was near it while the tests ran at night. A test was allowed to fail. It was not allowed to leave the machine hanging.

The last point had to be settled before the code was written. A mistake can end in four ways:

| What goes wrong | What ends it | What is left to read |
|---|---|---|
| A program does something forbidden | The kernel ends the program and goes on | The reason, as a sentence |
| The kernel takes an exception that nobody expects | Its handler saves the log in the firmware's variables; the chipset's watchdog resets the machine | The log |
| The kernel runs without end, with interrupts off | After 12 seconds, an interrupt that cannot be held off, raised by a performance counter; then as above | The log, with the address where the kernel was |
| The processor itself cannot go on | The watchdog, set to 60 seconds | Nothing |

For every register that a test writes, the design document names the row in which a mistake would end. Section 9 shows what this list was worth.

## 3. Published results

*AES* is the cipher behind much of disk encryption, TLS and Wi-Fi. It turns a block of 16 bytes and a key into 16 other bytes. For a key of 128 bits it repeats a *round* of four steps ten times, each with a round key that was derived from the key. The processor has one instruction for a whole round, `AESENC`. Appendix B of the standard, [FIPS 197](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.197-upd1.pdf), follows one block through all rounds:

```text
key      2b7e1516 28aed2a6 abf71588 09cf4f3c
block    3243f6a8 885a308d 313198a2 e0370734
result   3925841d 02dc09fb dc118597 196a0b32
```

A program that takes the bytes in the wrong order, derives the round keys wrongly or leaves out a round does not arrive at this result. The test has seven such examples for AES, each in both directions, and four for the hash functions SHA-1 and SHA-256, for which the processor has instructions too. Each example goes through the processor's instructions and through plain C of our own. Published examples are short, so the two must also agree on 64 KiB of data. This makes 51 comparisons. On the laptop all of them were right, in each of three rounds.

Finding the examples took longer than writing the comparison. The update of FIPS 197 in 2023 removed an appendix with one example for each length of key. [FIPS 180-4](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.180-4.pdf), the standard for SHA, contains none and points to a web page. A test that rests on published results should keep a copy of them, and the repository now does.

### 3.1 A fast function whose result nobody had looked at

A second test measured speed. A *tick* in the following table is one step of the TSC, a counter in the processor that runs at a constant 2,496 MHz. One tick is 0.4 ns.

| On a large core of the laptop | Ticks for a byte | MB each second |
|---|---|---|
| AES-128, each block needs the one before | 1.18 | 2,104 |
| AES-128, eight independent blocks at a time | 0.18 | 13,815 |
| AES-128, plain C with a table | 16.99 | 146 |
| SHA-256, instructions | 1.16 | 2,137 |
| SHA-256, plain C | 7.01 | 355 |

The first two rows use the same instructions. In the first, a block is combined with the result of the one before it, so every round has to wait for the round before. One block takes 18.9 ticks. That is 34 cycles of the core at 4,490 MHz, or about three cycles for a round. In the second row, the eight blocks do not depend on each other, and one block takes 5.2 cycles. The round has not become shorter. The core begins the next one before the last is complete, about two in each cycle.

While writing this report I looked for the comparison that shows that these two functions compute the right thing. There was none. The 51 comparisons go through a third function, which encrypts one block at a time. The speed test took the time of the other two and ignored what they had written. To see whether this mattered, I made a copy of the program in which the function for eight blocks swaps each two neighbouring blocks. Both tests still passed.

The program now compares what the two functions wrote with what plain C writes. It finds the swapped blocks and a second planted mistake. Without a planted mistake both functions are right, on the development machine, in the simulator and on the laptop. The numbers in the table had been correct all the time, but they were the times of a computation whose result nobody had checked. A measurement of speed needs the same question as every other test: what would it say if the code were wrong?

### 3.2 When there is no right answer

`RDRAND` and `RDSEED` give random numbers from a source of noise inside the processor. The second one is meant for seeds, from which software makes more numbers itself. Here no result can be called right. What can be tested is the interface. Both instructions may fail, and they report it in one place only, the processor's carry flag. If the flag is 0, there was no number, and the register contains 0. A program that does not look at the flag goes on with a key of zeros.

| On the laptop | Values | Refused | In a row, at most | Time for 8 bytes |
|---|---|---|---|---|
| `RDRAND` | 100,000 | never | 0 | 335 ns |
| `RDSEED` | 10,000 | 43,189 times | 31, in another round 32 | 1,949 ns |

Both need a loop with an end, but not the same one. Intel's manual shows a loop of ten tries for `RDRAND`. For `RDSEED`, asked without a pause, ten tries would not always have been enough. The test allows 1,000.

The test also checks that no value equals the one before it. It says nothing about whether somebody can predict the numbers. A generator that encrypts 1, 2, 3 and so on with a hidden key passes every test of this kind, and whoever has the key knows all numbers. What such a test can find is a generator that has stopped. Linux looks for this at every start, [because it has happened](https://github.com/torvalds/linux/blob/v7.3/arch/x86/kernel/cpu/rdrand.c), and mixes the numbers with other sources instead of relying on them alone.

## 4. Arithmetic

A *performance counter* is a register that the processor increases by one each time a certain event happens, for example when an instruction has been completed or a branch has been guessed wrong. The program runs at full speed meanwhile. The test counts something whose length is known, a loop of two instructions between two readings:

```asm
    rdpmc                   # the first reading, into EDX and EAX
    mov  %eax, %r8d         # put it away: four instructions
    shl  $32, %rdx
    or   %rdx, %r8
    mov  %rsi, %rcx         # n
1:  dec  %rcx
    jnz  1b
    mov  %edi, %ecx         # which counter
    lfence                  # wait until everything before is complete
    rdpmc                   # the second reading
```

By how much should the two readings differ if the counter counts instructions? The loop is 2n. Four instructions stand before it and two behind it. The seventh is the first `RDPMC` itself. It reads the counter while it is being carried out, so it is not in its own answer, but it is in the second one. The second `RDPMC` is not in its own answer either. The prediction was 2n + 7, and it was written down before the first run.

| n | Predicted | Counted |
|---|---|---|
| 1 | 9 | 9 |
| 1,000 | 2,007 | 2,007 |
| 1,000,000 | 2,000,007 | 2,000,007 |

The laptop has two kinds of core, large and small. The count was the same on both, with a counter that is built for this event and with one that was programmed for it, in each of 11 tries and in all six rounds.

Such exactness has conditions. An interrupt between the readings would add the instructions of its handler, because a counter does not know whose instructions it counts. The test holds interrupts off. It also reads MSR 34h before and after, which counts the interrupts of the firmware that a kernel cannot hold off. There were none. And one value of n would not be enough, because a counter for some other event can agree once by accident.

### 4.1 What the counters showed afterwards

**Guesses.** A processor guesses which way a branch will go and runs on before it knows. A second loop adds up those of 65,536 bytes that are greater than 127, once in random order and once sorted. The instructions are nearly the same. In random order, between 29,993 and 32,308 branches were guessed wrong in the six rounds, almost half. In sorted order it was between 4 and 11. A clock would only have shown that one loop is slower.

**The clock.** Another counter counts the cycles of the core. Eight million cycles took 4,447,203 ticks on a large core and 6,065,156 on a small one. This gives 4,490 and 3,292 MHz, where Ubuntu reports 4,500 and 3,300 as the highest values. Both are about 0.23 percent lower. A core multiplies a *base clock*, here by 45 and by 33, and 4,490 / 45 and 3,292 / 33 both give 99.8 MHz. [Intel's data sheet](https://cdrdv2.intel.com/v1/dl/getContent/743844) calls the base clock "100MHz with SSC", *spread-spectrum clocking*. Its frequency moves a little all the time, so that the radio noise of the computer does not collect at a single frequency. The [data sheet of the chipset](https://cdrdv2.intel.com/v1/dl/getContent/763122) says that its own 100 MHz clocks move below 100 and not above. If the base clock does the same, its average is lower than 100, and that would explain the difference. This last step is a guess.

**A disagreement.** The processor has a second register for the cycles of the core, APERF. On the small cores the two differed by at most three in eight million. On the large ones APERF ended 649 to 917 lower. The rule for passing allowed 0.1 percent, so the test passes. The reason is not known.

## 5. The code of the program itself

*Intel Processor Trace* writes the path of a running program into memory. The record contains only what the program's code does not say. A jump to a fixed address needs no entry. A conditional branch needs one bit, taken or not. A return or an indirect call needs an address.

The test records a function of six instructions. It goes round a loop n times, calls a second function through a register, and returns. With five rounds, a large core of the laptop wrote 80 bytes. Most of them say how things stood at the beginning, such as the clock and the page tables in use, or are zero. The path itself takes 19 bytes:

```text
d1 c0 c8 02 80 ff ff ff ff   the recording begins at ffffffff8002c8c0
7c                           five branches: taken four times, then not
2d cc c8                     to …c8cc: the indirect call
2d cb c8                     to …c8cb: the return from it
21 9b ce                     to …ce9b: the last return, and the recording ends
```

The byte `7c` is 0111 1100 in binary. The highest 1 marks where the entry begins, and the lowest 0 says what kind of entry it is. The five bits between them are 11110: the branch at the end of the loop went back four times and then did not.

The right answer comes from the function's own code. The test knows the addresses of its instructions and the number of rounds, computes from them the list of branches and addresses, reads the record with a small decoder, and compares the two lists. It does this for 1, 5 and 100 rounds, on both kinds of core. A calculation by hand confirms it from another side. One such byte holds at most six branches, so 100 rounds need 17 bytes where five need one, and the record of 100 rounds should be 16 bytes longer. It was: 96 bytes instead of 80 on a large core, and 68 instead of 52 on a small one.

One observation contradicts the manual. A status register should count the bytes that were written. On a small core it said 13 for 52 bytes and 17 for 68, exactly a quarter. On a large core it was right. We have no explanation, and the test takes the length from another register, the position of the next byte.

Every second instruction of this loop is a branch, which makes it an expensive case. A million rounds took 8 percent longer with the recording on a large core and less than 1 percent on a small one.

## 6. An action that has to fail

The interesting result of a protection is a refusal. Each of these tests therefore has two parts. Without the protection, the forbidden thing has to happen. With it, the same program has to be stopped, and the kernel has to name the right reason. Without the second condition, a program that ends for some other reason would count as a success.

### 6.1 A page that a program closes to itself

A program keeps a secret in its memory, and a mistake somewhere else in the same program can read it. The page tables could close the page, but every change of them needs the kernel. *Protection keys* do it without. Each page has a number from 0 to 15 in its page table entry. The register PKRU has two bits for each of the numbers: one forbids every access, the other forbids writing. The program changes this register itself, with one instruction.

The test gave the page at 404000h the key 3. The page tables allowed reading and writing. These were the kernel's messages when the program had closed the page and used it all the same:

```text
read:   page fault, a read from 0x404000, which its protection key forbids, at 0x4027fc
write:  page fault, a write to 0x404000, which its protection key forbids, at 0x402a25
```

The middle part comes from the *error code*, a number that the processor hands to the kernel with a page fault. Its bit 5 says that a key was the reason. The test asks for exactly these words.

Three properties of the keys are easy to get wrong, and the test shows each of them. They do not concern running code: a page that nobody may read can still be executed. They bind the kernel as well, when it reads or writes the program's memory for a system call, so the kernel must expect to be refused. And they stop mistakes, not attackers, because every instruction of the program can open the page again.

### 6.2 A return to a changed address

When a program calls a function, the processor writes the address of the next instruction on the stack, and the function's `RET` jumps to whatever stands there. A function that writes past the end of a variable on its stack can overwrite this address. The program `shadow` does it on purpose:

```text
401ca6   e8 85 ff ff ff   call victim         writes the return address 401cab
401c30   48 89 3c 24      mov  %rdi, (%rsp)   victim overwrites it with 4020d0
401c34   c3               ret
```

At 4020d0h stands a function named `wrong`, which prints a line and ends the program with the number 7. Without protection the program ended with 7. With a shadow stack, `CALL` writes the address to a second place as well, and `RET` compares the two:

| | On the stack | On the second stack |
|---|---|---|
| after `CALL` | 401cab | 401cab |
| after the first instruction of `victim` | 4020d0 | 401cab |
| at `RET` | 4020d0 | 401cab, not the same |

The processor then raises an exception of its own, *control protection*, number 21. The kernel's message was "control protection: a return, but not to where the call came from, at 0x401c34". The address is that of the `RET`, and `wrong` had not printed anything.

The second stack lies in ordinary memory. What protects it are two bits in the entry of its page. Bit 1 says whether the page may be written, and bit 6, *dirty*, is set by the processor when somebody has written there. "May not be written, but has been" was a useless combination, and Intel made it the mark of a shadow stack. `CALL` and `RET` can use such a page, and an ordinary write to it is a page fault. The test tries this too.

There is one mistake that stops an honest program. When a program asks the kernel for a second stack, this stack is empty. The function that asked had been called a moment before, and its return address stands only on the first stack. When it returns, `RET` finds nothing to compare with, and the processor stops the program. So whoever asks must never return. In our program, `main` asks with instructions of its own and ends by calling `exit`. [Linux has the same rule](https://github.com/torvalds/linux/blob/v7.3/Documentation/arch/x86/shstk.rst) and lets the C library ask before `main` is called.

A related ability, *indirect branch tracking*, checks calls through a pointer. No second copy exists for these, so the check is weaker: the call has to arrive at an instruction that marks the beginning of a function, `ENDBR64`. The test calls a function at its mark, which works, and four bytes behind it, which ends the program.

### 6.3 Two halves, tried apart

The simulator can run the protection keys. It cannot run the second stack or the tracking of jumps, because KVM hides them. The first run of the kernel's part of those two would therefore be on the laptop. So the work was divided in a way that left as little as possible for this run:

```mermaid
flowchart TD
    P["the program: user/shadow.c<br>one file for both kernels"]
    P --> L["Linux on the development machine"]
    P --> K["our kernel"]
    K --> S["in the simulator:<br>no second stack, the attack succeeds"]
    K --> N["on the laptop"]
    L --> A["stopped at 401c34:<br>the program's half is right"]
    N --> B["stopped at 401c34:<br>the kernel's half is right"]
    style A fill:#dff0df
    style B fill:#dff0df
```

Under Linux the program was stopped at the instruction that we expected, and with the error code that the manual gives. What remained was the kernel's part: three registers, one page table entry, and a function that exchanges the registers when programs change. For each of them the design document said how a mistake would end. A wrong page table entry or a wrong value for the program ends the program. A wrong value in a kernel register ends in the second row of the table in section 2.

The kernel's half worked at the first attempt. The test failed all the same. It expected the text "a write to 7fffffe7f", and the kernel writes such numbers with "0x" in front.

### 6.4 What a kernel has to keep

These abilities give a program three registers more: PKRU, the pointer to the second stack, and MSR 6A0h, which holds the switches for both checks. When programs take turns, each has to find its own values again. If the pointer were left as it is, the next `RET` would compare with the addresses of another program.

```c
void protect_change(struct protect *from, const struct protect *to) {
    if (!(from->cr4 | to->cr4)) return;          /* neither has asked for anything */
    if (from->cr4 & CR4_PKE) {
        from->pkru = rdpkru();
        wrpkru(0);
    }
    if (from->cr4 & CR4_CET) {
        from->cet = rdmsr(IA32_U_CET);           /* read, not remembered */
        from->ssp = rdmsr(IA32_PL3_SSP);
        wrmsr(IA32_U_CET, 0);
        wrmsr(IA32_PL3_SSP, 0);
    }
    wrcr4((rdcr4() & ~(CR4_PKE | CR4_CET)) | to->cr4);
    /* ... and the same the other way round, for the program that comes */
}
```

Two decisions in it are worth copying. MSR 6A0h looks like a register of settings that a kernel could write once and remember. One of its bits is something else: bit 11 says that an indirect jump has been made and has not arrived yet. The timer can interrupt the program at exactly this point, so the register has to be read each time. The second decision is the first line. A program that has asked for nothing pays one comparison, and the two switches in CR4 are on only while a program that asked for them has the processor.

### 6.5 What it costs

![](_assets/processor-costs.png)
*What one use of each ability costs on a large core of the laptop, on a logarithmic scale. Blue are the abilities of this report, gray are two values for comparison.*

The dashed line is a system call that does nothing, 46 ns. What stands to the left of it can be used without thinking about its price. Closing and opening a page with a key takes half as long as a system call, and this is the reason why keys exist beside the page tables. The check of a return costs about one cycle. The right side has the operations that a design should count: leaving a guest and entering it again costs more than four system calls, and a seed from `RDSEED` about 43.

## 7. Reasons, predicted in their order

Intel's *VT-x* lets a processor run a second system, a *guest*, under the control of the kernel. The guest has registers and page tables of its own. When it does something that the kernel has reserved for itself, the processor leaves the guest and gives the kernel a number for the reason. This is called an *exit*.

The smallest guest that proves something has twelve instructions. Five of them lead to an exit, each for a different reason, and the test knows the list beforehand:

```mermaid
sequenceDiagram
    participant G as guest
    participant K as kernel
    K->>G: start at 1000h
    G->>K: exit 10: CPUID
    K->>G: answers with a text of its own, goes on behind it
    G->>K: exit 12: HLT, wants to stop the processor
    K->>G: goes on behind it
    G->>K: exit 48: writes to 5000h, where it has no memory
    K->>G: puts a page there, and the same instruction runs again
    loop 1,000 times
        G->>K: exit 18: VMCALL, a call to the kernel
        K->>G: goes on behind it
    end
    Note over G: jumps to itself, without end
    G->>K: exit 52: 100 ms are over
```

The last instruction is the important one. A guest that never does anything forbidden would keep the processor for ever, and it could have switched interrupts off. A timer that runs only while the guest runs brings the kernel back. The test checks the order of the reasons, the text and the number that the guest has stored in its memory, and the address of its last instruction. All four runs on the laptop gave the same list.

Three details would trouble a second implementation:

- **Some switches have to be 1 without a meaning.** The kernel tells the processor with groups of 32 bits which events are to cause an exit. For each group an MSR gives the bits that must be 1 and those that may be. The kernel has to combine its wishes with both, and then check that no wish was lost.
- **The laptop said more than the simulator.** At the forbidden write the processor describes the access in a number. On the laptop it was 782h, in the simulator 182h. The two additional bits tell something about the guest's own page tables, and only some processors report them. The test compares the six lowest bits, which say what the access was and what the page allowed. A comparison of the whole number would have passed in the simulator and failed on the laptop.
- **An exit changes registers that nobody named.** The limits of two tables, a debug register and an MSR have other values afterwards. The kernel must save them before and write them back. It must also leave this mode at the end, because a processor in this mode ignores the signal with which a later kernel would start it.

An exit and the way back in took 503 ticks, 201 ns. In the simulator the same test measured 55,000 ticks. There, the guest runs inside a guest, and the kernel of the development machine has to imitate the hardware that our kernel sees. A simulator can be right about every step and wrong about time by a factor of a hundred.

## 8. Another kernel on the same machine

A processor reports two kinds of faults about itself. Errors that have happened stand in *banks*, groups of registers that belong to one unit each. The laptop has 22 banks, ten of them are switched on, and none contained an error. Ubuntu uses the same ten. The other twelve are silent because they are off. Silence alone would have said nothing.

The second kind are weaknesses in the design, such as Spectre. MSR 10Ah has a bit for many of them. It is tempting to read it as one bit for each attack, 1 for "not affected". This is wrong in two ways. A bit that is 0 can mean that the processor's maker has not said anything. The bit for *register file data sampling* is 0, and this processor is affected; the bit for *indirect target selection* is 0 as well, and it is not. The difference stands in a list of processor models in [Linux's source](https://github.com/torvalds/linux/blob/v7.3/arch/x86/kernel/cpu/common.c), and in a rule beside it. And the manual can be mistaken: for the second of these bits, a table of Intel's manual gives the opposite of what its name says and of what Linux does.

The test therefore does what Linux does. It asks the bits, then the list, then the rules, and gives an answer for each of the 19 weaknesses that Linux knows by name. Later the laptop ran Ubuntu, and all 19 answers agreed. Five weaknesses concern this processor: register file data sampling, speculative store bypass, variants 1 and 2 of Spectre, and VMSCAPE.

This agreement is worth less than the results in the sections before, and it should be said why. Our list is copied from Linux. If Linux is wrong about this model, so are we, and the comparison cannot show it. What it shows is that we have read the registers and the list correctly.

In the simulator the test agreed with the Linux of the development machine for 16 of 17 names. The seventeenth differs because KVM sets one of the bits for its guests by itself.

## 9. The mistake that no test had seen

The test of the recorder had been prepared like the others. Its decoder had been tried under Linux with real records. In the simulator the test left itself out, with a message that KVM does not offer the ability. When it ran on the laptop for the first time, it stopped the kernel:

```text
unexpected exception 14 (#PF page fault) in the kernel on cpu 0, error 2, rip ffffffff80003910, cr2 3032000
the tables for 3032000: PML4E 1b8007, PDPTE 1b9007, PDE 0, PTE 0
```

The kernel had tried to write to address 3032000h, and no memory is mapped there. The address does not look like one of this kernel's pointers, which begin with `ffff`. It is a *physical address*, the number of a place in the memory chips. A program or a kernel normally uses *virtual* addresses, which the page tables translate. The recorder is an exception. It writes past the page tables, so it needs a physical address, and the test had asked the memory allocator for one. It gave this number to the processor, which was right. Then it cleared the page with the same number as a pointer, which was wrong:

```c
memset((void *)page, 0, 4096);        /* what stood there */
memset(P2V(page), 0, 4096);           /* P2V gives the virtual address */
```

The compiler had no objection, because a number may be turned into a pointer. The mistake even works at times. The page tables with which this kernel starts map low addresses to themselves, and then a physical address is also a valid virtual one. A test, however, runs while the page tables of a program are in use, and there the low addresses belong to the program.

Three observations are worth more than the repair.

**The list of dangers had named the right number and the wrong user.** The design document asked what the processor would do with a wrong physical address, and gave the recorder a page of its own for that reason. It did not ask what our own code would do with a right one.

**"Left out" had been read as harmless.** The report of a test round had three kinds of lines, passed, failed and left out. The third kind looked like an absence of news. In fact, those were the lines of code that no machine had ever run.

**The mistake could be found without running anything.** The build now goes through the compiler's syntax tree of all kernel files, including those that no simulator executes. It refuses every place that turns a number into a pointer, unless the number comes directly from a function that has mapped the address, or the place is in a list, with its reason. The list has 21 entries. Applied to the version that crashed, the rule names both faulty lines. Its limit is known: an entry consists of a file and an expression, so the same words in a new place of the same file would pass.

The rest went as section 2 had planned. The log had saved itself, the watchdog reset the laptop, and Ubuntu answered 40 seconds later. After the repair the test passed in all three rounds.

## 10. What could have passed although it was wrong

For each test one can ask which mistake it would not notice. The answers show how much each result is worth:

| Test | A mistake that it might miss | What excludes it |
|---|---|---|
| AES and SHA | The instructions and our C code share a misunderstanding | The published examples |
| Speed | The fast function computes something else | Nothing at first; now a comparison with plain C |
| Counters | The counter counts another event, which happens equally often | Three values of n, a second counter, and the branches counted for themselves |
| Recorder | The decoder and the expected path contain the same mistake | The length of the record, computed by hand, and its 80 bytes, read by hand with the manual's tables |
| Keys, second stack, tracking | The program ends for another reason | The message has to name the reason. The address of the `RET` was compared with the code by hand |
| Guest | It leaves for other reasons, or in another order | The list of numbers, the contents of its memory, and the address of its last instruction |
| Random numbers | Somebody can predict them | Nothing. No test of this kind can |
| Weaknesses | Linux's list is wrong for this model | Nothing. The list is Linux's |

Three rows of this table contain the word "nothing". In a report of results they would look like the others: all eleven tests pass.

## 11. What holds for other machines

The method does not depend on the machine. The abilities do. The statements about AMD come from the *AMD64 Architecture Programmer's Manual*, volume 2 in revision 3.42 and volume 4 in revision 3.26, and the one about random numbers from the source of Linux 7.3. Those about Arm come from the documentation in Linux 7.3.

| Ability | AMD | Arm |
|---|---|---|
| AES and SHA | The same instructions | Its own, each of them optional |
| Random numbers | The same instructions. Linux hides them on some models, because of known faults | Two registers, optional |
| Counters | Four for a core, six with an extension, and event numbers of its own | Not examined here |
| Recorder | The manual describes records of the last branches and of sampled instructions, and no such recorder | CoreSight, if the maker of the chip has built it in |
| Protection keys | The same register | Eight keys, which also limit execution |
| Second stack | The same exception and the same marking of pages | A second stack that `RET` checks, and an older way in which the function signs its return address |
| Tracking of jumps | No word of it in the manual | The same idea under another name, BTI |
| Second system | The same idea, with a control block whose layout is published | A privilege level of its own above the kernel |

The times in this report belong to this laptop, and so does its base clock. The 2n + 7 belongs to the ten lines of assembly in section 4. We expect it on every Intel processor that has these counters, and have seen it on two kinds of core and, through KVM, on a third.

## 12. Limits and open questions

- One laptop was examined, with one version of its firmware.
- Why APERF ends lower than the cycle counter on the large cores is not known. Neither is the quarter in the status register of the recorder.
- How far the base clock is spread stands in none of our sources.
- After the resets by the watchdog, the firmware had left an error record for the next system each time that somebody looked. Ubuntu mentions the record and does not print it. By its source, that means that the record is too long. Nobody has read it.
- Intel promises that the instructions for AES take the same time for all data only [after software has asked for it](https://www.intel.com/content/www/us/en/developer/articles/technical/software-security-guidance/best-practices/data-operand-independent-timing-isa-guidance.html), with a bit in an MSR. Our kernel does not ask yet.
- Should every program have a second stack? A few instructions before `main` would request it. It would cost about one cycle for a call, 0.9 µs for a change of programs and one page of memory. Programs that leave several functions at once, or that switch between stacks of their own, would not survive it, and there are none among ours. The decision is open.

### 12.1 Working rules

1. Before writing a test, write down the right answer and where it comes from. If it comes from the code under test, look for another source.
2. For a protection, test the refusal. First show that the forbidden thing happens without it, and then ask for the reason, not only for the end of the program.
3. When you measure speed, look at the result of the computation too.
4. Treat a test that was left out as code that has never run. Read it once more before it meets the machine that can run it.
5. Compare only the bits that the test is about. Newer hardware fills in others.
6. When you list what could go wrong with a value, list everyone who uses it, your own code included.
7. If a kind of mistake can be seen in the source, let the build look for it.
8. If the comparison was copied from the same source as the code, say so. Agreement then shows correct copying and nothing more.
9. Take times from the real machine only.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/user/crypto.c`, `keys.c`, `shadow.c` | The programs of sections 3 and 6, for our kernel and for Linux |
| `book/kern/devloop/kernel/counters.c`, `trace.c`, `vmx.c`, `vmxrun.S`, `protect.c` | Counters, recorder, guest, and the registers that change with a program |
| `book/kern/devloop/js/tests/processor.js` | The tests in JavaScript, with sections 6 and 8 |
| `book/kern/devloop/host/casts.py` | The rule of section 9 |
| `notes/hw-runs/2026-12-25-gen11-processor.txt`, `2026-12-25-gen12-protection.txt`, `2026-12-25-run32-processor.txt` | The results from the laptop, three rounds each |
| `notes/hw-runs/2026-12-25-run33-gen8-crypto.txt` | The comparison of section 3.1 on the laptop |
| `notes/hw-runs/2026-12-25-gen13-crash.txt` | The crash |
| `ttmp/2026/12/25/F12-PROCESSOR…/design-doc/01-…` | The rules for passing, the dangers, and what was not foreseen |
| `ttmp/2026/12/25/F12-PROCESSOR…/sources/` | What Linux, the simulator and Ubuntu said, and the planted mistakes of section 3.1 |
| `book/src/ch22.html` | The textbook's chapter on the same subject, with playgrounds and exercises |

Documents:

- Intel, [*64 and IA-32 Architectures Software Developer's Manual*](https://www.intel.com/content/www/us/en/developer/articles/technical/intel-sdm.html), version 093 of September 2026. Volume 1, section 7.3.17 (random numbers), section 12.13 (AES) and chapter 18 (second stack and tracking). Volume 3A, sections 5.6 and 5.7 (keys, the marking of pages, error codes). Volume 3B, chapters 18 (error banks) and 22 (counters). Volume 3C, chapters 26 to 31 (guests) and 36 (recorder). Volume 4, table 2-2 (the registers).
- NIST, [FIPS 197](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.197-upd1.pdf), the edition of 2001 and the update of 2023, and [FIPS 180-4](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.180-4.pdf).
- Linux 7.3: [shadow stacks](https://github.com/torvalds/linux/blob/v7.3/Documentation/arch/x86/shstk.rst), [protection keys](https://github.com/torvalds/linux/blob/v7.3/Documentation/core-api/protection-keys.rst), [processor trace in perf](https://github.com/torvalds/linux/blob/v7.3/tools/perf/Documentation/perf-intel-pt.txt), and [the list of weaknesses](https://github.com/torvalds/linux/blob/v7.3/arch/x86/kernel/cpu/common.c).

With this report: the measured values in [processor-costs.txt](_assets/processor-costs.txt), and [processor-costs.py](_assets/processor-costs.py), which draws the figure.

Related: [[PROJECT REPORT - F12-OS - Glimmung, a kernel that runs JavaScript and starts its own successor]], about the kernel in which the tests run, and [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count]], about the watchdog that ended the crash of section 9 and about another case in which correct registers proved nothing.
