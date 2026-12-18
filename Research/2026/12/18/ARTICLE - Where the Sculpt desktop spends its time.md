---
title: "Where the Sculpt desktop spends its time"
aliases: [Sculpt desktop performance experiments]
tags: [article, genode, sel4, v8, chromium, profiling]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-015]
---

# Where the Sculpt desktop spends its time

A Genode desktop can spend several seconds preparing memory before it starts its first application. It can then spend several more delivering a single executable. Both operations move large amounts of data, but the measurements on our x86-64 machine identify different causes. In the seL4 kernel, the dominant measured operation was resetting untyped memory. On base-hw, the component supplying Chromium's executable spent most of its transfer interval waiting for replies from the file system.

These findings determine what to measure next. We kept base-hw as the development kernel, with two virtual CPUs and demand-backed memory. We retained seL4 for an independent comparison. Switching to eager allocation, reducing file-system packet size, generating a V8 snapshot and comparing framebuffer rows were all feasible in this system. None produced enough evidence of a general improvement to enable it by default.

The earlier [[ARTICLE - Measuring Sculpt boot on NOVA base-hw and seL4]] describes the choice of kernel and the desktop baseline. This study follows individual operations inside that system.

## What a boot measurement covers

The development system runs Sculpt in QEMU with KVM, a Q35 machine, the host CPU model, two vCPUs and 8,192 MiB of memfd-backed RAM. Sculpt starts a Qt-free Chromium application alongside separate JavaScript services. A service owns its V8 isolate, the instance of the engine that contains its heap. The browser has its own execution and rendering machinery. Measuring one service cannot predict the time required to initialize a Chromium renderer.

```text
QEMU                 creates the VM, backs guest RAM, serves block requests
  Kernel and core    prepare memory, capabilities and page mappings
    init             starts drivers and application components
      cached_fs_rom  obtains executable bytes and publishes a ROM dataspace
        Application  maps code and data, initializes runtimes, handles input
          GUI        presents pixels through the compositor and QEMU display
```

The diagram gives the dependencies for one use of an executable. Other services can run concurrently. The recorder timestamps incoming console lines on the host. Guest probes read the x86 timestamp counter (TSC) around operations. QEMU's machine protocol (QMP) supplies cumulative counters at sampled boundaries. Each clock answers a different question. In the first delivery trial, the two host console markers arrived about 1.02 seconds apart while the internal transfer bracket measured about 1.67 seconds at the guest's reported frequency. Subtracting the two would produce a meaningless estimate of scheduling overhead.

All times include any descheduling inside the respective bracket. We collected host runnable delay and pressure where available. The host was shared. There is insufficient process-specific evidence to attribute the delays to a particular backup job. The small number of independent boots makes ranges and individual observations more useful here than a claim of stable speedup.

## 1. How the kernel prepares memory

An seL4 untyped capability grants authority to create objects from a physical memory region. Genode core converts ranges into frame capabilities. In the tested kernel, `provide_untyped_cap` initializes the free index at its maximum. The reset path clears ordinary memory as needed before reuse. `decodeUntypedInvocation` reaches `resetUntypedCap` and then `createNewObjects`. The latter installs the new capabilities. Clearing can be preempted, so counting attempts as completed batches would inflate the result.

We instrumented those functions in private kernel builds and accumulated per-CPU counters between core's two retype markers. The kernel printed totals only after the closing marker. The six instrumented boots agreed on **7,955 completed batches, 1,503,799 ordinary frames and 524,574 device frames**. We counted 6,157,725,696 bytes at the actual clearing calls. This is a count of memory touched during reset. Adding it to the allocated frame count would count much of the same memory twice.

| Configuration | Retype interval, s | Host minor faults inside interval | Time to init, s |
|---|---:|---:|---:|
| seL4, 256 B reset chunks, demand | 7.92 / 6.26 | 1,456,073 / 1,454,734 | 11.92 / 9.17 |
| seL4, 4 KiB reset chunks, demand | 11.20 / 7.67 | 1,455,023 / 1,456,714 | 15.62 / 11.04 |
| seL4, 256 B chunks, eager | 4.49 / 7.34 | 1 / 0 | 9.80 / 13.59 |
| seL4, no added counters, demand | 7.07 | 1,436,246 | 10.05 |
| base-hw, demand | — | — | 2.77 |
| base-hw, eager | — | — | 4.56 |

Reset occupied 99.55–99.76% of the instrumented decode interval. Creation occupied 0.13–0.29%. The denominator covers the instrumented calls and excludes work between them. Reset includes clearing, preemption checks and time spent waiting for the host. Increasing the amount cleared per check from 256 bytes to a page yielded no clear improvement. The slowest page trial accumulated 4.22 seconds of runnable delay.

Eager allocation moved host page population earlier. It nearly eliminated QEMU minor faults within the measured span. KVM still handled about 1.45 million translation faults on vCPU 0 in each eager run. Host backing and guest address translation require separate accounting. Even with the host backing populated, the kernel still cleared the same number of bytes.

### Where the remaining RAM went

The message assigning memory to init reported 5,870 MiB on seL4 and 8,086 MiB on base-hw. In `repos/base-sel4/src/core/include/core_cspace.h`, `NUM_PHYS_SEL_LOG2` is 21. At 4 KiB per frame, this selector range covers 8 GiB of physical addresses. The Q35 physical memory map places some RAM above that address because it reserves a region below 4 GiB for devices.

Summing distinct excluded ordinary ranges gives 1,967.67 MiB. That accounts for about 89% of the 2,216 MiB difference. The ordinary frame count represents 5,874.21 MiB. Another 350.12 MiB of the initial 8,192 MiB is outside those frames and the excluded ranges, and approximately 4.21 MiB separates the frames from the rounded init figure. Base-hw itself has 106 MiB outside init. The residual difference of approximately 248.33 MiB requires an inventory of boot reservations. The counters do not establish a leak.

## 2. How the accounting clock affects IPC

A small root task issued synchronous calls on vCPU 0 between separate virtual address spaces sharing one capability space. It used upstream sel4bench x86-64 assembly stubs. A dedicated harness preserved both desktop kernel binaries and avoided the extra build configuration of the full benchmark suite. Each of 16 boots measured 103,525 pairs after warmup. The table gives medians of per-boot medians for batched calls, with independently sampled exit ratios.

| Accounting phase | Clock around RDTSC | TSC ticks per pair | KVM exits per pair |
|---|---|---:|---:|
| Before activation | CPUID | 25,096 | 4.034 |
| Before activation | LFENCE | 3,939 | 0.00475 |
| After activation | CPUID | 48,980 | 8.103 |
| After activation | LFENCE | 4,300 | 0.00502 |

The kernel reads the clock on syscall entry. After Genode calls `seL4_BenchmarkResetLog`, it also reads on exit. The reference clock executes two CPUID instructions per read. Two syscalls per pair therefore predict four such instructions before accounting activation and eight afterward. Exit counts closely follow that prediction. We did not record exit reasons. The alternative fence sequence has different ordering semantics and would require a separate correctness review before wider use.

## 3. What Genode adds to a call

The second test used a client and server in different protection domains. Each client performed 97 iterations per operation. A dataspace is a memory object that a component can attach to its address space. The benchmark timed attachment, a first scan touching each page, a warm scan and detachment separately. The final column sums those four means within each boot.

| Kernel | Empty RPC, ticks | Repeated capability, ticks | 2 MiB lifecycle, million ticks |
|---|---:|---:|---:|
| base-hw | 58,745–99,595 | 70,425–123,872 | 0.80–1.71 |
| seL4, reference | 126,332–144,142 | 158,935–163,074 | 64.37–65.09 |
| seL4, experimental clock | 12,668–13,022 | 16,532–17,498 | 6.70–8.45 |

Even with the faster experimental clock, the two MiB mapping operation was expensive on seL4. Separate pager probes recorded one request per first scan there and two on base-hw. A single seL4 request can reach a loop in `Vm_space::map` over 512 individual 4 KiB pages. Counting pager requests misses that work. The client capability counter likewise stayed at 22 on seL4 and moved from 15 to 17 on base-hw, where it remained after release. Neither measurement gives a count of successful transfers. The benchmark also records fresh capabilities and a 4 KiB control in its CSV.

## 4. Delivering a 203 MB executable

Genode's ROM service supplies a read-only dataspace for a named file. The first request for the browser allocates space in `cached_fs_rom`, submits file-system packets, copies acknowledged bytes into the cache, ensures coherence and seals the result. We measured reservation before the transfer and measured each subsequent operation inside the server. We changed the maximum payload while keeping all 41 desktop manifest entries identical. Each boot transferred 203,114,448 bytes.

| Run order | Packets | Reservation, ms | Fill, s | Waiting for replies | Copying | QMP block reads, MB |
|---|---:|---:|---:|---:|---:|---:|
| Normal 1 | 97 | 345 | 1.67 | 95.16% | 4.75% | 208.5 |
| Half 1 | 194 | 491 | 6.25 | 98.15% | 1.64% | 383.8 |
| Half 2 | 194 | 323 | 6.15 | 98.56% | 1.41% | 383.8 |
| Normal 2 | 97 | 490 | 3.57 | 96.88% | 3.07% | 243.9 |

The first normal run provides a useful decomposition of the earlier two-second observation. About 345 ms went to reservation, 1,587 ms elapsed between packet submissions and reply handling, and approximately 79 ms went to copying. Even a free copy operation would have left most of that delay. The final normal run took longer despite an identical payload. Host runnable delay over its sampled window was about 1.07 seconds, compared with 14 ms in the first.

Reducing the packet capacity from 2,095,584 to 1,047,792 bytes doubled the number of requests and increased block traffic in the surrounding sample windows. QMP counted 58–234 ms of cumulative block read service across the four windows. Host process read-byte deltas were zero, consistent with already cached backing data. Those counters cover the whole device and can include other clients. They cannot isolate storage latency within each browser request. Time between submission and acknowledgement also includes queueing, file-system processing and scheduling.

Each run recorded a single fill for the shared JavaScript executable and four observations of its sealed state. That demonstrates reuse for this service. We saw only one browser request per boot. A warm second browser launch and the loader's precise mapping time remain unmeasured. The component benchmark establishes the cost of controlled mappings, which cannot be used as an estimate for the executable's particular segments.

## 5. Separating V8 initialization from JavaScript execution

The monitor component ran a private startup experiment against the source-built standalone V8 archive. Each fresh isolate created a context. The test installed a function that sums the integers from 0 through 255. Every call had to return 32,640. A batch of 256 calls performs 65,536 additions and includes the native-to-JavaScript call and result check. This workload tests small service calls. DOM operations, networking and Chromium rendering are absent.

Three boots ran the same sequence. After the first built-in initialization, `v8::SnapshotCreator` serialized the default context with `FunctionCodeHandling::kClear`. Two new isolates consumed the in-memory blob. A final built-in initialization tested how fast the original path became after the process warmed up. The table gives medians in milliseconds. The initialization column sums each run's measured isolate, context, compile, top-level execution and first-call intervals before taking the median.

| Position | Isolate | Context | Compile | First call | Initialization through first call | 256 checked calls |
|---|---:|---:|---:|---:|---:|---:|
| Built-in, first | 87.20 | 9.70 | 14.52 | 0.43 | 117.05 | 0.89 |
| Restore 1 | 10.15 | 1.35 | — | 1.94 | 13.68 | 0.88 |
| Restore 2 | 6.25 | 1.05 | — | 1.80 | 9.00 | 1.67 |
| Built-in, last | 4.53 | 1.10 | 1.57 | 0.07 | 7.81 | 1.03 |

Platform initialization took another 98.19 ms at the median, once per process. Generating the 328,540-byte snapshot took 103.28 ms. Restored contexts skipped explicit script compilation and top-level execution, but their first invocation cost more. Comparing restore only with the very first isolate would incorrectly assign all process warming to the snapshot. The warmed built-in control completed the measured initialization fastest. A cold comparison would require a pre-generated blob and separate process launches with the order reversed.

## 6. Measuring a visible update

A single instrumented Chromium executable switched between full copies and selective row copies. A deterministic canvas generated isolated changes, separated rows, scrolling and full colour changes. The browser content area measured 1,024 by 932 pixels with four bytes per pixel. A full copy writes 3,817,472 bytes. The selective implementation compares source and destination rows, writes the changed ones and refreshes the interval from the first changed row to the last.

![[genode-015-presentation.png]]

*Figure 1. The deterministic canvas in the guest Chromium window during the first full-copy pass. The digest covers the page content only.*

| Twelve live updates per policy | Full copy | Selective rows |
|---|---:|---:|
| Bytes written | 45,809,664 | 20,160,512 |
| Logical bytes read, millions | 45.81 | 71.46–111.78 |
| Rows refreshed | 11,184 | 7,460 |
| Refresh calls | 12 | 12 |
| Median bounds on first visible change, ms | 48–78 | 60–98 |
| QEMU CPU during observations, ms | 1,360 | 2,400 |

All 64 verification frames passed. For the 24 settled captures, the page-area digests matched for each corresponding state across four passes. The check excluded independent toolbar and desktop status pixels. The first visible change lies between two QMP screen observations, so the reported bounds include input dispatch, the compositor and the capture procedure. They are not monitor scanout timestamps.

Selective copying reduced writes by 56%. Comparing rows increased reads, and changing the top and bottom rows still required a full-height refresh. The first selective pass experienced heavy host pressure. There is no reliable latency improvement in this series. The next useful input is Chromium's own damage information, which could remove the need to rediscover changes by reading both buffers.

## Source provenance and the depot

The research checkout pins Genode at `70c179b5e3b3d60d13ce22ddbb82d6ff870fb3f7`. Genode's experiment directories track 35 patch files. Nine belong to Blink, 16 to the Mojo renderer, nine to Mojo transport and one to native HTML. Five more patch files reside in the research repository. Direct source commits and scripted changes to private copies are additional forms of modification. For example, `repos/gems/experiments/blink/configure.py` applies patches with zero fuzz and writes each result to a separate build tree.

The audit compared the archived entries in all 25 cached `cproc/src` packages with the unpacked vendor depot, including QtWebEngine. All matched. The comparison does not detect extra files such as generated Python caches, transient edits that were reversed, or changes to other depots. The local path `depot/lab/src/web_browser/local` points into the Genode checkout through a symbolic link. The V8 and framebuffer probes explicitly copied application sources into private depots and changed those copies. Packaging replaced executables inside disposable images.

The distinction matters for recovery. The live checkout also contained six pre-existing modified files and 16 untracked files under `split_browser`. We preserved a local patch and tar archive outside Git. A fresh clone will omit these edits and the prepared build products. The browser still depends at link time on objects from the QtWebEngine build directory, although the measured desktop loads no Qt library. Expanding 4,345 direct objects and 1,104 thin archives yielded 12,717 unique object paths. The ticket inventory lists linker inputs, which include objects the linker may discard.

## What to measure next

The most informative next experiment for the base-hw desktop is a per-request trace through the file-system server. Give each packet a transfer identifier and offset. Record receipt, block submission, completion and reply using the same guest clock. Instrument the loader's first mapping and first instruction separately. That would distinguish time spent in the file system from time after the ROM is available. For seL4, the next measurements are boot reservations and the number of frame operations per mapping. A change to kernel reset semantics would also require a separate review of memory isolation.

## Evidence and source references

- [GENODE-015 guide, diary and scripts](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates) records the lab assumptions, exact build procedures, failed attempts and reproduction instructions.
- [Kernel reset counters](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/01-memory) and [seL4 IPC batches](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/02-ipc) include image or kernel identities. The [upstream assembly stubs](https://github.com/seL4/sel4bench/blob/18f9d5f079bc23551eccbdc2202cae95c72c69d7/libsel4benchsupport/sel4_arch_include/x86_64/sel4_arch/ipc.h) define the call sequence.
- [RPC observations](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/03-rpc), [ROM transfers](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/04-rom), [V8 runs](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/05-v8) and [framebuffer evidence](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/06-pixels) contain the individual measurements behind the tables.
- [Browser inputs](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/browser-inputs.tsv) and the [archive comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/depot-compare.txt) document the build dependency and the scope of the source audit.
