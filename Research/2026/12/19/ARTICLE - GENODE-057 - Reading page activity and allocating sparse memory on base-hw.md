---
title: "Reading page activity and allocating sparse memory on base-hw"
aliases: ["Hardware page activity in Sculpt", "GENODE-057"]
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, memory, blink, performance]
tickets: [GENODE-057]
---

# Reading page activity and allocating sparse memory on base-hw

A Blink window can hold a RAM dataspace, leave part of it unmapped and revisit only a fraction of the remaining pages in a given second. Each event appears in a different part of the operating system. A protection domain records the RAM charge. A region map associates a virtual interval with a dataspace. A hardware translation records the activity of the CPU at a particular virtual address.

A recording of Relay makes the distinction measurable. The first sample contained **23,023 present translations**, each covering 4 KiB. The processor had marked 21,283 as accessed and 12,600 as dirty. I cleared the activity flags, invalidated the cached translations and repeated the walk about a second later. There were now 23,037 present translations, but only **4,850 accessed and 1,619 dirty**. The 4,850 pages cover 18.95 MiB of virtual addresses. The accounting question and the working-set question yield different numbers even in a single process.

This experiment extends [[ARTICLE - GENODE-056 - What happens on the first access to a Blink data page]]. The earlier work counted RAM issued by core and removed the up-front cost of six rarely used transform tables. Two questions remained. How can a running process measure use after the initial allocation? Which allocation policies can safely take advantage of sparse access?

## A translation begins with two separate decisions

Consider a CPU load through address `p` in a Blink window. The Genode region map determines whether a client is allowed to access that address and which backing it can use. The hardware page table determines whether the CPU can currently translate the address. Genode can allocate and clear the underlying RAM before any application load has supplied a reason to install the translation.

```mermaid
flowchart TD
    A[Access in a Blink thread] --> B{Translation and rights available?}
    B -->|Yes| C[CPU records activity on a leaf]
    B -->|No| D[base-hw reports a fault to core]
    D --> E{Innermost region has suitable backing?}
    E -->|Yes| F[Install translation and retry]
    E -->|No| G[Signal a registered region-map handler]
    G --> H[Attach backing with the selected rights]
    H --> F
    F --> C
    C --> I[Optional native PD query]
```

The same physical bytes can be mapped by core and by the client. A store through the address core uses to clear RAM affects that translation. It does not establish that the window has touched the corresponding virtual page. The converse matters too. A read from a shared executable can mark a page accessed in every window. Summing the corresponding virtual sizes would count a shared page repeatedly.

The relevant x86 leaf fields are present, user, read/write, execute-disable, accessed and dirty. Accessed includes instruction fetches and writes. Dirty is an indication of a store. Neither field counts operations. A loop executing a million loads in one page and a single load can produce the same sample. Speculation, a concurrent remapping and an alias elsewhere in the address space further limit the interpretation.

## Querying a single protection domain

The implementation extends the PC base-hw native PD interface. The client uses the native capability of its own PD. A caller passes an aligned cursor and chooses whether to clear the observed flags. There is no global process-list endpoint. The reply contains mapping state, the mapping granularity and the address at which the caller should continue. Physical frame numbers stay in core.

At each level the generic page table code distinguishes a child table, an absent entry and a terminal mapping. For an ordinary x86 leaf table the walk processes 512 entries. A single call therefore describes 2 MiB of virtual address space. Each output byte uses five bits.

| Bit value | Meaning |
|---:|---|
| 1 | Present user mapping |
| 2 | Accessed |
| 4 | Dirty |
| 8 | Writable |
| 16 | Executable |

For a large terminal mapping, one set of flags covers the entire block. A client cannot resolve activity down to individual 4 KiB offsets in that block. The reporter records those bytes separately. Both profiled runs recorded zero coarse bytes. The distinction is still necessary to interpret a future run with large mappings.

The walk holds the protection domain's existing table lock for one reply. A relaxed atomic read obtains the descriptor. When requested, an atomic read-modify-write removes the accessed and dirty masks while retaining the address and permission fields. The processor can update flags independently of the software lock. Core invokes the existing PD translation invalidation path on a changed span so that a later access can set fresh bits. The two-vCPU configuration matters here. Invalidating only the requesting CPU's local translation would leave another CPU able to use a cached entry.

The result is a sequence of observations. It takes time to get from one end of the process to the other. The reset boundary also moves with the cursor. A short-lived mapping may disappear between samples, and each sample includes activity caused by the client itself. These properties preclude using a negative sample as proof that data can be destroyed.

### A small control with an observable answer

The test reserves three base pages and uses volatile accesses. It reads the first, writes the second and leaves the third alone. It then clears the flags, observes the previously written page without dereferencing it, writes it again and samples it once more. The output includes only the low three bits.

```text
ADTEST before=0 read=3 write=7 third=0 quiet=1 again=7
```

A value of 3 means present plus accessed. The write adds 4. After the reset the translation remains present with a value of 1. Its return to 7 provides the positive control for detecting a second write. This fixture checks the mechanism on the tested guest. It cannot exclude every possible race across CPUs.

## Reading the Relay capture

The replay automatically samples on the fourth and eighth eligible desktop pulses, nominally 250 ms apart per pulse. The first sweep also clears the flags. The second sweep reads them. Each first sample includes initialization, the first presentation and part of the renderer's steady state. The measurement does not establish that the window was quiescent between samples.

| Relay, original walk | Present | Accessed | Dirty |
|---|---:|---:|---:|
| All leaf pages at startup | 23,023 | 21,283 | 12,600 |
| All leaf pages in the next interval | 23,037 | 4,850 | 1,619 |
| Writable pages in the interval | 13,285 | 3,392 | 1,619 |
| Executable pages in the interval | 10,125 | 1,714 | 74 |
| Raster in the interval | 1,266 | 1,266 | 1,266 |
| Direct anonymous mappings in the interval | 2,288 | 256 | 74 |

These are overlapping selections. The raster alone accounts for 1,266 of 1,619 dirty translations in the second interval. Its 5,184,000 bytes need 1,266 base pages including the partial last page. The original Tasks instance had 600 raster pages, with zero accessed during its second sample. An allocation of a surface and continuous updates of a surface are different costs, and the current presentation behavior can be investigated independently from heap size.

![Tap page activity with the second interval selected](_assets/GENODE-057-page-activity.png)

The heat map shows rows of 2 MiB starting at the indicated virtual bases. Each cell covers 64 KiB. Since a cell contains sixteen pages, its three counts each have seventeen possible values. The serial encoder uses one character from `0123456789abcdefg` for each count. A complete row fits in 96 characters before the address and event prefix. The CSV export preserves the counts. Per-page identities inside each cell cannot be reconstructed from it.

The second selection uses the executable's direct `mmap` wrappers. At the first sample, 62 overlapping allocations covered 12,853,248 bytes. Only 9,351,168 bytes had present translations. The link map locates return PC `0x27ce601` inside `partition_alloc::internal::SystemAllocPagesInternal`, which starts at `0x27ce57a` in this link. The wrapper cannot see every call internal to libc. The call site alone also cannot tell us the intended use of a mapping.

There is a clue in the permissions. The Genode branch of `page_allocator_internals_posix.h` adds `PROT_EXEC` to direct allocations because of restrictions on changing access later in this port. A store to an executable mapping is therefore insufficient evidence of JIT code generation. The next experiment records the owner's original tag and permissions before that transformation.

## Cost of observation

The normal core and client omit the diagnostic with a build-time guard. The instrumented window starts with periodic observation disabled. F7 requests a detailed read, F8 reads and clears, F9 toggles summaries, and F10 changes the period between four and sixteen 250 ms pulses. The replay flag is a separate build option. The pager works with the standard kernel.

A separate keyboard test booted the dormant client again. QEMU delivered F7, F8, F10 and F9 to Desktop Notes. The client logged a read, a reset, a new cadence of sixteen pulses and one periodic reset. A second F9 turned the periodic mode off. The following ordinary keyboard and pointer events changed the expected screen regions. This test used the original core with 1,789 calls per sweep. Its measurements are separate from the comparison below.

The first implementation returned after each empty directory entry. This behavior was expensive because most of the address space was empty. It issued 1,789 RPCs for each window. The revised walk stops at the next valid entry or at the end of the current directory, whichever comes first. It still returns one leaf table per populated span. The same Relay client required 181 calls.

| Observation | Initial core | Coalesced holes |
|---|---:|---:|
| Median elapsed time for a summary | 49.34 ms | 5.63 ms |
| Relay reset, time inside calls | 37.41 ms | 10.27 ms |
| Relay next sample, time inside calls | 38.85 ms | 3.59 ms |
| Relay next sample, including detailed output | 433.12 ms | 302.08 ms |
| Recorded activity text across all views | 66,839 B | 66,797 B |

The median covers twelve summaries per image. The two detailed Relay captures are excluded. Timings divide serialized timestamp-counter differences by each boot's reported frequency in kHz to obtain milliseconds. The text count uses the SQLite recorder's decoded lines including the component prefix and one newline. Elapsed time includes preemption. One optimized Tasks sweep still took about 140 ms. A median describes the center of this particular sample and gives no upper bound on pauses.

The host measurements also discourage assigning a precise idle CPU cost. During the Monitor interval the ordinary build accumulated 2.27 CPU seconds over 9.11 seconds of sampled wall time. The dormant observer accumulated 3.53 over 10.19 seconds. The enabled, optimized image accumulated 2.07 over 10.11 seconds. These runs were sequential, the workload included background services and the diagnostic work was concentrated around individual launches. The two unsampled runs emitted zero activity records. For interactive work I would leave detailed recording disabled until investigating a specific window.

![Fleet desktop from the optimized scan run](_assets/GENODE-057-skip57-full.png)

The full desktop precedes the stop test. Each replay checks the six windows, removes Tasks for the held sample and starts a new Tasks protection domain. The exporter resolves each occurrence using its launch epoch. Matching by name alone would combine two independently initialized address spaces.

## Supplying backing on demand

The second part of the experiment moves managed-memory handling out of the transform-table example. `Sparse_memory::Service` owns a region-map session, a PD client, a shared zero page and a separate entrypoint for the fault handler. `Range<N>` owns a managed region map and a bounded array describing the pages. The user of the range decides how the outer dataspace is attached. This separation allows the same implementation to serve a link-time address and an anonymous test allocation.

A separate entrypoint is necessary because the thread requesting a page may itself be the main application entrypoint. Handler bookkeeping and stacks must reside elsewhere. The handler obtains RAM through the PD client and handles region-map metadata upgrades directly. It never asks the faulting allocator to supply its own backing.

The policy distinguishes a hole, a shared zero alias, a protected initialized template and private memory. A read from a hole can attach a read-only alias of the service's zero page. A subsequent write requires a private allocation. Genode has already cleared the new RAM, so replacing a zero alias requires no copying. An initialized template requires copying the source bytes before attachment. The service's original page and every other alias must retain their contents.

```text
on a reflected access
    obtain the fault inside the range lock
    if an eligible read can use shared zeros
        attach the service's zero page read-only
    otherwise
        determine how many adjacent holes can be supplied
        obtain private RAM
        copy initialized template bytes if required
        detach an old protected alias if present
        record the unit head and its length
        attach the new unit and allow the instruction to retry
```

The shared zero page costs 4 KiB per service, in addition to the thread and region-map metadata. The private-byte counter excludes those fixed costs. In both sparse controls, two separated reads required zero **private** backing. Two writes changed the private count to 8,192 bytes. After discarding one page and reading it again the private count was 4,096 bytes. The surviving value was unchanged.

### The cost of contiguous writes

The dense control writes one byte at the beginning of each of seventeen pages, then verifies all seventeen values. The length comes from the smallest transform-table allocation, which crosses a 64 KiB boundary. The growth policy doubles the requested width on consecutive faults and stops at a live page, the end of the range or the next 64 KiB boundary. This makes the boundary behavior observable in the same control. The sequence was 1, 2, 4, 8, 1, 1.

| Ordinary core, fresh managed range | Faults | Private bytes | First writes | Reread |
|---|---:|---:|---:|---:|
| Single page | 17 | 69,632 | 12.259 ms | 0.0004 ms |
| Adjacent growth | 6 | 69,632 | 7.593 ms | 0.0002 ms |

The difference in fault counts follows from the algorithm. The elapsed numbers come from a single scheduled run. In this boot the host recorded 0.591 seconds of run-queue delay in the Monitor interval, more than in the four observer comparisons. The timing comparison deserves less confidence than the fault count. For a short sequence of writes followed by a long gap, the growing policy can back more pages than the application uses.

A dataspace can span several pages. The owner can release an entire anonymous unit after it has stopped using it. A request to discard the second page of a still-live pair is declined. The test then releases the pair, reads zeros from both pages and checks the values on either side. The ledger records 8,192 bytes returned. The owner supplies the permission to discard. The access flags supply evidence for choosing an experiment.

## Reproducing and reviewing the result

- [Native PD walk](https://github.com/wesen/genode-sculpt/blob/4783776/repos/base-hw/src/core/native_pd_component.cc) and [page table traversal](https://github.com/wesen/genode-sculpt/blob/4783776/repos/base/include/cpu/page_table.h) contain the observation boundary.
- [Window observer](https://github.com/wesen/genode-sculpt/blob/4783776/repos/gems/experiments/blink/src/app/blink_window/page_activity.h) implements the controls, counters and encoding. [Sparse service](https://github.com/wesen/genode-sculpt/blob/4783776/repos/gems/experiments/services/include/sparse_memory.h) and [guest controls](https://github.com/wesen/genode-sculpt/blob/4783776/repos/gems/experiments/blink/src/app/blink_window/table_pages.h) are the memory policy.
- [GENODE-057 scripts and evidence](https://github.com/wesen/sculpt-lab/tree/main/ttmp/2026/12/19/GENODE-057--optional-page-profiling-and-sparse-memory-on-base-hw) include `08-verify.py`. It checks the exported counts, all 96 visible tiles in each phase, the median summaries and the allocation controls without a guest build. The raw replay requires the earlier local build products.
- [Page activity in Tap](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/page-activity) selects the two phases. The board names the fixed run `pages57`.

For a new guest recording, build the initial core at `44ea82e` with `01-core.sh`, retain that image and then rebuild at `4783776`. Use `02-window.sh access57 replay` for the automated client and pass that same binary to `03-run.sh` for both cores. The separate `04-sparse.sh` build uses the normal kernel and the GENODE-056 linker layout. Run `05-export.py` after all recordings have closed.

The experiment covers the x86-64 base-hw guest under KVM and a provisioned test workload. Fault-handler quota exhaustion still needs a policy for the suspended client. The service has no backing store for evicted dirty data. Any generalization to another kernel has to establish that kernel's translation semantics independently.
