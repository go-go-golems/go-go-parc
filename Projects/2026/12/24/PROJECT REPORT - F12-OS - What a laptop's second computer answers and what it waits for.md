---
title: "F12-OS: What a laptop's second computer answers, and what it waits for"
aliases:
  - F12-OS embedded controller
  - Reading Chrome EC from a small kernel
tags:
  - project
  - operating-systems
  - hardware
  - embedded-controller
  - firmware
  - testing
status: active
type: project
created: 2026-12-24
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# What a laptop's second computer answers, and what it waits for

A laptop contains a second computer. It is a small chip with its own processor, memory and program, called the *embedded controller* or EC. It charges the battery, turns the fan, reads the temperature sensors and scans the keyboard, and it runs even when the laptop is off. An operating system that wants to show a battery level has to ask it.

F12-OS is a set of small kernels, written for one laptop, a Framework Laptop 12, and explained in a textbook. This report describes how one of these kernels learned to read the controller, how the code was tested without a controller, and what the first run on the laptop showed. The kernel's numbers agreed with Ubuntu's, with one exception. The exception was a processor whose temperature was reported as "not powered" while it was running. It led to a rule of this machine that a new operating system has to know.

> [!summary]
> - The controller keeps a table of 255 bytes that can be read without its cooperation. Numbers of four bytes can change between two of the four reads, so each is read until two readings agree.
> - A command's name does not say whether it is harmless. On this laptop, *reading* the charge limit runs the charge logic again. The controller's firmware is public, and the laptop reports which commit it runs, so every request was checked against its handler before it was sent.
> - The code was tested against an imitation of the controller that can fail in ten ways. Then 60 mistakes were put into the code and the data, one at a time. The first round missed three.
> - On the laptop, 20 of 22 comparisons with Ubuntu passed. The controller reads the processor's temperature only after the operating system has set a bit called `ACPI_DRIVER_READY`. Events, function keys and power limits wait for the same bit.
> - One byte of the table costs 5.3 µs and one command 372 µs. The textbook had assumed 1 µs and 20 µs.
> - Checking the firmware's source also showed that the textbook explained the fan with a file that this firmware does not compile.

**Status.** The kernel reads the controller and changes nothing in it. The results come from one laptop and one run. The kernel does not set the bit that the controller waits for, so it still has no processor temperature.

## 1. Why a kernel would ask

A kernel can boot, draw on the screen and use a network without ever talking to the controller. The battery still charges and the fan still turns, because the controller does this work on its own. The need appears with the first function that a person expects from a laptop: a battery level, a warning before the battery is empty, a reaction when the lid closes, brightness keys that work.

The controller is also a good subject for a second reason. Most devices in a computer are hardware with a manual. This one is a program, and a program can be read. The laptop reports its version as

```
sunflower-3.0.9-9a48264 2026-08-18
```

and `9a48264` is the beginning of a commit in a [public repository](https://github.com/FrameworkComputer/EmbeddedController/commit/9a482641ee19c5a0ba26382f72111813d70217ac). The program is Framework's version of Chrome EC, which Google wrote for Chromebooks. Whatever the controller answers, the function that computed the answer can be found. The rest of this report depends on that.

## 2. Two ways to get an answer

Besides memory, an x86 processor has a small second address space of 65,536 *I/O ports*. The instruction `in` reads a byte from a port, and `out` writes one. The chipset forwards some port numbers to the controller. If nothing answers at a port, the read returns `FF`.

**The table.** Starting at port `0xE00`, the controller keeps 255 bytes up to date, called the *memory map*. Reading them needs no request. These are some of the bytes that Ubuntu read from the laptop:

```
mm 00: 75 70 6b 62 89 6f ff ff ff ff ff ff ff ff ff ff
mm 40: 14 34 00 00 00 00 00 00 23 11 00 00 07 01 00 00
```

The first line holds temperatures, one byte each, in kelvin minus 200. `75` is 117, so the first sensor reports 317 K, or 44 °C. The second line starts with the battery's voltage as a 32-bit number, lowest byte first: `0x3414`, or 13,332 mV. At offset 48 is the remaining charge, `0x1123`, or 4,387 mAh.

**Commands.** Names of sensors, the firmware's version and the controller's clock are not in the table. For these, the kernel sends a packet: it writes a header and data to the ports from `0x800`, writes `DA` to port `0x204` to announce it, and reads port `0x204` until the controller is idle again. The answer then stands where the request stood.

```mermaid
sequenceDiagram
    participant K as Kernel
    participant P as Ports
    participant E as Controller
    K->>P: write the packet to 0x800...
    K->>P: write DA to 0x204
    P->>E: interrupt
    E->>E: copy the packet, check it, run the handler
    loop about 178 times
        K->>P: read 0x204: busy
    end
    E->>P: write the answer to 0x800..., status idle
    K->>P: read the result and the answer
    K->>K: all bytes must add up to 0
```

Both directions carry a checksum, chosen so that all bytes of a packet add up to a multiple of 256. The controller copies a packet before it checks it ([`host_packet_receive`](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/common/host_command_task.c#L217)), so the kernel cannot change it between the check and the use.

## 3. A number that changes while it is read

The controller stores a 32-bit number in one step. The kernel reads it in four. While the battery is in use, the controller's charge loop rewrites the voltage [every 250 ms](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/include/charge_state.h#L30), and it does not wait for a reader. Suppose the voltage rises by one millivolt between the first and the second byte:

| | Byte 0 | Byte 1 | Number |
|---|---|---|---|
| Stored before | `FF` | `33` | 13,311 mV |
| Stored after | `00` | `34` | 13,312 mV |
| Read by the kernel | `FF` | `34` | **13,567 mV** |

The battery never had this voltage. This is called a *torn read*. It is rare, and its result looks plausible, which makes it hard to find later.

How rare can be calculated once the cost of a read is known. On the laptop, one byte takes 5.3 µs. An update that falls into the 15.9 µs between the first and the last byte tears the number. With an update every 250 ms, that is one read in 15,700. A program that shows the battery once a second would be exposed to it several times a day, although most torn values would be off by little.

The controller offers no lock and no version counter for these fields. The remaining method is to read until two consecutive readings agree:

```c
u32 ec_mm32_stable(struct ec *e, u8 off, u32 *tries, u32 *first) {
    u32 a = ec_mm32(e, off), n = 1;
    if (first) *first = a;
    for (;;) {
        u32 b = ec_mm32(e, off);
        n++;
        if (a == b || n >= 10) {
            if (tries) *tries = n;
            return b;
        }
        a = b;
    }
}
```

This is sound only because of a relation between two times. Two readings take 42 µs. The number would have to change twice within that time for two torn readings to agree by accident, and the loop that changes it runs every 250 ms in this state, and in no state more often than every 50 ms. On a device whose values change as fast as they can be read, the same code would be wrong.

It also protects one number and not a group. Voltage and current may come from different updates. For a display this is acceptable.

## 4. A flag whose name is not its meaning

At offset 4C of the table is a byte of flags. The laptop, full and connected to its charger, shows `07`: charger present, battery present, *discharging*. The current is 0 mA.

The [firmware's code](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/common/battery_v2.c#L467-L477) explains it:

```c
/*
 * sync with OS battery percentage to avoid battery show charging icon at 100%
 * ...
 */
if (curr->ac && batt_os_percentage > 994) {
    tmp |= EC_BATT_FLAG_DISCHARGING;
} else {
    tmp |= curr->batt_is_charging ? EC_BATT_FLAG_CHARGING :
                                    EC_BATT_FLAG_DISCHARGING;
}
```

The flag was set to make another operating system display the right icon. With a full battery it is always set, and at other times it means "not charging". A kernel that believes the name tells its user that a connected laptop is running down. Linux [looks at the current as well](https://github.com/torvalds/linux/blob/v7.3/drivers/acpi/battery.c#L217), and so does our kernel.

The current has a limit too. Less than a minute after a start, the laptop measured 2 mA, and Linux reported "Discharging" with the charger connected. Near zero, the sign of a measurement carries little information.

## 5. Which questions are safe

A command is a number, and the numbers have names. It is tempting to conclude from a name like "charge limit, get" that the request changes nothing. The [handler](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/src/battery_extender.c#L255-L288) says otherwise. A request that only asks for the limit still loads the stored value again and runs the charge logic, and a pending request to charge the battery to full once is lost.

So before anything was sent, each of the twelve commands that the kernel uses was followed to its handler, in the files of the laptop's own commit. The kernel asks whether the charge-limit command *exists*, through another command that only looks into a table, and never sends it. The test described in the next section fails if any code does.

A second source of safety is what the kernel does not touch. The ports `0x62` and `0x66` carry the interface that Ubuntu uses for events. Asking for an event there takes it out of a queue. The kernel leaves these ports alone.

## 6. Testing without the device

The simulator, QEMU, has no embedded controller. Trying everything on the laptop was not an option either: each run restarts it, and a real controller does not fail on request. So the kit contains an imitation, `ecfake.c`. It answers at the level of single ports, holds the bytes that Ubuntu read from the real laptop, and checks packets in the order in which the firmware does.

It can also misbehave. It can be absent, busy for ever, or fall silent half way through. It can update a number in the middle of a read, change a number at every read, answer with a wrong checksum, a wrong version or too many bytes, or return the wrong result for the simplest command.

One of these cases found a real fault before the laptop saw it. The textbook's client measures how long commands take and divides by their number. If the controller falls silent before the measurement, no command starts, and the program divides by zero. In a kernel this is an exception, and the run is over. The faulty line stood in the kits of five chapters.

### 6.1 An imitation agrees with its author

The same person writes the imitation and the code that it tests. A misunderstanding ends up in both, and the test passes. Three things limit this here. The bytes come from the real machine. The order of the checks comes from the firmware's source. And an older imitation, written separately in Python for the textbook, accepts the same client. None of them removes the problem, and section 7 shows a case that slipped through.

### 6.2 Can the tests fail?

A passing test is evidence only if it would have failed for a wrong program. A script therefore introduces one mistake at a time, 38 in the code and 22 in the compared values, and runs the tests again. Examples are a swapped byte order, a missing second read, a checksum that is not verified, and a voltage that differs by 310 mV.

In the first round the script had 59 mistakes, and three went unnoticed: a timeout that is ignored, a wrong answer to the first command, and a client that carries on after a timeout. Two needed new checks. The third was hidden by the test itself. The clock for a series of samples started before the second that the timeout cost, so that the delay disappeared in the measurement. After the clock was moved, every mistake was caught.

## 7. The run on the laptop

The rules for the comparison were written down before the run. Constants had to be equal. The voltage could differ by 300 mV, the battery's temperature by 3 °C, other temperatures by 12 °C. Ubuntu's values were recorded immediately before and after.

| Value | Our kernel | Ubuntu before / after | Rule |
|---|---|---|---|
| Design capacity | 4,265 mAh | 4,265 / 4,265 | equal |
| Last full charge | 4,387 mAh | 4,387 / 4,387 | equal |
| Charge cycles | 2 | 2 / 2 | equal |
| Voltage | 13,315 to 13,316 mV | 13,315 and 13,316 | within 300 mV |
| Beside the processor | 40 to 41 °C | 35 and 46 °C | within 12 °C |
| Battery temperature | 26 °C | 26 / 26 °C | within 3 °C |
| Fan | 0 rpm | 0 / 0 | 0, or 1,500 to 6,200 |
| **Processor temperature** | **none** | **54 / 83 °C** | **20 to 105 °C** |

Of 22 rules, 20 passed. One could not be applied, because Ubuntu's own battery status changed between the two recordings. One failed.

Agreement shows less than it seems to. Ubuntu gets its numbers from the same controller. The comparison shows that the kernel reads and decodes them correctly. It does not show that the sensors are right.

## 8. The sensor that was not powered

The failed value was one byte. Four values at the top of the range are codes and not temperatures, and [`FD` means "not powered"](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/include/ec_commands.h#L231). The sensor is inside the processor, and the processor was running the program that printed the message. The code could not be true in its literal sense.

The controller obtains this temperature over PECI, an interface of Intel's processors for exactly this purpose. Before it asks, the firmware calls a [function of its own](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/src/cpu_power/intel_cpu_power_interface.c#L95-L141). In short:

```
system_is_ready():
    if the flag ACPI_DRIVER_READY has just been set:
        earliest = now + 10 seconds
    return the flag is set  and  the processor is on  and  now >= earliest

stop_read_peci_temp():
    if not system_is_ready():
        return NOT_POWERED
```

The flag is bit 0 of the byte at port `0xF00`, just behind the table. The operating system sets it. More exactly, a program in the laptop's own firmware sets it when the operating system runs that program.

This needs one more concept. A PC's firmware brings small programs for the operating system, written in a bytecode called AML. The standard that defines them, ACPI, says that an operating system runs a device's `_REG` method when it is ready to handle that device's interface. On this laptop, the controller's `_REG` writes the flag. Ubuntu contains an interpreter for AML and runs the method. Our test kernel does not, so for the controller it is a machine that is still starting.

Other parts of the firmware look at the same bit:

| Function | Before the flag is set |
|---|---|
| [Events](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/src/board_host_command.c#L64-L80) for lid, charger and battery | not sent to the operating system |
| [Function keys](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/laptop12/src/input_deck_sunflower.c#L500-L502) | passed on unchanged, without their special meanings |
| [Power limits](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/src/cpu_power/intel_cpu_power_interface.c#L312-L320) that depend on charger and battery | not sent to the processor |
| Processor temperature | "not powered" |

For a kernel that only prints numbers this is a missing value. For an operating system in daily use it would be a laptop whose lid and brightness keys do nothing, without an error anywhere. This follows from the source. The flag has not been set by our kernel to observe the change.

### 8.1 The book had the answer

The textbook's chapter on ACPI already said that the controller waits for this flag before it reads the processor's temperature. The rule for the comparison was written without consulting that chapter, and demanded a temperature that the kernel could not get. The imitation had the same misunderstanding built in. Its table contained a processor temperature, because Ubuntu had read one.

The rule was changed after the run. This is the kind of change that can turn any failure into a success, so it was kept narrow and visible. Only this sensor may report this one code. Another code, or the same code from another sensor, still fails, and both cases were tested with altered logs. The program, the design document and the diary state that the change was made after the run that failed.

## 9. What an answer costs

The run also measured times that had been assumptions.

| Operation | Assumed | Measured |
|---|---|---|
| One byte of the table | 1 µs | 5.3 µs (median of 33) |
| One look at the status port | 1 µs | about 2.1 µs |
| One command, from its announcement to the answer | 20 µs | 372 µs (median of 33; 320 µs to 1.4 ms) |

During 372 µs, a core of this processor passes through more than a million clock cycles. The kernel spends them reading the status port, 178 times for each command. For a test this is simple and exact. In a finished system it would waste the time.

Linux makes the other choice. After announcing a command it [sleeps for at least 200 µs](https://github.com/torvalds/linux/blob/v7.3/drivers/platform/chrome/cros_ec_lpc.c#L209-L226) before it looks at the status, and for at least 100 µs between looks. The same command takes 718 µs through Linux, a figure that includes writing the packet and reading the answer. The processor is free for most of that time. For a system that asks a few times per second, a third of a millisecond more makes no difference that a user could notice.

## 10. A file that nobody compiles

Entering the measured values in the textbook was a reason to check the chapter's other statements at the laptop's own commit. The section on the fan was wrong.

It described a loop in the file `sunflower/src/thermal.c`, in the directory of this laptop model. According to it, only the sensor beside the processor controls the fan, a filter smooths the processor's own temperature, and the fan runs on for five seconds after it is no longer needed. The file contains all of this. The list of files that the [build compiles](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/CMakeLists.txt#L160-L195) for this model does not contain the file, and the [configuration](https://github.com/FrameworkComputer/EmbeddedController/blob/9a482641ee19c5a0ba26382f72111813d70217ac/zephyr/program/framework/sunflower/project.conf#L17) turns such a custom loop off.

What runs is the common loop of Chrome EC. It asks every sensor that has limits, the battery's included, takes the highest demand, and stops the fan as soon as no sensor asks for it. The difference shows when the laptop is just warm enough. In the textbook's model of the laptop, a load that holds the temperature near 45 °C starts the fan 36 times in five minutes. With the five-second delay that the book had described, the number would be 20. These counts come from the model and not from the laptop.

The same trap was open while this was being corrected. The first reference for the function keys pointed to a file that is compiled only for other models. After that, each cited function was accepted only together with the line of the build that includes its file.

## 11. Limits and open questions

- One laptop and one version of its firmware were examined, in one run. The fan stood still and the battery was full, so the kernel's fan speed and charging states were tested only against the imitation.
- The kernel does not set `ACPI_DRIVER_READY`. Two ways exist: run the laptop's `_REG` method with an AML interpreter, which the textbook builds in another chapter, or write the bit directly. Both also switch on events and change the function keys, so the kernel must be able to handle these first.
- Nothing prevents two programs from sending commands at the same time. In the test kernel there is only one sender. A system that also runs AML needs a lock, because AML methods use the same ports.
- The cost of polling was measured on an idle controller with a full battery. A controller that is busy with charging may take longer.

### 11.1 What holds for other machines

- **Any device that updates a value in one step and is read in several** can produce torn values. The repeated read is a remedy only if the value changes much more slowly than it can be read twice.
- **Any PC with ACPI** may contain a controller that waits for `_REG`. The bit and its port are Framework's. If a device stays silent under a new kernel, the question to ask is what its firmware is waiting for.
- **Laptops based on Chrome EC**, among them Chromebooks and Framework's other models, share the table and the packet format. The position of the table differs: Chromebooks have it at `0x900`, and Linux has [a special case](https://github.com/torvalds/linux/blob/v7.3/drivers/platform/chrome/cros_ec_lpc.c#L699) for the position used here.

### 11.2 Working rules

1. Find out which version of a firmware is running before reading its source.
2. Read the handler of a command before sending the command. The name is not evidence.
3. Before citing a function, find the line of the build that compiles it.
4. Give an imitation the ability to fail, and use real recorded bytes for its data.
5. Break the program on purpose and count what the tests notice.
6. Write down the rules of a comparison before the measurement. If a rule has to change afterwards, say so where the rule is stated.
7. When a value is missing, read the reason that the device gives, and then look for the code that gives it.

## Sources

In the repository, `/home/manuel/code/wesen/2026-12-24--f12-os`:

| File | Contents |
|---|---|
| `book/kern/devloop/kernel/ec13.c` | The client: table, packets, commands |
| `book/kern/devloop/kernel/ecreport.c` | What the kernel reads and prints |
| `book/kern/devloop/kernel/ecfake.c`, `host/ectest.c` | The imitation, and the tests that use it |
| `book/kern/devloop/host/eccompare.py` | The comparison with Ubuntu, and its rules |
| `notes/hw-runs/2026-12-24-cycle25-*.txt` | The run on the laptop, with the first comparison |
| `ttmp/2026/12/24/F12-EC…/design-doc/` | The guide, written before the code |
| `ttmp/2026/12/24/F12-EC…/reference/01-diary.md` | The detailed diary, steps 1 to 7 |
| `ttmp/2026/12/24/F12-EC…/scripts/` | The list of outside sources with checksums, and the script that breaks the code |
| `book/src/ch13.html` | The textbook's chapter on the controller, as corrected |

Outside sources:

- Framework's version of Chrome EC at commit [`9a482641ee19`](https://github.com/FrameworkComputer/EmbeddedController/tree/9a482641ee19c5a0ba26382f72111813d70217ac), the version that the laptop reports. All links above go to this commit.
- Linux 7.3, [`cros_ec_lpc.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/platform/chrome/cros_ec_lpc.c) and [`battery.c`](https://github.com/torvalds/linux/blob/v7.3/drivers/acpi/battery.c).

Related: [[PROJECT REPORT - F12-OS - A timer that accepts every setting and does not count]], whose open question the same run answered, and [[PROJECT REPORT - F12-OS - What a USB controller must be told about a device behind a hub]], about the network connection that carried the log.
