---
title: "What happens on the first access to a Blink data page"
aliases: ["Demand paging in Sculpt", "GENODE-056"]
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, memory, blink, performance]
tickets: [GENODE-056]
---

# What happens on the first access to a Blink data page

A process can pay for a table that its program never reads. In the x86-64 build of our Sculpt desktop, six large FFmpeg transform tables occupy just under four mebibytes in every Blink window. I moved their storage out of the ordinary writable load of the program and installed a user-level pager at their new addresses. Then I opened six applications, typed into a note, used the pointer, stopped Tasks and started it again.

The pager allocated **zero pages** for those tables during the measured application workload. A separate test in the same guest configuration forced a read and a write at opposite ends of the range. Both instructions completed, and the pager reported exactly two backed pages. This distinction between the control and the application is the basis of the experiment. An empty counter alone would be weak evidence that a program never used its data.

> [!summary] Two results matter for the design of a desktop
> At the first full desktop checkpoint the six windows used 308.11 MiB with eager backing and 285.31 MiB with the pager. A second experiment deliberately used every page of a small anonymous region. With the ordinary core, providing the region one page at a time cost about nine times as much through initialization and the first sweep as providing all its memory at once.

The two observations support a selective policy. A large static array with an expensive but rare initialization path can remain entirely unbacked for the lifetime of a process. An actively written buffer can be cheaper to allocate in one operation. To choose between these policies, we need to know both how the bytes appear in the executable and how the running program uses them.

![Sculpt with the paged Blink build and the Fleet process monitor visible](_assets/GENODE-056-paged56-full.png)

*Figure 1. The experimental desktop in QEMU. Monitor reports 14 Fleet children and approximately 331.1 MiB in use. That total includes eight service processes. The window comparison in this chapter covers six of those fourteen children. Atlas and its own window count describe another scope.*

## 1. Three different questions about one address

Suppose a program contains an array of a million floating-point numbers. At link time the program needs a way to refer to the first number. At run time it needs to observe the right initial values. Eventually it may need physical memory in which to store writes. A conventional writable load satisfies all three requirements before the first application instruction runs. The requirements arise at different times, however, and the processor provides a way to defer the last one.

A virtual address identifies a location within one protection domain. The processor translates that address to a physical address with the permissions specified by the current translations. A translation may be absent for several reasons. The virtual address could be invalid. An existing memory object could be ready for attachment. The program might also have a valid reservation whose storage has yet to be allocated.

Those cases lead to three questions that the implementation must answer independently.

1. **Is this address part of a range the component is allowed to use?** The region map records the address interval and its permitted operations.
2. **Who owns the bytes behind the range?** A capability names a memory object. A particular account supplies the RAM used to create the object.
3. **Does the processor have the translation required by this instruction?** The kernel can install a translation on a fault, subject to the region and object permissions.

The distinction matters for a memory profiler. A process can fault while accessing a page that has already cost it physical memory. It can also map a large ROM that another component paid for. Neither the size of its address space nor a count of CPU faults by itself measures its contribution to memory pressure.

### A process in this system

The test runs on the PC version of Genode's base-hw kernel under KVM. Fleet starts a standalone V8 worker for application logic. A graphical application also gets a separate `blink_window` component. Blink interprets the document, runs the main-world JavaScript, lays out the page and produces pixels. Atlas provides the HTML desktop. The components exchange requests and receive access to specific services through capability routes.

The separation gives each window a private writable environment. It also makes a per-process fixed cost visible six times. Desktop Notes, Files and Monitor have different documents and different JavaScript object graphs. They still start from the same Blink executable. Its writable program header prescribes the same initial allocation in every instance.

```mermaid
flowchart TD
    F[Fleet manager] --> S[Relay service with standalone V8]
    F --> W[Relay window with Blink and V8]
    W --> RX[Read-only instruction mapping]
    RX --> ROM[ROM held by a provider]
    W --> RW[Private writable segment]
    W --> R[Private paint surface]
    W --> T[Managed table region]
    T --> H[Missing page]
    H --> P[Fault entrypoint in the window]
    P --> C[Genode core]
    RW --> C
    R --> C
    C --> G[Guest physical RAM]
    G --> K[KVM and host backing]
```

The diagram omits the network, storage, compositor and input services. The memory they own is outside the six-window total. In particular, a private raster surface and the destination made available by a GUI service can both be visible in an application's address space. Counting everything mapped by every client would duplicate provider-owned objects.

### The units of account

Genode's RAM quota is a budget. At launch the manager grants a component authority to consume resources up to limits. The charge increases as the component acquires resources. The program reads the current amount with `env.pd().stats().ram.used.value`. The implementation in `Pd_session_component::stats` exposes the resource account's used value alongside its limit. The distinction is essential for this desktop because the configured limit has considerable headroom.

An independently reconstructed number comes from the RAM dataspace factory. A dataspace is an object that represents a range of memory. A grant creates one such RAM object for an account. A return terminates its lifetime. For object i with size s, creation event a and return event b, the object is live at an observation e when a precedes e and b is absent or follows e.

```python
created = [g for g in grants if g.start < sample.event]
live = [g for g in created
        if g.end is None or sample.event < g.end]

outstanding = sum(g.bytes for g in live)
cumulative = sum(g.bytes for g in created)
returned = cumulative - outstanding
difference = sample.pd_used - outstanding
```

This calculation first restricts the objects to one process lifetime. A log entry for the second Tasks window can have the same child name and allocation number as one for the first Tasks window. Fleet gives the replacement a distinct epoch. The reconstruction retains both identities.

The original Relay recording from GENODE-055 illustrates the quantities. A separate instrumented boot supplied the timing data we will use later.

| Original Relay sample | First presentation | Settled desktop |
|---|---:|---:|
| RAM objects created since launch | 129 | 158 |
| Objects still live | 128 | 137 |
| Cumulative grants in MiB | 61.098 | 67.586 |
| Returned in MiB | 0.125 | 5.125 |
| Live in MiB | 60.973 | 62.461 |
| PD charge in MiB | 61.676 | 63.258 |
| V8 used heap in MiB | 4.165 | 3.929 |

Notice that JavaScript occupancy fell as the process acquired more physical storage. Runtime initialization, layout, native allocators, page tables and painting have lifetimes of their own. The protection domain is also charged for resources outside the logged RAM objects, including accounting metadata. The 816 KiB difference at the second observation remains a difference between two measurement boundaries. The experiment does not identify each byte in it.

The unsettled question was why a small document required so much native storage. A heap snapshot could tell us about reachable JavaScript values. It could not reveal that the loader had already materialized a set of mathematical tables before V8 had seen the document.

## 2. How a fresh page gets its initial value

The Genode RAM allocation API returns authority over fresh memory. Before handing memory to a new owner, the system must prevent that owner from observing the previous contents. The implementation we ran satisfies this requirement by clearing the entire dataspace in core before publishing its capability.

Start in `repos/base/src/core/pd_session_component.cc`. The allocation path aligns the size to a page, reserves the corresponding RAM quota, checks for metadata space and reserves a capability for the dataspace object. It delegates physical allocation to the RAM dataspace factory. The factory finds a suitable physical range and constructs the object that names it.

The comment in `ram_dataspace_factory.cc` states the immediate requirement in four words, “Fill new dataspaces with zeros.” The next part of the comment discusses cache handling for non-cached memory. Even in a single machine configuration, a memory policy has to account for the properties of the mapping through which the processor performs the stores.

In the base-hw implementation, `_clear_ds` temporarily allocates a range of core virtual addresses. It maps physical pages at those addresses, calls `Board::Cpu::clear_memory_region` and removes the temporary mappings. The function processes large dataspaces in portions of at most 128 MiB to bound its use of core page tables. The aligned x86-64 implementation uses the repeated store instruction `rep stosq`.

```text
client asks for N bytes
    align N to the page size
    account for RAM and a capability
    obtain a physical range
    create the dataspace object
    begin timing
        attach physical pages temporarily in core
        write zeros
        remove temporary mappings
    end timing
    publish the capability
    report the grant and the saved duration
client attaches the object where it needs it
```

The timer encloses the three indented operations together. It excludes the preceding physical range search and the subsequent console output for that grant. The distinction between a measurement of clearing and a measurement of pure memory bandwidth is important. This timer records the elapsed time of a particular Genode operation. It includes any scheduling delay while the guest is inside that operation.

### Why an anonymous mmap can cost RAM immediately

A region map gives a component control over the layout of an address range. It does not prescribe when to allocate the physical memory behind that range. The anonymous mapping implementation in the staged cproc libc demonstrates this directly. In the managed-dataspace branch of `file_operations.cc`, the call to `_ram->alloc(length)` precedes the attachment to the library's managed map.

Consider an eight-mebibyte request. The process can return from the mapping operation with an eight-mebibyte RAM object. A subsequent access to the first word may still require the kernel to install a translation. The first translation does not reduce the size of the object to one page. Core has already visited every page to clear it.

The same application uses more than one backing mechanism. Chromium's PartitionAlloc pool has its own native means of obtaining chunks. V8's executable allocator has an explicit sparse code range with permission transitions. An earlier investigation reduced the physical cost of reserved code addresses that way. The tables in this chapter are static data. They start life outside all those allocator APIs. Wrapping more libc functions would still miss their initial allocation.

### Why QEMU changes the measurement

On bare hardware the processor writes to physical memory assigned by the kernel. Under KVM the machine exposed to the guest is itself backed by a host process. A store by guest core can require host memory population and a second translation established through KVM. Later, guest application accesses can need page translations in their own address space.

The host recorder samples QEMU's process counters and queries KVM statistics. It records minor and major faults, resident memory, accumulated runnable delay and vCPU page-fault activity. The samples are asynchronous. The process sample and the KVM reply even have different timestamps within a single sampling iteration.

For this reason the exporter records the last sample before Relay starts and the first sample after the full checkpoint separately for each source. These are observations of the VM as a whole. They include the workers, Atlas, the file system, other services and the activity of the recorder. Attributing all host faults to Relay would be unjustified.

## 3. The storage that the executable requests

An ELF executable contains two descriptions relevant here. Section headers identify groups of instructions or data produced by the toolchain. Program headers describe the ranges a loader is expected to make available in memory. A linker can place many input sections in one program segment. The loader can allocate the segment in one operation without knowing which language or library supplied a particular array.

The distinction gives us a diagnostic method. Use the program headers to predict the size of the allocation. Match that prediction against live RAM grants. Then inspect the sections and the linker map to learn which objects contributed to the allocation.

```sh
readelf -lW native55.blink_window
readelf -SW native55.blink_window
grep -A 6 '^.lbss.ff_tx_tab_2097152_float' native55.map
```

The GENODE-055 diagnostic binary serves as the eager window in this experiment. It has a large executable load and a much smaller writable load. The read-only segment is mapped from a ROM capability. Its instructions can be available to multiple processes. Each window needs its own writable contents.

### File bytes and zero bytes

The writable segment contains values supplied by the file as well as storage with no initial payload in the file. The ELF program header records the lengths as `p_filesz` and `p_memsz`. The difference gives the length of the zero tail. Rounding the memory size up to the page size gives the RAM allocation in the current loader.

| Eager Blink writable load | Bytes |
|---|---:|
| File payload | 3,279,396 |
| Zero tail | 5,573,504 |
| Memory size before rounding | 8,852,900 |
| Grant rounded to 4 KiB pages | 8,855,552 |

In the current source, `load_segment_rw` asks the PD for the entire memory size. It maps a destination, copies the file bytes with `memcpy` and explicitly clears the rest with `bzero`. Core has already cleared the fresh dataspace. Thus two different parts of the system establish zeros in the tail.

There is an important difference between a source-level opportunity to eliminate repeated stores and an opportunity to reclaim a physical page. Omitting a second clear after proving a reliable fresh-memory contract could save work. The loader would still allocate 8,855,552 bytes. Moving a cold array out of that load can avoid the RAM request itself.

Extending the calculation to expat, libc, VFS, libm, NSS and the C++ library gives 12,222,464 bytes of rounded writable loads per window. Their zero tails together with Blink's total 7,935,568 bytes. Across six windows that is approximately 45.41 MiB of zero tails. This figure is a calculation from the file headers and the source path. The hardware timer in this experiment surrounds core's clear, so it cannot directly report the elapsed time of the second pass inside the linker.

### A large transform table with no file payload

The link map attributes six large `.lbss` input sections to the FFmpeg object `autorename_libavutil_tx_float.o`. The source template defines transform tables for different lengths. Initialization uses the transform length to select tables and runs the necessary initialization functions once. A document can therefore link against the implementation without necessarily requesting a large transform during its lifetime.

| Table name suffix | Section size in bytes |
|---|---:|
| `2097152_float` | 2,097,156 |
| `1048576_float` | 1,048,580 |
| `524288_float` | 524,292 |
| `262144_float` | 262,148 |
| `131072_float` | 131,076 |
| `65536_float` | 65,540 |
| Sum | 4,128,792 |

These six inputs account for about 74 percent of the main program's zero tail. They are marked `NOBITS`. A small disk footprint for the sections says little about the physical allocation they cause. The memory size in the program header includes their space whether a transform ever runs or not.

One straightforward experiment would disable the media library during the build. That would change the set of functions the program could execute and possibly change its instruction and data layout throughout the binary. I wanted to preserve the symbols and let an actual load or store establish whether storage was needed. The next step was therefore a change to the linker layout followed by a change to the handling of accesses.

## 4. Building a range that exists before its pages do

A linker script can assign addresses to symbols without putting their storage in a loadable program header. That operation places an obligation on the rest of the system. Something must arrange for those addresses to work before any instruction references them. Otherwise the first load becomes an invalid access.

I tested the cross linker with a four-byte initialized data segment and one synthetic 65,540-byte NOBITS section. The program header retained four bytes of memory size. The section retained its assigned address outside the load. This small test established how the specific linker treated `NOLOAD` in combination with `:NONE`. The same test on the real executable required checking every loadable interval.

The script in `04-link.py` reads the six named input sections from the eager binary. It checks their names, types and lengths and adds a dedicated output section to the existing Blink layout. The following excerpt abbreviates the list of input names.

```ld
.ff_tables 0x18000000 (NOLOAD) :
{
    __tables_start = .;
    *(.lbss.ff_tx_tab_2097152_float
      /* four further explicit input names */
      .lbss.ff_tx_tab_65536_float)
    . = ALIGN(4096);
    __tables_end = .;
} :NONE
```

The fixed address is specific to this experiment. The address 0x18000000 is 384 MiB from zero. It sits beyond the present PC linker area's end and below the stack area starting at 0x40000000. It is also used as a managed address in Genode's own region-fault test. A link-time check excludes an overlap with a loadable segment, and a run-time check requires a successful attachment at that exact address. A general loader would have to negotiate this range as part of layout rather than assume a particular hole is available.

There are three different sizes to keep separate. The symbol payload is 4,128,792 bytes. The alignment between arrays and the final page rounding produce a managed interval of 4,132,864 bytes, or 1,009 pages. The old and new writable grants differ by 4,116,480 bytes. This last value already includes the effect of the candidate's own static data and the new ELF layout.

| Writable program header | Eager | Paged |
|---|---:|---:|
| Initialized file bytes | 3,279,396 | 3,279,396 |
| Memory bytes before page rounding | 8,852,900 | 4,736,560 |
| Rounded grant | 8,855,552 | 4,739,072 |
| Pages in that grant | 2,162 | 1,157 |

The measured difference is exactly 1,005 pages per window. Across six windows it is 23.5546875 MiB. This prediction concerns one identified grant in each process. It does not predict the entire change in a running desktop. Other grants can grow, disappear or occur at different times.

To check the prediction I matched the early allocation sequence to the program headers. Allocation 6 in each window had the expected size in the recorded builds. The offline verifier checks its size and lifetime in each recording. Allocation numbers are local to this layout. A newer loader, a new dependency or even a new initialization order can move the relevant object. A reviewer should redo the association if that happens.

### A managed region inside a real Blink window

The implementation uses the existing Genode region map service. `Service` in `table_pages.h` holds a PD client, an RM connection and a dedicated entrypoint. The entrypoint dispatches the signal sent by core when it cannot resolve a fault in the nested map. The program attaches the nested map's dataspace to its own address space at the linker's chosen address.

A generic mapping interface can express this with three distinct actions.

```text
create an empty inner map with a known length
register a handler on the inner map
attach the inner map's dataspace to the outer map
```

The implementation performs those actions during component construction, before Chromium pool initialization. The inner map initially has no data pages. Its own bookkeeping is real storage, as are the handler thread, its stack and the array of backing capabilities. They contribute to the system's cost before the application asks for a table page.

A natural question is whether the main entrypoint could also serve page faults. Consider an instruction on that entrypoint that reads the table. The processor faults. Core stops the faulting thread until the missing page can be supplied. If the handler is queued to the same thread, there is no thread available to dispatch it. This is why `Service` constructs a distinct `Genode::Entrypoint` using the arrangement in Genode's nested region map example.

```mermaid
sequenceDiagram
    participant A as Application
    participant C as Genode core
    participant P as Fault entrypoint
    A->>C: Load from a valid range with a missing page
    C-->>P: Signal the inner region map
    P->>C: Read fault kind and relative offset
    P->>C: Allocate one page of RAM
    C-->>P: Capability for freshly cleared RAM
    P->>C: Attach at the page offset, data only
    C-->>A: Resume the faulting instruction
    A->>A: Continue with the initialized contents
```

The address returned by `Region_map::fault()` is relative to the managed map. The handler divides it by 4,096 to select the page and validates both the index and the kind of access. In this experiment only data reads and writes are permitted. A missing page receives a fresh RAM object. Its attachment is writable and non-executable. The processor can then retry the instruction.

The pager retains a capability for each backed page. It checks for an already satisfied entry instead of silently charging a second page. The handler serializes updates and reads the fault state until the map has no pending fault. A reporting function uses the same lock when it copies the counters. The controlled ranges use a limited access pattern. The measurements do not establish correctness under simultaneous conflicting writes by arbitrary application threads.

The diagnostic explicitly checks for allocation and attachment failures. When the RM session needs additional metadata capacity, it can upgrade its resource donation. This is separate from the RAM needed for page contents. A production pager would also need a reservation policy for the whole working set, a fault path that can always make progress, and a defined response when a component exhausts its budget. A sparse allocation that can defer failure into an arbitrary instruction changes the application's failure model.

### Where the page goes at shutdown

The process-lifetime table region and the short-lived controls have different teardown boundaries. For a short-lived test the code places the application attachment inside the lifetime of the inner region. Leaving the scope removes the outer attachment before destroying the map and returning the backing objects. A subsequently created range should never see bytes from this one.

For the real application the desktop test asks Fleet to stop Tasks, waits until its worker and window disappear and starts a replacement. The grant reconstruction checks that the old factory's returns close its object lifetimes. The new Tasks window receives a different epoch and an initially empty managed range. Resources owned by a provider, such as a ROM shared with the remaining windows, need not disappear when Tasks stops.

## 5. How to establish that a zero count means something

A test that never faults cannot establish that the pager works. A test that deliberately touches pages cannot describe the natural working set. The solution here is to use two binaries with distinct measurement purposes. The first has deliberate accesses in Relay. The other installs the same table pager but leaves the selected bytes to the application.

The positive control performs three experiments in sequence. Each has an observable outcome that could be wrong even if the guest survives. The test prints `TEST56 PASS` only after checking the contents and the fault counts.

### Case A. Fresh anonymous pages

The smallest selected transform table has 65,540 bytes. It crosses the 64 KiB boundary by four bytes and therefore occupies 17 PC pages when considered as a separate range. That makes it a useful control for both the last page and the cost of a fully populated region.

The program allocates an ordinary contiguous RAM dataspace of that rounded size. It then constructs a separate anonymous managed range of equal size and repeats the same operations. In each case the test first visits the two ends, then the remaining fifteen pages, then rereads all seventeen.

```python
def visit(memory, page):
    offset = page * 4096
    assert memory[offset] == 0
    memory[offset] = page + 1
    assert memory[offset] == page + 1

visit(memory, 0)
visit(memory, 16)
for page in range(1, 16):
    visit(memory, page)
for page in range(17):
    assert memory[page * 4096] == page + 1
```

The guest uses volatile accesses for this control. Each initial instruction is a read. Since the handler installs writable data immediately, the following write should not produce another user-level fault. In both test boots the result was seventeen read faults, zero reflected write faults and 69,632 bytes of backing. Repeat access preserved the values.

This is an actual demand-zero anonymous range within a Genode process. It is not a replacement for the complete POSIX mapping interface. Existing Chromium code using libc still receives its normal mapping semantics. The controlled range isolates the policy without requiring unrelated work on file mappings, fixed addresses, partial unmaps or permission transitions.

### Case B. A private copy on the first write

A zero-filled page is insufficient for file-initialized data. In a copy-on-write scheme a reader should initially see the template's bytes. A writer should obtain a private version that preserves every other byte.

The control creates a page and fills byte i with i modulo 256. It attaches the same object read-only through the test map. The first reads must return zero and one. A store to byte zero then requires write access. The nested map's fault handler receives the reflected violation.

```text
obtain a private page
copy the complete template to the private page
remove the read-only attachment at the target offset
attach the private page at the same offset
resume the store
verify every byte of the target and original
```

Core has a specific reflection path for a write violation in a map with a registered fault handler. This is visible in `Region_map_component::_with_region_at_fault`. The test checks that the handler sees one write fault and no read faults. The new byte zero must be 17. All other bytes of the new mapping have to match the template. The original page has to retain its initial pattern over all 4,096 bytes.

Both controls passed with the tracing core and with the normal core. That demonstrates the primitive for two aliases within one address space. A general implementation that shares initialized ELF pages across different protection domains would additionally need a trusted provider of the original bytes, correct handling of relocations and a policy for the lifetime of shared templates. These tests do not establish a memory reduction from cross-process copy-on-write.

### Case C. The linked address interval

A separate anonymous test can succeed even if the executable points at an unintended region. The third check loads the first byte at `__tables_start` and writes a zero to the last byte of the rounded interval. The second access targets the end padding. This exercises the two bounds without modifying the numerical contents of the arrays.

The handler recorded one read fault and one write fault. Their combined backing was 8,192 bytes. This confirms access at both bounds and correct reconstruction of the page offset. It does not exercise the FFmpeg transform algorithm. A media workload should be part of qualification before anyone changes a distribution default.

### The role of console output in a fault benchmark

The instrumentation generates one grant and one timing record for a fresh RAM object. A per-page allocator that serves seventeen faults generates more records than a single ordinary allocation. Time observed by the application includes waiting for that output, even though core stopped its own clearing timer before printing. That asymmetry is enough to affect the comparison.

I repeated the control with the ordinary core and retained only the higher-level observations. The four phase timers cover setup, the two ends, the fifteen interior pages and the final reread. The pager entrypoint already existed when the anonymous range was constructed. Its one-time construction cost is outside the lazy setup interval.

| Core and policy | Setup, ms | Two ends, ms | Interior, ms | Reread, ms |
|---|---:|---:|---:|---:|
| Tracing, eager | 1.246663 | 0.017977 | 0.102948 | 0.000083 |
| Tracing, demand | 0.156723 | 1.293348 | 19.243308 | 0.000652 |
| Ordinary, eager | 0.189941 | 0.014942 | 0.100907 | 0.000074 |
| Ordinary, demand | 0.257142 | 0.511749 | 2.041654 | 0.000242 |

The extra digits show the conversions from the original timestamp counters. They are not a statement about run-to-run precision. On the ordinary core the first three phases sum to 0.305790 ms for eager allocation and 2.810545 ms for demand allocation. The difference is approximately 2.50 ms. Both policies ended with every data page backed. One required many more transitions between the application, core and a signal handler.

If the application had stopped after visiting the two ends, the demand version would have required only two pages of data, saving fifteen pages, or 60 KiB, before metadata. It still spent more time reaching that point in this trial. A system that chooses demand paging for all anonymous memory on the strength of an idle-memory graph would miss this cost.

The measurements are single controlled sequences under a VM scheduler. They expose a mechanism and its direction for this case. They are insufficient to estimate a production tail latency, a sustainable fault rate or a universal cutoff for switching between eager and lazy backing.

## 6. Measuring a complete desktop

The test fixture starts the same collection of applications in each boot. The services retain the slab-based C allocator introduced in the worker experiment. Windows retain their buffered raster path and jemalloc policy. Chromium, Blink and V8 come from the prepared local source builds. The guest uses staged Genode and cproc libraries. The operator supplies a fixture for the model interaction, so the results have no dependency on live model responses.

The primary comparison uses the existing diagnostic window from GENODE-055 and a window linked against the same document archive with the new layout and pager. Both measured runs use the private base-hw core. The code for the forced memory controls is absent from the ordinary experimental window. A separate image contains those controls. The final comparison repeats the same eager and ordinary experimental images in reverse order with fresh disk overlays.

### What the screenshots and counters establish

The replay waits for a submitted frame before advancing to the next graphical application. For Relay it also waits for application readiness. It types into Desktop Notes and uses pointer input, comparing regions of the captured display. It opens Tasks, Files and Monitor and observes Notebook as part of the installed application set. It holds Tasks stopped, verifies the absence of both child processes and then restarts it. At the full checkpoint all six window processes have produced frames.

The exporter distinguishes the first presentation from the last heap sample inside each named idle interval. Presentation establishes that the window submitted content. It cannot establish that every pixel was visible to the user, since another window may cover the surface. Figure 1 shows this clearly. The application state at the full checkpoint is a better comparison for steady desktop memory than the values immediately after initial submission.

There are seven window lifetimes across the run. The first-frame comparison takes the six original epochs that are present at the full checkpoint. The stopped state has five windows. The repeat state has six again, including the replacement Tasks instance. This treatment prevents the first summary from counting Tasks twice.

![Tap comparison of the six windows and the anonymous memory controls](_assets/GENODE-056-first-touch.png)

*Figure 2. The [First touch board](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/first-touch) in the local browser renderer. The top panels follow the selected checkpoint. The lower panels preserve the first presentations, controlled accesses and replication data.*

### The first pair of boots

One allocation in each window shrank by the predicted 1,005 pages. Whole-process usage varied around this common reduction. The measurements below use each window's own PD statistic in the full idle interval. Each number is rounded separately.

| Window | Eager MiB | Paged MiB | Difference MiB |
|---|---:|---:|---:|
| Relay | 62.145 | 59.000 | 3.145 |
| Desktop Notes | 37.781 | 33.883 | 3.898 |
| Tasks | 51.512 | 47.676 | 3.836 |
| Files | 51.395 | 47.496 | 3.898 |
| Notebook | 51.766 | 47.613 | 4.152 |
| Monitor | 53.516 | 49.645 | 3.871 |
| Total | 308.113 | 285.313 | 22.801 |

The periodic samples also report the V8 heap. Across all six windows it changed from 18.114 to 18.011 MiB of used heap. This is too small a change to explain the measured reduction in PD charge. The matched writable grants provide a direct explanation for the common component of the difference.

The live object ledger provides a second check. It reports 304.379 MiB for eager and 281.570 MiB for paged. The 22.809 MiB difference is close to the 22.801 MiB PD change. Subtracting the measurements against the same checkpoint is important here. A process continues to allocate and return objects while an asynchronous operator report is in flight.

The paged window includes the costs of an additional entrypoint, capability bookkeeping and the region map. Other runtime allocations vary as the workload evolves. The observed whole-window reduction differs from the predicted writable-segment difference by about 0.75 MiB in this pair. That residual is not a reliable estimate of the intrinsic cost of the pager. The second pair makes this clear.

### Did any application actually request the tables?

The pager reports the number of reads and writes that caused it to supply a page. Once a page is attached, further memory operations can proceed without another signal. The counter therefore describes first demand within this interval. It is neither a count of all CPU memory accesses nor a count of all faults in the window.

The key property of this implementation is that it never intentionally prepopulates a page in the selected range of the ordinary candidate. It also keeps a supplied page until the range is destroyed. A persistent zero count through the last recorded sample is informative under those conditions.

| Window name | Ordinary paged records | Second paged records |
|---|---:|---:|
| Relay | 83 | 94 |
| Desktop Notes | 71 | 80 |
| Tasks across both lifetimes | 41 | 48 |
| Notebook | 48 | 53 |
| Files | 47 | 51 |
| Monitor | 35 | 38 |
| Total | 325 | 364 |

Every complete record in this table reports zero bytes of table backing. The observations include installation, first presentation and subsequent periodic reports. They are repeated readings of cumulative counters. Treating them as hundreds of independent trials would exaggerate the evidence.

Atlas shares the executable. Its installation record in each paged boot has no subsequent Fleet heap timer, so it is excluded from the table. In the second paged capture the monitor shut down while Files was writing one final line after the last checkpoint. The terminal fragment ended at the word fragment `write`. The verifier reports and excludes this fragment. It rejects incomplete in-interval measurements. It would be wrong to infer a zero value from the missing end of that line.

The experiment establishes the access behavior of the six named tables for this desktop workload. It does not imply that all of FFmpeg is unused or that all uninitialized static data could be recovered. The addresses of other arrays and ordinary anonymous mappings remain outside this particular access counter.

## 7. Does zeroing explain startup latency?

We can now measure the time occupied by active calls to core's clearing routine. The measurement has a narrower scope than the whole boot. It includes allocations made by the named application windows and stops at each window's first submitted frame. It excludes early kernel initialization, workers, ROM providers and the compositor.

The private core reads an ordered timestamp counter before and after `_clear_ds`. The following sequence is the x86-specific part of the measurement.

```cpp
unsigned lo, hi;
asm volatile ("lfence; rdtsc; lfence"
              : "=a"(lo), "=d"(hi) : : "memory");
return (Genode::uint64_t(hi) << 32) | lo;
```

The recorder saves the counter frequency that the guest reports at boot. A frequency in kilohertz gives ticks per millisecond. Dividing the measured tick count by that value gives elapsed milliseconds. The output preserves the integer count and the calibration so that independent analysis can reconstruct the intervals. A stopped vCPU can accumulate elapsed time without retiring instructions. Calling these numbers CPU cycles spent executing the zero loop would be inaccurate.

The elapsed measurement ends before printing. This excludes the direct cost of printing the current result from its interval. It cannot remove secondary effects on scheduling, the latency of the surrounding allocation RPC or the order in which other processes run.

### A worked example from Relay

In the first eager boot the first-frame sample for Relay is event 1,274. It follows 126 successful RAM grants, of which 125 are still outstanding. The cumulative grant size is 62,767,104 bytes and the live size is 62,636,032 bytes. A single 128 KiB return accounts for the difference. The corresponding PD reading is 63,356,928 bytes.

The sum of the clearing intervals is 502,101,499 ticks. The guest reported 2,804,276 kHz, giving 179.049 ms. The interval from manager launch to the first frame was 6,600.648 ms. Dividing the first number by the second gives approximately 2.71 percent. The calculation compares a set of measured subintervals against a wider elapsed interval. It does not establish that removing those operations would reduce the frame time by precisely that fraction.

In the first paged boot, Relay reported 97.007 ms of clearing and 1,483.384 ms to the first frame. The fall in frame time exceeds five seconds. The fall in measured clear time is only about 82 ms. The larger change cannot reasonably be assigned to removal of four mebibytes of initial backing.

Other windows illustrate the same limitation in a different direction. The measured clearing interval in Files increased from 127.855 to 178.975 ms in the first comparison. Its writable grant still shrank by exactly the expected number of pages. A fixed reduction in bytes can coexist with a longer observed elapsed interval.

### Reversing the order of the measurements

The first eager recording overlapped build activity. I repeated both launches with the same two disk images in reverse order. Each had a new overlay and its own SQLite recording. This checks whether the memory effect survives another launch order and reveals the degree of variation in elapsed measurements.

| Boot | Windows at full, MiB | Live at full, MiB | Cleared to first frames, MiB | Clear intervals, ms | Blink writable grant clear, ms |
|---|---:|---:|---:|---:|---:|
| eager56 | 308.113 | 304.379 | 293.680 | 816.807 | 106.303 |
| paged56 | 285.313 | 281.570 | 271.551 | 642.738 | 36.073 |
| paged56r | 283.125 | 279.371 | 270.629 | 1,035.670 | 50.260 |
| eager56r | 308.434 | 304.680 | 294.918 | 1,307.452 | 117.308 |

The last column sums the timed clears of the six identified program grants. It is a subset of the preceding column. Each time total accumulates individual observed intervals across processes. It is not a direct estimate of elapsed time on the desktop's critical path.

The second pair shows a reduction of 25.309 MiB at full. That exceeds the identified segment saving of 23.555 MiB. This is why the difference between total charge and segment size cannot be used to price the pager by itself. Other live allocations moved in the same direction in this run.

| Checkpoint | First pair saved, MiB | Reverse pair saved, MiB |
|---|---:|---:|
| Six original first frames | 22.137 | 24.316 |
| Fully loaded desktop | 22.801 | 25.309 |
| Tasks stopped | 17.848 | 19.301 |
| Tasks restarted | 25.535 | 22.277 |

A useful internal check is that the saving falls when a window goes away and grows again when its replacement arrives. At the grant level the prediction is exact. Five surviving windows each save 1,005 pages in one identified object. The sixth instance restores the sixth difference.

### Host observations

The host sampler covers a broader interval than the individual timers above. It starts just before Relay launches and ends just after the full checkpoint. Through that interval QEMU can accumulate runnable delay across multiple threads. The sum is a measure of scheduling conditions for the VM, rather than time that any one application necessarily waited.

| Boot | Host minor faults | KVM faults taken | QEMU runnable delay, s |
|---|---:|---:|---:|
| eager56 | 97,203 | 122,202 | 0.809 |
| paged56 | 91,954 | 99,049 | 0.090 |
| paged56r | 91,189 | 118,606 | 2.453 |
| eager56r | 97,507 | 135,222 | 14.269 |

All four host intervals reported zero major faults. The number of minor faults was lower in both paged trials. The ranges of CPU scheduling delay and KVM activity show why the attribution must stop short of a host-level explanation for each individual object. It is possible to verify that a particular in-guest allocation disappeared while remaining uncertain about which host pages were resident at any particular instant.

The strongest result is the physical allocation recorded by core. The repeated timing observations support continued investigation of memory initialization. They do not justify a general startup speedup claim. The next timing experiment should measure the loader copy and explicit zero pass separately, aggregate counters in memory, and transmit them after first presentation to reduce the effects of logging.

## 8. Which policy should own the next page?

The result is most useful as a way to choose an allocation policy. We have a measured case where a range survived the workload completely untouched, a measured case where demand backing had to populate every page, and a functioning copy path for a protected template. They require different treatment.

| Kind of storage | Simplest viable policy | When to change it |
|---|---|---|
| Frequently rewritten raster surface | Allocate eagerly | Reconsider if measured damage leaves entire pages untouched for long periods |
| Rarely used static table | Reserve its address and back on demand | Increase the unit of backing if real transforms touch adjacent pages rapidly |
| Anonymous allocation with explicit active range | Commit the known active range directly | Use faults when the caller cannot cheaply predict the working set |
| Initialized writable data | Give the process its own copy | Share immutable template pages if relocation and first-write measurements support it |
| Read-only code and resources | Map a provider's object | Inspect duplicate provider objects before changing the mapping policy |

There is a simple way to understand why one policy cannot dominate. Let a region contain N pages, let K distinct pages be touched and let each page contain P bytes. An eager region requires approximately N times P bytes of backing. A page-at-a-time region requires K times P, plus the cost of its handler, accounting structures and mappings. When K is zero, a sufficiently large region can justify the additional bookkeeping. When K equals N, all the data pages are present and the pager adds overhead.

The time model also depends on K. A large ordinary allocation can clear many adjacent pages in one pass. A fault-driven path may require a stopped application thread, a reflected signal, one or more RPCs, memory allocation, mapping and resumption for each new page. The measured 17-page case shows the combined cost under one implementation. An intermediate policy can supply several pages after the first access. That trades reduced fault traffic for excess backing if subsequent pages remain idle.

The current experimental pager is deliberately narrow. It allocates each supplied page separately. The full range would require 1,009 data capabilities if a computation touched it all, in addition to mapping metadata. The Fleet policy sets a finite capability budget for each window. The prototype checks individual allocation results and reports failure, but does not reserve a worst-case set of resources at startup. It would be inappropriate to switch every window to this policy without testing that case under realistic simultaneous loads.

### What remains to be tested

Three investigations would materially change the decision about a default. First, execute real media transforms while other windows are active. Check the numerical output against the ordinary executable, count the backing units and establish the peak capability demand. A test that touches two range boundaries cannot substitute for a transform.

Second, identify the pages of other native allocations that are actually used. The present counters give an exact test for demand within a named interval. They do not report a working set for all of Blink. A wider experiment could start by classifying large anonymous requests by caller and first-write pattern. It should keep explicitly committed pools separate from mappings whose backing is always eager.

Third, evaluate a loader-level solution for writable data. A process can map a shared template until a relocation or program store requires a copy. The experiment above demonstrates one reflected write to a protected page. A general loader must handle a partial last file page, zero padding, relocation-time writes, the lifetime of templates and accesses during its own initialization. Bootstrapping its pager before normal component construction is the central engineering constraint.

The implementation therefore remains an opt-in experiment. The ordinary desktop seed and its loader keep their previous behavior. The result we can use now is specific and measurable. A set of large linked data structures accounted for a repeatable cost in every process. Giving those structures a valid virtual address while deferring the physical pages removed that cost in working desktop applications, and the positive controls quantified what happens when demand returns.

## 9. Reproducing and reviewing the work

The public lab contains the tracked scripts, the matched observations, the lifetime tables, the control transcripts and the images. It omits the raw virtual disks, compiler output, GN build tree and complete serial databases. An offline audit needs only Python and the published files. A guest reproduction needs the prepared local build tree documented in the intern guide.

```sh
ticket=$(echo ttmp/2026/12/19/GENODE-056--*)
python3 -B "$ticket/scripts/08-verify.py"
```

The verifier reconstructs the live and cumulative bytes, checks identities and tick totals, confirms the size of the identified grant and tests the membership of all three desktop checkpoints. The stopped set must be the intersection of the original and replacement sets. The first-frame set contains both Tasks epochs. Running this verification reproduces the numerical checks from the stored evidence. It does not independently recreate an absent guest.

For a new capture use `01-core.sh` and the private timing transformation in `02-clock.py`. Build the ordinary candidate with `05-build.sh paged56` and the positive control with `05-build.sh probe56 probe`. Run the existing guest replay through `03-run.sh` using the appropriate binary for each image. The no-grant-logging control uses `07-quiet.sh`. The repeated pair uses `12-repeat.sh`. The scripts expect fresh capture names and the staged outputs from GENODE-053 and GENODE-055. The guide and repository paths below identify those dependencies.

The serial logs also contain an existing libc warning about a failed `munmap` lookup. There were eight such messages in each of the first eager, paged and forced-control captures. Their presence in both configurations prevents assigning the warning to the new pager. The underlying mapping issue deserves separate work. The reported totals use the independent core grant and return records.

The most useful review starts with a single object. Find Relay epoch 2, object 6 in the two grant files. Compare the file headers and the rounded object sizes. Read the corresponding first-frame row in each NDJSON file and recompute the cumulative timing from the object intervals. Then inspect the forced-control transcript and the ordinary coverage counts. Each step answers a separate question about the same addresses.

## Sources and further reading

The primary sources for the measurements are the code and captures produced by the project. The links below identify the relevant implementation boundaries.

- [GENODE-056 experiment](https://github.com/wesen/sculpt-lab/tree/main/ttmp/2026/12/19/GENODE-056--measure-zeroing-and-defer-private-page-allocation-in-blink) contains the numbered scripts and compact evidence. The report uses `eager56`, `paged56`, `probe56`, `quiet56`, `paged56r` and `eager56r`.
- [From RAM grants to demand paging in a Blink window](https://github.com/wesen/sculpt-lab/blob/main/guides/56.md) is the implementation guide. [Running JavaScript heaps](https://github.com/wesen/sculpt-lab/blob/main/guides/55.md) documents the earlier isolate measurements.
- [Genode PC RAM allocation](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base/src/core/ram_dataspace_factory.cc), [PD accounts](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base/src/core/pd_session_component.cc) and [base-hw clearing](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base-hw/src/core/ram_dataspace_support.cc) define what is charged and when a fresh page is initialized.
- [The dynamic linker](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base/src/lib/ldso/include/file.h) defines the read-only mapping and private load operations. The configured libc path is in the local staged source `depot/cproc/src/libc/2026-10-27-a/src/lib/libc/file_operations.cc`.
- [Region map interface](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base/include/region_map/region_map.h), [core fault reflection](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base/src/core/include/region_map_component.h) and [the nested region test](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/base/src/test/rm_nested/main.cc) explain the mechanism used by the experiment.
- [The Blink table pager and guest controls](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/gems/experiments/blink/src/app/blink_window/table_pages.h) and [window integration](https://github.com/wesen/genode-sculpt/blob/7f7105d/repos/gems/experiments/blink/src/app/blink_window/main.cc) are the source changes at revision `7f7105d`.
- The local Chromium source file `build/blink/tree/third_party/ffmpeg/libavutil/tx_template.c` defines the transform table declarations and once-only initialization. The original link map is `GENODE-055/sources/local/native55.map`. The section names and sizes are checked by `04-link.py`.
- [First touch in Tap](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/first-touch) presents the matched windows, timing controls and repeated boot summaries. The colocated screenshot preserves the complete view for offline reading.
