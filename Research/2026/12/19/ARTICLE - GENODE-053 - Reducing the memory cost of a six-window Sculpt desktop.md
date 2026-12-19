---
title: "Reducing the memory cost of a six-window Sculpt desktop"
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, memory, v8, blink]
tickets: [GENODE-053]
---

# Reducing the memory cost of a six-window Sculpt desktop

A Genode component that did nothing except report its own memory usage consumed 404 KiB. A second component made the same observation from the same position in the boot sequence. It used 12.11 MiB. The second component linked the libraries used by our JavaScript service. Neither control contained a JavaScript engine.

This difference explains why removing application code has so little effect on some of our smallest services. Before the first instruction in the component runs, other software has already loaded the executable, constructed the component environment and initialized parts of its runtime. We need a measurement that includes this interval.

In the [first investigation](ARTICLE%20-%20GENODE-052%20-%20Where%20the%20724%20MiB%20went%20in%20a%20six-application%20Sculpt%20desktop.md) we measured 724.53 MiB in fourteen application processes after reducing the backing for V8 code space. In this experiment we reduced that sum to **425.30 MiB with selective display updates**. A separate build that paints directly into the destination used **412.91 MiB**. We can explain most of the change by examining three decisions made before a user opens a document. These are how a process obtains immutable data, which parts of its executable the loader must copy, and how the general allocator provisions its internal state.

![The selective-update build at the six-window checkpoint.](_assets/genode-053-buffer.png)

## 1. The unit of measurement

Fleet runs six graphical applications. Relay, Desktop Notes, Tasks, Files, Monitor and Notebook each have a separate Blink window and a worker. The credential vault and the background indexer each add a worker. Every worker has a standalone V8 isolate. The window has its own JavaScript execution environment. Each of these fourteen protection domains has a RAM account maintained by Genode.

The experiment uses the x86-64 base-hw guest in QEMU with KVM, two virtual CPUs and 12 GiB of guest RAM. The replay uses local fixture traffic. It opens the applications, exercises keyboard and pointer input, records the full desktop, stops Tasks, waits, starts Tasks again and obtains a final report. Some domains continue to run timers while the observations are collected.

| Build | Windows | Workers | All children | Tasks stopped | After relaunch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Initial release | 469.71 | 254.82 | 724.53 | — | 724.47 |
| Selective updates | 305.38 | 119.91 | 425.30 | 359.21 | 427.95 |
| Direct paint, first trial | 289.98 | 119.91 | 409.89 | 345.21 | 408.87 |
| Direct paint, rebuilt | 292.95 | 119.96 | 412.91 | 347.55 | 409.90 |

All entries are MiB. Totals are computed from bytes before rounding. The measurement excludes Atlas, the ROM provider, the file server, the parent manager and the host. Moving an allocation to another process can lower this sum while leaving the physical cost unchanged. We therefore collected a second set of observations from the service that owns the shared files.

## 2. Measuring startup before an isolate exists

The native control reported 413,696 bytes. Linking libc, libm and the standard C++ library raised this to 12,697,600 bytes. The production service with its revised executable layout reported 13,099,008 bytes at the same point. Only 401,408 bytes separate the second control and the executable that contains V8.

A reading at entry serves two purposes. It bounds the amount of RAM that later application activity can explain. It also identifies the next code to instrument. The library control still includes several libraries and runtime initialization steps. Its cost cannot all be assigned to the implementation of malloc. The trace contains one 4 MiB grant and two 2 MiB grants before the application starts. Assigning all three to a particular function would require an additional observation at the allocation site.

For the Vault worker we took the following samples during a single startup. Heap use comes from V8's GetHeapStatistics. The protection domain figures are cumulative.

| Last completed operation | Domain bytes | Live V8 heap bytes |
| --- | ---: | ---: |
| Component entry | 13,099,008 | No isolate |
| Platform creation | 13,107,200 | No isolate |
| ICU registration | 13,115,392 | No isolate |
| Isolate creation | 14,991,360 | 235,920 |
| Context creation | 15,265,792 | 392,904 |
| Application compilation and evaluation | 15,532,032 | 418,240 |

The isolate grew the domain by 1,875,968 bytes. A small fraction of this increase appeared as live heap. The engine also acquires storage for internal structures and capacity for additional objects. Adding the heap column to the domain column would count some of that storage twice.

## 3. Removing a private copy of internationalization data

The old standalone initialization read the ICU data file into an array maintained by the worker. This file contains 10,717,680 bytes. The change in the domain charge at that point was 16,842,752 bytes. The cost of satisfying an allocation can exceed the length of the data copied into it.

The new implementation opens the same packaged file, maps it read-only through the ROM-backed virtual file system and passes the mapping to ICU. The descriptor can be closed. The pointer must stay valid for as long as ICU may use it. This is the reason the worker retains the mapping until exit. The change at the internationalization step fell to 8,192 bytes. Across eight workers, that difference alone predicts a reduction of about 128 MiB.

One ROM object reached fifteen open references. A second path provided the identical bytes to one more reference. Peak references to the Fleet font files reached six. These measurements distinguish the number of times a resource is used from the number of objects the provider maintains. They leave a separate question about the amount of memory each process spends decoding and shaping text.

We tested the registration path by evaluating a German number-format expression. The test forced ICU to use locale data. The test itself increased memory usage, which is why it runs in the diagnostic build.

## 4. The cost of the writable load segment

An ELF section classifies data for the linker. A load segment describes what the loader must map. Exception unwinding data describe how to reconstruct a caller's state while transferring control through a stack of calls. The compiler emits those descriptions for a substantial fraction of the functions in the program. A short HTML document does not reduce the number of functions linked into Blink.

Our original layout placed these tables among data that the loader copied into a writable dataspace. We checked dynamic relocation destinations, moved the tables to the read-only segment of the two application binaries, and checked the resulting load boundaries. The diagnostic worker also exercised a thrown library exception and verified that a local destructor ran during propagation.

The page-rounded writable part shrank by 851,968 bytes per worker and 10,440,704 bytes per window. Eight workers and six windows therefore require 66.24 MiB less writable segment capacity. The executable retains the tables. This property matters because the code still relies on C++ exception handling.

## 5. Distinguishing allocation, mapping and release

An experiment with one 256 KiB allocation explains the difference. The deployed cproc libc uses jemalloc and supports a managed region for anonymous mmap. The worker mapped the range, read and modified each page, then unmapped the entire range. After the first cycle the PD reading was 4 KiB above its initial value. The second cycle returned to precisely that post-release reading.

The worker then called malloc and free for the same byte count. The jemalloc allocated counter returned to its original value. Its mapped counter rose by 266,240 bytes and stayed there. The domain usage stayed constant across this pair of calls. The allocator had capacity available and reused it. The values describe different layers of the same operation.

We exported the executable symbol malloc_conf to select a single arena and disable thread caching. Inspecting the dynamic symbol table was essential. An earlier compiler-only flag had left the executable without an exported override. We used that run as a default-policy control. A separate attempt to disable retention produced an illegal write in Relay and was discarded. The successful configuration retains the normal retention policy.

The clean direct-paint comparison measured 390.97 MiB across the six views before the allocator change and 289.98 MiB afterward. This joint experiment does not determine how much each option contributed. It does show that a substantial part of the previous cost was sensitive to how the allocator managed memory.

## 6. What remains in a window

Desktop Notes charged 35.01 MiB at its first presentation in the instrumented run. Native PartitionAlloc backing accounted for 3.50 MiB. Jemalloc reported 1.49 MiB allocated within 9.17 MiB mapped. Relay charged 55.69 MiB, with 13 MiB in the native pool and 2.91 MiB allocated within 10.08 MiB mapped. Both views load an 8.41 MiB writable Blink segment in addition to their library dependencies. These counters describe overlapping populations. An exact decomposition also needs to follow the owner of each surface and attachment.

A second engineering decision concerns the destination of painting. With a separate raster, the presenter compares rows to find which ones changed. Writing directly into the destination saves a buffer but destroys the previous contents used for comparison. The current direct implementation therefore refreshes the whole surface. Across 50 corresponding frame numbers after initial presentation, the selective path reported 2,851 dirty rows. The direct path reported 39,852. The values describe rows reported by the guest. They cannot be converted directly to host traffic.

I would keep selective updates for development. The savings from direct paint are small relative to the cost of processing every row, and these runs do not establish that concurrent readers always see a complete frame.

## 7. Verifying that objects disappear

The instrumented core assigns an identifier to each new RAM dataspace. To reconstruct lifetime, the recorder combines the child's name, launch epoch and object identifier. The first Tasks instance obtained 44 worker grants and 98 window grants. All had matching releases before the new instance began acquiring its own grants.

At full, the traced grants accounted for 405.32 MiB against a parent report of 410.38 MiB. The two observations occur at different times. One earlier sample even recorded 2 MiB more in the Monitor grant inventory than in its parent report. A negative difference is useful information about sample alignment. Discarding it would suggest greater accuracy than the observations support.

![The Fleet footprint board, with startup stages, the lifetime matrix, provider identities and allocator controls.](_assets/genode-053-footprint.png)

Two intermediate builds stopped making progress during Tasks relaunch. The later selective and direct runs completed the sequence. The available evidence does not explain those stalls, and a successful replay does not establish general stability. The current results support the narrower conclusion that a desktop with fourteen separate application processes can perform the tested operations while charging approximately 410 to 425 MiB to those processes.

The [implementation guide](https://github.com/wesen/sculpt-lab/blob/17cd5e9/guides/53.md) includes the component interfaces and reproduction steps. The [live board](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/fleet-footprint) exposes the worker stages and object lifetimes. The [source revision](https://github.com/wesen/genode-sculpt/commit/2e8ed73) contains the worker, allocator and presentation changes.
