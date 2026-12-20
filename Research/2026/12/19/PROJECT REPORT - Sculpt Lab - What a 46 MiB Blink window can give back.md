---
title: "What a 46 MiB Blink window can give back"
aliases: ["Sculpt Lab memory experiments", "Blink windows with slab libc"]
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, performance, memory, chromium, blink, v8]
tickets: [GENODE-049, GENODE-052, GENODE-053, GENODE-054, GENODE-055, GENODE-056, GENODE-057, GENODE-059]
---

# What a 46 MiB Blink window can give back

In four local boots, Desktop Notes displayed the same document. In every run V8 reported **1,688,584 bytes** of JavaScript heap in use. In two runs Genode charged the window **34,258,944 bytes** of RAM. In the other two it charged **25,313,280 bytes**. The difference was 8.53 MiB per window. We changed one service route in the desktop manager.

The route selects which C library the dynamic linker receives when the window asks for `libc.lib.so`. Both builds ran the same Blink executable. Both continued to give each application a separate JavaScript service and a separate graphical process. Both used the same graphics buffers. The result gives us a way to answer a question that a heap profiler alone cannot settle. How much of the cost of an independent browser window can we remove while keeping that window open?

> [!summary] What eight boots on two hosts established
> On the Intel host, across Relay, Desktop Notes, Tasks, Notebook, Files and Monitor, the mean charge fell from **279.24 to 225.19 MiB**. The two pairwise differences were **53.25 and 54.84 MiB**. That is an average reduction of **19.4%** for the six views and **16.6%** for the fourteen measured Fleet children. The two comparisons after closing and reopening Tasks gave nearly the same result. On the AMD host the reductions for the six open windows were **53.75 and 56.04 MiB**.
>
> The experiment establishes the benefit of one particular libc build in this workload. It leaves open how much more we can save, whether the change helps interactive speed and how the alternative behaves over a full working day.

The 46 MiB in the title is the approximate mean cost of a view in our fine-grained memory experiment. The first run measured 46.14 MiB. The controls in the new comparison averaged 46.54 MiB. The applications differ substantially in size. The smaller value for Desktop Notes and the larger value for Relay tell us more about the system than an average taken alone.

![Atlas displaying the six applications in the first slab boot. Monitor shows 14 Fleet children, 272.7 MiB and 1,827 capabilities.](_assets/GENODE-059-allocator-desktop.png)

*The first slab boot, immediately after the Full checkpoint. The two measurements in the foreground provide a useful cross-check. The recorder found 226.95 MiB in windows and 45.76 MiB in workers. The sum rounds to the 272.7 MiB shown in Monitor. The corresponding capability counts were 1,207 and 620.*

## 1. What a window costs in Sculpt Lab

Sculpt Lab runs a Genode desktop on the x86-64 PC version of the base-hw kernel. Atlas draws the desktop and its window controls using Blink. Fleet manages the applications we launch in that desktop. A program such as Desktop Notes has two processes. The worker runs application JavaScript in a standalone V8 isolate and owns service state. The view runs the document, its JavaScript and the Blink rendering code. Each process has an independent address space and a separate resource account.

The isolation is an explicit part of the experiment. We want to close a window or replace a service without terminating every other application. We also want to see how much each application costs. Those requirements make the cost of initializing a fresh process important. A small document can have a small heap and still require a complete runtime in its protection domain.

```mermaid
flowchart TD
    S["Sculpt on base-hw"] --> A["Atlas desktop shell"]
    S --> M["Fleet manager and child reports"]
    M --> B["Six Blink views"]
    M --> W["Six application workers"]
    M --> H["Indexer and Vault"]
    B --> N["desktop_notes_ui · Blink and V8"]
    W --> D["desktop_notes · standalone V8"]
    N <-->|"Application requests and state"| D
    N --> G["GUI session and presented pixels"]
    A --> G
    B --> R["Six view RAM accounts"]
    W --> T["Eight worker RAM accounts"]
    H --> T
```

The diagram singles out one pair within the two groups of six. In the recorder the worker is `desktop_notes` and the view is `desktop_notes_ui`. The other five applications follow the same naming rule. Indexer and Vault run without application windows. The desktop also contains a manager, Atlas, GUI services, ROM providers, storage, drivers and the kernel. None of those charges appears in the sum over the fourteen children. The Atlas window count in the screenshot and the number of Blink processes in our sample answer different questions.

We use the word **charge** for the RAM Genode reports as used by a protection domain. In the component we read `env.pd().stats().ram.used.value`. In a parent snapshot we read the child's reported used RAM. The manager can assign a much larger quota. In this boot image the manager calls `component(true,704,2048)` for a view, providing a RAM budget of 704 MiB and a capability budget of 2,048. Neither figure is the amount the window has consumed.

A capability is a reference through which a component can exercise authority over an object. A Genode RAM dataspace is one example of such an object. Splitting one allocation into many dataspaces can reduce wasted bytes and increase the number of capabilities the component must hold. The two budgets matter independently. A process can exhaust one while still having ample room in the other.

### Six measurements of memory

A byte can appear in several reports. Suppose V8 places a small object on a page obtained through an allocator. The object contributes to a V8 statistic. The allocator counts space for that object and potentially other objects. Genode charges a backing allocation. A processor can set an accessed bit on a translation that maps the page. QEMU holds guest memory in a host process. Adding these counts would count some of the same storage several times.

| Measurement | Unit and source | Question it answers |
|---|---|---|
| Address reservation | Bytes in a region map or allocator range | Which addresses must remain available for future use? |
| Backing | Bytes of RAM dataspaces supplied to a range | How much storage has the owner obtained so far? |
| Domain charge | Bytes of RAM used in the Genode PD report | How much of this child's budget is in use, including costs outside the heap? |
| V8 heap | `used_heap_size`, `total_heap_size` and `total_physical_size` | How much space does the isolate report as used, acquired or physically provisioned according to V8? |
| Page activity | Counts of present, accessed and dirty translations in the guest | Which translations show evidence of access over a particular interval? |
| Host residency | RSS of the QEMU process | How much of the virtual machine process is resident in the host at the sample time? |

An ordinary RAM dataspace on the tested kernel obtains backing when it is created. A client can attach it later. The first access can therefore cause a mapping fault after the charge has already been incurred. A managed region map gives us another option. Its owner can reserve a range and supply backing for parts of it later. This distinction determines whether deferring access can save RAM.

A shared ROM mapping introduces a further difference. A view can execute a page whose storage was supplied by a service elsewhere in the system. A scan of that view's translations can find the page. Its presence does not establish that the view paid for a private copy. Conversely, a domain can still be paying for a RAM dataspace it has stopped accessing. Use the resource report to measure the domain charge.

### An example where the accounting boundary changes the answer

An earlier build packaged Atlas and the application renderer as two large executables. The ROM trace found a 135,288,688-byte desktop binary and a 135,300,976-byte application binary. After consolidation a single 135,378,800-byte object reached seven simultaneous references. In one matched comparison, guest drive reads fell from 365,257,728 to 229,901,312 bytes. The difference is about 129.09 MiB. The charge summed over the Fleet children changed very little.

The result is coherent. The change removed duplicate delivery and storage of executable code. The per-window accounts still included independent writable state. The relevant evidence was the ROM object identity, reference count and drive traffic. Looking only at the children would have hidden most of that improvement. Counting the full Blink binary once per process would have overstated the opportunity for another improvement of the same kind.

## 2. How the measurement reaches SQLite

The most important requirement for a measurement of a graphical application is that the application has actually displayed its interface. A sample taken as soon as the isolate exists excludes document creation, JavaScript initialization, layout and the first paint. A sample taken during startup can also include temporary allocations that disappear quickly. We retain the initial presentation and later samples separately.

The window's entry point in `blink/src/app/blink_window/main.cc` states the threading rule directly.

> One Genode application per Blink document. All calls into the renderer run on the libc component entrypoint that created the V8 context.

The view follows that rule when it reads heap statistics. The renderer finds the main-world script state of the current frame, checks the context and enters its scope. It calls `GetHeapStatistics` on that isolate. A small structure carries plain values back across the C interface. The helper in `services/include/fleet_heap_sample.h` records the following fields.

```cpp
Statistics s;
vm->GetHeapStatistics(&s);
*this = {s.used_heap_size(), s.total_heap_size(), s.total_physical_size(),
         s.external_memory(), s.malloced_memory(), s.total_heap_size_executable(),
         s.heap_size_limit(), s.number_of_native_contexts()};
```

These are isolate-wide counters at the instant of the call. The field called `native` in the recorder comes from `malloced_memory()`. Treating it as the native heap of the entire Blink process would exclude allocations made by other clients. The `physical` field carries V8's own estimate. The `used` field can include objects awaiting collection. A count of reachable JavaScript objects would require a different measurement.

The Studio timer takes a window sample after four eligible pulses, nominally one second. The check requires a presented frame. The native diagnostic records the Chromium pool, direct mappings, libc capacity and table pager counters before it emits the corresponding `JSHEAP` line. Component work and serial output both take time. Fleet's parent report is acquired independently through an operator call. A defensible comparison preserves the order and age of the observations.

```mermaid
flowchart LR
    E["Launch and frame events"] --> L["fleet_launch"]
    J["JSHEAP samples"] --> H["fleet_heap"]
    L --> R["fleet_heap_ready"]
    H --> R
    P["Parent inspect request"] --> S["fleet_samples and fleet_children"]
    S --> C["Select child and launch epoch"]
    R --> C
    C --> X["Last eligible sample before inspect began"]
    X --> Y["Charge, caps, heap counters and sample age"]
    K["Preceding counters from the same component"] --> Y
```

The SQL view `fleet_heap_ready` assigns a sample to a launch using its child name and time interval. A worker must have become ready. A view must also have presented a frame and passed its application-ready event when one is available. A retirement ends the interval. The distinction matters because we deliberately start Tasks twice under the same name.

For a given parent snapshot, the final selection used by the comparison script is small. The question marks are bound to the exact child name, the launch epoch in the parent report and the start time of the inspection.

```sql
SELECT * FROM fleet_heap_ready
WHERE child = ? AND epoch = ? AND phase = 'window'
  AND us <= ?
ORDER BY event_id DESC
LIMIT 1
```

A selection by name alone would let the previous Tasks process supply statistics for a replacement that had yet to render. A nearest-time join could use an observation that happened after the inspection. The export retains `age_us` and both readings of the charge so that the size of the discrepancy can be inspected.

In the earlier control, Relay reported 61,607,936 bytes from inside its window. The parent reported 62,132,224 bytes at the next checkpoint. The last eligible heap sample preceded the start of inspection by 847,662 microseconds. That is a 512 KiB difference between legitimate readings. We use the parent for totals and the nearest preceding window for allocation details. We do not force the two readings to agree.

## 3. Which costs have already been removed?

A proposed optimization has to start with the image being measured. Several of the largest historical costs are absent from the 46 MiB build. The following results come from distinct experiments. Each comparison answers a specific question about one generation of the desktop. Adding their savings together would count interactions between the experiments several times.

### Reserving executable addresses for V8

The first large opportunity came from a 64 MiB request per view. Tracing the request back through the Chromium page allocator identified the V8 code range. V8 needs a suitable interval in which it can place generated machine code. Reserving that interval fixes the addresses that may be used as code is generated. The initial workload needs executable storage for only a small part of the interval.

On the original path the reservation passed through a mapping implementation that obtained backing eagerly. The native implementation gives the range its own region map. It records the access mode of each 4 KiB page. It allocates a RAM dataspace for a 256 KiB block when a page in that block needs backing. A page can be detached independently. Once the last live page of a block is gone, the owner can release the dataspace.

```mermaid
flowchart TD
    V["V8 reserves a 64 MiB code interval"] --> R["Managed region map at the chosen addresses"]
    R --> P["V8 requests access to a page"]
    P --> Q{"Does the 256 KiB block have backing?"}
    Q -->|No| D["Allocate one RAM dataspace"]
    Q -->|Yes| A["Attach the requested 4 KiB slice"]
    D --> A
    A --> M["Record access rights and live page count"]
    M --> F["Client releases a page"]
    F --> E{"Last live page in this block?"}
    E -->|Yes| U["Return backing and its capability"]
    E -->|No| K["Keep backing for the remaining pages"]
```

At the measured six-window checkpoint the reserved intervals totaled 384 MiB. Ten backed blocks consumed 2,560 KiB. Of that capacity, 2,480 KiB was accessible to the clients. Three distinct quantities are visible here. The address commitment is large, the backing charge is small and the difference between backing and accessible bytes is 80 KiB.

| GENODE-052, Full | Six views, MiB | Eight workers, MiB | Sum, MiB |
|---|---:|---:|---:|
| Eager code range | 845.46 | 254.79 | 1,100.25 |
| Sparse code range | 469.01 | 254.79 | 723.80 |

The whole-view charge fell by 376.45 MiB. The isolated range arithmetic would predict a reduction of 381.5 MiB if every other component of the charge stayed fixed. That difference illustrates the need to check the whole process. The new implementation has metadata and mappings of its own. Other allocations can also move between runs. These measurements do not identify a unique cause for each of the remaining five MiB.

The new libc comparison already uses sparse code backing on both sides. The sum for all six windows was between 2.50 and 2.75 MiB in the four local boots. There is no second 384 MiB saving available from this reservation in those boots.

### Keeping immutable data in shared storage

The worker originally copied a 10,717,680-byte ICU data file into a private array. Domain usage rose by 16,842,752 bytes at that step. The request size, the allocator's acquired capacity and the domain charge need not match. The replacement maps the packaged file read-only through the ROM-backed file system and keeps the mapping for the lifetime required by ICU. The measured increment fell to 8,192 bytes. A number-formatting test using German locale data checked that the runtime could actually use the mapping.

The executable layout produced a similar effect for a different reason. The compiler emits unwind records describing how to recover a caller's state during exception propagation. The records in `.eh_frame` describe the code linked into the program. Their size has little dependence on how many lines of JavaScript happen to be on the screen.

In the earlier layout the loader copied these records along with writable data. Moving the immutable tables into the read-only load required checking dynamic relocation destinations and the final program headers. The worker test also threw a library exception and checked that a local object's destructor ran. The page-rounded writable load fell by 10,440,704 bytes per window and 851,968 bytes per worker. Across six windows and eight workers those deltas amount to 66.24 MiB of private segment capacity.

Both changes preserve access to the original data. Both depend on its lifetime and mutability. A raw count of bytes in a file says little about how much a second reader will cost. The next useful question is which component supplies the bytes and whether the client needs a writable copy.

### Charging a worker before it executes JavaScript

The standalone service supplied a useful controlled experiment because it has no DOM, layout engine or graphical surface. The embedder could record RAM at component entry, during initialization and after the common service script had executed. In GENODE-054 we rebuilt two versions of the same libc source and selected one of them for the worker.

| Worker checkpoint | jemalloc charge, bytes | Slab charge, bytes | V8 used heap, bytes |
|---|---:|---:|---:|
| Component entry | 13,099,008 | 2,387,968 | No isolate yet |
| Common bootstrap evaluated | 15,532,032 | 5,812,224 | 418,240 in each |

The difference at entry precedes JavaScript execution. A change to the application script could never have removed that initial difference. After bootstrap the gap narrows because the two allocators acquire more memory at different times. The final row is an intermediate observation during worker startup. Fleet's running-service report supplies a separate test of the eventual outcome.

At Full the eight workers consumed 119.91 MiB with the control and 45.76 MiB with the alternative. The deployed Fleet worker configuration now uses the slab library. In the new four-boot experiment the workers remained on that library throughout. The worker result prompted a related question about the views, which still loaded the ordinary libc.

### Postponing the first allocation of unused data

The renderer used by all six views also carried zero-initialized FFmpeg tables. The linker placed the selected tables into a page-aligned interval of 4,132,864 bytes per process. That is 1,009 base pages. Although the file need not store four MiB of zeros, an ordinary writable load can still cause the loader to acquire backing and clear it.

The experiment moved the range outside the ordinary writable load and installed a managed region map at the addresses the code expects. Its handler supplies a page on first access. A diagnostic program deliberately read and wrote the interval to verify that the handler could supply storage. The six application windows in the ordinary replay requested no pages from this interval. Under that workload the pager had no table data to populate.

The two measured pairs reduced total window charge by 22.80 and 25.31 MiB. The page-rounded writable segments predicted a reduction of 23.55 MiB across the six views. The fact that one total exceeds that value is a useful warning about attribution. We have strong evidence that the ordinary workload left these tables untouched. The exact change in every other allocation is less certain.

A video workload could produce a different result. The technique works well when a known interval has little demand. A program that touches every page would still require the data and would additionally pay to handle the faults. That makes the choice of region important.

## 4. What remained in a running view

Once these mechanisms are understood, it is easier to read a native allocation report. The most detailed earlier inventory came from `native55`. This build used a core that recorded individual grants and returns. It predates the table pager and the fine-grained pool used in the new comparison. Its value is that it exposes the origins of several charges that occur outside the JavaScript heap.

The analysis matched RAM grants to a child name, a launch epoch and a dataspace identifier. A grant is outstanding at a sample when it has already been issued and its return has yet to occur. The loader's early grants were compared with the rounded writable program headers of the renderer and six direct dependencies. The private raster was matched by size. The remaining classifications came from the Chromium pool, the mapping probe and libc statistics.

| Six running windows in `native55` | MiB | How to interpret the number |
|---|---:|---|
| Writable executable and library loads | 69.94 | Program headers, checked against the initial grants |
| libc mapped plus retained capacity | 75.00 | Allocator estimate, including space available for reuse |
| Chromium PartitionAlloc backing | 47.00 | RAM blocks supplied to the pool |
| Direct anonymous mappings | 46.23 | Extents tracked by the mapping probe |
| Private painting surfaces | 16.66 | Rounded size of one private raster per view |
| Sparse V8 code backing | 2.50 | Blocks already obtained for code ranges |
| Residual against the domain reports | 53.97 | Computed difference left after the preceding classifications |
| **Total domain charge** | **311.30** | Sum of the six component readings |

The values above are rounded independently. Two additional observations help interpret them. The six V8 isolates reported 18.15 MiB of used heap. jemalloc reported 10.82 MiB of allocated objects. Both describe use of storage that the inventory is already trying to classify. Adding either row to the domain total would be an accounting error.

The outstanding grant total was 307.54 MiB. That number offers an independent check on the scale of the domain readings. The gap of roughly 3.76 MiB between grants and domain readings has a different meaning from the 53.97 MiB classification residual. The former compares two accounting mechanisms. The latter says how much the proposed attribution leaves unexplained. Neither identifies disposable memory.

The 53.97 MiB residual also happens to be close to the 54.05 MiB difference in the new libc experiment. This numerical resemblance is incidental. The older inventory explicitly includes the libc capacity estimate. Changing libc can change that entry and the writable load. The two experiments use different renderer layouts and sample different boots. We have no justification for deleting the residual from a current budget.

### Capacity inside jemalloc

The measured jemalloc configuration exported `malloc_conf` with `narenas:1,tcache:false`. This already limits the number of arenas and disables the thread cache. The comparison therefore asks what we can gain beyond that tuning.

The helper `capacity_sample` looks up `mallctl`, refreshes jemalloc's statistics epoch and reads four quantities. The event calls the last field `reserved`. The code obtains it by querying `stats.retained`. That distinction matters when comparing the event to a virtual range reservation.

| Field in the event | jemalloc statistic | What it describes |
|---|---|---|
| `allocated` | `stats.allocated` | Bytes the allocator reports allocated to its clients |
| `active` | `stats.active` | Pages active on behalf of allocations, including unused space within those pages |
| `mapped` | `stats.mapped` | Mapped capacity under jemalloc's definition |
| `reserved` | `stats.retained` | Extents retained for later use, separately reported from mapped capacity |

In the original `fine59` run these fields summed across the windows to 11.40, 13.23, 51.03 and 23.97 MiB respectively. The last two sum to 75 MiB. A straightforward calculation produces 63.60 MiB between that capacity estimate and the allocated count. It would be tempting to report a possible saving of 63.60 MiB.

An alternative allocator still needs storage for live objects, alignment, metadata, partial blocks and later requests. A change of library can also alter the writable load and the sequence of subsequent allocations. Finally, the amount of allocator-managed address space that has backing depends on the port. A difference between two allocator statistics gives us a reason to run a controlled experiment. It supplies no estimate of the final saving on its own.

## 5. Changing the library under the same Blink executable

The earlier GENODE-055 comparison supplied the prediction for this experiment. The six views in `apps55` consumed 306.50 MiB. With a different library route in `view55` they consumed 253.13 MiB. Meanwhile the aggregate used V8 heap rose slightly, from 17.62 to 18.01 MiB. This was a large enough difference to test again after the changes to the renderer's memory layout.

The new experiment starts from the saved `fine59.img` boot disk. It includes sparse V8 code, deferred table backing, a native PartitionAlloc pool with 128 KiB backing units and private painting surfaces. It omits the separate experimental V8 data allocator, the automatic pressure trigger and the page-activity observer. The controls and candidates therefore have the same code for those mechanisms. This is a research image with a smaller allocation unit than the general desktop default.

### How the route selects an implementation

The Genode loader requests shared libraries by name through the ROM service. Fleet's manager generates the routes for each child. Workers already request the alternative library through a route that resolves the usual libc name to `worker_libc.lib.so`. We added the same route inside the UI branch of a private copy of the manager.

```js
if (ui) {
    route('ROM | label: libc.lib.so', 'parent | label: worker_libc.lib.so')
    // The existing document, GUI and application routes follow.
}
```

The renderer receives its normal library name. Its parent determines which ROM object satisfies the request. The change affects the six Fleet views. Atlas is started outside this branch. The workers already had their own route and continue to use it. This experiment changes the allocation library while preserving the process boundaries, application packages and rendering code.

The comparison script extracts the actual manager and libraries from the saved disk. It checks the renderer with `cmp` against the recorded binary, checks that the new manager has exactly the added route and constructs a second boot image. The original manager has one such route and the candidate has two. The extracted renderer's SHA-256 begins `a858ef83d3bb4717`. The compact export carries the full digests of the renderer, both libraries and the manager before and after the edit. A later rebuild of the developer's depot cannot silently substitute a different reference binary for that comparison.

### What differs in the two libraries

The ordinary cproc libc links jemalloc. The private worker build uses an implementation already present in the same libc source tree. Omitting `libc-jemalloc` lets the weak `malloc` and `free` definitions in `src/lib/libc/malloc.cc` supply the allocation interface. The worker patch also removes the code that saves, resets and imports jemalloc state for cloning. This build was prepared for independently launched components. The replay exercises no fork or process-cloning workload.

The alternative uses power-of-two slab classes from 32 through 2,048 bytes. It reserves room for an allocation's metadata and alignment before selecting a class. Larger requests go to the backing allocator. A mutex guards the allocation path. The following abbreviated pseudocode shows why individual request sizes matter.

```text
room = size_of_metadata + alignment - 1
required = requested_bytes + room
class = smallest available power of two at least as large as required

if a slab class fits:
    block = take one slot from that class
else:
    block = request required bytes from the backing allocator

pointer = align the payload inside block
store required size and the offset from block immediately before pointer
return pointer
```

On this x86-64 build the two size fields occupy 16 bytes and the default alignment is 16. A request for 100 bytes therefore needs room for 131 bytes under this rule. It selects the 256-byte class. A request for 97 bytes needs 128 and fits the 128-byte class. An allocator that is economical at process entry can incur significant rounding costs for a different mix of objects. The mutex can also matter when several threads allocate concurrently. The small desktop replay cannot settle either issue for a larger application.

The binary itself accounts for part of the saving. The ELF program header for a writable load has a memory size that can exceed the bytes stored in the file. To estimate the private capacity requested by the loader, we read the memory size and round up to the 4 KiB page size used here. We checked the actual libraries from the control image, which already contains both versions.

| Property | Ordinary libc | Worker libc |
|---|---:|---:|
| Dynamic `malloc` binding | GLOBAL | WEAK |
| Writable `PT_LOAD.p_memsz`, bytes | 2,609,680 | 381,608 |
| Page-rounded writable load, bytes | 2,613,248 | 385,024 |
| Page-rounded writable load, pages | 638 | 94 |

The difference is 544 pages, or **2.125 MiB per view**. The symbol table in the ordinary library contains `je_extents_rtree`, an object of size `0x200050`, or 2,097,232 bytes. This extent lookup structure accounts for much of the larger static allocation. Its bytes are already included in the writable segment. They must be counted only once.

If each of the six loads receives the usual private backing, segment geometry alone predicts **12.75 MiB** less capacity. The measured difference for all six views is 54.05 MiB. About 41.30 MiB of that difference remains after the static estimate. We lack a matched lifetime trace for every slab block and jemalloc extent in these four boots. Assigning the entire remainder to fragmentation, or even to a particular allocator operation, would go beyond the evidence.

### Experimental order and checkpoints

Each trial boots a separate copy-on-write overlay in QEMU/KVM. We use two virtual CPUs, 12,288 MiB of guest RAM supplied through a memfd backend, the same Q35 machine configuration and a 1920 × 1080 software display. The Relay bridge runs in fixture mode. No live model request or provider credential is needed. The operating system and applications execute in the guest. The host-side driver installs the packages, sends input and reads the guest's reports.

The trials run sequentially. The order is slab, jemalloc, jemalloc, slab. Each library occupies the same mean position in the sequence. An additive drift linear in run order would therefore cancel in the difference of means. Cache effects, changes in CPU frequency, background activity and nonlinear drift can remain. There are two boots of each configuration on each machine. Six windows in one boot share a scheduler and a workload. Treating them as six independent replications would exaggerate the amount of evidence.

The driver waits for application readiness, types a character into Desktop Notes and uses the pointer to exercise the note interface. It compares designated screen regions to detect visual changes. It then brings up the rest of the fixture. The three principal checkpoints use the same ten-second observation interval inherited from the Fleet replay. This spans ten nominal heap sample periods and multiple timer-driven presentations. The interval is a sampling convention. It provides no guarantee that memory has reached an equilibrium.

| Checkpoint | Application state | Expected children |
|---|---|---:|
| Full | Initial six displayed applications after opening Monitor | 6 views and 8 workers |
| Held | Original Tasks worker and view have exited and the interval has elapsed | 5 views and 7 workers |
| Repeat | Tasks has launched again, presented a frame and completed the interval | 6 views and 8 workers |

### The local four-boot result

The first question is whether the effect remains visible on the complete desktop after a change in run order. The second is whether it survives closing a program and launching a replacement. The table reports only the sum of the view charges. The final two columns come from the earlier of the three checkpoints, Full.

| Boot in execution order | Full, MiB | Held, MiB | Repeat, MiB | View capabilities | Used V8 heap, MiB |
|---|---:|---:|---:|---:|---:|
| `slab59a` | 226.95 | 185.64 | 221.74 | 1,207 | 17.83 |
| `jem59a` | 280.20 | 230.96 | 276.72 | 1,172 | 17.83 |
| `jem59b` | 278.27 | 231.28 | 277.12 | 1,169 | 18.05 |
| `slab59b` | 223.43 | 186.26 | 224.11 | 1,197 | 17.96 |

Subtracting slab from jemalloc within each pair gives 53.25 and 54.84 MiB at Full. The comparisons at Repeat give 54.98 and 53.01 MiB. At Held the differences are 45.32 and 45.02 MiB, with one fewer graphical process. Both Full comparisons show an increase in capability use with slab, by 35 and 28 respectively. The headline RAM improvement has a resource cost.

![Mean RAM for each of the six views under the two library routes, with absolute reductions.](_assets/GENODE-059-allocator-views.png)

*Each line compares the two means for the same application in the local boots. Desktop Notes has the smallest absolute charge. Files shows the largest absolute reduction, about 10.11 MiB. The endpoints describe charged RAM and the right column gives their difference.*

At Full the eight workers consumed exactly 45.7578125 MiB and 620 capabilities in every local boot. Adding the unchanged workers changes the denominator. The mean falls from 325.00 to 270.95 MiB for the measured children. A statement that the entire operating system became 19.4% smaller would require a different measurement.

We can test several explanations by comparing the counters whose owners are unchanged. The values below are means of the six-window sums in each pair of local boots. A row describes one measurement. Rows can overlap.

| Measurement at Full | jemalloc, MiB | Slab, MiB |
|---|---:|---:|
| Parent charge | 279.24 | 225.19 |
| Last eligible component charge | 279.30 | 225.19 |
| V8 heap in use | 17.94 | 17.89 |
| V8 total heap | 32.15 | 31.90 |
| V8 physical estimate | 30.55 | 31.25 |
| PartitionAlloc backing | 40.06 | 40.06 |
| Direct anonymous extents | 45.73 | 45.85 |
| Code backing | 2.50 | 2.75 |
| Backing supplied for the six FFmpeg tables | 0.00 | 0.00 |

The used JavaScript heap changed by about 45 KiB across the six views on average. The physical estimate rose with slab. The pool backing was identical within each pair. Direct anonymous extents and code backing changed slightly in the opposite direction from the large drop in the charge. This is considerably stronger evidence for the library route than the observation that JavaScript occupies a small part of a process.

The alternative library does not expose jemalloc's `mallctl` interface. The guest reports `ctl=0` and zero placeholders. The export stores a null for that statistics group. Treating those fields as measured zeros would suggest that the new library served no allocations at all.

### Desktop Notes as a controlled example

The most instructive application was also the smallest. Both boots of each library gave exactly the same parent charge for Desktop Notes. Across the four boots the counters for its isolate, native pool, direct extents and code backing also matched byte for byte at Full.

| Desktop Notes view | jemalloc, bytes | Slab, bytes |
|---|---:|---:|
| Domain charge | 34,258,944 | 25,313,280 |
| Used JavaScript heap | 1,688,584 | 1,688,584 |
| Total JavaScript heap | 2,883,584 | 2,883,584 |
| V8 physical estimate | 2,629,632 | 2,629,632 |
| PartitionAlloc backing | 2,359,296 | 2,359,296 |
| Direct anonymous extents | 5,373,952 | 5,373,952 |
| Sparse code backing | 0 | 0 |

The difference in charge is 8,945,664 bytes, or 2,184 pages. Of these, 544 pages correspond to the estimated reduction in the writable library segment. That leaves 1,640 pages, or 6.40625 MiB, to explain in a detailed allocation trace. The ordinary library reported 1,735,584 bytes allocated to clients and 10.5 MiB of mapped plus retained capacity. These observations make different dynamic allocation costs plausible. They do not split the 1,640 pages among allocator metadata, live objects, free slots and other effects of loading the new library.

The remaining 24.14 MiB is a real charge on this workload. It still includes private native state and a graphical surface. The fact that the used heap is only 1.61 MiB says nothing by itself about how close the whole process could get to that number.

## 6. Repeating the experiment on a second host

A smaller charge is useful only if the desktop still performs its work at an acceptable speed. The local tests gave inconsistent timing results. To distinguish repeatable memory effects from timing effects, we took the same pair of images to a second KVM host over Tailscale.

The first machine has an Intel Core i7-1165G7. The second, `uu`, has an AMD Ryzen 9 3950X and 32 logical CPUs. At the initial check the latter had about 57 GiB of available RAM and a one-minute load average of 0.04. It appeared to be a promising machine for this test.

The second host had KVM access and no installed QEMU executable. We staged the local QEMU 8.2.2 binary, its dependencies, firmware and the fixture tools in a temporary directory. The transferred disks passed SHA-256 checks. The generated Desktop Notes service contained an absolute import path. We changed that path in the staged source and compared the resulting 8,776-byte application package with the local one. They were identical. For saved screenshots the second host used Pillow in place of the missing ImageMagick command. A round-trip check gave identical decoded pixels. Both hosts used the existing Pillow region comparison for the timed input probes.

Two preliminary attempts ended while installing a package or saving an image. A subsequent launcher also found the preceding recorder's lock held and exited before creating the next guest. We waited for the recorder lock and resumed. The table includes the four completed replays on each machine, in their actual order. The interruption between the first and second completed AMD runs further limits the interpretation of time trends.

### Testing the memory result

The second host changed several factors, including processor, host kernel environment and competing work. We retained the QEMU machine configuration, with `-cpu host` exposing the processor on each machine. For this reason the primary comparison is between the two library routes within each host. Consistency across hosts is a separate observation.

| Host and pair | jemalloc Full, MiB | Slab Full, MiB | Saved at Full, MiB | Saved at Repeat, MiB | Extra view capabilities at Full |
|---|---:|---:|---:|---:|---:|
| Intel, first pair | 280.20 | 226.95 | 53.25 | 54.98 | 35 |
| Intel, reversed pair | 278.27 | 223.43 | 54.84 | 53.01 | 28 |
| AMD, first pair | 277.47 | 223.71 | 53.75 | 56.57 | 31 |
| AMD, reversed pair | 277.79 | 221.75 | 56.04 | 56.66 | 25 |

The mean Full reduction on the AMD host was 54.90 MiB. The two pairs after replacement each showed a reduction above 56 MiB. The used V8 heap across the six views ranged from 17.62 to 17.81 MiB on that host. The worker sum stayed near 45.76 MiB, with one reading 16 KiB higher. Changing host left the large difference in the graphical processes intact.

QEMU's own RSS provides a separate check at the host boundary. We used the last host sample before Full. The two local differences in RSS were about 51 and 52 MiB. The two AMD differences were about 48 and 53 MiB. That direction agrees with the guest. The host readings include the rest of the machine and QEMU itself. The host sample in these eight trials precedes inspection by between 59 and 885 milliseconds. We do not assign every host page to a guest process on the basis of this comparison.

### Testing the premise that the second machine was quiet

The recorder samples Linux scheduling counters along with the serial stream. The CPU pressure measurement uses the change in the host's `some` total from `/proc/pressure/cpu` divided by the elapsed sample interval in microseconds. It estimates the fraction of time when at least one runnable task was waiting for a CPU anywhere on that host. The thread wait measure adds the second field of each live QEMU thread's `schedstat`. The difference between observations approximates accumulated runnable delay for those threads. Threads that exit between samples can disappear from the sum.

The first-frame statistic comes from `fleet_launch.frame_us`. For each launch it measures recorder time from the first event of that launch to the first recorded presentation. The value reported here is the median over the six original application launches in a boot. The replacement Tasks process is excluded. This summarizes six different programs. It cannot be interpreted as a median over repeated launches of one program.

| Boot | First-frame median, s | QEMU CPU time to sample, s | QEMU runnable delay, s | Host CPU pressure |
|---|---:|---:|---:|---:|
| `slab59a` | 1.366 | 44.47 | 0.671 | 3.74% |
| `jem59a` | 1.672 | 44.11 | 1.735 | 6.96% |
| `jem59b` | 1.564 | 48.62 | 3.687 | 11.47% |
| `slab59b` | 2.612 | 54.77 | 2.669 | 8.92% |
| `uuslab59d` | 0.890 | 30.76 | 0.004 | 0.08% |
| `uujem59d` | 2.320 | 75.34 | 1.037 | 0.73% |
| `uujem59b` | 2.705 | 79.67 | 1.248 | 0.71% |
| `uuslab59b` | 2.994 | 84.61 | 1.791 | 1.23% |

QEMU CPU time includes execution in the guest. The recorder subtracts guest ticks from user time before recording separate user and guest fields. Summing its three CPU fields therefore counts guest time once. The interval starts at the first available host sample and ends at the last sample before Full. It includes startup, installation, scripted waits, application activity and interaction. It cannot be read as pure allocator CPU time.

The first AMD boot was genuinely quiet by these measurements. QEMU accumulated approximately four milliseconds of runnable delay. By the last boot the one-minute load average had risen to 24.46. CPU pressure stayed below the local values, yet the same slab image accumulated more than twice as much CPU time as it had in the first boot. A change in scheduler wait alone cannot account for that increase in executing time. Host load, frequency, work done by the guest and contention for shared hardware resources remain possible contributors. The measurements do not distinguish them.

The direction of the first-frame comparison reverses within each host. In each first pair slab is faster. In each second pair it is slower. The input checks confirm that visible pixels changed in the selected regions. Each guest supplies only one keyboard observation and one pointer observation, and the host must capture and compare frames. These tests have insufficient repetitions and temporal resolution for a general claim about input latency.

The practical result is a repeatable reduction in charged RAM with an unresolved cost in execution time. A useful next performance experiment would repeat a fixed interaction sequence within each application, interleave library configurations under comparable host load and retain separate distributions for launch, paint and input. The present data support keeping the alternative selectable for research.

## 7. Reclaiming memory while an application remains open

Choosing a library at launch changes the resources acquired by a new process. Reclaiming storage from a process that is already running requires more information. The owner must know which bytes can be discarded, which must remain accessible and which other allocations share a backing unit.

### What the hardware can tell us

The optional base-hw observer scans the page tables of a selected protection domain. On this x86-64 build a present translation has a valid mapping. An accessed bit records use of a translation, which can include an instruction fetch. A dirty bit records a write. The observer can clear activity flags and inspect them again after an interval. A scan takes time, so two pages in the same report need not have exactly the same observation boundary.

We checked the mechanism with a small fixture. It touched one page by reading, one by writing and left a third untouched. After the observer reset the flags, another write set them again. The original diagnostic printed the low bits as follows.

```text
ADTEST before=0 read=3 write=7 third=0 quiet=1 again=7
```

The values encode present, accessed and dirty in bits zero through two. A quiet page can remain present with a value of 1. A page with value 7 has all three flags set. In particular, the reset left the translation present. The observer did not obtain a memory saving by clearing these bits.

| Relay in `access57` | Present pages | Accessed | Dirty |
|---|---:|---:|---:|
| Initial sweep | 23,023 | 21,283 | 12,600 |
| Following interval | 23,037 | 4,850 | 1,619 |
| Of which, raster in that interval | 1,266 | 1,266 | 1,266 |
| Of which, direct anonymous mappings | 2,288 | 256 | 74 |

The two full sweeps have almost identical present counts. Activity differs markedly. In the following interval 4,850 accessed pages correspond to about 18.95 MiB of virtual mappings. These pages can include shared executable code. The count is specific to Relay and to that interval. Subtracting it from a private domain charge, or extrapolating from it to all six windows, would mix different populations.

The scan itself also costs CPU time. Skipping adjacent invalid directory entries reduced the median summary duration from 49.34 to 5.63 milliseconds over twelve summaries per image. The detailed Relay observation still took about 302 milliseconds with output. The production of a large diagnostic record can cost far more than the page walk. We kept this observer out of all eight library comparisons.

### A surface that is quiet and a surface that is frequently rewritten

The same activity experiment makes the graphics cost concrete. A 1,440 × 900 raster with four bytes per pixel occupies 5,184,000 bytes. It spans 1,266 pages including the partly used last page. Relay dirtied every one of them in the second interval. Those pages alone accounted for about 78% of that interval's dirty translations. The original Tasks surface had 600 pages and zero recorded accesses during its corresponding second interval.

The difference suggests two separate engineering questions. Can we avoid rewriting unchanged parts of the Relay surface? Can the owner of a dormant surface agree to regenerate its contents later? The former could reduce CPU time and memory traffic with no effect on capacity. The latter could save capacity but requires a redraw contract and a way to restore pixels before they are presented again.

The six private paint buffers are also much smaller than the entire view charge. With one Relay surface and five 800 × 768 surfaces the pixel payload is 17,472,000 bytes. After page rounding the private buffers occupy 16.66 MiB. That number excludes storage belonging to GUI services, additional internal rendering allocations and other processes.

In GENODE-053, painting directly into the destination reduced the six-view charge from 305.38 to 289.98 MiB in one comparison. The separate raster had allowed the presenter to compare prior pixels and identify changed rows. The direct implementation requested a full refresh. Across 50 corresponding frame numbers after initial presentation, the selective path reported 2,851 changed rows. The direct path reported 39,852. These are guest row counts. A refresh rectangle can span intervening rows, and host traffic was not measured by that counter. A change that saves about 15 MiB can still be undesirable for a moving desktop.

### A smaller backing unit changes two budgets

Chromium's PartitionAlloc pool in this port reserves 512 MiB of address space and uses 2 MiB superpages. The original implementation supplies backing in four 512 KiB units per superpage. The finer version supplies sixteen 128 KiB units. Both can attach individual 4 KiB slices of a unit. A separate attachment per page permits independent removal because Genode detaches a whole attachment at a time.

Imagine a live page at the start of a unit and no other live pages in that unit. A large backing allocation cannot be returned while that page remains. Reducing the unit can reduce the amount kept alive by the same page. A densely occupied range has little opportunity for this saving and requires more dataspaces with the smaller unit.

| Earlier GENODE-059 experiment | Full views, MiB | Repeat views, MiB | Full view capabilities |
|---|---:|---:|---:|
| `control59` with 512 KiB units | 285.57 | 285.40 | 924 |
| `fine59` with 128 KiB units | 276.82 | 277.09 | 1,166 |
| `data59` with separate V8 data backing | 287.00 | 287.91 | 1,392 |
| `both59` with both changes and startup checks | 276.80 | 278.07 | 1,645 |
| `purge59` with fine units and a pressure intervention | 275.05 | 277.64 | 1,155 |

The smaller pool unit reduced measured charge by 8.75 MiB and increased capability use by 242. Pool backing itself fell from 46.50 to 40.125 MiB. Again the effect on the total exceeds the change in that particular allocation class.

At full coverage a 512 MiB pool needs 1,024 backing objects at 512 KiB each. With 128 KiB units it needs 4,096. The latter alone exceeds the 2,048-capability budget of one view before the rest of the program obtains any capabilities. The fixture never approached full coverage. This arithmetic explains why a successful small desktop can use the research setting while the general build retains the larger unit.

### Why a smaller V8 mapping cost more at the process boundary

The separate data experiment first recorded requests inside Chromium before the port widened their protection flags. A trace only at the libc boundary had lost the distinction between original caller permissions and the changes made by the port. The probe identified 343 requests along the observed path with the V8 tag, a zero address hint, no initial access, anonymous private flags and descriptor −1. These are calls over time, including Atlas and a replacement Tasks instance. The count says nothing about how many ranges were simultaneously live.

For the eligible V8 data requests the new path used managed regions with 64 KiB backing units. The code range remained separate. At Full the control's direct anonymous extents totaled 44.85 MiB. In the data build 0.58 MiB remained on that route and 41.31 MiB was supplied by the new owner. On this restricted measure the change saved about 2.96 MiB.

The whole set of views nevertheless grew from 285.57 to 287.00 MiB. Revisiting the raw capacity events revealed three changes that help account for the discrepancy.

- The sum of jemalloc mapped and retained capacity increased from 75 to 78 MiB. Relay supplied the entire increase, moving from 10.5 to 13.5 MiB.
- The rounded writable renderer segment grew by 147,456 bytes per process, or 0.844 MiB across the six.
- PartitionAlloc backing rose from 46.50 to 47.00 MiB.

These changes amount to about 4.34 MiB, which is of the right magnitude to offset 2.96 MiB. They are observations at nearby sample times. Their numerical agreement with the change in charge is evidence worth pursuing, with no proof that the data allocator caused Relay's capacity increase. The implementation also reported 8 MiB returned over its lifetime by Full. A cumulative count of bytes returned cannot be subtracted from a current charge. The same addresses may be reused several times.

### Returning a block and forcing a collection

A small controlled test establishes what happens when the last page of a backing unit is released. The test exercises partial removal, preservation of a neighboring page and reuse of cleared storage. For the pool, code and data ranges it observes one live block, then an empty one. The last three columns below refer to the state after release.

| Owner | Live backing, KiB | Backing after release, KiB | Domain RAM, bytes | Capabilities |
|---|---:|---:|---:|---:|
| PartitionAlloc | 128 | 0 | 18,329,600 | 60 |
| V8 code | 256 | 0 | 18,329,600 | 60 |
| V8 data | 64 | 0 | 18,329,600 | 60 |

The initial charge before the first operation was 18,325,504 bytes. After the first release it was one page higher and then stayed at the later value across the remaining releases. The block return and capability return are directly observed. The kernel and allocator may retain other metadata. Even a controlled test should publish that difference.

In a running application an owner may be unable to empty a unit. To test the difference, the pressure build sampled the window, asked the main-world isolate to issue `LowMemoryNotification()`, sampled again, called `partition_alloc::MemoryReclaimer::Instance()->ReclaimAll()` and sampled a third time. Each operation ran on the renderer entry point. The order is part of the result.

| Initial view | Immediate decrease in charge, MiB | Time inside V8 notification, ms |
|---|---:|---:|
| Relay | 2.73 | 829.3 |
| Desktop Notes | −2.00 | 311.6 |
| Tasks | 1.74 | 893.4 |
| Notebook | 1.49 | 322.7 |
| Files | 1.41 | 919.5 |
| Monitor | 1.49 | 382.6 |

The six calls reduced charge by 6.86 MiB immediately, summing observations taken separately. They consumed 3.659 seconds of elapsed time in aggregate across the six processes. The calls ran at different times. Each one occupied its own view's entry point. The following PartitionAlloc call produced no further decrease in the observed domain charges. A separate Tasks replacement spent 131.84 ms in the V8 operation.

Desktop Notes is the clearest counterexample to a simple relationship between heap use and charge. The used heap fell from 1,636,960 to 1,188,472 bytes. The domain charge rose from 33,722,368 to 35,815,424 bytes. The manual F6 test reproduced those charge values. Mapped plus retained jemalloc capacity remained 10.5 MiB, although the split between the two counters changed. The measurements do not identify a specific owner for the increase.

At Repeat the pressure build used 277.64 MiB versus 277.09 MiB for the fine-grained build without the pressure operation. The immediate saving did not provide a demonstrated sustained advantage in this comparison. The pauses are substantial enough to rule out treating this operation as a routine response to every quiet interval.

## 8. Releasing an application and measuring the result

Closing a program provides a useful reference case for all these experiments. The parent can remove a complete protection domain and its resources. Unlike a collector, it need not decide whether some part of an allocation is still reachable by the program. There is a different measurement problem, however. Other programs keep running while the parent removes the child.

In this replay the operator stops the Tasks application, so **both** its view and its worker exit. The running Monitor continues to update its display. The remaining applications can create and release storage. If the only measurement is the sum for the desktop before and after the stop, all of these changes appear together.

Let `P` be the worker and view charge for Tasks at Full. For each surviving child measure its change from Full to Held, with growth positive. Call their sum `D`. The observed drop in the fourteen-child total is exactly `P − D` when those two Tasks children are the only departures. The exporter verifies this membership condition and checks that every survivor has the same launch epoch at both checkpoints.

```text
Original fine59, MiB

Tasks worker and view at Full                     50.87890625
Change in the twelve continuing children          −2.45312500
Drop in the total charge                           53.33203125
```

In this case the aggregate decrease exceeds the cost of the terminated pair. In `both59` the pair accounted for 51.55 MiB, the survivors grew by 0.88 MiB and the total fell by 50.66 MiB. All differences use the original byte counts before rounding. Both signs occur in ordinary operation.

![Charge of the Tasks pair compared with the actual total decline. Other children's changes explain the difference in each replay.](_assets/GENODE-059-allocator-stop.png)

*The open marker shows the original Tasks worker and view. The filled marker shows the measured drop including the survivors. The upper five rows revisit the earlier builds. The lower four use the new Intel comparison. A negative value in Others means the remaining children also reduced their charge.*

A stronger lifetime test is possible in the core-instrumented image. The original Tasks launch in GENODE-053 received 44 worker grants and 98 view grants. Each grant had a matching release before the second instance began acquiring its own objects. That result establishes retirement of the identified objects in that run. The present comparisons establish the disappearance of the children from the parent report and the appearance of a new epoch. We did not replay a complete core grant trace in every image.

The same distinction applies to a proposed background policy. Suspending a view might preserve its worker and destroy only the rendering process. Our test stops both. The measured pair cost is useful as an upper reference for that application lifecycle. A view-only policy would need an explicit test of state restoration, resubscription, focus, paint latency and the memory cost of keeping the worker alive.

## 9. What to optimize next

The evidence supports a narrow conclusion about the remaining cost. On two machines, changing the libc route saved about nine MiB per view on average. This is the strongest demonstrated reduction still available from the measured 46 MiB configuration. It retains the separate renderer and separate service. It neither removes libc nor changes the JavaScript architecture.

A practical decision about the default has to include the characteristics that are still unmeasured. The alternative uses different size classes, synchronization and backing allocation rules. The extra capabilities were measurable. The latency comparisons reversed direction. The ordinary library remains the reference for graphical views. The standalone workers already use the alternative. Nothing in this report changes the installed policy.

The next investigations have distinct success criteria.

1. **Explain the remaining 1,640 pages in Desktop Notes.** Match the two libraries at component entry, completed load, first frame and a settled document. Record the backing allocator's grants and returns, high-water count by size class and live client bytes on each path. The exact 2,184-page charge difference gives the investigation a measured quantity to account for.
2. **Test interactive cost under sustained load.** Replay repeated edits, document changes, scrolling and creation and destruction of views. Measure the same application's operations under both libraries. Record allocation latency, runnable delay and memory after repeated cycles. A small startup charge alone cannot establish that the allocator remains economical after hours of use.
3. **Attribute the remaining mapping diagnostics.** Across all eight complete runs the recorder found eight `munmap` lookup warnings per boot and 80 to 84 warnings that `madvise` was unimplemented. The counts establish that both configurations encountered these paths. They do not show how many bytes were affected or whether a leak resulted. Capture the owner, operation, range and subsequent return before assigning any charge to a warning.
4. **Measure the value of retaining pixels.** Compare a selectively updated private raster against a renderer that can regenerate a discarded surface on demand. Measure changed rows, bytes moved, time to the next correct frame and charge while the view is hidden. A page that was quiet for one interval is insufficient evidence that its contents can be discarded.

The result that most changes the interpretation of this desktop is the controlled Desktop Notes comparison. Used heap, V8's physical estimate and the known application-specific backing counters remained fixed. A substantial part of the cost changed before we touched the document, JavaScript or graphics. The next decrease in the remaining 24.14 MiB will need the same level of evidence.

## 10. Reproducing the calculations

The public [GENODE-059 experiment](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory) includes compact numeric records, test results, scripts and screenshots. The raw recorder databases and disposable guest files are local research artifacts. A reader can recompute the main comparison from the published records alone. In a checkout of the public overlay at `ad58b65`, change to `ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory` and run the following Python code.

```python
from pathlib import Path
import json

data = json.loads(Path("sources/two-hosts.json").read_text())
for host, order in data["order"].items():
    for j, s in [(order[1], order[0]), (order[2], order[3])]:
        a = data["runs"][j]["stages"]["full"]
        b = data["runs"][s]["stages"]["full"]
        assert a["views"].keys() == b["views"].keys()
        assert sum(a["views"].values()) == a["pd"]
        assert sum(b["views"].values()) == b["pd"]
        print(host, j, s, (a["pd"] - b["pd"]) / 2**20, b["caps"] - a["caps"])
```

The first number after the run names is the decrease in six-view charge in MiB. The second is the additional capability count with slab. Expected results are 53.25 and 35, 54.84375 and 28, 53.75390625 and 31, and 56.04296875 and 25. Worker charges are kept separate in this calculation.

The [per-window export](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/sources/ui-libc.json) retains the local parent reports, sample ages, allocator fields, launches and input bounds. The [two-host export](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/sources/two-hosts.json) adds the two image digests, host intervals, per-application first frames, warnings and both sets of comparison totals. The [historical reconciliation](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/sources/synthesis.json) contains the earlier stop arithmetic and capacity snapshots. With Python and Matplotlib, `python3 -B scripts/13-figures.py` regenerates the two figures from the local comparison and the reconciliation. The [original owner events](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/sources/owners.ndjson) retain the earlier guest measurements, including the pressure sequence.

Repeating the actual VM test requires a prepared Genode checkout, the generated application packages, the build inputs from the earlier tickets and a KVM host. The publication retains the data and build recipes. We cleared the per-experiment boot copies, extracted filesystems, object trees and linker output after the measurements. The renderer and image inputs must be regenerated before running the guest scripts again. A script that expects a previously generated `fine59.img` runs only after those build steps have completed.

- [Build and replay scripts](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/scripts) `01` through `03` describe the owner probe, image variants and original launch sequence. The `fine` variant uses `FLEET_FINE_PA`. Scripts `06` and `08` export and check the original owner experiment.
- `10-synthesis.py` checks the original view export against the recorder and derives the survivor totals. `11-compare.sh` extracts the control files and builds the private manager variant. `12-compare.py` reads completed recorders with no outstanding write-ahead log and validates the expected child sets and launch identities.
- Scripts `14` through `18` describe the second-host fixture staging, execution, collection and numerical analysis. They use the lab host name, directory conventions and completed trial names. The temporary remote directory was deleted after the captured databases passed their checks.
- The earlier interactive boards [Running heaps](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/running-heaps), [Page activity](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/page-activity) and [Owner reclamation](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/owner-reclaim) present the preceding investigations on the lab's Tap server. The two-host results in this report use the checked-in JSON.

## Sources and implementation references

The file links below identify the implementation and evidence behind each measurement. They refer to a pinned revision of the public Sculpt Lab overlay. The linked vault articles provide the longer accounts of individual experiments.

- [Fleet manager](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/workspace/studio/fleet/manager.js), [worker libc build](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/workspace/studio/fleet/build-worker-libc.sh) and [libc patch](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/workspace/studio/fleet/worker.patch) define the child routes and the library selected for workers. The prepared upstream source is `depot/cproc/src/libc/2026-10-27-a/src/lib/libc/malloc.cc`. The private UI route is in [the comparison script](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/scripts/11-compare.sh).
- [Window entry point](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/blink/src/app/blink_window/main.cc), [Blink document implementation](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/blink/renderer/document.cc), [heap fields](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/services/include/fleet_heap_sample.h) and [capacity helper](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/services/include/fleet_memory.h) establish where the samples are taken and how their values are named.
- [Pool implementation](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/blink/pool/pool.cc), [page and block lifetimes](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/genode/repos/gems/experiments/blink/pool/code_range.h) and [startup test output](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/sources/checks.txt) establish the unit sizes, rights, release behavior and capability observations.
- [SQLite schema and event handling](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/10-serial/fleet_db.py) and [the application replay](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-049--profiling-fleet-applications-with-the-sqlite-observability-console/scripts/01-replay.py) define the time intervals, launcher sequence and selection of displayed views. [ROM and delivery measurements](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-049--profiling-fleet-applications-with-the-sqlite-observability-console/sources) accompany [[ARTICLE - GENODE-049 - Sharing Blink code across Atlas and six Sculpt windows]].
- [Range measurements](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-052--native-sparse-backing-for-v8-code-ranges-in-blink-on-genode/sources) accompany [[ARTICLE - GENODE-052 - How six Blink windows use 2.5 MiB of RAM for 384 MiB of V8 code space]]. The source attribution procedure is in [[ARTICLE - GENODE-052 - Tracing Blink allocation requests to source lines]].
- [Private charge and graphics experiments](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-053--reducing-private-memory-in-the-fleet-desktop/sources) accompany [[ARTICLE - GENODE-053 - Reducing the memory cost of a six-window Sculpt desktop]]. [Worker controls](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-054--isolating-the-worker-allocator-baseline/sources) accompany [[ARTICLE - GENODE-054 - What a V8 worker pays for its allocator]].
- [Running heap data](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-055--measure-running-javascript-services-and-displayed-blink-views/sources) and [the native accounting script](https://github.com/wesen/sculpt-lab/blob/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-055--measure-running-javascript-services-and-displayed-blink-views/scripts/07-account.py) supply the earlier library comparison and the six-window inventory.
- [Table pager experiments](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-056--measure-zeroing-and-defer-private-page-allocation-in-blink/sources) accompany [[ARTICLE - GENODE-056 - What happens on the first access to a Blink data page]]. [Page observations and controls](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-057--optional-page-profiling-and-sparse-memory-on-base-hw/sources) accompany [[ARTICLE - GENODE-057 - Reading page activity and allocating sparse memory on base-hw]].
- [Earlier owner comparison](https://github.com/wesen/sculpt-lab/tree/ad58b653371df228e3b4bb3a410b0dbc186aca0a/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory/sources) accompanies [[ARTICLE - GENODE-059 - Reclaiming memory in a Blink desktop with allocator ownership]]. The new four-boot and two-host exports extend that experiment.
