---
title: "What optimization means for a Chromium desktop on seL4"
aliases: [Sculpt compiler audit]
tags: [article, genode, sel4, chromium, v8, profiling, compilers]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-010, GENODE-013]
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
