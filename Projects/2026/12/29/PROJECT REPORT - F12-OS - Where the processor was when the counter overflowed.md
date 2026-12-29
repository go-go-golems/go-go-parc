---
title: Where the processor was when the counter overflowed
aliases: [Glimmung whole-system CPU profiler]
tags: [project, f12-os, kernel, profiling, graphics]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Where the processor was when the counter overflowed

In two seconds on the Framework Laptop 12, 142 samples pointed to the instruction that makes a pixel opaque. Immediately before the bitwise OR the browser loads a pixel from memory. The samples locate a busy loop. They cannot tell us how many cycles the OR took. Understanding why starts with the way a processor saves an address.

> [!summary]
> Glimmung generation 85 can sample the running kernel and all services on every online logical processor. In [Classic Thumbnails](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-final.txt), the browser's rectangle copy accounted for 204 of 1,292 samples. The kernel accounted for 464, including 23 with ordinary interrupts disabled. The [development reader](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/host/cycles.py) can replay that capture without a laptop or a compiler.

## A sample from a live desktop

In [[PROJECT REPORT - F12-OS - What it costs to draw a live thumbnail]] we measured the time between a request for a thumbnail and the answer from the graphics service. The service could spend part of that time asleep. The browser might be doing something else entirely. To find code worth changing, we wanted to observe which instructions actually ran while the desktop was busy.

In Classic we opened Pattern and Shaders, chose Shaders as the base and turned on live thumbnails. Both surfaces changed during the test. Here is one row from CPU0 in the [recording](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-final.json). Its six fields preserve the interrupted context.

```text
[41580515468335, "0x43d9e3", 127, 127, 3, 1]
```

| Field | What the recorder observed |
| --- | --- |
| 41580515468335 | Nanoseconds on the processor clock used for scheduling events |
| 0x43d9e3 | Address at which execution can resume |
| 127 and 127 | Process leader and running thread. This is the browser's main thread |
| 3 | The low two bits of the saved code segment identify application code |
| 1 | Bit 9 of the saved flags, IF. Ordinary interrupts were enabled |

The processor clock was already running when capture began. CPU0 began recording at 41580500909952 ns. Subtracting the two puts this record 14,558,383 ns into the window. The addresses are hexadecimal strings. Converting a kernel address such as `0xffffffff80095018` to a JavaScript Number would discard low bits, precisely the bits that distinguish adjacent instructions.

## The hardware can interrupt the kernel

The [processor lab](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/src/ch22.html#s22-4) describes three fixed counters. Fixed counter 1 counts active core cycles. Its width comes from CPUID leaf 0Ah. Loading a counter of width *w* with $2^w - 4{,}000{,}000$ makes it wrap around after another four million cycles. At 4.5 GHz the ideal interval is about 0.89 ms of busy execution. At a lower frequency the interval is longer. A sleeping processor may never reach the count.

An ordinary timer can interrupt a service. It cannot enter kernel code while the kernel has disabled ordinary interrupts. If that code runs for a long time, a timer sample may repeatedly find only the short sequence that re-enables interrupts. The local interrupt controller can deliver a performance overflow as a **non-maskable interrupt**, or NMI. The processor then saves a return frame even with IF clear.

The [entry code](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/start.S#L100-L134) has a subtle duty. A system call can have entered kernel code while the register that identifies the processor still holds the application's value. The NMI entry checks the base of GS, the x86 segment register the kernel uses to find local data for this processor. It switches to the kernel base when necessary. Each processor has a separate interrupt stack. [Trap dispatch](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/trap.c#L182-L189) recognizes a sample before an exception in a worker can be treated as a kernel failure.

The [recorder](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/profile.c#L67-L95) reads one aligned word containing both IDs. The [main scheduler](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/proc.c) and the [worker scheduler](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/spread.c) publish that word whenever a thread takes a processor. The interrupt never has to follow a changing chain of process pointers. In ring 0 the interrupted thread supplies context. An interrupt handling a display event on top of that thread need not be doing work for it. The summary therefore groups ring 0 separately.

## Sharing an interrupt with the watchdog

CPU0 already has a reason to take an NMI. If the kernel stops making progress, [the watchdog](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/stuck.c) uses fixed counter 2 to find the address where it stopped. The two counters have independent control fields but share a delivery mechanism. Most of the controls are model-specific registers (MSRs), registers that privileged code reads and writes by number. The suffix h denotes a hexadecimal number.

| Register | Profiler | Watchdog |
| --- | --- | --- |
| Fixed counter | 30Ah, active core cycles | 30Bh, reference cycles |
| Fixed control 38Dh | Bits 7 through 4 set to Bh, both rings and interrupt | Bits 11 through 8 set to 9h, ring 0 and interrupt |
| Global enable 38Fh | Bit 33 | Bit 34 |
| Status 38Eh and overflow clear 390h | Bit 33 | Bit 34 |

If both bits are present when the handler reads status, it records the sample and acknowledges only bit 33. It passes the interrupt on to the existing watchdog path. Clearing every set bit would discard evidence that the kernel had stopped. The [hardware test](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-final.txt) ran the watchdog's three deadlines with the profiler active. It passed all nine checks. This verifies coexistence in that run. We did not force both counters to overflow on the same cycle or inject a fault inside the NMI. The handler relies on the processor blocking another NMI until interrupt return.

Other experiments also program counters. The [counter lab](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/counters.c#L315-L317) explicitly stops sampling before taking fixed counter 1. The [page-walk experiment](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/walks.c#L65-L91) manipulates programmable counters and preserves unrelated enable bits. We inspected that code but did not test simultaneous page-walk counting. The profiler has no general facility for sharing counter 1 with another owner.

## Who controls the capture

The program asking to see a profile never has to inspect another program's memory. At start the kernel allocates or reuses 32 pages per participating processor. Those pages form a private array of 4,096 records of 32 bytes for each CPU. All eight together use one MiB. Each CPU writes to its own array. The handler has no allocator, logging, symbol lookup or shared lock. At capacity it disables its own counter field and saves the last observation time. The first records remain intact. In the [deliberate saturation test](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-02-cost.txt) the last timestamp was exactly the end reported for that CPU. A full CPU disappears from the later distribution, so the reader marks the capture partial.

The counter registers must be programmed locally. A normal request to run a function on an idle processor can wait behind a worker loop for as long as that loop lives. Instead CPU0 publishes the desired state and sends the [existing wake interrupt](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/smp.c). Each participant acknowledges after it changes its own registers. A stop waits for these acknowledgements before exposing records. Taking workers offline ends a running capture. Every page request carries the session number. This prevents a reader halfway through a trace from accidentally finishing with a different one.

Only the built-in kernels service can ask for these records through [the kernel's service interface](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/names.c#L270-L278). It runs in ring 3. The [identity check](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/service.c#L178-L182) excludes service code sent later under that name. Anyone allowed to use that service's development evaluator can request samples. Treat the evaluator and the resulting address files as privileged debugging facilities.

The [first permissions test](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-01-watchdog.txt) produced a surprise. Sending a read through the touchpad evaluator encountered a missing name, `bench`. Its [sandbox](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/js/sandbox.js) had already limited the available calls. A [second test](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-access.txt) used the tests service, which could actually reach the kernel. The kernel refused the read. These requests tested authority. During capture the profiler sends no messages to touchpad or to any other service it observes.

## Why the first report could not name the work

The [first Classic capture](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-classic.txt) assigned 252 observations to an object named `ccIq6M9J.o`. The linker's map described a large section containing several private functions. Treating the nearest visible function as the answer would have been a guess.

The [browser link](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/user/browser/link.sh) now retains a host symbol file before stripping the program for the laptop. A [small experiment](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/link-probe2.txt) showed that stripping during the link and stripping afterwards can produce different ELF headers and different build IDs. The browser's executable text compared equal in our two builds. We installed the new binary and measured it again to obtain an unambiguous pairing. The build ID is a value the linker puts in the executable and that the symbol file retains. The reader checks size and CRC, a checksum of the image bytes, against the running image and compares the GNU build ID of the local executable to its symbols. These checks detect build mix-ups. They provide no assurance against a malicious build.

The host strips its symbol-bearing kernel and checks it against the reported size and CRC. For embedded services it checks the actual image bytes against that kernel. ELF function sizes bound each lookup. In the final single-CPU capture eight addresses had no label. The reader leaves them visible. A native QuickJS symbol such as `JS_CallInternal` still cannot tell us which application source line was executing.

## Reading the result at instruction level

The [browser source](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/user/browser/scene.h#L142-L155) clips the requested rectangle to a source picture and copies its rows into packed storage. The high byte of each output pixel must be opaque. The [assembly](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/assembly.txt) shows the following three instructions in the inner loop.

```text
43d9e0   mov  (%rsi,%rax,1),%edx
43d9e3   or   $0xff000000,%edx
43d9e9   mov  %edx,(%rcx,%rax,1)
```

At 43d9e3 the processor can resume with the pixel in a register. The delay between overflow and interrupt entry is called **skid**. Some of those 142 samples could follow a long wait for a load. In the [previous generation's instruction report](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/ips.txt), 79 samples in the kernel's graphics flush routine landed on a register pop immediately following a memory fence. Neither result assigns a measured latency to the saved instruction. Both identify useful regions to examine. The first question for the next experiment is which overlapping pixels the browser could avoid copying at all.

## Coverage and cost

The two generation 85 captures answer different questions. With normal scheduling, 464 samples were in the kernel and 449 in the browser. The copy routine alone accounted for 204 of the browser's 449 observations. The opening service also contributed 125 samples. This was a running system with startup activity, so those fractions cannot be treated as a steady-state budget for thumbnails alone.

For the [worker experiment](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/scripts/03-workers.py) we allowed browser, Draw, Pattern and Shaders to leave CPU0. In the [recording](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-parallel.json) the start and end times differed slightly across processors. The [replay](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/sources/replay-kit.txt) gives the following counts.

| Logical CPU | Ring 3 | Ring 0 |
| --- | ---: | ---: |
| 0 | 22 | 333 |
| 1 | 0 | 0 |
| 2 | 104 | 9 |
| 3 | 0 | 0 |
| 4 | 7 | 0 |
| 5 | 362 | 9 |
| 6 | 11 | 4 |
| 7 | 78 | 0 |

Each CPU acknowledged stop. The [readback](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/book/kern/devloop/kernel/profile.c#L125-L135) compared the global enable register, fixed counter control, the original value of counter 1 and the local interrupt controller’s performance entry against the saved values. All eight matched. A mismatch would appear as a warning and a false restoration field. We did not induce a failed write. Two recorded no samples. They may have run for less than one period each. The 939 samples include 355 in the kernel, 48 with IF clear. This establishes coverage across CPUs. The change in counts cannot establish a scheduling speedup. Frequencies, placement and other running work can all change.

The [fixed-work comparison](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/scripts/02-cost.py) on generation 84 ran the same million-iteration computation four times in each condition, in balanced order. The [control median](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-02-cost.txt) was 21.525 ms, with a range of 21.416 to 21.760. With sampling the median was 21.985 ms and the range was 21.550 to 26.222. The 0.460 ms median difference fell below our 1 ms decision threshold. The slow sampled run and the small number of trials preclude a tight overhead estimate. A separate timer inside the final single-CPU recording routine measured 472,311 ns over 1,292 samples, or about 366 ns per observation. This excludes interrupt entry, the initial status read, return and effects on caches.

## Replaying and collecting

From the repository root, replay the measured example and then request a fresh capture from the development laptop with the corresponding local build.

```sh
python3 book/kern/devloop/host/cycles.py report \
  notes/hw-runs/2026-12-29-profile-final.json --program browser --ips
python3 book/kern/devloop/host/cycles.py capture HOST capture.json
python3 book/kern/devloop/host/cycles.py report capture.json --program kernel
```

Replace HOST with the development laptop's address. Keep the JSON file. It contains timestamps, process identities, raw addresses and the resolved names. The [replay script](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/ttmp/2026/12/29/F12-PROFILE--profile-kernel-and-service-execution-across-the-f12/scripts/07-replay.py) checks all five published profiles after the build has changed. The [installation record](https://github.com/wesen/2026-12-24--f12-os/blob/c4b2481eadb8217b9fa90f1e76ee5d088ffab07f/notes/hw-runs/2026-12-29-profile-keep.txt) identifies the kernel saved to the card as generation 85, CRC dc085313.

If the question concerns a missed display deadline, combine these samples with the existing submission and presentation timeline. Waiting for the GPU consumes no CPU cycles on a sleeping thread. No amount of instruction-pointer sampling alone will recover that wait.
