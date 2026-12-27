---
title: "F12-OS: How to ask a chip what it refuses"
aliases:
  - "F12-OS audio processor: a ROM without a manual"
  - "Forty-five starts with files that were wrong on purpose"
  - "Finding the fields that a parser reads from outside"
tags:
  - project
  - operating-systems
  - firmware
  - reverse-engineering
  - audio
  - experiment-design
  - f12-os
status: completed
type: project
created: 2026-12-26
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How to ask a chip what it refuses

A Framework Laptop 12 has a processor for sound beside its eight cores. It takes a program from the driver, has its signature checked, and runs it. On 26 December 2026 our driver sent it such a program for the first time: 704,512 bytes, signed by Intel, from the same release that Ubuntu ships. The processor answered with one word, `80000003h`, and stopped. A second word, which is meant for the number of an error, was zero. There is no public manual for the program that refused, and we found no report of this refusal from this laptop.

This report is about what can still be found out in such a case, and how. Two scripts made 45 starts, most of them with files that were wrong on purpose. They showed to the byte what the chip reads before it stops, and that the reason is not in the file. They also showed two mistakes in the way we had asked. Then a second driver, Linux's, was asked to do the same on the same laptop, with every access recorded. It is stopped at the same place. Why the chip stops is still not known. What is known is that our driver alone is not the reason, and for which versions that has been shown.

> [!summary]
> 1. A program that reads a structure and stops at the first thing that it dislikes can be measured from outside. Send input that is good up to byte n and zero from there on, and look for the n at which the end changes.
> 2. Two such borders, at 2019h/201Ah and 2032h/2033h, fall on the two fields after which Linux names the states. Nothing after byte 2033h of 704,512 changes the result.
> 3. An error number of zero meant nothing. One file with a known fault showed that this ROM gives no number for a plain refusal.
> 4. Comparing only the ends of the starts led to an answer that did not fit. The way to the end held the information.
> 5. Lines that had been in every record from the beginning led to an explanation: the ROM asks for protected memory *before* the place where it fails, and may not get it.
> 6. That explanation did not hold well. The laptop has two protected regions of the right size. What had looked like the end of the search was only its next question.
> 7. A second, independent driver on the same machine separates "our mistake" from "this machine". Linux 7.3 stops in the same state, after the same times. With version 03.09 of the laptop's firmware neither driver starts the processor.

**Status.** Closed on 26 December 2026. The driver and its scripts have run on the laptop, and Linux's driver has as well. The audio processor starts with neither. A newer version of the laptop's firmware would reopen the question. The numbers are measured on the laptop where the text does not say otherwise. Logs and source are in a private repository.

## 1. What refuses, and what it says

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. In the newest one, Glimmung, drivers are programs in JavaScript. One of them plays sound the plain way: a DMA engine, a part of the device that reads memory by itself, takes samples and sends them to the codec, the chip with the converters. The *audio signal processor* sits in the same PCI device and can stand between memory and codec. With it, seconds of sound could be buffered and mixed while the laptop's cores rest.

Its first core begins in a **ROM**, a program that was made with the chip and cannot be changed. The ROM's task is short: get a file from the driver, let a security engine check the signature, jump into the file's program. It reports where it is in one word of 32 bits, in a memory window of the device:

```text
bit  31      1: it has stopped
bits 30..28  who speaks. 0: the ROM
bits 27..24  what it waits for. 1: a message, 5: data, 6: the security engine
bits 23..0   the state
```

So `05000001h` is the ROM, in state 1, "ready to load", waiting for data. The names are in a header file of Linux's driver, where they mostly serve for messages in the log. For the ROM's states that list is all the documentation that we have:

| State | Name in Linux |
|---|---|
| 1 | INIT_DONE: ready to load |
| 6 | VERIFY_FEATURE_MASK |
| 7 | GET_LOAD_OFFSET |
| 2 | CSE_MANIFEST_LOADED |
| 3 | FW_MANIFEST_LOADED |
| 12h | CSE_VALIDATE_IMAGE_REQUEST: the signature is being checked |
| 5 | FW_ENTERED: the program runs |

A start costs little. The driver switches the core on, waits about 80 ms for "ready", starts the DMA engine, and watches the word. After a refusal it takes the power away, and nothing remains. This is what makes the method possible: an experiment takes 0.1 to 0.3 seconds, and a file that is wrong is never run.

```text
start(file):
    power on; let the core run
    wait until state == 1                          about 80 ms
    engine.run(file)
    repeat: keep (time, state, bytes read)         as often as possible, then every 1.25 ms
    until bit 31 is set, or the state is 5, or the time is over
    power off
    return everything that was kept
```

## 2. The first script compared the wrong thing

After the first failures the obvious step was to change what surrounds the transfer. The first script made ten starts. Four of them varied the driver: the engine's interrupts on, a pause before the first byte, the file written out of the processor's caches, power saving left alone. All four ended in `80000003h`.

A row of equal results is weak evidence. It says that none of these things was the reason, and nothing about what is. So the script also contained six controls: a start without the engine, a file of zeros, two files with a damaged marker, a file that ends early, and one with wrong bytes far behind the start. Its rules, written before the run, said what each pattern would mean. One of them was: *if zeros end like the good file, the ROM has not judged our file at all.*

The result was that zeros ended in `80000006h`, the start without the engine waited in `05000001h`, and everything else ended in `80000003h`. The rules compared ends with ends, and had no line for "zeros stop earlier than all others". The script printed an answer that said less than the data did.

The data was better than the rules. The driver had kept each state with its time, not only the last one. In milliseconds after the engine's start, from the second run:

```text
good file:            0.09  05000001    0.12  7    0.21  2    0.44  80000003
zero feature mask:    0.07  05000001    0.13  80000006
```

Read this way, the ROM passes through a fixed list of steps. Zeros fail at an early step, our file at a later one. This also answered the most important question of all. Our bytes arrive, and the ROM looks at them.

The second script therefore prints the whole way of every start, and its rules speak about ways as well as ends.

## 3. Cutting the file at growing places

### 3.1 The idea

Assume that a program P reads an input from outside, field after field, and stops at the first field that it does not like. We see only the step at which it stopped. Take an input that gets as far as step s, and replace everything from byte n on by zeros. Call the end E(n).

- For n = 0 everything is zero. P stops at its first check that does not accept zeros.
- For n = the full length, P stops at s.
- When n grows by one, exactly one more byte is right. If E(n) differs from E(n−1), the byte at place n−1 has decided it. P has read this byte, and its value matters.

So each border of E names one byte that P uses. Between two places with different ends a border can be found by halving, in about as many starts as the distance has binary digits:

```python
def boundary(end_low, low, high, probe):
    """the first n after low whose end differs from the end at low"""
    while high - low > 1:
        middle = (low + high) // 2
        if probe(middle) == end_low:
            low = middle
        else:
            high = middle
    return high
```

It helps to begin at places where the format has borders of its own. The script first tried 13 places, the beginnings and ends of the known parts of the file, and halved only between neighbours with different ends.

### 3.2 Zeros are not the same as a shorter file

There are two ways of cutting something off: to send fewer bytes, or to send as many bytes and make the rest zero. They ask different questions. The ROM waits until its buffer of 32 KiB is full. A file of 16 KiB ends in `05000001h`, not stopped but waiting. That says something about the transfer, and nothing about the content. With zeros in place of the rest, the transfer is always complete, and only the content differs. The two controls "16 KiB are sent" and "32 KiB are sent" were in the script to keep these apart. The first waited; the second stopped at the same place as the whole file.

### 3.3 What came out

The 35 starts of the second script took five seconds.

| Good up to byte | Ends in |
|---|---|
| 0, 5Ch, 4C0h, 540h, 2000h, 2010h, 2018h, 2019h | `80000006h` |
| 201Ah, 201Bh, 201Eh, 2024h, 202Ch, 2030h, 2032h | `80000007h` |
| 2033h, 2034h, 20A8h, 2B88h, 3A99h, everything | `80000003h` |

These are the bytes of the file at that place:

```text
2010   ac 00 00 00  00 00 00 00  ff ff 00 00  02 00 0c 00
2020   00 00 01 00  19 00 00 00  00 00 00 00  00 00 00 00
2030   00 00 03 00  …
```

And this is the structure, shortened, from the public source of the tool that makes such files:

```c
struct sof_man_fw_header {          /* at 2000h */
    uint8_t  header_id[4];          /* 2000h  "$AM1" */
    uint32_t header_len;
    uint8_t  name[8];
    uint32_t preload_page_count;    /* 2010h  ACh = 172 */
    uint32_t fw_image_flags;
    uint32_t feature_mask;          /* 2018h  0000FFFFh */
    uint16_t major_version, minor_version, hotfix_version, build_version;
    uint32_t num_module_entries;
    uint32_t fw_compat;
    uint32_t hw_buf_length;
    uint32_t load_offset;           /* 2030h  00030000h */
};
```

"Good up to 2019h" contains the first byte of the feature mask, `ff`, and not the second. That is refused. With both bytes the ROM goes on. In the load offset, 30000h with its lowest byte first, only the third byte is not zero. It is at 2032h, and "good up to 2033h" is the first file that has it.

The two borders were found by a search that knew nothing about these fields. The names of the states come from Linux, the structure from another project, and the borders from the chip. All three agree to the byte. This is stronger than any single one of them, because each could be wrong in its own way: names can be old, a structure can have changed, and a border can have another reason than the one that comes to mind.

```mermaid
flowchart LR
  A["32 KiB have come"] --> B["6: feature mask<br/>at 2018h"]
  B -->|"0 or 00FFh"| X["80000006h"]
  B --> C["7: load offset<br/>at 2030h"]
  C -->|"0"| Y["80000007h"]
  C --> D["2, 3: the two<br/>headers are there"]
  D -->|"every file of ours"| Z["80000003h"]
  D -.-> E["12h: signature"]
  E -.-> F["5: the program runs"]
  style Z fill:#f6d5d5,color:#000
```

## 4. Controls that ask about the instrument

A search like this rests on assumptions about the instrument, which here is the ROM. Several starts were there to test them.

**Does the absence of an error mean anything?** Up to here the zero in the error word had counted as "nothing was refused; something is missing". One start set the feature mask to zero and left everything else right. That is certainly a refusal. It ended in `80000006h`, and the error word was zero as well. On a related chip a public report shows a number in a similar situation. This ROM does not give one, so its silence has no meaning. One start of a tenth of a second removed an argument on which several ideas had rested.

**Are there parts that the cut cannot show?** Cutting finds only a byte whose *absence* changes the end. A part whose zeros are accepted stays unseen. So six more starts had zeros in one part only, with everything before and after it right: the directory, the signature, the hashes, the header's name, the list of modules, the rest of the first 32 KiB. All ended in `80000003h`. The ROM stops at the same point without a signature, because it never comes to the check.

**Is it the size?** The strongest suspicion at that time was that 172 pages were too many for the memory that the laptop had set aside. The header names the number of pages. Three starts said 8, one of them in every field of the file that depends on the size, and one said 64. All ended as before. The suspicion was refuted, for the size that the header names.

**Does the ROM always do the same?** Every file that was good up to 2033h or further ended in the same way, in both scripts. The short states 6 and 3 are seen in some starts and not in others. That comes from our own looking: a state of 25 µs falls between two looks. A state that is missing in a record is no evidence that it did not happen.

## 5. What the method cannot say

The conclusion has to be put with care: *the ROM stops at its first step after the header, whatever the file holds behind byte 2033h.* None of the changes to the file helped, and the part that the ROM uses before its stop is right. What would help does not follow from that.

Three limits belong to the method:

- It finds what is read before the stop. What would be read afterwards stays hidden until the first obstacle is gone.
- It shows that a value matters, not why. A load offset of zero is refused; which other values would be accepted was not tried, because nobody knows what lies below that place.
- It cannot see a check that every file of ours fails, or passes.

At this point more experiments of the same kind would have added starts and no knowledge. The next question had to be a different one: what does the ROM need that is not in the file?

## 6. The part of the record that nobody had read

The field that the ROM uses last before it stops is a hint. The load offset is not a place in the audio processor's own memory. In the sources of the firmware it is a place in an **isolated memory region**: a piece of the laptop's main memory that the memory controller closes to the cores and opens to certain devices. The program goes there first, so that nobody can change it between the check of its signature and its start. Right after the header the ROM would write the bulk of the file into this region.

With this in mind I looked at the records again, this time at what came *before* "ready". It had been there in all 54 starts with such a record, nine of them older than the two scripts:

| Word | Duration | Meaning |
|---|---|---|
| `06000021h` | 16 ms | opens its line to the security engine and waits for it |
| `01000010h` | 59.2 ms on average, 55.9 to 60.7 | state CSE_IMR_REQUEST: has asked for an isolated memory region |
| `05000001h` | | ready |

I had passed over these lines because at that point nothing had failed yet. They say that the ROM asks somebody else for exactly the resource whose use follows the place of the stop. A public log of a related computer on which the start succeeds shows about the same time until "ready". So the engine seems to answer here as well. Whether it grants a region, and how large, does not appear in the word.

The reading at this point was therefore: *the region is missing on this laptop, too small, or closed to the ROM*. This was an inference. It rested on the order of the steps, and nothing had confirmed it. The next section tests it.

Sources made other explanations unlikely:

- **A message that a driver should send to the security engine.** Linux's sound driver sends none, and neither does another free system that starts this family of processors.
- **A switch in the laptop's firmware.** The signal processor is switched on; the class code of the device says so (`040380h`; it would be `040300h`). Two public firmware projects have a switch for the processor. We found none for a region of memory.
- **The class code itself.** Related laptops with the same code start their processor.

## 7. The inference is tested, and becomes weaker

### 7.1 The list of isolated regions

The memory controller has 19 pairs of registers, a base and a mask each, which say what is isolated. An operating system may read them and cannot change them. For our kernel this needed a new function of thirty lines. A third script then read the list before a start, while the ROM waited, and afterwards. One limit was known in advance: the registers do not say for which device a region is. The rules were written before the run:

| It finds | What will be said |
|---|---|
| a region that appears while the ROM waits | this is what the ROM was given; its size answers the question |
| only regions below 16 MiB, unchanged | agrees with the reading |
| one of 16 MiB or more | the reading has become weaker |
| nothing at all | a hint only: the list may not show everything |

The 16 MiB come from the sources of the firmware, which describe the region as the signal processor sees it. This is what the laptop answered:

| Region | From | Size |
|---|---|---|
| 0 | 45000000h | 16 MiB |
| 2 | 46000000h | 16 MiB |
| 8 | 47000000h | 4 MiB |
| 7 | 47400000h | 512 KiB |
| 6 | 47480000h | 256 KiB |
| 12 | 474C0000h | 32 KiB |
| 15 | 474C8000h | 32 KiB |

One entry worked out by hand: region 0 has the base 114000h and the mask FFFFC000h, in units of 1 KiB. 114000h times 400h is 45000000h. The mask ends in 14 zeros, and 2 to the power of 14 units are 16 MiB.

The regions follow each other without a gap. That is a check on the instrument, too: an address read from a wrong register would hardly fit exactly behind its neighbour. Another pair of registers names a range that is hidden from the laptop's cores altogether, 64 MiB from 45000000h on, and all seven lie in it. The list was the same at all three times.

### 7.2 What is left of the reading

By the third rule the reading has become weaker. "Missing" and "too small" are now unlikely, because two regions of the right size are there. They could belong to other devices, so the two words are not excluded.

Three possibilities remain, and nothing measured so far prefers one of them:

- The ROM is not let into the region. There are registers that say which device may enter which region, but the datasheet does not give their places.
- The ROM is let in and looks at a wrong place, because somebody should have told it the base.
- The reason has nothing to do with this memory. The order of the steps suggested the memory, and an order is not a cause.

A sentence like "the firmware does not provide the memory" would have been easy to write after section 6. It explained every record. It was also the kind of sentence that ends a search, because nobody can change a laptop's firmware from a driver. The experiment that could contradict it cost one function and one second of the laptop's time.

### 7.3 The experiment that does not depend on an idea

All starts so far had one thing in common: our own driver. A step that no document names and that we have left out would be missing in every one of them. A driver that other people wrote from other knowledge does not share our gaps, and Linux has one. Ubuntu does not use it on this laptop, because Linux chooses it only when microphones or certain codecs need it. One parameter makes it try.

The rules were written before the run:

| It finds | What will be said |
|---|---|
| Linux stops at `80000003h` | the laptop does not let a program start, with this version of its firmware |
| Linux starts the program | our driver lacks something; the registers of both are compared one by one |
| Linux stops at another state | neither is shown |
| the parameter did not arrive, or the file was missing | no result |

## 8. A second driver as a witness

### 8.1 Asking without a restart

The parameter `dsp_driver` belongs to a kernel module, `snd_intel_dspcfg`. While the module is loaded, the value can be read and not written: for parameters without write permission the kernel registers no function for writing at all (`kernel/params.c` of Linux 7.3, lines 669 to 673). Changing the file's permissions does not help. But a module can be removed and loaded again. The script therefore

1. takes the device from the usual sound driver,
2. removes every module that depends on `snd_intel_dspcfg`, users first,
3. loads that module with the new value, and then the other driver, which takes the device,
4. waits for a result, and does the whole again backwards, also after an error or Ctrl-C.

Nothing is stored that survives a restart. A dress rehearsal in a virtual machine with the laptop's kernel version, 7.3.0-23, showed that all 44 sound modules went and came back.

### 8.2 Recording each access

If Linux had succeeded, the interesting thing would have been the list of what it does differently. So the script starts the processor twice, first undisturbed for the answer, then with a record. The record comes from **mmiotrace**, a part of Linux. A driver reaches the registers of a device through addresses in the page tables. mmiotrace marks these pages as not present. Every access then ends in a page fault, and the handler has the address, the direction and the instruction:

```text
the driver executes: write 0F010E0Eh to register 4
    the page is not present             -> page fault
    handler: note time, register, value
             make the page present, set the flag for a single step
    the one instruction runs, now on the real register
    debug exception                     -> make the page absent again
the driver goes on and has noticed nothing but a delay
```

While the page is present for that one instruction, another core could reach the device unseen. So mmiotrace switches off all cores but one. This also decides what it is good for: the order and the values are exact, and the times get longer. The trace of a start had 1,354 lines, and the counters for lost events said zero.

Two things are not in it by design. Accesses to the device's configuration space do not go through these pages; probes on the kernel functions that make them filled that gap, sorted into the same record by the same clock. And what the device reads by itself from memory causes no fault in the processor. Another probe noted the first two entries of the list that describes the file.

The rehearsal paid for itself here. Every probe was refused with "Invalid argument", with an empty error log. The probes were right. Python's append mode moves to the end of a file before it writes, and this special file refuses the move.

### 8.3 What it did

This is the end of the start under Linux. `BAR4+80000` is the state word of the ROM:

```text
    96.534 W4 BAR4+00004 0f010e0e                   core 0 may run
    97.092 R4 BAR4+80000 06000021  x32, 15.60 ms    line to the security engine
   113.703 R4 BAR4+80000 01000010  x119, 58.99 ms   has asked for protected memory
   173.221 R4 BAR4+80000 05000001                   ready
   173.290 W4 BAR0+00160 0014001e                   the engine with the file begins
   173.735 R4 BAR4+80000 80000003  x6000, 2999.91 ms
```

| | Linux 7.3.0-23 | Our driver |
|---|---|---|
| waits for the security engine | 15.6 ms | 16 ms |
| waits for protected memory | 59.0 ms | 59.2 ms on average of 54 starts |
| from the engine's start to the stop | 0.44 ms | 0.44 ms in the recorded start of section 2 |
| end | `80000003h`, error word 0 | the same |

A comparison of the two sequences, byte by byte up to the moment at which the core runs, found no register that only our driver writes, and some that only Linux writes. It also found different values: Linux gives power to four cores, our driver to one. Had Linux succeeded, each of these would have been a suspect. Since it did not, none of them explains anything, and the comparison ends there.

### 8.4 One more thing that both had in common

Both drivers had sent files signed by Intel. The project behind the firmware publishes each version a second time, signed with a *community key* that is public. Some computers accept it.

Comparing the two files of version 2.12 showed that they are nearly the same file. They differ in 815 of 707,036 bytes, all between 68h and 4C8h of what is sent, the place of date, key and signature. For version 2.2 it is 822 bytes at the same place. This makes a controlled experiment possible in which nothing but the signature changes. Four starts, both versions with both signatures, ended at `80000003h`. It agrees with an earlier result: with zeros in place of the signature the ROM had stopped there as well.

### 8.5 The sentence that can be written now

> With version 03.09 of the laptop's firmware neither our driver, with versions 2.12 and 2.2 of the program, nor Linux 7.3.0-23, with version 2.2, starts the audio processor.

It is longer than "not possible on this laptop", which is what the script printed. Each number in it is a limit. Linux was not tried with version 2.12. Another version of the laptop's firmware was not tried, and that is the one change that could give the ROM something else to work with. The reason stays unknown. That Linux fails as well does not support the reading of section 6 more than any other cause that lies outside a driver, and it does not strictly exclude that both drivers leave out the same step.

What is lost is small. Sound plays, records and mixes on the direct way. The audio processor could have held seconds of music in its own memory, so that the rest of the laptop would wake less often. Whether that saves power was to be measured, and on this firmware it cannot be.

## 9. What to do again, and what not

- **Keep the way, not only the end.** The states and their times cost nothing to record. The first script's rules were too narrow and its record was complete, so nothing had to be measured again.
- **Read the record from its beginning.** The request for memory stood above every failure. I read it only after the file had been excluded.
- **Put a known fault among the experiments.** Without the wrong feature mask the zero in the error word would still count as evidence.
- **Write the rules before the run, and add one line: "none of these".** A rule that has to choose the nearest answer gives one that does not fit.
- **Make experiments cheap first.** The first runs needed a new kernel for each idea. After the driver had received four parameters, *keep*, *hole*, *change* and *size*, a new idea was a line in a script.
- **Test the explanation that explains everything.** The missing memory fitted all records. It was still only a reading, and its own experiment did not support it.
- **Let another driver try, and earlier.** It cost one evening and answered what 54 starts of our own could not. It should have come before the third series of experiments.
- **Name the versions in a negative result.** "It does not work" ages badly. With the versions beside it, a reader knows when to try again.
- **Stop when the method has said what it can.** The borders were exact after 35 starts. A hundred more would have been equally exact, and about the same thing.

The procedure does not depend on audio or on this chip. It needs an input that can be changed, a sign of how far the reader has come, and a refusal that costs nothing. A boot loader that names its phase, a device that reads a descriptor, or a library that reports only "invalid file" fulfils these conditions.
