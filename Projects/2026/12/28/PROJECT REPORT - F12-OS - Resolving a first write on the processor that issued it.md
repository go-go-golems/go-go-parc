---
title: "F12-OS - Resolving a first write on the processor that issued it"
aliases: [F12-SMP-MEMORY]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Resolving a first write on the processor that issued it

A browser thread copies a drawing into an output buffer. The address belongs to the program, the program has write permission, and the instruction still faults. A reservation assigns virtual addresses. A translation associates a virtual page with storage in RAM. Delaying the second operation allows an untouched reservation to consume very little physical memory.

When the processor cannot translate the destination of a store, it records the address of the instruction and identifies the failed access. The kernel can complete the mapping and retry the instruction. On the Framework Laptop 12 that used to require processor zero even when another processor executed the copy. How much of this work requires a central decision?

We measured Sleep, a sound preset in the animated Noise room. The machine stays awake. Generation numbers identify successive kernel builds. A browser's main thread is its leader. A touch here is a successful operation counted by the kernel, which can include finding a mapping already present. Local installation means the secondary processor running the thread writes a translation itself. Otherwise it can save the thread state and return the assignment to CPU0 for handling.

## Measure the instruction first

[[PROJECT REPORT - F12-OS - How one copy instruction faulted 270310 times|F12-VM-PROFILE]] recorded the instruction, access type, memory region and result of resolution. The generation 45 Sleep trace identified a repeated byte copy. Finding which operation requested that copy also requires caller information and symbols from the exact browser image.

For each visible reply the trace accumulated 2.455 ms returning remote work and 0.2204 ms resolving memory. These sums include work by threads that can overlap. Subtracting them from a frame duration would assume serialization. They justified testing whether the faulting processor could install an ordinary mapping itself. In parallel, [[PROJECT REPORT - F12-OS - Borrowing the browser request and reusing a drawing message|F12-VM-REUSE]] removed some copies requiring mappings.

## Read the failed access

Open `book/kern/devloop/kernel/trap.c` and find the call to `range_local`. Vector 14 identifies the x86 page fault. CR2 holds the linear address. The low bits of the error word identify protection versus absence, write versus read and user versus supervisor access. For this path the entire word must be 4 or 6. That excludes instruction fetch and faults reporting additional conditions.

In an absent page table entry the kernel can store software information. Here `PTE_SOON` marks a promise to supply a page. W grants permission to write. A code promise marks memory intended for instructions. Under the range lock, `ranges.c` looks up the current entry in the thread's address space. The table assumes a user address in the permitted region and an available page.

| Exact entry | Read, 4 | Write, 6 |
|---|---|---|
| SOON | Map read-only | Return to CPU0 |
| SOON with W | Map writable | Map writable |
| SOON with a physical address | Return to CPU0 | Return to CPU0 |
| Other value | Return to CPU0 | Return to CPU0 |

A large reservation may have selected storage already. Substituting a different page would violate that decision. A code promise needs separate handling as well. Testing only PTE_SOON would accept both. Returning to CPU0 lets the general handler decide the outcome, including rejecting the access.

## Separate supplying memory from installing a translation

Letting every processor call the physical allocator would require concurrent allocation, release and accounting. Always returning to CPU0 incurred the transfer cost just measured. We moved the installation step and kept a single owner of the allocator.

A grant is an array of cleared physical page addresses associated with a thread slot. Eight 64-bit addresses occupy 64 bytes. Metadata takes additional space. This is an initial storage choice. We have no measurement of the optimal batch size.

```text
CPU0                                 secondary
refill requested → supply pages
publish assignment  ----------------> run thread
                                      fault on promised data
                                      try lock and recheck entry
                                      install one page if possible
                                      retry instruction
observe return      <---------------- finish assignment
charge pages used
free remaining pages
```

Suppose an eligible fault finds no pages. It sets a refill request and returns for central resolution. Before the next assignment `range_prepare` can supply up to eight pages. If the next three writes touch three distinct promised pages and the assignment ends, five entries remain. In `range_retire` the kernel computes eight minus five, charges three pages to the program and returns five to the allocator. Cancellation before execution returns all eight. A process identifier distinguishes reuse of a thread slot from resumption of the same thread.

The secondary removes an address when it writes the entry. CPU0 adds to the counters on retirement. A sample taken while a thread is still running can lag the installations.

## Why the secondary cannot wait

CPU0 can change permissions and ask a remote processor to discard an old translation. The remote processor may have interrupts disabled while handling this fault. If it waits for a lock held by CPU0 while CPU0 waits for a response, neither can proceed.

The secondary attempts one atomic acquisition. Failure sends it back through the existing return protocol. Success lets it inspect the entry and consume a private page under the same guard that protects central changes. A second thread faulting at the same address may see an already present entry. It cannot consume a second page through this path. Revoking a valid translation remains CPU0's responsibility.

## Compare the same placement policy

The host harness in F12-SMP-MEMORY runs the production range implementation against controlled mappings. Its checks include access rights, page contents, contention and return. A host mapping cannot establish the timing of an actual processor recall.

On the laptop generation 46 resolved 262,350 out of 296,974 browser leader touches locally in Sleep. Profiling the browser in the comparison also collected its events. To reduce that extra work we repeated the experiment on generation 48 with the revised browser. The browser leader and helpers were eligible for secondary execution throughout. The middle interval targeted the idle store with the profiler. The global capture flag bypasses local installation, and the store recorded six zero path counts. Running with capture enabled remains a difference between conditions.

| Sleep trace | Leader touches | Local | Unused returned | Replies/s | Audio frames missed |
|---|---:|---:|---:|---:|---:|
| retry1 | 199,731 | 176,366 | 10,138 | 50.063 | 0 |
| home | 165,236 | 0 | 0 | 38.332 | 4,032 |
| after2 | 182,064 | 160,593 | 9,911 | 50.032 | 0 |

Each outside interval produced 301 visible replies against 231 in the middle. As a descriptive comparison, the mean outside rate divided by the middle rate is 1.306. One short central interval cannot establish the distribution of audio misses or a universal speedup. Silent rendering varied from 36.4 to 45.6 replies/s even between the two local intervals. Package energy per Sleep reply varied from 392 to 306 mJ in those same runs. More observations would be needed for an energy claim.

An earlier run on generation 47 lost its drawing surface. The service recorded an out-of-memory exception in dispatch and restarted. We preserved the interrupted interval in `2026-12-28-smp-after1.txt` and began the comparison on a fresh boot. The cause of that exhaustion remains open.

## Check the result yourself

Start with commit cd6b2ac and the tests in c04ddf3. In F12-SMP-MEMORY run `scripts/04-summary.py` with Python on the three files in `notes/hw-runs/` named `2026-12-28-smp-` followed by the trace name and `.txt`. Match the thread whose identifier equals its program identifier. Divide local installations by touches, then divide unused returns by the sum of installations and unused returns. Local installations as a share of all leader touches were 88.3% and 88.2%. We did not count the narrower set of eligible faults separately. Unused returns as a share of supplied pages were 5.4% and 5.8%. A grant in progress at a sample boundary contributes to these ratios when it retires. Neither measures the amount of live memory.

To repeat from a fresh F12 boot, use the repository root and substitute the laptop address for HOST. Each sample opens or uses the Room, measures silent animation and selects Sleep. The final command leaves all browser threads eligible until placement is changed or the machine reboots.

```sh
ticket=$(echo ttmp/2026/12/28/F12-SMP-MEMORY--*)
tools/careful.sh sh "$ticket/scripts/03-check.sh"
python3 "$ticket/scripts/01-live.py" HOST open all
python3 "$ticket/scripts/05-control.py" HOST
python3 "$ticket/scripts/01-live.py" HOST all
```

The next question concerns who chooses the next thread after this assignment ends. [[PROJECT REPORT - F12-OS - How a secondary processor chooses its next thread|F12-SMP-SCHED]] describes how a secondary can make that choice within a set prepared by CPU0.
