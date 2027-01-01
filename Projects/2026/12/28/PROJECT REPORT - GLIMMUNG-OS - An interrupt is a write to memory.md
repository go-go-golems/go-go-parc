---
title: "GLIMMUNG-OS - Message-signalled interrupts and interrupt remapping"
aliases: ["An interrupt is a write to memory", "Interrupt remapping", "Glimmung OS interrupt remapping", "MSI and MSI-X"]
tags: [project, operating-systems, glimmung, interrupts, iommu, msi, drivers]
type: project
status: active
created: 2026-12-28
repo: /home/manuel/code/wesen/go-go-golems/glimmung-os
written: 2026-12-28T17:16-05:00
commit: 260e1c1
code: https://github.com/go-go-golems/glimmung-os/tree/260e1c1
branch: main
worktree: /home/manuel/code/wesen/go-go-golems/glimmung-os
model: claude-opus-5-6
session: f1f1c34d-855b-4a38-9697-7c1aa0d7b09b
---

# Message-signalled interrupts and interrupt remapping

A USB driver asks a network adapter to describe itself. It wants the first four bytes of the answer, and it tells the USB controller where to put them: at the address `FEE00000`. The bytes are `12 01 00 02`. Every USB 2.0 device begins its description like this.

This happened next, in a simulated computer:

```text
usb: the controller shall write to fee00000
nucleus: machine check at 403340
nucleus: the record is stored, and the machine restarts
```

A machine check is how a processor reports an error in the hardware, for example in the memory. There was none. The driver is an ordinary program that may only touch its own memory. Its device is limited, too: a unit called IOMMU lets it reach only the driver's pages, and `FEE00000` is not one of them. The kernel ended all the same, and with it the whole machine.

This report explains how four harmless bytes become an interrupt, why the tables that limit a device's memory do not help, and how a second table closes the gap. Its name is **interrupt remapping**.

> [!summary]
> - A modern device causes an interrupt by writing four bytes to an address that begins with `FEE`. The bytes say which interrupt.
> - The memory tables of the IOMMU do not count for these addresses. So a driver could cause *any* interrupt: a false hardware fault, or a system call that no program has made.
> - With interrupt remapping, a device can only name a line of a table. The kernel has written the line, and it says which interrupt, on which processor, and *for which device*.
> - With this in place a driver can have an interrupt of its own. Ours looked about 1,000 times a second before, and is woken 3 times a second now while nothing happens.
> - The simulator checks only half of this. The other half has been seen on the laptop, but with the system before this one. Our own code has not run there yet.

## Who is there

Glimmung OS is an operating system that we write for one laptop. Its kernel is the **nucleus**. It runs programs that cannot damage each other. The USB driver, `usb`, is one of them. The [[PROJECT REPORT - GLIMMUNG-OS - A driver that may die, and settings that may not|report before this one]] tells how that was done, and ended with a list of what was missing. This gap was on it.

## How a device calls the processor

A processor runs one instruction after another. When a frame arrives at the network adapter, somebody has to tell it. That is an **interrupt**: the processor stops what it does, calls a function of the kernel, and goes on afterwards.

There are 256 different interrupts, and each has a number, its **vector**. The kernel has a table with a function for each. The first 32 belong to the processor itself:

| Vector (hexadecimal) | What it means |
|---|---|
| `0E` | a program has used memory that it does not have |
| `12` | machine check: the hardware is broken |
| `40` | in our kernel: the alarm clock |
| `50` to `5F` | in our kernel: devices |
| `80` | in our kernel: a program asks for something |

In old computers, a device had a wire for this. Today it has not. It uses what it can do anyway, which is writing to memory. A range of addresses is set aside, `FEE00000` to `FEEFFFFF`. A write to it never arrives in memory. The chips between device and processor recognise the address and make an interrupt out of it:

```text
 address   FEE 00 0 0 0          data   00 00 01 12
           ||| ||                                ||
           ||| ++-- which processor              ++-- the vector
           +++----- "this is an interrupt"
```

This is called a **message signaled interrupt**, MSI. The kernel tells the device which address and which data to use, and the device writes them when it has something to report. That is all there is to it. It needs no wire, and a device can have many different interrupts.

It also means that the hardware cannot see a difference between "this device reports a frame" and "this device was told to copy four bytes to a strange place". Both are a write of four bytes to `FEE00000`.

Now the beginning is easy to read. The four bytes `12 01 00 02` make the number `02000112`, because the lowest byte comes first. The lowest byte is the vector: `12`, a machine check. (The three bits above it say 1, which means "to the least busy of the processors that are addressed". Here only one is.) The driver did not have to find a special device. The first byte of a USB device's description is its length, 18 bytes, and 18 is `12`.

### What a driver could do with it

- **Report false faults.** The kernel believes them, because there is no other sender of vector `12` than the processor.
- **Make a system call in another program's name.** Vector `80` is how our programs ask the kernel for something. If it comes from outside, the kernel takes the registers of whoever is running at that moment as a question.
- **More than an ordinary interrupt.** Those three bits choose the kind of the message. One kind cannot be switched off by the processor, and one resets it.

We have tried the first. The other two follow from the format and from our code.

## Why the memory tables do not help

The IOMMU stands between devices and memory. For each device it has tables like those that a processor has for a program. An address without an entry is refused.

But the range from `FEE00000` on is an exception. Intel's specification says in section 3.15 that writes of four bytes to this range "are treated as interrupt requests and are not subjected to DMA remapping (even if translation structures specify a mapping for this range)". The unit does not even look into the tables.

That is not a mistake in the design. An interrupt is no memory access, and the entry of a memory table has no place for the question that matters here: *which* interrupt may this device cause? So there is another table for it.

## The table

With interrupt remapping, a device does not say any more which interrupt it wants. It names a **line** of a table, and the kernel has written that line.

```mermaid
flowchart LR
    D[device<br/>00:02.0] -->|write to FEE00018<br/>line 0| U{IOMMU}
    U -->|reads line 0| T[(table<br/>in memory)]
    T --> U
    U -->|vector 51<br/>to processor 0| P[processor]
    X[the same device] -->|write to FEE000F0<br/>line 7| U2{IOMMU}
    U2 -->|line 7 is empty| N[refused,<br/>and noted]
```

Our table has 256 lines of 16 bytes, one page. This is what is in a line:

| Bits | | In our line 0 |
|---|---|---|
| 0 | is this line valid? | 1 |
| 16 to 23 | the vector | `51` |
| 32 to 63 | the processor | 0 |
| 64 to 79 | the only device that may use the line | `0010`, which is 00:02.0 |
| 82 to 83 | shall that be checked? | 1, yes |

All other bits are 0. One group of them is the kind of the message. It says 0, "ordinary", so no line of ours can reset a processor.

The address has a new form. Bit 4 says "I name a line", and bits 5 to 19 are its number:

```c
static inline u32 interrupt_address(u32 n) {
    enum { BY_TABLE = 1 << 4, WITH_BYTES = 1 << 3 };
    return 0xfee00000 | n << 5 | BY_TABLE | WITH_BYTES;
}
```

What happens to the data? They are added to the number of the line (this is what bit 3 allows, for devices with several interrupts). Our kernel sets them to 0. But suppose a driver writes something else: then its device names another line, and that one does not belong to it.

This is the point of the whole construction. **The kernel does not have to prevent that a device writes a wrong message.** It cannot. It makes sure that a wrong message has no effect on anybody else.

### And the old form?

A device could still write in the old form, with bit 4 clear. If the unit let that pass, the table would be worth nothing.

Two bits in the unit's registers decide about that:

| Bit | Its meaning | Ours |
|---|---|---|
| EIME, "extended interrupt mode" | processors have long numbers, of 32 bits. Messages in the old form are always blocked | on |
| CFI, "compatibility format" | messages in the old form may pass. It counts only if EIME is off | off |

Our kernel uses long numbers anyway, so EIME is the natural choice. Section 5.1.4 of the specification says what it does with the old form.

So the kernel writes one register with three things in it: where the table is, how long it is, and EIME.

```c
set64(LINE_TABLE, l | 1 << 11 | 7);   /* bit 11: EIME. 7: 2^(7+1) = 256 lines */
```

## Two ways for a device to keep its message

Where does a device keep the address and the data that it shall write? There are two standards, and a kernel needs both.

- **MSI**, the older one: in its configuration registers. Only the kernel can reach them. The USB controllers of the laptop have this one.
- **MSI-X**, the newer one: in a table among the device's ordinary registers. A device can have up to 2,048 messages in it. The controller that the simulator usually offers has only this one.

I had built only MSI, because I had looked at the laptop first. In the simulator the driver ended with "there is no interrupt". Now the nucleus looks for MSI, and if there is none, for MSI-X. The driver knows nothing about it. It calls `device_interrupt(device)` and gets a handle for which it can wait.

MSI-X has a consequence that is easily missed. The ordinary registers of a device belong to its driver, because that is what a driver works with. So **the driver can change the message at any time**, after the kernel has written it. Without interrupt remapping, no kernel could give such a device to a program and be safe. With it, there is nothing to check: the driver can write what it wants, and the device can still only use its own line.

## The order at the beginning and at the end

A line has two halves of 8 bytes, and the kernel writes them one after the other. The first half has the bit "valid". So it is written last. Otherwise the unit could see a valid line that does not say yet to whom it belongs.

At the end of a driver, the order is what counts again:

```mermaid
sequenceDiagram
    participant N as nucleus
    participant D as device
    participant U as IOMMU
    N->>D: start nothing new
    N->>D: no more messages
    N->>U: line 0 is empty now
    N->>U: forget it, and let arrive what is on its way
    U-->>N: done (written into memory)
    N->>N: now the line can belong to somebody else
```

The unit remembers lines that it has used, so it has to be told. And an interrupt can be on its way at that moment. If the line were given away at once, it would arrive as an interrupt of the new owner. The specification promises (section 6.5.5) that the unit answers only after all of them have arrived. It is the same kind of promise as for memory: not "some time has passed", but "it is over".

When a crashed kernel is replaced by a new one, the unit is still switched on with the table of the old one. The new kernel first stops all devices, then switches the unit off, and then begins with an empty table.

## Three wake-ups instead of a thousand

The driver had no interrupt before, because it would not have been safe to give it one. So it looked at the controller once every millisecond, and every 50 microseconds while something moved. Now it sleeps until one of three things happens:

- the controller interrupts it,
- `http` or the store signals that there is something to send or to write,
- a second has passed. Then it looks whether the adapter is still there.

It counts how often it wakes: 15 and 16 times in 5 seconds while nobody asks anything. So three times a second, although it only looks once. The other two are probably its own doing: it asks the adapter a question, and the controller reports the answer and the end of the question. An answer over HTTP took 4.08 ms before and takes 4.09 ms now (half of about 2,450 answers were faster), so nothing was lost.

## Where we were wrong

**My first attack was one for the simulator only.** The controller reports finished work by writing 16 bytes into a ring in memory. The driver says where this ring is. If it says `FEE00000`, the reports become interrupts. The first four bytes of each report are the address of the finished work, which the driver chooses as well, and so it chooses the vector. It looked perfect. Then I read section 3.15 again: only a write of *exactly four bytes* is an interrupt. It lists all other lengths among the "illegal requests", which are blocked. The simulator would have divided the 16 bytes into four writes, and the attack would have worked there and nowhere else. That is how I came to ask for four bytes of a description.

**The table was on, and the attack still worked.** I switched the table on, ran the test again, and the kernel ended as before. My first thought was that a bit was missing. I then read how the simulator does it. This is from the source of QEMU 8.2.2, and it is the same in 10.1:

```c
    if (addr.addr.int_mode != VTD_IR_INT_FORMAT_REMAP) {
        memcpy(translated, origin, sizeof(*origin));
        goto out;
    }
```

A message in the old form passes, whatever the registers say. So this simulator cannot show whether we have closed the old way. It does check the lines: a write that names line 7, which belongs to nobody, is refused with "reason 22".

For the other half there is a record from the real laptop. The system before this one, devloop, has used the same unit in the same way. In a test it let the SSD write a 1 to `FEE00000`:

```text
ssd: a mistake on purpose: the drive sends 00000001 to 0xfee00000
iommu: fault: a device: from 01:00.0, an interrupt through entry 0,
       reason 25, the message has the old format
iommu.forged: vector 1 at the APIC: 0 before, 0 now
```

The unit refused it, and the processor never heard of it. There is one difference: devloop had EIME off, and blocked the old form by leaving CFI off. The specification says that both do the same. We have not seen it for ours.

**The false machine check found a real mistake.** At the first attempt the kernel did not report a machine check but a "double fault", with a stack at address 0. For a machine check the processor changes to a stack of its own, and our code at the entry looked at the wrong place if a *program* had been running. A real hardware fault on the laptop would have been reported as something else, and we would have searched in the wrong place for a long time. It is repaired, and a test makes the simulator report broken memory while a program runs.

**A slower test that was no slower driver.** In one test the driver ends every 700 ms in the middle of its work. With the interrupt, a client got only half as many answers. I believed that the controller sometimes did not send its first interrupt, changed that, and the numbers stayed the same. The reason was the test. The driver looked at the clock each time it woke. Now that it only wakes when something arrives, it ended every time with exactly the frame that had woken it, and the client gave up after 3 seconds without an answer and asked again. A driver that ends by the clock brought the old numbers back.

## What this does not show

- **Our code on the laptop.** The first test there is the one from the beginning, `usb=interrupt`. It has to be refused with reason 25.
- **A device that lies about who it is.** The unit knows the sender from the bus, not from the message. A device behind an old kind of bridge shares its number with its neighbours. The laptop's USB controllers are not behind one.
- **Too many interrupts.** A device can cause *its own* interrupt as often as it wants and keep a processor busy with that. The controller's own limit, one in 40 microseconds, is set by the driver. A kernel that wants to be safe from this has to count.
- **Machines without the table.** There no program gets a device at all.

## If we began again

We would build both tables together. The first one looks complete: a device reaches only its own memory. It took a separate question to see that an interrupt is a memory write that this table does not know. A driver outside of the kernel is limited only when both are there.

We would also write the attack before the defence, as we did here. The attack showed the gap, then that the simulator is no judge for one half of it, and on the way a mistake in a place where nobody was looking.

What will still be useful in five years: when you limit what somebody can *say*, you have to know every way of saying it. When you give them a name for the one thing that they may ask for, and check who is asking, you do not. The line in the table is such a name. You can check a system for this difference. Take one of its rights, and look for a second way to the same effect that does not pass the place where the right is checked.

## Try it

The attack, with a kernel that then restarts the machine. This works because the simulator lets the old form pass:

```sh
tools/build.sh
PROCESSORS=3 tools/qemu.sh network=on usb=interrupt
```

And the one that is refused. The driver names line 7:

```sh
KEEP=1 WAIT=20 PROCESSORS=3 tools/qemu.sh network=on usb=line
```

You should see `was refused an interrupt, reason 22`, and services that go on. The sender is printed as `ff:1f.7`, because the simulator does not know it for such a write. So this does not show that a *foreign* line is refused, only an empty one. On the laptop, devloop has seen both: reason 26, "the entry belongs to another source", and reason 22, "the entry is empty".

## Where to read on

- `nucleus/device/iommu.c`: `interrupt_allow`, `interrupt_forbid`, and `iommu_start`, which switches the table on
- `nucleus/device/device.c`: `device_interrupt`, with both ways of keeping a message
- `services/usb/main.c`: the two attacks, and the loop that sleeps
- `arch/x86_64/traps.S`: the entry of a trap
- Intel, *Virtualization Technology for Directed I/O*, revision 4.1: sections 3.15, 5.1, 6.5.5 and 9.9
- The ticket GLIM-DEVICES in `ttmp/2026/12/28/`, section 12 of the guide and step 5 of the diary
