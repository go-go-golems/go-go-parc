---
title: "What optimization means for a Chromium desktop on seL4"
aliases: [Sculpt compiler audit]
tags: [article, genode, sel4, chromium, v8, profiling, compilers]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-010, GENODE-013, GENODE-014]
---

# What optimization means for a Chromium desktop on seL4

The browser in our two-CPU Sculpt desktop first reported a content frame 51.625 seconds after QEMU started. Its V8 engine contains machine code compiled at GCC’s `-O3` setting. The storage service runs a second V8 build, also compiled at `-O3`, in which JavaScript cannot be compiled to machine code at runtime. Both statements are true because they refer to two different compilations. The first transforms the C++ implementation of the engine into an executable. The second, when available, translates the program supplied to that engine while it runs.

A useful performance investigation needs to answer three questions. Which artifact executed? Which operations took place during the interval we measured? Which of those operations could the proposed change affect? This article works through the questions using the Qt-free desktop image `desk-budget.img`, the `budget01` and `budget02` recordings, and the retained object files. The preceding chapter, [[ARTICLE - Measuring boot latency and page table failures on seL4]], explains how the image acquired its memory configuration.

## The processes behind two windows

Sculpt is a Genode system. Its system manager reads a deployment description and arranges services for the components in that description. A component can hold a capability, a reference granting authority to invoke a particular service. A route determines which provider will handle a component’s requests. The seL4 kernel enforces the underlying protection domains and capabilities. In these measurements the kernel runs inside a QEMU virtual machine accelerated by KVM on Linux.

Open `repos/gems/sculpt/deploy/desktop` in the lab source tree. The child called `browser` runs the Chromium application, while `panel` runs a Blink window containing Folio, a document application. Both connect to the window manager. Follow the `js_services` option to find the other processes.

```text
browser (web_browser)     panel (blink_window)
    | offer                   | request, evaluate
    v                         v
            js_bus (report_rom)
            |        |          |
            v        v          v
         js_store  js_console  js_notices
            |
            v                 js_monitor reports metrics
         recall_fs
```

Consider saving a document. Folio publishes a request through a Report session. The bus makes the request available to the storage process through a read-only memory (ROM) session. The storage process has a filesystem route to retain the document and publishes its new state. The policy in `repos/gems/sculpt/option/js_services` allows Folio and selected services to read that state. The bus itself is a native `report_rom` component. A change to the JavaScript engine of the storage process can change request handling there, while leaving bus routing, file service execution and the rendering of the confirmation unchanged.

The browser uses Chromium’s single-process setting. That choice describes how Chromium arranges its own work. The storage service, Folio, the window manager and the other system components still have separate address spaces. Single-process Chromium also has multiple threads. Consequently, neither the count of processes nor the count of windows tells us how much useful work two CPUs can execute simultaneously.

## Establishing the identity of a build

The build tree contains multiple experiments bearing the same target names. Reading the most recent `args.gn` file can easily describe an engine that never reached the guest. Start with the disk image’s manifest. Hash the candidate binary, compare the result to the manifest entry and then follow that binary’s build inputs. These are SHA-256 prefixes for orientation. The original comparison used complete digests.

| Image binary | Digest prefix | Evidence used |
|---|---|---|
| js_service | `7f430de10b1a` | Stripped service in the js-services depot build |
| blink_window | `351098a3042c` | Local depot build and its corresponding main.o |
| web_browser | `93c35af1248e` | Observed browser depot and the linker response file |
| seL4 | `e754b11fd176` | Staged boot kernel compared with kernel.elf.strip |

The deployment check covers 41 depot files. The boot kernel and Genode core require separate checks because they enter the boot image by another path. The private core include stages a specific archive during image construction. Replacing a library in the development tree does not update an existing image.

A linker response file supplies the linker with a list of inputs. The observed browser’s response file contains 5,548 entries. Of these, 5,449 refer to the Chromium object directory of the source-built Genode Qt WebEngine tree. Another 97 come from the private headless experiment. The remaining two are the allocator replacement and the heap observer. Some entries are archives, so this count measures link inputs and says nothing about the proportion of instructions that will execute from each group.

This provenance explains a detail of the Qt-free build. We reused compiled Chromium code from a tree that had also built Qt WebEngine. The application provides its own native host. The image audit checked the deployed ELF dependencies and depot paths for Qt. Reusing a Chromium object built with toolkit-specific preprocessor definitions still limits which other objects can safely be linked with it. A clean rebuild must preserve consistent header definitions, object layouts and calling conventions across each binary.

## Reading the compiler evidence

GCC can leave a compiler description in a compilation unit’s DWARF debugging information. For example, from the Genode source directory one can inspect the unstripped object that implements the graphical host.

```sh
obj=depot/lab/bin/x86_64/blink_window/local.build/app/blink_window/main.o
readelf --debug-dump=info "$obj" | grep -m1 DW_AT_producer
```

The description identifies GNU C++20 14.2.0, the x86-64-v2 target, the large code model, `-g` and `-O2`. Debug information and optimization can coexist. Stripping the deployed executable removes information needed by a debugger. It does not undo optimization. Conversely, an executable without debug symbols could have been compiled at any optimization level.

| Layer | Finding | Strength of evidence |
|---|---|---|
| seL4 | Effective `-O2`, debug build off | Generated Ninja command for kernel_all.c and CMake cache |
| Genode core | `-O2 -g0` | Private core build recipe and staged archive |
| Sculpt manager | `-O2` | Producer in main.o |
| Other Genode components | `-O2` default | global.mk, subject to overrides |
| Service and Folio native hosts | `-O2` | Producers in their respective main.o files |
| Standalone V8 | `-O3`, lite mode | Generated target commands and build arguments |
| Browser V8 | `-O3` in the API object | Producer and Ninja command |
| Blink and networking | `-O2` in sampled objects | Inspector and DNS object producers |
| Private Chromium additions | `-O1 -g0` for selected units | Compilation recipes |

The kernel illustrates why a simple text search for `-O3` gives the wrong result. The generated compilation command contains `-O3` and a later `-O2`. The latter selects the optimization level for that invocation. The Chromium diagnostic compiler similarly appends `-O1 -g0` to a command derived from an optimized build. These settings concern individual translation units. The executable has no single optimization level.

## What the two engines can execute

The service build links `build/native-v8/out/obj/v8/libv8_monolith.a`. Its GN arguments enable lite mode. The generated commands define `V8_LITE_MODE` and `V8_JITLESS`, and the service host requests `--single-threaded` before initialization. The native interpreter and garbage collector benefit from compiler optimization. A repeated loop in a user script continues to run as interpreted bytecode. Multiple service processes can still run concurrently.

The browser’s V8 compile command enables Sparkplug, Maglev and TurboFan. These are code generation and optimization tiers. Compiling them into an engine establishes that the implementation is present. Establishing that a particular JavaScript function reached one of those tiers requires runtime evidence, such as a tier transition trace from a controlled script. A timing difference between the browser and a standalone service would also include different event loops, input data and embedding APIs.

Rebuilding the standalone runtime with code generation enabled would change the memory-management requirements of the process. The platform must support allocation of code storage, the required permission transitions, instruction visibility and reclamation. A useful qualification test must execute generated code in the guest and retain the protection boundary between writable data and executable code. Removing a define only from the application could instead make the application disagree with the library about its configuration.

## Where the 51.625 seconds went

The recorder timestamps complete serial lines using a host monotonic clock. The following differences use the original microsecond timestamps rounded for display. The term *browser started* refers to the application’s own startup message. The manager observed nonzero browser resource usage by 26.773 seconds, well before that message.

| End of interval in budget02 | Since launch | Interval |
|---|---:|---:|
| Genode init | 8.300 s | 8.300 s |
| AHCI port scan | 14.602 s | 6.302 s |
| Browser startup message | 41.795 s | 27.193 s |
| First browser content frame | 51.625 s | 9.830 s |

The interval from the port scan to the startup message accounts for about 53% of the total. It includes service initialization, executable delivery and application activity. The port scan establishes a start time. It cannot tell us how long the disk spent servicing requests. To narrow the search, examine independent observations inside the interval.

In the table below, the endpoints are the host samples at roughly 15 and 41 seconds. The recorder also queried per-virtual-CPU KVM statistics at nearly the same times. The sample differences can be calculated directly from the SQLite `host` and `kvm` tables.

| Quantity | budget01 | budget02 |
|---|---:|---:|
| Host sample interval | 26.073 s | 26.080 s |
| QEMU guest CPU time | 24.56 s | 24.47 s |
| QEMU system CPU time | 3.51 s | 3.62 s |
| KVM exit delta, device[0] | 12,938,546 | 12,908,315 |
| KVM exit delta, device[2] | 375,869 | 371,071 |

In budget02 the guest consumed 24.47 / 26.080 = 0.938 CPU equivalents during this interval. The numerator is aggregate guest execution time charged to the QEMU process. The two-CPU configuration could in principle supply about 52.16 guest CPU seconds over the same interval. This observation motivates measuring the availability of parallel work. It leaves open the possibility of significant time spent in host kernel handling, waiting for replies, or executing one serial computation.

For instance, device[0] in budget02 went from 5,525,476 exits at 15.043 seconds to 18,433,791 at 41.123 seconds. The two device names are QEMU object paths. Their suffixes do not identify physical CPU numbers. A KVM exit is a transfer of control out of guest execution. Many exits are handled within the host kernel. The two runs each show roughly half a million exits per second across the two devices, with about 97% on one device. A count supplies neither the duration nor the cause. Dividing the entire interval by the count would incorrectly charge all productive guest execution to exits. A useful experiment pairs a change in exit rate with a change in elapsed time for the same completed work.

## File delivery and presentation

The cached file server in `repos/os/src/server/cached_fs_rom/main.cc` supplies a concrete example of work that occurs while components start. It allocates an attached RAM dataspace for a file, requests chunks through a filesystem connection, copies returned bytes into that dataspace and advances a file offset. Its connection requests a 4 MiB transfer buffer. The packet allocation takes at most half the usable bulk buffer. Even with a full 2 MiB per reply, a 203,114,448-byte browser executable needs at least 97 replies on a complete cache miss. The actual count depends on usable space and reply lengths.

The simplest measurement would time the entire client request. That tells the caller how long it waited. Adding start and completion events to the server makes it possible to check how much of that wait coincides with a cache fill. Recording total bytes and packet count once at completion limits the extra serial traffic. If two fills overlap, sum the union of their time intervals when computing elapsed coverage. Their individual durations can still be useful for comparing files.

Presentation has a different cost. The Chromium host requests software rendering and disables GPU compositing. Its `present` callback validates dimensions, copies each scan line into a mapped framebuffer and calls `refresh`. For a 1,024 by 932 content image at four bytes per pixel, one complete copy writes 3,817,472 bytes. At 60 such copies per second the destination alone would receive about 218 MiB/s. This is a calculation for a hypothetical workload. The startup trace reports a first frame, with no evidence of a sustained 60-frame rate. A correct optimization experiment must measure the bytes actually copied and compare the resulting pixels under scrolling, resizing and small local updates.

## Choosing the next experiment

The current data support a narrower question than whether the system needs more optimization. What accounts for the long interval during which one QEMU device reports nearly all the exits and the browser begins acquiring resources? Measure the time during which the file server is active, compare one and two virtual CPUs using the same disk, and retain failure cases. Keep the host backup service accounting and pressure samples with each trial.

Compiler experiments can then target an identified operation. Recompile the relevant translation units, verify the new binary’s identity in the image, and repeat the same input. An improvement to the interpreter should be visible in a service request benchmark. A reduction in presentation copies should be visible in transfer counts and frame latency. Neither should receive credit for a quieter host during boot.

### Source and reproduction notes

- [The recording and comparison ticket](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/7a5f173/ttmp/2026/12/18/GENODE-013--whole-system-profiling-for-sculpt-on-sel4-and-qemu) contains the core build, image variants and boot comparison CSV. The local recorder in GENODE-010 retains the per-sample data.
- In the lab Genode tree, inspect `repos/base/mk/global.mk`, `repos/gems/experiments/js_services/src/app/js_service/target.mk` and its adjacent `main.cc`. The release browser link is recorded by GENODE-010’s `scripts/07-layout/link.sh`. Its private wb04 snapshot is the relevant source for the running host.
- The timing and compiler observations apply to this specific x86-64 image. They do not establish the behavior of a physical seL4 machine or the configuration of a newly generated Chromium output directory.

## Following the measurement into the kernel

The experiment that changed the result was a change to utilization accounting. Genode’s PC kernel recipe enables `CONFIG_BENCHMARK_TRACK_UTILISATION`. In the seL4 source, `include/kernel/traps.h` calls `timestamp()` on kernel entry. The original x86 implementation in `include/arch/x86/arch/benchmark.h` executes CPUID, reads the time-stamp counter, saves the result and executes CPUID again. On this virtual machine a frequent kernel path therefore invokes a pair of expensive virtualized instructions.

For an experimental clock I changed the sequence to LFENCE, RDTSC, LFENCE and rebuilt an isolated copy of the port. The generated kernel configuration matched the original. I verified each replacement range against the backing image and read back the new kernel from the overlay. The host clock continued to supply all elapsed times. LFENCE does not provide all the serialization properties of CPUID. The experiment measures the cost of this substitution for our workload. A change to the semantics of the utilization clock would require separate qualification for other uses.

| Run on the same desktop payload | Scan to browser | KVM exits in sampled interval | Both frames |
|---|---:|---:|---:|
| Original clock, first control | 28.263 s | 13,977,135 | 51.544 s |
| Experimental clock, first trial | 10.255 s | 704,155 | 20.670 s |
| Experimental clock, second trial | Incomplete | — | Stalled |
| Original clock, second control | 30.906 s | 13,834,101 | 56.456 s |

The first comparison reduces exits by about 95%. The phase also became shorter. Dividing by the respective sample windows gives approximately 498,000 and 78,000 exits per second. The controls include an empty qcow2 layer to match the changed image. We did not capture a host trace of individual exit reasons. These data support a substantial cost from the original timestamp sequence without establishing a complete breakdown of VM exits.

The failed attempt is important. After four capability-related mapping flushes, the cached file server asked for four more capabilities. The deployment assigned 464 and specified 464 as the managed maximum. The manager computes the amount wanted by adding the request to the assignment. It cannot approve a request above the maximum. A second interactive attempt showed the same state with 361,717,760 bytes and 583 capabilities reported for the domain. The domain’s resource accounting and the configured assignment describe different quantities.

I retained the initial budget and doubled only the upper bound, allowing at most one extra starting allocation. Four fresh boots with this configuration and the experimental clock took 21.780, 21.487, 19.311 and 20.829 seconds. None of those four attempts issued the additional request. They establish that the combination can boot repeatedly. They do not show that a request was granted or that the stall has been eliminated.

### Measuring actual executable delivery

The private cache probe records a start after packet allocation and an end after sealing. The measured packet capacity was 2,095,584 bytes. The browser executable required 97 replies. During two runs with the original clock, its fill took 4.958 and 6.701 seconds. With the experimental clock, the same file took 1.892 and 2.064 seconds. These are end-to-end transfer intervals including service scheduling, memory handling, disk operations and copying. The storage device did not change.

In one completed control, the union of all multi-packet fills covered 14.395 seconds of a 29.558-second phase. In one completed clock experiment it covered 4.534 seconds of a 9.024-second phase. Those measurements explain why changing only the block device would leave a substantial amount of work. Two original-clock probe runs stopped before both frames, one with a transfer still open. The evidence files preserve the partial observations.

![[genode-014-growweb14-page.png]]

*Figure 1. A guest running the experimental clock and enlarged managed limit loaded example.org. The browser reported HTTP 200 and a second content frame. Several writing systems display missing glyphs. Successful navigation does not establish complete text rendering.*

### Compiler and presentation controls

I rebuilt the standalone C++ service at -O2 and -O3 against the same V8 archive. The stripped files occupied 14,411,632 and 14,423,920 bytes. Neither replacement was installed. The second setting added 12,288 bytes. A size measurement cannot establish a speed change. Inspection of the archive member and its matching object also showed that the Genode-specific permission routine calls a cache-coherency function for executable memory and returns success without changing access rights. That implementation cannot certify a transition from writable to executable storage. I kept the deployed service JITless.

A host-side row comparison experiment used 60 frames with a padded stride. With one changed row per frame, writes fell from 229,048,320 bytes to 245,760 bytes. In the -O2 run, the two full-copy trials took 17.118 and 16.253 milliseconds for the sequence. The reduced-write trials took 14.144 and 14.088 milliseconds. The cost of reading and comparing memory remains. When every row changed, the results overlapped. The desktop still uses full copies pending a guest test with actual framebuffer memory and refresh traffic.

## Comparison with published measurements

The [Genode 21.05 release notes](https://genode.org/documentation/release-notes/21.05) report 2.3 seconds from kernel entry to the Sculpt GUI. [Norman Feske’s measurement notes](https://genodians.org/nfeske/2021-04-07-performance) describe a reduction from about 3.9 seconds and show how logging itself perturbs a concurrent boot. Neither source describes our KVM configuration or includes the time to open a Chromium application.

To approximate that endpoint, a second set of boots used QMP screendumps. The detector compares the interior of the Files and Components menu against the reference pixels at 1920 by 1080. It samples after the framebuffer driver announces itself. It records the start of the last negative observation and completion of the first match. The first kernel debug-port line serves as a proxy for kernel entry. The actual entry precedes that line. The captured menu may follow earlier visible pixels and says nothing about whether input is already working.

| Guest | From QEMU launch to menu match | From first kernel line to match |
|---|---:|---:|
| Reference, 8 GiB | 16.84 s | 15.11 s |
| Experimental, 8 GiB, first trial | 10.49 s | 9.16 s |
| Experimental, 8 GiB, second trial | 12.29 s | 10.70 s |
| Experimental, 8 GiB, memory control | 11.41 s | 9.98 s |

![[genode-014-menu.png]]

*Figure 2. The detection criterion is visible at the top of the screen. The application nodes are already present in the graph, although their content frames have yet to arrive.*

At approximately four to five times the historical kernel-to-GUI figure, this system still has material overhead. The strongest evidence for the next investigation comes from varying the amount of guest RAM. In the 8 GiB control the 4 KiB retype pass took 5.337 seconds. The two adjacent 4 GiB runs took 2.769 and 3.808 seconds for that pass. Both smaller guests reported CPU session creation warnings and both reported that a protection domain was unavailable. These are useful measurements of the early memory phase. They do not establish a viable smaller application configuration. Changing memory size also changed the proportions of device and RAM objects.

The [seL4 benchmark table](https://sel4.systems/performance.html) reports a same-core call of 741 cycles and reply of 598 cycles on a 3.4 GHz i7-6700 with Meltdown mitigation disabled. The sum corresponds to about 394 ns for those two operations. Genode session construction includes work such as resource provisioning and routing. The number of KVM exits is a different observable again. It would be an error to multiply that count by the seL4 IPC cost. Native sel4bench and a small Genode RPC test on the same CPU would give a defensible comparison.

[Genode’s 25.08 notes](https://genode.org/documentation/release-notes/25.08) describe changes to per-domain page table allocation, per-CPU utilization tracking and the timer for seL4, along with memory-limit increases for browser workloads. Those are the same areas in which the configuration matters for our experiment. The notes provide no comparable first-frame latency.

For V8, the [2019 JITless study](https://v8.dev/blog/jitless) reported approximately 40% slower Speedometer 2.0 performance and an 80% regression on Web Tooling. These are benchmark-specific effects. Our standalone services run the JITless configuration. The browser uses another engine build, and the first several seconds of system initialization precede both. The [V8 startup snapshot example](https://v8.dev/blog/custom-startup-snapshots) describes context creation dropping from 40 ms to under 2 ms on a desktop. Context creation excludes loading an executable, opening service sessions and initializing an entire desktop. A comparable service test must time the context boundary itself.

The [GENODE-014 implementation and measurements](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-014--optimizing-the-chromium-desktop-from-rom-delivery-to-presentation) include the QEMU experiment, compiler evidence, screenshot samples, counter intervals, incomplete cases and guide. The next high-value measurement is the division of the initial retype interval among kernel object creation, memory clearing and host page allocation. The experiments so far show where to look. They do not distinguish those three costs.
