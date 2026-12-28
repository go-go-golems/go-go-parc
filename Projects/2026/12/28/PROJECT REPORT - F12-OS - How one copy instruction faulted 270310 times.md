---
title: "F12-OS - How one copy instruction faulted 270310 times"
aliases: [F12-VM-PROFILE]
tags: [project, glimmung, memory, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How one copy instruction faulted 270,310 times

The Noise application in Glimmung draws three moving creatures in a room.
The desktop browser builds triangles for them. A drawing service submits
the triangles to the GPU. When we moved browser work to another processor
on the Framework Laptop 12, we found roughly a thousand requests for
memory for every picture the browser reported as visible. Why should a
program that keeps drawing the same creatures need so many pages?

One short interval of the Sleep composition supplied the first useful
answer. The kernel charged the browser for 275,289 ordinary pages while
the application reported 275 visible replies. At least 270,310 charges
came from the same instruction on the main browser thread, numbered 177.
The bytes F3 A4 encode the repeated byte copy instruction.
A visible reply is the browser receiving confirmation that its picture
was shown. The geometry is the triangle data sent for that picture.

## What a page fault tells us

A program addresses its memory with virtual addresses. The processor
consults tables maintained by the kernel to determine which physical
memory each address refers to and whether this operation is allowed.
The kernel can reserve space in a program and postpone supplying
physical pages until the program accesses them. If the processor finds
an absent mapping it saves the instruction position and transfers
control to the kernel. This event is a page fault.

Here is one observation from thread 177. The addresses span many
occurrences with the same key.

| Field | Observed value | Meaning |
| --- | --- | --- |
| Saved instruction pointer | 0x646c7c7 | Instruction to resume |
| Fault address range | 0x400077781000 to 0x40080e088000 | Extremes of the addresses accessed |
| Error word | 6 | User mode, writing, page absent |
| Resolution | ordinary | A promised page was supplied |
| Count | 270,310 | Exact count for this key, lower bound for the instruction |

On x86 the faulting address comes from CR2. The low three bits of the
error word distinguish a protection failure, a write and a user access,
in that order from the least significant bit. Six has the second and
third bits set. The address extremes tell us nothing about the
intervening addresses. Disjoint allocations can have the same
instruction and error word.

The browser link map places the saved instruction in
`__memmove_avx_unaligned_erms`. The disassembly reads `rep movsb`.
The processor moves a sequence of bytes, using registers for the current
source, destination and remaining count. When one destination page is
missing, execution can resume at the same instruction after the kernel
supplies the page. A page-aligned destination of 614,400 bytes spans
150 pages of 4,096 bytes. One invocation could therefore account for
150 faults with the same saved instruction and a different destination
each time, assuming a resident source and fresh destination pages.

## Counting what the kernel actually does

Glimmung already counted touches. This count includes a path that
checks whether an address is writable. Even a page already present
can appear in the resolver. The useful distinction is between how
execution arrived at the resolver and what the resolver did there.

```text
user instruction faults  ─┐
kernel copy faults       ─┼─> proc_touch ─> resolve_page
explicit writable check  ─┘      │              │
                                 │              └─ outcome, page charge
                                 └─ thread, instruction, error, region
                                               │
                                               v
                                      vm_event on CPU0
```

The observation wraps the existing resolution code. It records the
process page count before and after and accumulates the difference.
The outcomes include a page already present, a guest mapping, a
rejection, a larger reserved allocation, an ordinary allocation and
a failed ordinary allocation. Thus a count of events can differ from
the sum of charges. In this interval every event was an ordinary
allocation. The 1,588 events without detailed records still contributed
to that total.

A bounded table in kernel/vmprofile.c holds 128 distinct combinations
of thread, source, instruction, error, address region, outcome and an
optional caller. This fits the service's bounded reply and avoids
allocation during fault handling. On a collision the code examines
successive slots. When the table fills it can still count occurrences
of existing keys. A new key increments the omitted count. The first
keys encountered are favored. A small count in this table cannot exclude
an important site first encountered later.

The host test exercises the 129th key. The same accounting identity
holds on the laptop.

```text
sum(detailed counts) + omitted = sum(outcome counts)
             273,701 + 1,588   = 275,289
```

The built-in kernel control service can start an interval for a process
leader, the thread identifying this process. The host issues these evaluations separately.

```js
const pid = bench.threads("browser").threads[0].of
bench.vmProfile({pid})
// Run the workload, then stop and read the interval.
bench.vmProfile()
```

A second read returns the same frozen data. During capture the kernel
routes faults to CPU0 so the table has one writer. This also disables
the later ability of other processors to supply pages themselves. Use unprofiled
runs to estimate the behavior of that optimization.

## How much memory remained in use?

Multiplying the 275,289 charges by 4,096 gives about 1.05 GiB of page
supply in a little over six seconds. The machine did not have to keep
that much additional memory for the browser. During the same interval
the kernel counted 80,794 pages discarded while preserving the promise
of memory and 193,972 pages removed through access changes. These totals
are process-wide. A release may concern memory acquired before the start
of the interval. We did not track individual page histories.

A separate machine-wide sample showed program pages decreasing from
189,649 to 184,803. This includes other processes, and the clocks around
that sample enclose a slightly different interval. The contrast between
large flows and a small change in the amount held explains why an
ordinary memory display can miss this cost.

## What changes when the browser runs on another core?

With the browser on CPU0, supplying pages took a summed 18,779,730 ns
in the resolver, or 0.068 ms per reply for 275 replies. With all browser threads
eligible for placement on other processors, 240,562 of 242,119 resolutions
arrived remotely. The measurements for 251 replies were as follows.

| Timed interval | Sum | Sum per visible reply |
| --- | ---: | ---: |
| Remote trap timestamp to resolver entry | 616.20 ms | 2.455 ms |
| Inside resolution | 55.32 ms | 0.220 ms |

The first interval includes waiting for CPU0 to serve the request.
It excludes the return trip. We subtract processor time stamp counter
readings and convert the difference to nanoseconds using the kernel's
calibration. This assumes synchronized counters. These durations can
overlap across threads, and neither sum measures CPU utilization.
The local and remote runs also produced different geometry. The result
identifies where to investigate waiting. It does not predict a 2.455 ms
improvement in the duration of a picture.

## Finding who asked for the copy

A general copy routine serves many callers. We examined the machine code
from the routine's entry to the faulting instruction. On this path the
stack pointer had not changed. An x86 call places the address of the
following instruction on the stack. Looking at one word at that pointer
could therefore identify a caller.

The user stack is untrusted. Only when the operator specifies this exact
instruction does the profiler inspect a naturally aligned word on a
present, non-borrowed user page. Alignment keeps the read within one page.
A candidate must identify a present, executable, read-only user address
inside the native program image. This is a diagnostic hint. A program
could put such an address on its stack deliberately.

Our first attempt returned zero for every candidate. The ELF loader maps
some read-only code straight from the image, marking its pages borrowed.
We had mistakenly excluded such pages as return targets. Generation 47
allowed them as targets and retained the restriction on stack reads.

```text
0x43bb7a    e8 f9 4d fc ff    call 0x400978
0x43bb7f                      next instruction
```

During Sleep, 66,257 of 205,218 resolutions had this candidate in a
standard C++ string mutation routine. Another 33,123 pointed to desktop
code, 31,948 to Chromium's request body append and 31,272 to a vector
append. These four candidates each follow a direct call to the same
target. The table omitted detail for 9,630 events. Even the largest
candidate does not identify higher callers of the string library.
Testing a change in the application would provide stronger evidence.
That experiment is described in [[F12-VM-REUSE]].

## Reproducing the analysis

From the repository root run the following command.

```sh
python3 ttmp/2026/12/28/F12-VM-PROFILE--*/scripts/02-cost.py \
  notes/hw-runs/2026-12-28-vm-profile-*.txt
```

This reads logs in notes/hw-runs
beginning with 2026-12-28-vm-profile. The off and all logs are the
placement comparison. The leaf and leaf2 logs preserve the failed and
corrected caller checks. The frame counters cover nearby windows and
count replies observed by the application, not panel refreshes.

Use the archived sources/copy.txt, leaf2-symbols.txt and return-asm.txt
for browser image CRC 506721223. A later link moved the copy instruction.
For a new image use the matching browser.map and host/where.py, then
inspect the new disassembly before specifying any leaf. The measurement
code is in book/kern/devloop/kernel/{trap,proc,vmprofile}.c and the
control interface in js/bench.js. Commits e4fdf5c, 5b3720c and 85a108b
show how the measurement and the corrected caller check were introduced.
