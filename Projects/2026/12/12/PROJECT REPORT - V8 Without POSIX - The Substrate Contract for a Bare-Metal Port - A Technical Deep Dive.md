---
title: "V8 Without POSIX: The Substrate Contract for a Bare-Metal Port"
aliases:
  - v8 bare metal
  - v8 hal port
  - v8 without posix
tags: [project, v8, build-systems, embedded, portability, memory-management, javascript]
status: active
type: project-report
created: 2026-12-12
date: 2026-12-12
project: v8-hal-analysis
repo: /home/manuel/code/others/v8src/v8
---

# V8 Without POSIX: The Substrate Contract for a Bare-Metal Port

The question is whether V8 can be compiled for a target that has no operating system,
only a hardware abstraction layer. The answer has two parts, and they are frequently
merged into one. V8 does not require POSIX: it already runs on Win32 and on Cobalt's
Starboard, neither of which is POSIX. V8 does require a substrate that supplies page-granular
virtual memory, a monotonic clock, and a task interface, and it requires the embedder to
supply a `v8::Platform`. Those three requirements are implemented in a bounded set of files:
a backend for the OS layer is 45 to 63 definitions of `OS::` members plus 8 to 9 of
`Thread::` members, and the smallest in-tree example is 509 lines.

This report derives that contract from the source rather than from documentation. It then
states what a bare-metal port would consist of, what the address-space arithmetic allows,
which capabilities can be deleted with build flags, and which four constraints cannot be
deleted. The measurements and artifacts referenced here come from the same checkout that was
built for x64 in a previous session (`03ef05c9`, `out/x64.release`, `d8` reporting 16.1.0
candidate), so the numbers are those of the code under discussion.

> [!summary]
> - **POSIX is not the requirement; a substrate is.** The tree contains one backend per
>   OS and no freestanding target: `platform-posix.cc` (1,526 lines), `platform-win32.cc`
>   (1,945), `platform-starboard.cc` (509). Starboard is the in-tree proof that the OS layer
>   is an abstraction, not a POSIX dependency.
> - **Memory is the real contract.** V8 needs reserve/commit/decommit/protect at page
>   granularity with guard regions. The default allocator (`base::PageAllocator`) is written
>   against the `OS::` memory calls, and the embedder can replace it wholesale by returning a
>   `v8::PageAllocator` from `Platform::GetPageAllocator()`.
> - **Address space is measured in gigabytes, not pages.** The pointer-compression cage
>   reserves 4 GB; the sandbox reserves 1 TB by default on x64 and 128 GB on
>   Android, ChromeOS, riscv64, and loong64; the code range is 128 MB or 512 MB depending on
>   external code space. A no-MMU target must build without all three.
> - **Signals are optional, and already absent on most ports.** The only signal consumer is
>   the Wasm trap handler, and `V8_TRAP_HANDLER_SUPPORTED` is false for every OS outside
>   Linux/Windows/macOS/FreeBSD and for every architecture outside x64/arm64/riscv64.
> - **JIT is optional; executable memory is not free.** `--jitless` removes runtime
>   allocation of executable memory; `--wasm-jitless` needs the DrumBrake interpreter, which
>   itself requires pointer compression.
> - **Two constraints dominate a real port.** V8 requires C++20 plus Abseil
>   (`BUILD.gn:2958`), and the task interface must exist even in single-threaded mode.

## 1. Separating two questions that sound like one

"Can V8 compile without POSIX" contains two different questions, and answering the wrong one
produces the wrong plan.

The first question is whether V8's source assumes POSIX interfaces: `mmap`, `pthread`,
`clock_gettime`, `sigaction`, `localtime_r`, `dl_iterate_phdr`. The answer is that it does
assume an interface, but not this one. The interface it assumes is declared in
`src/base/platform/platform.h` as a class named `OS`, and each supported target provides a
translation unit that defines it.

The second question is whether V8 can run with no OS at all. The answer is no, in the sense
that every build must select a backend and must define a `V8_OS_*` macro, and the engine
calls into that backend for memory, time, threads, and aborts. The answer is yes, in the
sense that the backend can be thin enough to sit directly on a HAL: memory-mapped regions,
a tick counter, and a scheduler primitive.

Keeping the two apart matters because the first question has a cheap answer (port the layer)
and the second has an expensive one (provide the primitives). The rest of this report is
about the second.

## 2. What the tree actually contains

`include/v8config.h` detects the host OS from predefined macros and sets a `V8_OS_*` family
of flags. The list of recognized targets is explicit, and Starboard is detected by a
substrate macro rather than by a compiler macro:

```c
#elif defined(STARBOARD)
# define V8_OS_STARBOARD 1
# define V8_OS_STRING "starboard"
```

Note what is absent: this branch does not define `V8_OS_POSIX`. `src/base/platform/platform.h`
includes `platform-posix.h` only under `V8_OS_POSIX` (line 457), so a Starboard build
compiles a different header and a different translation unit. `BUILD.gn` selects the file set
by target OS (lines 7918–7995), and there is no `V8_OS_NONE`, no `freestanding` configuration,
and no build argument that removes the backend.

| Backend | Lines | `OS::` definitions | `Thread::` definitions | Substrate |
|---|---|---|---|---|
| `platform-posix.cc` | 1,526 | 57 | 9 | Linux, Android, macOS, Fuchsia, QNX, BSD, z/OS, AIX |
| `platform-win32.cc` | 1,945 | 63 | 8 | Win32 API |
| `platform-starboard.cc` | 509 | 45 | 8 | Cobalt Starboard (`SbThread*`, `SbMemoryMap`, `SbTime*`) |

The differences between the columns are the point. Win32 needs more definitions because it
has no `mmap` and no `pthread`; it implements reservations with `VirtualAlloc` and threads
with `CreateThread`. Starboard needs fewer because Cobalt's HAL already supplies thread and
time primitives. Neither one is a POSIX system. A new substrate therefore enters V8 the same
way Starboard did: a detection macro, a header, a translation unit, and an entry in
`BUILD.gn`.

Several of the POSIX-served systems still add a small per-OS file for the parts whose
semantics differ: `platform-linux.cc`, `platform-darwin.cc`, `platform-freebsd.cc`,
`platform-openbsd.cc`, `platform-solaris.cc`, `platform-qnx.cc`, `platform-aix.cc`,
`platform-zos.cc`, and `platform-fuchsia.cc`. Section 7 shows one example, the timezone
cache, which is defined once per OS in exactly those files. That arrangement is the pattern a
new port follows: one shared implementation where the behavior is common, one small file
where it is not.

`platform-starboard.cc` also shows the shape of a HAL port in practice. Its includes are
`<stdio.h>`, `<sys/mman.h>`, and Starboard headers; its page size comes from
`kSbMemoryPageSize`; its sleep is `SbThreadSleep`; its thread ID is `SbThreadGetId`; its
thread handle is `SbThread`; and its TLS keys are created through `SbThreadCreateLocalKey`.
That is 509 lines for a substrate that already has an operating system under it, and it is
the closest existing model for a port to a thin HAL.

## 3. The contract in three layers

V8's platform dependency separates into three layers that are easy to conflate because the
same word, "platform", is used for two of them.

```mermaid
flowchart TD
    subgraph engine["V8 engine (portable)"]
        HEAP["Heap, GC, compiler,<br/>builtins, Torque output"]
        BASE["base::PageAllocator<br/>base::Mutex, ConditionVariable<br/>base::Time, Stack"]
    end
    subgraph embedder["Embedder layer (v8::)"]
        PLAT["v8::Platform<br/>task runners, time,<br/>page allocator hook"]
        ISO["Isolate, Context,<br/>script API"]
    end
    subgraph hal["Substrate layer (new file)"]
        OSCC["platform-hal.cc<br/>OS:: + Thread::"]
        HW["HAL: memory map,<br/>timer, scheduler, console"]
    end
    HEAP --> BASE --> OSCC --> HW
    ISO --> PLAT --> OSCC
    PLAT -.->|GetPageAllocator| BASE
    style OSCC fill:#8d6e00,color:#fff
    style PLAT fill:#1d3557,color:#fff
```

The substrate layer is what a port writes: an implementation of `OS::` and `Thread::`. The
embedder layer is what an application writes: an implementation of `v8::Platform` and the
usual isolate setup. The engine layer is portable C++ that only calls the other two. A
bare-metal integration therefore needs both a substrate backend and a small embedder, and it
needs them at different times: the backend is compiled into the engine, the embedder is
called by it.

`v8::V8::InitializePlatform` enforces the ordering. It rejects a null platform
(`CHECK_NOT_NULL(platform)`, `src/init/v8.cc:119`), records a startup state, and installs the
platform's stack-trace printer before any isolate exists. There is no configuration in which
V8 initializes without an embedder-supplied platform object.

## 4. Memory: where the substrate is actually consumed

Memory is the part of the contract that cannot be stubbed, because it is exercised before
any JavaScript runs. It has two levels, and a port may implement either.

The abstract interface is `v8::PageAllocator` (`include/v8-platform.h:557`). Its pure virtual
members define the required semantics:

| Member | Semantics the substrate must provide |
|---|---|
| `AllocatePageSize()` | granule for reservations; typically 4 KiB to 64 KiB |
| `CommitPageSize()` | granule for commits; may be smaller than or equal to the above |
| `AllocatePages(address, length, alignment, permission)` | reserve `length` bytes at `alignment`, in the given permission state, optionally at a hint |
| `FreePages(address, length)` | release the reservation entirely |
| `ReleasePages(address, length, new_length)` | shrink in place, releasing the tail |
| `SetPermissions(address, length, permission)` | transition between `kNoAccess`, `kReadWrite`, `kReadExecute`, `kReadWriteExecute`, `kNoAccessWillJitLater` |
| `RecommitPages(address, length, permission)` | return previously decommitted pages to service without re-reserving; has a default that returns `false`, which works but costs GC page reuse |
| `DecommitPages(address, length)` | drop physical backing, keep the address range reserved |
| `DiscardSystemPages(address, size)` | optional hint; returning `true` is acceptable if the substrate has no such operation |
| `GetRandomMmapAddr()`, `SetRandomMmapSeed(seed)` | address randomization; deterministic stubs are acceptable |
| `SealPages` | optional; default returns `false` |

The default implementation is `base::PageAllocator` (`src/base/page-allocator.cc`), and it is
written entirely against the `OS::` memory members: `OS::Allocate` at line 56,
`OS::AllocateShared` at 110, `OS::SetPermissions` at 113 and 148, `OS::Free` at 135, and
`OS::DecommitPages` at 163. A port that implements `OS::Allocate` and its siblings therefore
inherits a working page allocator without writing one.

The second level is substitution. `src/utils/allocation.cc` builds its allocator from the
platform object, not from the OS:

```cpp
class PageAllocatorInitializer {
 public:
  PageAllocatorInitializer() {
    page_allocator_ = V8::GetCurrentPlatform()->GetPageAllocator();
    if (page_allocator_ == nullptr) {
      static base::LeakyObject<base::PageAllocator> default_page_allocator;
      page_allocator_ = default_page_allocator.get();
    }
```

`Platform::GetPageAllocator()` defaults to `nullptr`, so the OS-backed allocator is the
fallback and an embedder-supplied one takes precedence. A HAL can therefore implement either
`OS::` or `v8::PageAllocator`; the first is less code, the second is cleaner because it keeps
the HAL's memory model out of V8's internals.

The `OS::` memory surface a port must supply, with the reason each exists:

| Member | Used for |
|---|---|
| `OS::Allocate(address, size, alignment, permission, handle)` | all reservations, including the cages |
| `OS::Free`, `OS::Release` | teardown and shrinking |
| `OS::SetPermissions` | page protection changes, including making code pages executable |
| `OS::RecommitPages`, `OS::DecommitPages` | GC page cycling without unmapping |
| `OS::DiscardSystemPages` | returning unused pages to the substrate |
| `OS::AllocatePageSize`, `OS::CommitPageSize`, `OS::HasLazyCommits` | reporting granularity to the heap |
| `OS::CanReserveAddressSpace` | declaring whether large reservations are possible |
| `OS::GetRandomMmapAddr`, `OS::SetRandomMmapSeed` | placement randomization |
| `OS::AllocateShared`, `OS::CreateSharedMemoryHandleForTesting` | shared memory; stubs are acceptable for an embedded target |
| `OS::SealPages`, `OS::SetMemoryRegionName` | optional diagnostics and hardening |

On POSIX each of these is a handful of lines around `mmap` and `mprotect`: reserve with
`MAP_NORESERVE` and `PROT_NONE`, then change protection with `mprotect`. The layer is thin
on a hosted system for that reason, and its absence is not obvious until a port begins.

## 5. Address space: why the requirements are measured in gigabytes

The heap does not ask for arbitrary memory. It asks for large, aligned, contiguous virtual
reservations, and the reason is the representation of pointers.

With pointer compression enabled, every JavaScript heap pointer is stored as a 32-bit offset
from a single base address. Decompression is an addition, and the tagged value must fit in
32 bits, so all heap objects must live inside one 4 GB-aligned region:

```c
// include/v8-internal.h:167
constexpr size_t kPtrComprCageReservationSize = size_t{1} << 32;
```

With the sandbox enabled, every pointer V8 reads from the heap is validated against a base
and a size before use, and the region must be large enough that an out-of-bounds offset cannot
reach unrelated memory. The size is chosen per target from the available user address space:

```c
// include/v8-internal.h:218-250 (abridged)
#ifdef V8_ENABLE_SANDBOX
#if defined(V8_TARGET_OS_ANDROID)
constexpr size_t kSandboxSizeLog2 = 37;    // 128 GB: 39-bit userspace VA
#elif defined(V8_TARGET_ARCH_ARM64) && defined(V8_TARGET_OS_CHROMEOS)
constexpr size_t kSandboxSizeLog2 = 37;    // 128 GB
#elif defined(V8_TARGET_OS_IOS)
constexpr size_t kSandboxSizeLog2 = 34;    // 16 GB: 64 GB usable VA
#elif defined(V8_HOST_ARCH_RISCV64) || defined(V8_TARGET_ARCH_LOONG64)
constexpr size_t kSandboxSizeLog2 = 37;    // 128 GB: Sv39 / 40-bit VA
#else
constexpr size_t kSandboxSizeLog2 = 40;    // 1 TB
#endif
#endif  // V8_ENABLE_SANDBOX
```

Generated code must also be reachable by near jumps from the objects that call it, which
bounds the code range: 128 MB on x64 when pointer compression is on and external code space
is off, 512 MB when external code space is on (`src/common/globals.h:579-584`), with a 64 MB
minimum and a 512 MB trusted range for the trusted-space variant.

The defaults are not neutral. `v8_enable_pointer_compression` defaults to true on x64, arm64,
and loong64 (`gni/v8.gni:378-381`), and `v8_enable_sandbox` defaults to
`v8_enable_pointer_compression_shared_cage && v8_enable_external_code_space`
(`BUILD.gn:798-802`). A default x64 build therefore reserves 1 TB of address space and
512 MB of code range before the first script runs. The sandbox constant is not a fixed
number; it is a function of the target's user address space, which is why the same build
argument sequence produces 1 TB on a desktop and 128 GB on an Android device.

V8 does have paths for substrates that cannot do this. `OS::CanReserveAddressSpace()` is
consulted by the virtual address space implementation (`src/base/virtual-address-space.cc:118`),
and the sandbox has an explicit partially-reserved mode
(`src/sandbox/sandbox.cc:379-386`). But the honest statement is that these paths exist to
support constrained 32-bit configurations, not to make a 64 KB-RAM target comfortable: the
heap's page-cycling model still assumes that decommitted pages remain reserved and that
permissions can be changed per region.

For a no-MMU target the three reservations must be switched off
(`v8_enable_pointer_compression=false`, `v8_enable_sandbox=false`,
`v8_enable_external_code_space=false`), and `OS::CanReserveAddressSpace()` should return
false so that the heap does not attempt the cage.

## 6. Execution: threads, the task runner, and the smallest viable platform

V8 parallelizes three kinds of work: concurrent marking during GC, background compilation
(Sparkplug, Maglev, TurboFan, and Wasm tiering), and Wasm compilation jobs. All of them are
expressed through the embedder's `Platform`, and none of them is expressed by calling
`pthread_create` from engine code.

`v8::Platform` (`include/v8-platform.h:1287`) has more defaulted members than required ones.
The pure virtual set that an embedder must implement is small:

| Pure virtual | Purpose |
|---|---|
| `NumberOfWorkerThreads()` | how many background threads the platform can use |
| `GetForegroundTaskRunner(Isolate*, TaskPriority)` | the runner that executes tasks on the isolate's thread |
| `PostTaskOnWorkerThreadImpl(priority, task, location)` | deliver one background task |
| `PostDelayedTaskOnWorkerThreadImpl(priority, task, delay, location)` | deliver one delayed background task |
| `MonotonicallyIncreasingTime()` | seconds from an arbitrary origin, monotonic |
| `CurrentClockTimeMillis()` | wall-clock milliseconds |
| `GetTracingController()` | tracing sink; a default-constructed controller is acceptable |
| `CreateJobImpl(priority, job_task, location)` | construct a job handle for a parallel job |

Everything else has a default: `GetPageAllocator()` returns `nullptr`,
`OnCriticalMemoryPressure()` does nothing, `IdleTasksEnabled()` returns false, and
`GetStackTracePrinter()` returns null. The reference implementation of the whole interface is
`src/libplatform/default-platform.cc` plus its worker-thread runner and foreground runner:
318 + 610 + 218 lines, 1,146 in total, built on `base::Thread` workers
(`src/libplatform/worker-thread.{h,cc}`). A
single-threaded platform is a small fraction of that: one task queue, one `TaskRunner`
implementation, and time functions that read the HAL's tick counter.

The runtime flag `--single-threaded` ("disable the use of background tasks",
`src/flags/flag-definitions.h:4242`) removes the engine's demand for worker execution and
implies `single_threaded_gc`. A port that cannot create threads therefore builds with
`NumberOfWorkerThreads()` returning 0 and runs with `--single-threaded`, and the buffered
tasks execute through the foreground runner when the embedder pumps its queue.

Two consequences follow. First, the foreground runner is not optional even in
single-threaded mode: `GetForegroundTaskRunner` is pure virtual, and the engine posts to it
during GC finalization and compilation. Second, a substrate that cannot preempt must still
provide a way for the embedder to drain that queue at a defined point, because V8 assumes
tasks eventually run.

## 7. Time and stack bounds

Two time functions are pure virtual because V8 cannot assume a wall clock. `Date` and timer
semantics need `CurrentClockTimeMillis`; scheduling, GC heuristics, and tracing need
`MonotonicallyIncreasingTime`. Below the platform layer, `OS::TimeCurrentMillis` supplies the
default, implemented for POSIX in `platform-posix-time.cc` (34 lines) on top of
`clock_gettime`, and for Starboard in terms of `SbTime` calls.

Time zone support is a separate, unconditional requirement. `src/date/date.cc:36` constructs
`base::OS::CreateTimezoneCache()`, so every port defines it, and every port has to decide what
local time means:

| Backend | Timezone cache |
|---|---|
| `platform-linux.cc:66`, `platform-darwin.cc:108`, `platform-freebsd.cc:42`, `platform-openbsd.cc:38` | `PosixDefaultTimezoneCache`, using `localtime_r` |
| `platform-win32.cc:532` | `WindowsTimezoneCache` |
| `platform-starboard.cc:467` | Starboard time-zone API |
| `platform-qnx.cc:88`, `platform-solaris.cc:58`, `platform-aix.cc:82`, `platform-zos.cc:82` | per-OS caches |

A UTC-only cache is a defensible choice for a device with no time zone configuration, and it
is a dozen lines.

Stack bounds are the second unconditional requirement, and they are easy to overlook. V8
detects stack overflow by comparing the current stack pointer against a limit that it
computes from the thread's stack bounds, so it must know where the current thread's stack
begins and how much of it is reserved. Shared bookkeeping lives in `platform.cc` (112 lines,
`thread_local ThreadStackData`), and the per-OS query is `Stack::ObtainCurrentThreadStackBounds()`,
implemented in `platform-posix.cc:1446` with `pthread_attr_getstack`, and separately in the
Darwin, FreeBSD, Solaris, and AIX backends. A HAL port must answer this question for every
thread that runs JavaScript, or arrange for the embedder to supply the bounds explicitly.

## 8. Signals: the only consumer, and it is already absent on most ports

Signal handling in V8 exists for one purpose: the WebAssembly trap handler, which turns a
guard-page fault caused by an out-of-bounds access into a recoverable trap instead of a
bounds check. It is enabled per target by a condition list, and the list is short:

```c
// src/trap-handler/trap-handler.h:17-46 (abridged)
#if V8_HOST_ARCH_X64 && V8_TARGET_ARCH_X64 && \
    ((V8_OS_LINUX && !V8_OS_ANDROID) || V8_OS_WIN || V8_OS_DARWIN || V8_OS_FREEBSD)
#define V8_TRAP_HANDLER_SUPPORTED true
// Arm64 native on Linux, Windows, MacOS
// Arm64 simulator on x64 on Linux, Mac, or Windows
// RISCV64 (non-simulator) on Linux
#else
#define V8_TRAP_HANDLER_SUPPORTED false
#endif
```

Every other configuration, including Starboard, already runs WebAssembly with explicit bounds
checks and no signal handlers. A HAL port consequently needs no signal infrastructure, and if
WebAssembly is compiled out (`v8_enable_webassembly=false`) the trap handler, the alternate
signal stack, and the fault-recovery path disappear from the build entirely. This is the
clearest case in the whole contract of a capability that looks mandatory and is not.

The POSIX implementation of the handler is `handler-inside-posix.cc` with an accompanying
`handler-outside-posix.cc`; the Windows and simulator variants sit beside them. A port that
wanted trap-based Wasm bounds checking would have to supply equivalents plus a fault-recovery
mechanism; a port that does not want it supplies nothing.

## 9. Executable memory: JIT, jitless, and the DrumBrake condition

The compiler tiers need pages that are writable during code generation and executable during
execution. Three configurations avoid that requirement, and they have different costs.

`--jitless` is defined as "Disable runtime allocation of executable memory"
(`flag-definitions.h:984`), and `v8_enable_lite_mode=true` implies it at compile time
(`BUILD.gn:493`). In this mode Sparkplug, Maglev, and TurboFan are unavailable and execution
runs on Ignition bytecode; the heap still needs writable, readable pages, and it still needs
the page allocator.

`--wasm-jitless` runs WebAssembly in the DrumBrake interpreter rather than compiling it
(`flag-definitions.h:2364`), and it implies `--jitless`. DrumBrake is not available on every
target: it requires `v8_enable_webassembly` and pointer compression, and is supported on x64,
arm64, and riscv64 on Windows, Linux, macOS, and iOS. That dependency produces a non-obvious
interaction with section 5: a target that disables pointer compression to avoid the 4 GB cage
also loses the Wasm interpreter, and should build with `v8_enable_webassembly=false` instead.

When JIT is used, the substrate must also maintain instruction caches. `CpuFeatures::FlushICache`
is implemented per architecture (`src/codegen/riscv/cpu-riscv.cc`,
`src/codegen/ia32/cpu-ia32.cc`, and the mips64, ppc, and s390 variants), because the
requirement is an architectural property, not an OS one. A HAL for a non-coherent
instruction-cache core must provide that function even if it provides nothing else in this
section.

## 10. Peripheral services

The remaining `OS::` members serve diagnostics and tooling rather than execution:
`OS::FOpen`, `OS::OpenTemporaryFile`, `OS::Remove`, `OS::Print`, `OS::PrintError`,
`OS::FPrint`, `OS::Abort`, `OS::ExitProcess`, `OS::DebugBreak`, `OS::GetCurrentProcessId`,
`OS::GetUserTime`, `OS::GetPeakMemoryUsageKb`, `OS::SignalCodeMovingGC`, and
`OS::GetSharedLibraryAddresses`.

For an embedded integration these can return failures or write to a debug channel. `d8` needs
file access to read scripts and to write logs; an application that embeds the library through
the `v8::` API does not. `OS::GetSharedLibraryAddresses` feeds symbolization and profiling
and can return an empty vector. `OS::Abort` should not be a no-op: it is the path taken by
`CHECK` failures, and a device that silently continues after a failed invariant is worse than
one that resets.

## 11. A minimal configuration, and what each flag removes

The following argument set is self-consistent for a target with an MMU, no threads, and no
JIT. Each line deletes a specific requirement discussed above.

```bash
gn gen out/hal --args='
  is_debug=false
  symbol_level=0
  v8_enable_i18n_support=false
  v8_enable_webassembly=false
  v8_enable_pointer_compression=false
  v8_enable_sandbox=false
  v8_enable_external_code_space=false
  v8_enable_maglev=false
  v8_monolithic=true
  v8_use_external_startup_data=false
  target_cpu="arm64"'
```

| Argument | Removes |
|---|---|
| `v8_enable_i18n_support=false` | ICU: its data blob, its collation and formatting code, and the ICU-based timezone cache |
| `v8_enable_webassembly=false` | Wasm compiler, trap handler, alternate signal stack, DrumBrake |
| `v8_enable_pointer_compression=false` | the 4 GB-aligned cage and the tagged-pointer representation derived from it |
| `v8_enable_sandbox=false` | the 1 TB reservation and pointer validation on every heap load |
| `v8_enable_external_code_space=false` | the separate code cage; code range drops from 512 MB to 128 MB |
| `v8_enable_maglev=false` | the mid-tier optimizing compiler and its background jobs |
| `v8_monolithic=true` | component build requirements; produces `libv8_monolith.a` |
| `v8_use_external_startup_data=false` | the runtime dependency on a separate `snapshot_blob.bin` |

Two build-time facts remain regardless of the argument set. First, V8 compiles Torque sources
into CodeStubAssembler C++, so the build needs a working `torque` binary and a C++ compiler
that accepts the generated output. Second, the startup snapshot is produced by `mksnapshot`,
a host program; in the x64 build referenced here it is a 106 MB executable that runs during
the build and emits `gen/snapshot.cc`. A cross build therefore needs a host-capable V8 to run
`mksnapshot` before the target binary can be linked, and `v8_use_external_startup_data=true`
moves that blob from the binary into a file the target loads at startup.

## 12. The four constraints that cannot be flagged away

**C++20 and Abseil.** `include/v8config.h:13` is `#error "C++20 or later required."`, V8
declares `//third_party/abseil-cpp:absl` as a public dependency (`BUILD.gn:2958`), and 312
headers use `std::optional` alone. A freestanding toolchain without a hosted C++20 standard
library will not compile the engine, independently of the substrate work. This is the first
constraint a port encounters and the one most likely to end the project.

**Task-runner semantics.** `--single-threaded` removes the demand for worker threads but not
the API. `GetForegroundTaskRunner` and `PostTaskOnWorkerThreadImpl` remain pure virtual, and
the engine posts work to them during GC and compilation. The queue must be drainable from the
embedder's main loop.

**Executable memory or a slower engine.** Without JIT the engine runs Ignition bytecode; the
choice is a performance decision, not a portability one, but it is a decision that must be
made before the substrate is designed, because it determines whether the memory layer needs
`kReadWriteExecute` transitions at all.

**Maintenance against upstream.** A port is a file that must track `OS::` and `Thread::`
signatures, the sandbox and pointer-compression defaults shown in section 5, and the trap
handler conditions shown in section 8. The in-tree backends are maintained by the projects
that use them; an out-of-tree port is maintained by its author.

## 13. What a port consists of

The work decomposes into seven steps, and only the fourth is large.

1. **Declare the target.** Add a branch to `include/v8config.h` that defines `V8_OS_<HAL>`
   and `V8_OS_STRING`, and does not define `V8_OS_POSIX`.
2. **Add the header.** A `platform-<hal>.h` for anything the implementation needs to share,
   following `platform-win32.h` and `platform-posix.h`.
3. **Add the translation unit.** `platform-<hal>.cc` implementing the `OS::` memory members
   of section 4, the time members of section 7, the stack-bounds query, the timezone cache,
   and the diagnostics members of section 10 — 45 to 63 definitions, following the Starboard
   count rather than the POSIX one if the HAL supplies threads and time.
4. **Implement `Thread` and the synchronization primitives.** `Thread::Start`, `Join`,
   TLS-key creation and destruction, and the native handles behind `base::Mutex`,
   `base::ConditionVariable`, and `base::Semaphore`. If the substrate has no threads, these
   can be single-threaded implementations with the locking removed, because
   `--single-threaded` guarantees no concurrent access.
5. **Register the file set.** Add the sources to the OS-selection block in `BUILD.gn`
   (lines 7918–7995) so that the new backend replaces the POSIX one.
6. **Write the embedder platform.** A class deriving from `v8::Platform` that satisfies the
   eight pure virtuals of section 6. The following is the structure, not a compiled artifact:

```cpp
class HalPlatform final : public v8::Platform {
 public:
  int NumberOfWorkerThreads() override { return 0; }

  std::shared_ptr<v8::TaskRunner> GetForegroundTaskRunner(
      v8::Isolate*, v8::TaskPriority) override {
    return runner_;                       // single queue, drained by the main loop
  }

  void PostTaskOnWorkerThreadImpl(v8::TaskPriority, std::unique_ptr<v8::Task> task,
                                  const v8::SourceLocation&) override {
    runner_->PostTask(std::move(task));   // no workers: run on the foreground queue
  }

  void PostDelayedTaskOnWorkerThreadImpl(v8::TaskPriority,
                                         std::unique_ptr<v8::Task> task,
                                         double delay,
                                         const v8::SourceLocation&) override {
    runner_->PostDelayedTask(std::move(task), delay);
  }

  std::unique_ptr<v8::JobHandle> CreateJobImpl(
      v8::TaskPriority priority, std::unique_ptr<v8::JobTask> job_task,
      const v8::SourceLocation&) override {
    // Zero workers: Join() runs the job's ranges on the calling thread.
    return v8::platform::NewDefaultJobHandle(this, priority,
                                             std::move(job_task), 0);
  }

  double MonotonicallyIncreasingTime() override { return hal_ticks_us() / 1e6; }
  double CurrentClockTimeMillis() override { return hal_unix_ms(); }
  v8::TracingController* GetTracingController() override { return &tracing_; }
  v8::PageAllocator* GetPageAllocator() override { return page_allocator_; }

 private:
  std::shared_ptr<HalTaskRunner> runner_;
  HalPageAllocator* page_allocator_;
  v8::TracingController tracing_;
};
```

7. **Validate on the target.** The engine's own tests are the specification. A subset of
   `test/mjsunit` executed through the test runner, or a small embedder that parses and runs
   scripts, checks the parts of the contract that link successfully but behave incorrectly:
   page permission transitions, time monotonicity, and stack-limit detection.

A useful intermediate milestone is a build that links `v8_monolith` and links nothing else.
The undefined symbols at that point are exactly the `OS::` members the port has not
implemented, which converts the table in section 4 into a checklist generated by the linker.

## 14. Verdict by target class

| Target class | Feasibility | What dominates the work |
|---|---|---|
| Application processor with MMU and threads (Cortex-A, Linux-class SoC) | Practical; this is what the Win32 and Starboard backends are | page reservation semantics, thread layer, one `Platform` |
| MMU, no threads (single-core SoC with page tables, RTOS without pthreads) | Practical, with `--single-threaded` | foreground queue discipline; serial GC; no Isolate sharing across threads |
| No MMU, 32-bit, tens to hundreds of KB of RAM | Not practical | the heap's reservation and page-cycling model, the C++20/Abseil toolchain, and the interpreter's static footprint |
| MMU, JIT desired | Practical where W^X or RWX transitions exist | permission transitions per code page, instruction-cache maintenance |
| MMU, JIT forbidden | Practical with `--jitless` | performance: Ignition only, and no Wasm unless DrumBrake applies |

The boundary is the memory management unit, not the operating system. A substrate with page
tables can satisfy the memory contract with a few hundred lines. A substrate without them
cannot satisfy it at all, because the engine's GC allocates, decommits, and re-permissions
pages as a matter of routine.

## 15. Six claims the survey corrected

1. **"V8 requires POSIX."** It requires an `OS::` backend. Windows (1,945 lines) and
   Starboard (509 lines) are shipped backends that are not POSIX, and Starboard does not even
   define `V8_OS_POSIX`.
2. **"A new target is a build flag."** A new target is a detection branch in
   `include/v8config.h`, a header, a translation unit, and a `BUILD.gn` entry. There is no
   generic backend to select.
3. **"The sandbox size is a constant."** It is target-dependent: 1 TB by default, 128 GB on
   Android, ARM64 ChromeOS, riscv64, and loong64, and 16 GB on iOS
   (`kSandboxSizeLog2` is 40, 37, or 34). The 4 GB figure belongs to the pointer-compression
   cage, which is a separate reservation.
4. **"Signal handling is mandatory."** The only consumer is the Wasm trap handler, and it is
   disabled for every OS outside Linux, Windows, macOS, and FreeBSD, and for every
   architecture outside x64, arm64, and riscv64.
5. **"Jitless removes the memory manager."** Jitless removes executable-memory allocation;
   the page allocator, decommit, and permission transitions remain.
6. **"`v8::Platform` is a large interface to implement."** Eight members are pure virtual;
   the 1,146-line reference implementation exists because it also supplies worker pools,
   delayed queues, and tracing, none of which a single-threaded embedder needs.

## 16. Rules that generalize

**Separate the abstraction from its implementations before estimating the work.** Counting
`mmap` and `pthread` call sites across the tree produces a number in the thousands; counting
the definitions a backend must supply produces 45 to 63. Only the second number is a
schedule.

**Find the substitution seam, not the dependency list.** V8's memory backend is replaceable
at two levels because `PageAllocatorInitializer` asks the platform first and the OS second.
The seam existed before the port did, and finding it reduced the port's scope from "replace
mmap" to "implement nine required methods".

**Treat address-space budgets as part of the portability contract.** The 4 GB cage and the
1 TB sandbox are not tuning parameters; they are consequences of pointer representation and
pointer validation. A target that cannot reserve them must also accept the representation
change that comes with disabling pointer compression.

**Distinguish capabilities that are required from capabilities that are merely common.**
Signals, files, ICU, and JIT are all optional in this codebase, each behind its own flag, and
each documented by the condition that enables it. Reading the condition is faster than
reasoning about what a JavaScript engine "must" need.

**Make the linker write the checklist.** `platform-posix.cc` is 1,526 lines, but the subset a
particular target needs is exactly the set of symbols the link reports as undefined. A port
should be driven by a failing link rather than by a complete reading of the reference backend.

**Decide the execution model before the memory model.** Whether the target can run threads
and whether it can execute generated code determine which of V8's subsystems are compiled in,
and therefore which parts of the memory contract are exercised at all.

## 17. Repository map and status

```text
v8src/v8/
  include/v8config.h              V8_OS_* detection; Starboard branch at :135
  include/v8-platform.h           Platform (:1287), PageAllocator (:557), VirtualAddressSpace (:903)
  include/v8-internal.h           cage 4 GB (:167), sandbox per target (:218-250)
  src/base/platform/
    platform.h                    the OS class, Thread, Stack bounds
    platform.cc                   112 lines: stack bookkeeping, thread id forwarding
    platform-posix.cc             1,526 lines: 57 OS::, 9 Thread:: definitions
    platform-win32.cc             1,945 lines: 63 OS::, 8 Thread:: definitions
    platform-starboard.cc         509 lines: 45 OS::, 8 Thread:: definitions
    platform-posix-time.cc        34 lines: clock and timezone primitives
    mutex.cc, condition-variable.cc, semaphore.cc
  src/base/page-allocator.cc      default allocator, written against OS::
  src/utils/allocation.cc         PageAllocatorInitializer: platform hook, then OS fallback
  src/trap-handler/               Wasm trap handler and its per-OS variants
  src/libplatform/                reference Platform: 1,146 lines across three files
  src/date/date.cc                CreateTimezoneCache() call at :36
  BUILD.gn                        backend selection :7918-7995; sandbox defaults :798-802
```

The analysis in this report is derived from the checkout at `03ef05c9` (V8 16.1.0 candidate),
which is the same tree that produced `out/x64.release/d8` and `out/x64.release/obj/libv8_monolith.a`
in the preceding build session. No port was attempted; the file and line citations are
verifiable in that tree, and the counts of `OS::` and `Thread::` definitions are mechanical
counts of definition lines in each backend.

## 18. Related notes

- [[PROJECT REPORT - V8 and Node.js from Source - Toolchain Layers, Build Graphs, and Edge Counters - A Technical Deep Dive]] — the build that produced the checkout this analysis reads, including the GN arguments and the siso behaviour referenced in section 11.
- [[PROJECT REPORT - CTK-JS-020 QuickJS and the First Futamura Projection - A JavaScript Compiler from an Interpreter - A Technical Deep Dive]] — the engine family that fits a target without an MMU, and the interpreter-first design that makes such a target possible.
- [[ARTICLE - Playbook - Self-Contained Go Wasm and JavaScript Browser Applications]] — the alternative strategy of shipping a fixed artifact rather than compiling an engine per target.
