---
title: "F12-OS - When moving the browser off CPU0 slowed playback"
aliases: ["F12-MULTICORE-SCHED"]
tags: [project, glimmung, scheduling, graphics, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When moving the browser off CPU0 slowed playback

During six seconds of Room playback, the browser used 45% of the first processor for its own instructions. After we allowed its main thread to run on another processor, this fell to 3.4%. A visible update then took **25.9 ms instead of 21.7 ms** on average. The system had freed time on the processor that serves the display while delivering fewer pictures.

The first clue was a count of 226,573 exceptions. To interpret that number we need to know which processor can resolve an exception, where the count is taken and what the browser was doing before we moved it.

## What can run independently?

Glimmung is our operating system for the Framework Laptop 12. Its desktop runs in a browser. Noise is a desktop application that plays synthesized sound and animates a room. The browser runs the application, keeps track of its controls and submits drawing work. A drawing service sends commands to the GPU. The desktop presents the resulting image and acknowledges that it became visible. We measure the interval between these replies. This is a software observation of presentation. The panel's physical scan and input latency are separate questions.

The browser is one program with many threads. A thread has its own execution state, including its registers and stack. Other threads of the program can use the same memory. Glimmung allows threads to execute user instructions on secondary logical processors while CPU0 runs the kernel and other programs. A logical processor has its own execution state and may share a physical core with another logical processor.

The bench provides the placement controls. The first setting lets browser workers leave CPU0. The second includes the main thread. The last turns secondary execution off. Apply one setting at a time.

~~~js
bench.spread({on:true, only:"large", most:2, programs:{browser:"threads"}})
bench.spread({programs:{browser:"all"}})
bench.spread(false)
~~~

The two eligible processors in these runs were 2 and 3. The rules allow movement when a processor is available. A thread can still execute locally. No driver or application has to choose a processor for every calculation.

## Follow a single missing memory page

Suppose a browser instruction writes to an address that belongs to the browser, but no writable page is present there yet. The processor raises a page fault. The kernel checks the address and access permissions and can install a page so the instruction can run again. Glimmung does that work on CPU0. The kernel centralizes changes to page tables and the program's mapping records there. That lets two threads fault on the same address without installing competing mappings concurrently. The processor could run a fault handler elsewhere, but doing so would require coordinating those writes.

~~~text
Processor 2                                CPU0
browser instruction
  page fault, vector 14
  save fault address
  come_home(HOME_FAULT)
  save thread registers
  publish BACK --------------------------> collect the thread
  interrupt CPU0                           record READY and AFTER_SEAT
                                           wait for a dispatch
                                           resume the kernel stack
                                           proc_touch checks the mapping
                                           proc_door checks eligibility
resume browser <------------------------- give a free processor the thread
~~~

A seat in kernel/seat.h records which processor owns the thread. Processor 2 finishes saving state before publishing BACK. The receiving processor observes that publication before reusing the stack. Release and acquire operations provide that ordering. The interrupt prompts a check of the seat. The saved state remains available even if CPU0 is busy when the interrupt arrives.

The last transfer in the diagram assumes an available processor. The browser might instead continue on CPU0. The same instruction that caused the fault can execute again, now with a usable mapping.

## Two scheduling errors

A circular scan assigns waiting threads to free processors. We found that giving a thread a processor changed the starting position of the scan in progress. With three candidates and three available processors the scan could visit slots 1, 3 and 3. Slot 2 waited. We now preserve the origin for the duration of a scan and save the next starting position for the following scan.

The return path had a timing dependency. CPU0 checks for returns before choosing a program and again between threads sharing one program's turn. Only the first check supplied a candidate for priority. A return found during the second check became runnable but lost its preference.

Consider A finishing at 100 µs and being collected between threads at 140 µs. B finishes at 160 µs. CPU0 chooses again at 180 µs. The old rule preferred B because the most recent collection found B. The revised rule examines the saved completion times of all runnable returns, including A. If the priority allowance remains available, A goes first after an 80 µs wait. Equal timestamps follow circular order. A local competitor limits how long returns override normal selection to one processor turn, one millisecond here. Kernel work can still delay dispatch.

These changes run in every enabled placement. The host test exercises both scheduling decisions with constructed inputs. The placement comparison cannot tell us how much faster the fixes made the operating system by themselves.

## What the laptop did

Generation 44 used the same 875 by 983 pixel Room surface dimensions. Each trial observed silent animation, then playback. The browser's main thread was PID 174 throughout. CPU0 browser share counts program execution, with calls and user faults in a separate category. Package power comes from the processor's energy counter over the sampling interval. Energy per reply divides this package energy by the visible reply count. Other programs contribute to it.

| Playback placement | Replies | Mean ms | Replies/s | Browser on CPU0 | Package W | mJ per reply |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Off | 249 | 24.30 | 41.16 | 62.58% | 17.38 | 433 |
| Workers | 278 | 21.66 | 46.17 | 45.04% | 15.58 | 345 |
| All | 233 | 25.91 | 38.60 | 3.42% | 15.54 | 413 |

No trial added a missed audio sample or a failed drawing. All-thread placement used nearly the same average package power as worker placement. Delivering fewer updates at that power increased the energy per reply by about 20%.

A dispatch here means that CPU0 resumes a thread after its secondary processor returned it. System calls, user exceptions and explicit recalls can all cause returns. We observed zero recalls in these two playback intervals. A second measurement explains why a small average wait can be misleading. Each seat counts dispatches after a return, their aggregate delay and how many waited at least one turn. Read the changes between two snapshots of `bench.spread().seats`. Timing begins when the secondary processor finishes and ends at CPU0 dispatch, before the kernel finishes handling the call or fault.

| Playback placement | Dispatches | Calls | Exceptions | Mean wait µs | Waits of at least 1 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Workers | 4,870 | 4,185 | 685 | 196.00 | 445 |
| All | 253,305 | 26,732 | 226,573 | 6.22 | 452 |

The all-thread trial accumulated 1,574,984,037 ns of waiting across 253,305 dispatches. Its average was small because it included so many quick returns. The absolute number of long waits barely changed. Several threads can wait simultaneously, and a waiting thread need not be required for the next picture. Adding all their waits would not give the delay of one frame.

## Which exceptions mattered?

The trap handler classifies user exceptions together before handing them back. A second counter, `bench.threads("browser").threads` field `touched`, counts page faults resolved by the kernel for each thread. At the start and end we matched thread identifiers and subtracted the earlier reading.

| Playback placement | Main thread resolved faults | Per visible reply | Other browser threads |
| --- | ---: | ---: | ---: |
| Off | 244,028 | 980 | 6,782 |
| Workers | 277,691 | 999 | 685 |
| All | 227,616 | 977 | 1,314 |

The main thread generated roughly a thousand resolved faults per visible reply even when it ran on CPU0. The 227,616 resolutions in the all-thread trial include local ones. A specific subset of faults required processor transfers, but the exact size of that subset is unknown. With workers alone, the 685 exceptions from the secondary processors match the 685 resolved faults of the other browser threads. With everyone eligible, the two counts are close but differ. Seat statistics cover all eligible programs on secondary processors. Browser statistics cover browser threads on every processor and include faults during kernel copies. The observation windows also differ slightly. This pattern makes page faults a candidate for the extra transfers. We did not time the individual handlers or establish how much of the 4.25 ms interval difference they caused. They cannot assign each return to a specific instruction.

A resolved fault need not allocate a page. In kernel/proc.c, `proc_touch` first checks whether the mapping already permits the requested access. Another thread may have established it. That case also increments touched. Before changing the memory allocator I would count resolutions by address range and distinguish already valid mappings from newly supplied ones. Then I would test reuse in the most active range.

## Why the default stayed off

Worker placement helped generation 44 playback. Silent animation went the other way, from 19.81 ms per visible reply with secondary execution off to 22.58 ms with workers. The earlier generation 43 worker trials used 17.86 and 17.04 W during playback against 15.48 W with placement off. These live trials differed in poses, previous allocation activity and software generation. They are not a controlled estimate of an energy saving. The project treats one millisecond and 0.1 W as practical differences. A system-wide startup setting has to account for both workloads. We kept placement explicit.

Generation 43 had another measurement problem. Reading status called the same configuration path used to change placement and could recall running threads. A query now returns before any mutation. In the simulator a test also assumed a worker would be away at one chosen instant. A group making frequent calls can all be back then. We kept the mixed workload, added an eligible independent calculation, and checked its live assignment before replacing the kernel. All 58 simulator checks passed. That proves the tested switching behavior. The timing evidence comes from the laptop.

## Reproduce the finding

In the F12-OS repository read commits 21e00f7, 2815ce4 and 4c485ca. Start in `book/kern/devloop/kernel/spread.c` at give and collect, then follow procs_turn in proc.c and the vector 14 branch in trap.c. The reader's section 8.7 works through the ordering example.

To run the workload on a development F12 with generation 44 and the desktop services installed, start at the repository root. Replace HOST with the bench address. Opening the scene loads the saved room. Each invocation records a silent and a playback interval. The final off command returns the bench to single-processor execution.

~~~sh
python3 ttmp/2026/12/28/F12-FRAME-OWNERSHIP--*/scripts/01-live.py HOST open off
python3 ttmp/2026/12/28/F12-FRAME-OWNERSHIP--*/scripts/01-live.py HOST threads
python3 ttmp/2026/12/28/F12-FRAME-OWNERSHIP--*/scripts/01-live.py HOST all
python3 ttmp/2026/12/28/F12-FRAME-OWNERSHIP--*/scripts/01-live.py HOST off
~~~

To check the recorded results without a laptop, run this in Bash.

~~~sh
python3 ttmp/2026/12/28/F12-MULTICORE-SCHED--*/scripts/02-placements.py \
  notes/hw-runs/2026-12-28-frame-ownership-{final,workers,whole}.txt
~~~

Find the three playback rows labeled sleep. Divide the lead thread's touched increase by replies. The rate stays near a thousand per reply as placement changes. Now compare the seat exception totals. That divergence tells us why it is worth locating the memory accesses. It still leaves their addresses and the cost of resolving each one unknown.
