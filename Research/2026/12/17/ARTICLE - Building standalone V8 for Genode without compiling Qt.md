---
title: "Building standalone V8 for Genode without compiling Qt"
aliases:
  - GENODE-004 engine build study
tags: [article, genode, sel4, v8, chromium, cross-compilation]
type: article
status: active
created: 2026-12-17
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-004]
---

# Building standalone V8 for Genode without compiling Qt

The first time the two counters ran without Qt, the build still began by opening a file named `QtWebEngineCore_objects.rsp`. If we had removed the earlier WebEngine build directory, we would have been unable to build either counter. Both applications could start on a disk that contained no Qt library. Rebuilding them was a separate problem.

This distinction is observable. Ask the dynamic loader which libraries a running program requires and it can identify a small set of Genode libraries. Ask the linker which code went into the same executable and it will also identify statically linked objects. Ask the build system which programs produced those objects and another set of dependencies appears. Some run on the development machine, some run in the guest, and others consist of data that needs to be present at just one stage. A source archive can supply many of these inputs without every program in that archive ever being compiled.

I wanted a build in which the JavaScript engine could be produced from the Chromium sources in the Genode depot, independently of the Qt development tools and previously compiled WebEngine binaries. The experiment also had to run the same two applications that had exposed the difference. A library alone cannot tell us whether its assumptions about memory, startup data and event dispatch hold on seL4.

![The standalone engine running two locally supplied documents on the seL4 version of Sculpt.](_assets/genode-004-standalone-sel4.png)

The setup uses an x86-64 Linux development machine and a PC guest running under QEMU with KVM. I used the Genode 26.10 source tree with the 25.05 cross toolchain. The applications are Genode components on a Sculpt desktop. I tested both seL4 and Genode's base-hw kernel. Each counter has one trusted, local HTML page, one synchronous script, one number field and a button. The [companion article](ARTICLE%20-%20Running%20HTML%20applications%20on%20seL4%20with%20V8%20and%20litehtml.md) follows an input event through layout and painting. Here the subject is how the engine executing that script reached the guest.

> [!summary] What the build demonstrated
> The client uses Chromium's V8, built from source using its own GN graph. Both versions of the application ran without a Qt shared library. The second also built without a Qt SDK or WebEngine objects.
>
> Only one of 770 target objects differed between the two independent V8 builds. It carried the startup snapshot. Both guest executables produced the same eight seL4 frames.
>
> The client uses Genode libc and a native renderer. The separate Blink experiment stops at a dry run.

## What the word Chromium refers to in this build

The name Chromium can refer to a source distribution, a browser, or a collection of libraries used to implement parts of a browser. The choice matters when reporting a port. A working JavaScript engine establishes much less than a working browser. The interfaces supplied to the JavaScript program determine what the program can see and change.

In the original desktop, a C++ application created a Qt widget and asked it to display a document. Qt WebEngine integrated the Chromium implementation of a web page with the Qt application. Blink supplied web platform functionality, including the document implementation and layout. V8 implemented the JavaScript language. Chromium and Qt also performed work to display the result and dispatch further events. These are distinct responsibilities even when the linker puts much of their implementation in the same shared library. The [Qt WebEngine overview](https://doc.qt.io/qt-6.8/qtwebengine-overview.html) describes the integration that the earlier desktop used.

In the revised desktop, the V8 API is the interface between the C++ application and the JavaScript engine. Gumbo and litehtml parse and lay out each document. A small JavaScript file defines the document operations used by the two pages. A C++ implementation of litehtml's drawing interface writes into the buffer supplied to a Genode GUI client. The browser-specific implementation of the DOM, Blink layout, Chromium compositing and Qt are absent from this execution path. We did preserve the original program between the script tags. We made changes to presentation rules so the reduced renderer could draw the forms.

The following three configurations allow a useful distinction between the code in the running program and its build prerequisites.

| Configuration | Source of the JavaScript engine | Page rendering | Dependency on an existing WebEngine build |
|---|---|---|---|
| GENODE-003 pair | V8 compiled as part of Qt WebEngine | Blink, Chromium graphics and Qt | WebEngine itself is deployed |
| GENODE-004 first working pair | Selected objects and archives from that build, with a local V8 platform fix | litehtml and a native painter | The build reads two WebEngine response files |
| GENODE-004 independent build | GN target `//v8:v8_monolith` in its own output directory | The same native renderer | The build uses the GN and Chromium source directories from the distribution |

The original [ELF and GN survey](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt/sources/qt-audit.txt) makes a particularly useful control. The Qt application named 22 direct dependencies, 14 of them Qt libraries. The WebEngine core library itself named 17, including ten Qt libraries. The Chromium build arguments included `use_qt=false`. In the same configuration `is_qtwebengine=true`, external Ozone was enabled and the selected Ozone platform was `qt`. A single GN argument describes the choice made by the build rules that consume it. It cannot stand in for an inspection of the resulting application.

A much smaller application using the same WebEngine library would still load its dependencies. That is why simply deleting the widget creation code was insufficient. Using the browser's existing implementation would also leave the large browser services in the experiment. For two synchronous, packaged forms we could account for the operations required of the host one at a time. The price of that choice is a reduced web platform. A later section examines what happened when we requested Blink itself in a separate build.

## Three different sets of dependencies

Suppose we want to answer the question “Does this guest require Qt?” Begin by fixing the object under examination. The build of the engine, the assembly of a Sculpt disk and the execution of one client on that disk have different roots. A root is the target or package from which we start following dependencies. The set obtained by following dependencies recursively is its transitive closure.

```mermaid
flowchart TD
    A["Genode source and API archives"] --> B["C++ and C compilation"]
    C["Chromium source directory"] --> D["GN and Ninja graph for V8"]
    E["GN source directory"] --> F["Linux GN executable"]
    F --> D
    D --> G["Genode V8 static archive"]
    D --> H["ICU data file"]
    B --> I["Genode application link"]
    G --> I
    I --> J["Local binary archive"]
    H --> K["Shared read-only data"]
    J --> L["Two application packages"]
    K --> L
    M["Two documents and layout rules"] --> L
    L --> N["Sculpt image assembly"]
    O["Kernel, services and desktop packages"] --> N
    N --> P["Read back the disk"]
    P --> Q["Boot and exercise both clients"]
```

The **source inventory** names the material needed to prepare the experiment. A Genode depot is a collection of versioned archives. The publisher name, archive type, package name and version form parts of a path. The architecture appears in the paths of binary archives. An API archive supplies information a compiler or linker needs. A source archive supplies the implementation to compile. A package describes a runnable composition and its dependencies. A raw archive can supply files such as configuration, fonts, initial documents or data used at runtime.

The [source manifest](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/source-archives) contains 197 source, API, package and data entries. Its one Qt-named entry is `cproc/src/qt6_webengine/2026-10-27-a`. Two sibling directories below that entry supply the programs and libraries for this investigation.

```text
depot/cproc/src/qt6_webengine/2026-10-27-a/
  src/lib/qt6_webengine/src/3rdparty/
    gn/
      build/gen.py
    chromium/
      build/
      third_party/
      v8/
        BUILD.gn
        include/v8-version.h
        src/base/platform/platform-posix.cc
```

The revision of V8 in this archive is 12.2.281.28. Its platform code already contains Genode-specific changes. For example, it has a Genode implementation of `mprotect`. Choosing this distribution preserved work in the existing port and made it possible to compare the allocation failure against the actual guest libraries. Replacing it with a fresh upstream V8 checkout would change the revision, generated code, dependency versions and platform implementation simultaneously.

The source inventory covers the versioned depot inputs. Genode project code, the compiler and the separately pinned litehtml checkout are additional inputs. The desktop uses [litehtml v0.10](https://github.com/litehtml/litehtml/tree/9bc84b8b8d15a4e50f18b327aa30955048b441c2), including its bundled Gumbo sources. The build checks the complete Git revision after obtaining the tree. An existing checkout of another release is insufficient to reproduce the measurements.

The **binary archive closure** answers which products the source depot must make available for the deployment. The [root list](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/roots) contains 15 entries, including the two application packages and both kernel choices. Running `tool/depot/dependencies` on those roots, selecting binary paths and removing duplicates gives [95 entries](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/closure). Starting with the earlier 113-entry closure, the change removed 19 and added one. Both applications use the same new executable. Their distinct roles and initial values live in different raw packages.

The **running program's inputs** are narrower again. The loader maps the client and its shared libraries. Genode supplies service connections and read-only data. A program can also load plugins dynamically. Checking the executable's `DT_NEEDED` records covers direct dynamic dependencies. To look for accidentally packaged Qt plugins we must examine the actual depot on each disk. Counting the entries in the build-time closure would confuse availability during assembly with delivery on a particular disk. It would also count both kernel choices even though a given guest boots just one.

These distinctions determine the sequence of tests. We first ask if the engine can compile in an output tree with no Qt SDK or pre-existing WebEngine objects. We then ask whether the application link selected that engine. Next we compare the images with the local build. Finally we boot the disks and inspect both the page state and the component exit records. Each step has a failure mode the preceding step cannot expose.

## The first working link

A response file contains command arguments recorded in a file so a tool can consume them as a group. The WebEngine build produced separate lists of objects and archives. The object list contained 6,036 entries, including 163 under `obj/QtWebEngineCore/`. The archive list contained 1,152 entries. The interesting question was whether the dependencies needed for V8 could be selected without bringing the WebEngine integration code into the new executable.

The first build filtered both lists for entries under V8 and the ICU, Abseil and zlib directories. The Genode application supplied its own entry point. A small link probe established that the set was sufficient to resolve the engine symbols. Later, a single rebuilt V8 platform object supplied the allocation fix described below. The object had to precede the relevant archive search so the linker could resolve the platform symbols to that implementation.

This experiment was a convenient way to isolate two kinds of work. If the application had failed to handle an Enter key, we could have inspected our document implementation without first diagnosing a new GN toolchain. If the engine could not start in the component, we could work with the same cross compiler and much of the same engine code as the existing application. The first useful result came before any counters appeared. Both clients reached the same machine instruction and stopped.

The [first working revision](https://github.com/wesen/genode-sculpt/commit/998a75b6e3de6d38d456fa4c24c0517a32e01060) is retained so this stage can be examined directly. Its application file measured 29,410,776 bytes. Its SHA-256 begins `07b37d64d8d81a1f`. The disk checks for that revision showed only the Genode loader, C, math and C++ libraries in the application's dynamic dependencies. Those checks were valid evidence about the first guest. They could say nothing about which response files were consulted when it was built.

## A failure in the interval between two log messages

Each component prints the V8 version just before initializing the engine. After constructing the document, creating its JavaScript context, running the page and painting the initial state, the component prints a second message containing the word `loaded`. On the first seL4 boot both version messages appeared. Neither component reached the second message.

Here is the relevant sequence for one child, shortened to the fields that identify the failure. The [original excerpt](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/first-sel4-failure.txt) includes the line numbers, both children and the digests of the failing executable and disk.

```text
html_alpha   native V8 12.2.281.28
html_alpha   munmap: failed to lookup mmap region for address 0x405e00000
seL4         seL4_Fault_UserException
html_alpha   thread='ep' exception 3 ip=0x28d8b9e
```

There are two addresses here. The first was passed to the memory mapping interface. The second is an instruction pointer. A common mistake in reading such a trace is to ask which procedure contains the first address. A pointer into a data mapping need not have a corresponding entry in the program's symbol table. To find the code executing at the fault, we need the second address and the executable that was running at the time.

For this link the unstripped program and its linker map were available in the build directory. I used the following commands with `exe` set to the matching unstripped program. The literal addresses apply only to that revision.

```sh
addr2line -Cfie "$exe" 0x28d8b9e
objdump -Cd --start-address=0x28d8a60 --stop-address=0x28d8ba0 "$exe"
```

The result was `v8::base::OS::Allocate`. Its starting address in the map was `0x28d8a60`. Immediately before the recorded instruction pointer was an `int3` at `0x28d8b9d`. The next instruction was `ud2`. This sequence is consistent with the program trapping on a failed internal check. In this function, the way V8 arranges aligned mappings leads to an explicit check on the return value of `munmap`.

This step also separated the failure from an earlier observation about Chromium's PartitionAlloc. Both involve memory allocation. The call site here belongs to the virtual machine's own platform code. Applying a change to the other allocator on the strength of the word “allocation” would have left this check untouched.

### The alignment calculation

An allocator asks for a byte range of length `N` whose first address is a multiple of `A`. Assume that both are multiples of the system page size `p` and that `A` is a power of two, as in this path through V8. If a mapping starts on a page boundary, the largest distance to the next aligned start is `A − p`. The allocator can request extra space and discard the parts it does not intend to keep.

```text
requested = N + (A - p)
B = map(requested)
P = round_up(B, A)
prefix = P - B
suffix = requested - prefix - N

if prefix > 0:
    unmap(B, prefix)
if suffix > 0:
    unmap(P + N, suffix)
return P
```

Consider a small numerical example. Let a page be 4 KiB, the required alignment 16 KiB and the wanted length 32 KiB. Express the addresses relative to an aligned origin. If the new mapping starts at offset 4 KiB, its length is 44 KiB and it ends at offset 48 KiB. The aligned range starts at offset 16 KiB and ends at 48 KiB. The prefix has length 12 KiB and the suffix is empty. Releasing the prefix must preserve the remaining 32 KiB.

Now start the 44 KiB mapping at offset zero. The desired range is already aligned. The allocator releases the final 12 KiB at offset 32 KiB. That address lies inside the original mapping. This second example matters because even a system that always supplies an aligned base can encounter a partial unmap. In each case the initial mapping was large enough.

| Start in KiB | Initial length in KiB | Kept interval in KiB | Operation needed |
|---:|---:|---|---|
| 4 | 44 | [16, 48) | Release [4, 16) and preserve the remaining part |
| 0 | 44 | [0, 32) | Release [32, 44) by its interior start |
| 8 | 44 | [16, 48) | Release both [8, 16) and [48, 52) |

The example illustrates the arithmetic with small addresses. The guest log does not record the full original request and cannot establish the actual prefix and suffix lengths in the failed boot. We can establish the relevant requirements by following the source and the failed lookup.

### How this Genode libc represents a mapping

In [`file_operations.cc`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/libports/src/lib/libc/file_operations.cc), follow the anonymous branch of `mmap`. It first checks for `MAP_FIXED`. It then uses a memory allocator selected according to whether the requested protection includes execution. The allocation receives the requested length and a configured alignment. After clearing the memory, libc registers a record containing the returned address, the requested byte count and the fact that the mapping is anonymous.

In `munmap` the registry is queried using the supplied start. The code removes the matching entry before freeing its allocation. For anonymous memory the free operation is by address. The length does not instruct this path to leave behind a smaller mapping. For file mappings the file system implements a different path. Everything that follows concerns anonymous memory.

The three rows of the table now have concrete consequences. With a prefix at the registered start, the call can free the allocation that contains the range still needed by V8. With a suffix at an interior address, the start cannot be found as a registered mapping. The latter produces the diagnostic seen in both components. V8's `OS::Free` checks that `munmap` returned zero. The recorded location of the trap is consistent with inlining that operation into `OS::Allocate`.

It would be possible to implement general interval splitting in libc. Such a change would need to specify which allocations own the surviving intervals, how a subsequent unmap finds them, and when the underlying storage can be returned. File mappings and unrelated users of the registry would need their own tests. This experiment required a narrower operation already supported by the platform, namely allocating and freeing a whole aligned block.

### A change local to V8

The [platform patch](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/v8-genode.patch) changes three operations inside `V8_OS_GENODE` branches. Other platform implementations retain their existing code. The first change asks for exactly the wanted length. A configuration entry in [`raw/native.config`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/raw/native.config) requests alignment from the Genode allocator. The application uses the same exponent as the earlier browser port. The [libc configuration reader](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/libports/src/lib/libc/internal/config.h) reads `align_log2` into the alignment exponent. A value of 21 therefore requests a multiple of 2,097,152 bytes.

```text
allocate(size, alignment, permission):
    base = map_anonymous(size, permission)
    if base exists and base mod alignment is nonzero:
        free_mapping_at_original_start(base, size)
        return no_mapping
    return base
```

There is a reason for testing the returned address even after configuring libc. V8 supplies an alignment on each call. An address aligned to 2 MiB satisfies any power-of-two alignment dividing 2 MiB. That calculation says nothing conclusive about a request for a larger alignment. The address check enforces the contract for the actual call. Using the previous configuration kept that parameter constant during the comparison. We have measured successful startup under this setting. The experiment does not identify the smallest alignment that could serve all these requests.

The second change affects `OS::Release`. A request to release a tail leaves the underlying allocation in place. When the original start reaches `OS::Free` the whole allocation can be freed. The virtual machine may therefore have a smaller logical range in use than the storage still charged to the component.

The third change affects `OS::DecommitPages`. The implementation in this port cannot replace pages at fixed addresses through anonymous `MAP_FIXED`. The patch clears the requested bytes in place. This supplies zero contents for reuse while retaining the backing memory. It does not reclaim those pages or make an inaccessible address range. Any estimate of the cost of this choice needs to account for both the writes required to clear memory and the remaining allocation.

The distinction between contents, accessibility and ownership is important. A zero-filled buffer can still be readable and writable. The Genode-specific `mprotect` already provided in this distribution performs cache work for executable memory and returns success. It does not implement a general set of protection transitions. This experiment uses local, trusted scripts and a JIT-less build. A successful counter trace gives no basis for assuming arbitrary network scripts can be isolated by these mechanisms. Running a separate component per window also does not repair page protection semantics within one component.

With the new allocation policy, initialization progressed through both scripts and the first paint on both kernels. Repeating the test on the first working version with one client reaching 1,000 gave us a basis for comparison with the independently compiled engine. The change acts at a specific call site. It leaves the shared libc implementation and the existing Qt desktop available for other experiments.

## Generating the engine without configuring Qt

The next step was to remove the dependency on the response files. V8 already has a GN target that constructs a static archive for an embedder. Using it allows the original build rules to decide which internal libraries belong together. An independently maintained list of thousands of object files would have to change whenever V8 moved code between targets.

GN reads a set of build descriptions and emits a graph of build actions. Ninja executes the resulting actions. In the standard [V8 build procedure](https://v8.dev/docs/build-gn), generation and compilation are separate steps. That separation is useful for a port. Resolving target dependencies, invoking cross compilers and starting a binary on another operating system fail for different reasons.

### The program that generates the build

There was a small but observable dependency even before configuring V8. Our earlier development machine already had a GN executable supplied by the WebEngine host build. Using that binary would let the experiment proceed quickly, but a new checkout without the host tools would still need a way to obtain it.

The sibling `gn` source directory has its own Python bootstrap program. [`build-v8.py`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/build-v8.py) invokes `gn/build/gen.py` with the Linux C and C++ compilers, linker and archiver and then asks Ninja for `gn`. The bootstrap takes 200 Ninja actions from an empty build directory in this setup.

One of the command-line arguments is surprising in a build intended to remove Qt.

```text
--qt-version 6.8.3.qtwebengine.qt.io
```

The distribution's `gn/src/gn/gn_main.cc` includes `qt_version.h`. Its bootstrap writes that header with a string definition named `QT_GN_VERSION`. Running the resulting `build/native-v8/gn/gn --version` printed exactly `6.8.3.qtwebengine.qt.io`. This is a version of the distributed GN tool. The version of the guest engine is obtained independently from `v8::V8::GetVersion()`.

Tracing the argument to its use explains why a raw search for the two letters “qt” in all build files gives a misleading result. Reading the ELF dynamic section of the new GN binary showed `libgcc_s.so.1`, `libc.so.6` and `ld-linux-x86-64.so.2`. I compared the graph generated by the earlier GN with the graph produced by this bootstrap. The two input inventories matched at 6,521 paths in that comparison, and the target V8 base rules were identical. The independent build described below starts with the new bootstrap.

### A private path to one modified source file

The platform patch needs to be visible to GN in the place where V8 expects to find its POSIX implementation. The source archive also serves the existing browser. Editing it in place would change a shared input under a versioned name. A full second copy of Chromium would avoid that problem at a considerable storage cost. We had 8.6 GiB of free filesystem space when configuring the build.

The chosen layout creates private directories along the path to the one file that differs. Other children of each directory are symbolic links to the corresponding entries in the original source tree. In the following excerpt the directories on the left are private and the arrows name unmodified siblings.

```text
build/native-v8/chromium/
  build/                          -> distribution/chromium/build/
  third_party/                    -> distribution/chromium/third_party/
  genode/                         -> native_html/gn/
  v8/
    BUILD.gn                      -> distribution/chromium/v8/BUILD.gn
    include/                      -> distribution/chromium/v8/include/
    src/
      base/
        platform/
          platform-posix.cc          private patched file
          platform.h              -> original platform.h
          ...
```

The Python loop walks the path components of `v8/src/base/platform/platform-posix.cc`. At each level it creates the directory and links each sibling except the component it is about to descend into. At the leaf it invokes `patch` with a separate output filename and replaces the private file after the patch has succeeded. The script repeats the operation when either the input file or patch is newer than the private copy.

This arrangement is intended for the pinned source archive. It has no snapshot of all the unchanged files. Replacing the content at the source path changes the meaning of the symlinks. A comparison between builds therefore needs the archive revision as well as a digest of the local patch. The clean build creates these directories again so it cannot inherit a local patched object from the ordinary build.

### Choosing a GN root

The custom [`gn/v8.gn`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/gn/v8.gn) contains two assignments.

```gn
buildconfig = "//build/config/BUILDCONFIG.gn"
root = "//v8:v8_monolith"
```

The first retains Chromium's build configuration machinery. The second selects the label from which GN starts resolving dependencies. The double slash identifies the root of the GN source tree. The part before the colon identifies a directory and the part after it identifies the target in that directory's `BUILD.gn`.

In the pinned `v8/BUILD.gn`, enabling `v8_monolithic` makes this target available. The file asserts that component builds are disabled and that V8 startup data will be embedded. The target depends on V8, its base library and its platform support. GN selects the internal dependencies. The resulting archive includes code from several libraries even though the final filename contains just the V8 name.

A target-specific root has a measurable effect. The V8 generation probe produced 1,641 GN targets from 363 files and an initial Ninja plan of 2,115 actions for the monolith and ICU data. A GN target can expand into many compilation commands, and it can also exist without being needed for the requested Ninja output. Consequently the numbers of GN targets, input paths, Ninja actions and archive members need not agree.

I initially specified `use_qt=false` in this graph as well. GN reported that the argument had no effect. The configuration that declares the switch was no longer reached. I removed it and inspected the commands and compiler dependencies instead. The absence of the argument in the final file is deliberate.

## Two compilers for the same processor architecture

If the host and guest processors are both x86-64, why is a cross compiler necessary? A processor instruction set specifies which operations the CPU can execute. A linked program additionally assumes a calling convention, startup code, runtime libraries, thread-local storage, symbols and rules for loading objects. A C++ header can also compile different class definitions depending on target configuration. Similar instructions do not guarantee that two translation units agree on these properties.

A build of V8 runs programs that produce code for other stages of the build. Torque processes descriptions of builtins and generates source material. The snapshot generator executes on the host and constructs data describing an initialized virtual machine. Both programs need to run during the build. The final C++ engine and the compiled startup data must instead be usable by the Genode client.

```mermaid
flowchart LR
    subgraph Host["Linux programs that run during the build"]
        H["Linux C++ compiler"] --> T["Torque"]
        H --> M["mksnapshot"]
        T --> S["Generated engine sources"]
        S --> M
    end
    subgraph Guest["Objects destined for Genode"]
        C["genode-x86-g++"] --> A["Engine objects"]
        S --> A
        M --> D["Generated startup data and builtins"]
        D --> X["Cross-compiled startup objects"]
        A --> L["libv8_monolith.a"]
        X --> L
        L --> P["native_html"]
    end
```

The diagram follows selected dependencies. It omits utility programs and stamps and does not imply that the two toolchains run in sequential phases. Ninja can compile guest code while it is still building a host generator. The important ordering is local. The actions that consume generated files must wait until those files exist.

The [custom toolchains](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/gn/BUILD.gn) use Chromium's `gcc_toolchain` template. This preserves the compile, archive and dependency tracking rules already used by this version of the project. Three assignments in [`gn/args.gn`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/gn/args.gn) select which one performs each job.

```gn
custom_toolchain = "//genode:target"
host_toolchain = "//genode:host"
v8_snapshot_toolchain = host_toolchain
```

| Property | Build host | Guest target |
|---|---|---|
| Compiler | `/usr/bin/c++` | Genode 25.05 `genode-x86-g++` |
| GN operating system | `linux` | `freebsd` with the Genode port definitions |
| CPU for this experiment | x64 | x64 |
| C and C++ interfaces | Linux host headers | cproc libc 2026-10-27 and stdcxx 2026-09-28 APIs |
| Representative results | Torque and `mksnapshot` | platform object, snapshot objects and engine archive |

The label `freebsd` selects BSD branches in the Chromium configuration used by this port. The target flags include `-D__FreeBSD__=12` and `-D__GENODE__`. The latter selects Genode behavior in the imported code. The compiler, target headers, actual object files and eventual Genode link determine what can run in the guest. There is no FreeBSD kernel in the boot sequence.

The target compilation uses `-nostdinc` and lists the Genode C, C++ and compiler-provided header directories explicitly. Otherwise a header discovered through the development machine's ordinary search path could supply host-specific declarations to a target object. The C++ flags include `-fno-extern-tls-init`, confined to C++ invocations after the first run showed warnings on C files. The target also uses the large x86-64 code model and position-independent code as in the underlying port.

This detail is worth verifying in the actual command output. A graph can contain names such as `host` and `target` while both rules still invoke the same compiler through an unintended default. In this build the guest platform command contains `genode-x86-g++`, `-D__GENODE__`, `-DV8_LITE_MODE` and `-DV8_JITLESS`. The host program can be executed directly under Linux. The guest application is tested on Sculpt.

### Controlling the size of the build

The Chromium distribution enabled debugging information even in a configuration named `no_symbols`. Looking at the generated command showed `-g2` despite the symbol-level settings. Supplying a later `-g0` in the toolchain disabled that output. The decision reduced storage pressure and made it practical to run an independent second build. The cost is that source-level debugging information may be unavailable. Retaining the linker map remains useful for locating symbols and identifying archive members.

The build uses four concurrent Ninja jobs, following the working Genode client build on this machine. The source aggregation setting combines at most eight inputs in a generated translation unit, inherited from the earlier successful configuration. Those choices affect memory pressure and build time. They are observations about the lab setup, not a claim about a universally optimal job count. The initial build log includes messages about C++20 constructor spelling and optimization diagnostics from the imported sources. Completing the build with warnings enabled does not establish that all upstream diagnostics have been investigated.

### Which JavaScript engine is inside the archive?

The graph must be compatible with a small, synchronous JavaScript application. The chosen configuration enables V8 lite mode, disables pointer compression and the V8 sandbox, keeps internationalization and embeds startup data. In `v8/gni/v8.gni` the default choices for WebAssembly and TurboFan depend on lite mode. In `v8/BUILD.gn` the choice of lite mode also sets the default for JIT-less execution. In `v8/src/flags/flag-definitions.h` a build defining `V8_JITLESS` makes the jitless flag true and read-only.

This is different from passing a startup flag to a full-featured engine. The early application set `--single-threaded --jitless` as a string at runtime. That engine printed a warning when it disabled the conflicting WebAssembly exposure flag. In the independent build, the client requests `--single-threaded` and creates a single-threaded platform. The decision to run without a just-in-time compiler was made when building the library. Runtime choice of the platform and compile-time choice of engine features are two separate operations.

A log line mentioning compilation of a compiler or Turboshaft for the host may seem inconsistent with that decision. Examine the path of the output. In this graph `host/obj/v8/v8_compiler_for_mksnapshot_source_set` contains code used by the program generating the initial state. The build machine is doing compilation work that the running guest will not do. JIT-less execution also leaves precompiled native routines in the executable. The [V8 account of JIT-less execution](https://v8.dev/blog/jitless) explains the distinction between producing native code during execution and using code prepared earlier.

The following fields can be checked in the generated `v8_features.json` and the compile rules. This is a useful second source of information when a GN argument has a default that depends on other arguments.

| Observation | Value in this build | Consequence for this test |
|---|---|---|
| `v8_enable_lite_mode` | true | The lite defaults apply |
| `v8_enable_webassembly` | false | The program cannot require a WebAssembly module |
| `v8_enable_pointer_compression` | false | Embedder and target use the uncompressed configuration |
| `v8_enable_sandbox` | false | The experiment makes no claim based on the V8 sandbox |
| `v8_enable_i18n_support` | true | The client must provide matching ICU data |
| `V8_JITLESS` in target rules | defined | The engine's jitless flag is fixed at build time |

Disabling internationalization looked attractive because neither counter explicitly calls `Intl`. In this distribution the configuration without ICU failed during GN list processing involving `src/objects/js-display-names.cc`. Retaining ICU let the graph generate without another modification to V8's build rules. The data file has a measured length of 10,717,680 bytes. That is the size of a file, not a measured per-client increase in private memory.

Internal startup data and ICU data serve different purposes. The first contains state prepared for the engine. The second supplies information for internationalization. Disabling external startup data embeds the former and leaves the latter as a separate runtime file. The application installs `icudtl.dat` as a read-only input and calls `v8::V8::InitializeICU("/icudtl.dat")`. A successful archive build alone would not test that packaging step.

## What the linker actually selected

The end of the first Ninja run provides a compact test of the host and target distinction. At action 2,107 the linker produced `host/mksnapshot`. At 2,108 a GN action invoked the snapshot generator for the target. The final action, 2,115, produced `obj/v8/libv8_monolith.a`. I then regenerated with the final language-specific flags. This rebuilt a subset of the C objects and dependency records in 26 actions before the application link. The [build excerpt](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/standalone-build.txt) separates the two invocations.

A static archive is a collection of object files. It is possible to look at its contents before linking an executable. A member name tells us something about the origin of an object. Its actual bytes supply a stronger test, especially when two toolchains have produced objects with the same name.

In this build both toolchains produce `platform-posix.o`. The host file must implement the platform operations of the utilities running under Linux. The target file was compiled with the Genode branches of the source enabled. It would be possible to find a plausible filename in the archive without having the right implementation.

```sh
out=build/native-v8/out
archive="$out/obj/v8/libv8_monolith.a"

ar t "$archive" | grep platform-posix
ar p "$archive" platform-posix.o | sha256sum
sha256sum "$out/obj/v8/v8_libbase/platform-posix.o"
sha256sum "$out/host/obj/v8/v8_libbase/platform-posix.o"
```

The archive listed exactly one `platform-posix.o`. The archive member and the target object had the digest beginning `6c66c28210cb49ad`. The host object began `a255a99d37aff9c1`. The [audit program](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/06-audit-v8.py) additionally compares the member and target byte streams for equality. This test would identify a mistakenly included host object even if both tools printed the same processor architecture in their ELF headers.

The next question is whether the application actually links the object we just inspected. The Genode [`target.mk`](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/src/app/native_html/target.mk) includes the V8 headers from the private source tree and supplies the corresponding feature definitions to the client. It contributes the archive and a request for a link map to `EXT_OBJECTS`. The essential lines are these.

```makefile
MONOLITH := $(V8)/out/obj/v8/libv8_monolith.a
CC_OPT += -DNDEBUG -DV8_INTL_SUPPORT -DV8_LITE_MODE -DV8_JITLESS
EXT_OBJECTS += -Wl,--no-whole-archive $(MONOLITH) -Wl,-Map,$(OBJ)/native.map
$(TARGET): $(MONOLITH)
```

The archive is searched for the objects required by the link. Setting `--no-whole-archive` at this point avoids requesting that every member be included. The final line makes the dependency visible to Make. An update to the archive can then trigger a new application link even if no application source file has changed. The link map contains `libv8_monolith.a(platform-posix.o)`, which ties the checked object to this particular client.

The map is useful for another reason. A program using a static V8 can execute real JavaScript without naming any V8 shared library. Searching the dynamic section for the word `v8` would miss the engine. The map and the startup message have distinct roles. The first identifies the implementation included by the linker. The second confirms that the running program reached that implementation and could query its version.

### Inspecting the inputs at multiple stages

Here are the sizes of the main artifacts in the ordinary worktree. The [audit record](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/standalone-audit.txt) includes the full digests. The numbers are byte counts. The archive includes material that may never contribute to a particular executable, and the host utility never goes onto the guest disk as part of this application.

| Artifact | Bytes | First sixteen hex digits of SHA-256 |
|---|---:|---|
| Linux GN executable | 4,431,248 | `50b731da9cff07dd` |
| Genode V8 archive | 53,281,518 | `4418bcfa0df33de5` |
| ICU data | 10,717,680 | `7bf96c193befbf23` |
| Genode client | 16,296,280 | `272f222be267beed` |

A search of explicit filenames is useful but incomplete. Some dependencies are recorded when GN generates a rule. Others are discovered later by the compiler as it reads included headers. The linker records the selection of archive members later still. We checked these stages independently.

| Record | Size of the inspected output | Question addressed |
|---|---:|---|
| `ninja -t inputs v8_monolith` | 6,521 lines | Does the graph name the platform source in the private tree? |
| `ninja -t commands v8_monolith` | 2,115 lines | Does the specific target platform invocation use the cross compiler and Genode and V8 definitions? |
| `ninja -t deps` | 271,669 lines | Which dependencies did the compiler record, and is the platform record valid? |
| `ar t` | 770 lines | Is there one platform object among the members? |
| Genode link map | 167,799 lines | Is that member used in the final application? |
| `readelf -d` on GN and the client | 32 and 21 lines | What are the direct dynamic dependencies of each executable? |

These are counts of output lines. They describe a particular tool invocation. In particular, 271,669 lines of compiler dependency output include headings, separators and repeated paths. They do not imply that the build required 271,669 distinct headers. The archive and map checks are likewise specific to this version of the toolchain.

The audit looks for known Qt program and library names, toolkit preprocessor definitions, Qt SDK directories and old WebEngine output paths. The source archive name is allowed. The script also requires positive evidence about the expected compiler, flags, object and link. A search that found no Qt names in an empty input would not by itself tell us anything about the build.

### Rebuilding without earlier application products

A large development checkout may contain programs that make an incomplete build appear to work. We can test this directly by starting the same build in a new directory and making only the intended project inputs available there. The [clean build experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/07-clean-build.sh) starts at `build/native-clean`. The directory has to be new because it is the experimental control.

The script copies the Genode build machinery, base repository, application and the two shared HTML inputs. It supplies the following materials through links to exact paths in the prepared checkout.

- The Genode cross toolchain and the pinned litehtml source tree.
- The ten API directories named in `native_html/used_apis`.
- The font rasterizer header distribution, the window layouter package and its initial rules.
- The two source directories `gn` and `chromium` from the versioned WebEngine source archive.

There is no `build/tool` directory and no `depot/cproc/bin` at the start of this copy of the experiment. The build has to generate its own GN executable, Ninja files, V8 library, client and local packages. After compiling, the script executes the exact page programs in the host test and repeats the artifact checks inside that directory.

The first clean invocation generated GN, the V8 archive and the client successfully, then stopped with `sed: can't read repos/gems/experiments/html_window/raw/index.html`. The test setup had copied `index.html` into the directory above `raw`. I corrected the copy destination to preserve the relative input path, checked the original and misplaced file with `cmp` and resumed the same build in place. Ninja had no remaining work for GN or V8. Packaging, the Node checks and the independent engine audit then passed. The [clean audit](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean-audit.txt) is from the corrected run. The source of the failure was the construction of the test directory. No Qt file was needed to resolve it.

#### Why the two executables have different digests

The independent build produced a client of exactly 16,296,280 bytes, the same length as the ordinary build. Its SHA-256 began `fdbc0cd9b629b4b9`. The ordinary client began `272f222be267beed`. An assertion that the second build was bit-for-bit reproducible would therefore be false. We can ask a more useful question. At which stage did the bytes first diverge?

The [comparison program](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/13-compare-v8.py) enumerates the object paths under the two Ninja output directories, requires the sets of paths to match and compares their contents. All 848 host objects matched. Of 770 target objects, 769 matched. The differing object was `obj/v8/v8_snapshot/v8_snapshot_jumbo_1.o`. The two Linux GN executables, the two `mksnapshot` executables, the generated assembly containing embedded builtins and the ICU data were identical.

The generator emits a C++ array in `gen/v8/snapshot.cc`. In these builds the array contains 328,147 bytes. The comparison reads the numeric initializer and reconstructs its exact bytes. It locates the read-only data section whose name contains `blob_data` in each client using `readelf -SW` and verifies the entire section against that build's array. In both executables this region begins at file offset 14,071,984. The two arrays differ at 11,014 byte positions. The sizes of the textual C++ files can differ even when the arrays have equal lengths because decimal integers have variable numbers of characters.

There is one more difference. The stripped client names its separate debug file in `.gnu_debuglink`. The final four bytes in that section are a checksum. I verified each against the CRC of the corresponding `native_html.debug`. After excluding just the confirmed snapshot region and those four checksum bytes, the remaining contents of the two executable files were identical. The comparison works on copies held in memory. Both actual executables retain their original startup data and checksum.

The two `mksnapshot` commands were identical and included an explicit random seed of 314159265. I repeated the action using the same host executable, changing only the output filenames so it could not overwrite either build. The resulting snapshot had the same length and differed from both previous snapshots. The assembly matched again. This [repeat experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean-comparison.txt) localizes the observed variation to the generation of startup data. It does not establish which internal state caused it. A fixed random seed alone was insufficient to reproduce these bytes.

The most relevant test of the clean executable is to run it. Genode's run tool already accepts `--depot-dir`. I verified that its argument parser selected the requested directory, then supplied a depot containing the new local application packages and the same source-built desktop and runtime services. This [separate image assembly](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/12-clean-image.sh) produced a third seL4 disk without overwriting either earlier disk. The checker examined the extracted depot against the selected inputs. Comparing all 32 binary paths and digests showed one changed file, `native_html`. The [clean disk](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean-disk.txt) contained the expected `fdbc0cd9b629b4b9` client.

The [clean seL4 replay](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean/sel4-replay.txt) produced Alpha 42, Beta 110, Alpha exit, Beta 120 and Beta exit. The parent recorded zero for each exit. All eight complete frame digests matched the ordinary seL4 sequence. Each client was charged 37,896,192 bytes and 418 capabilities before the first close. The clean guest results support repeatability of the tested behavior across the two independently generated snapshots. They do not establish bit-for-bit reproducible executables.

This is a clean application build on a prepared development machine. The source archives and compiler installation were shared. The clean directory was not a container with an independent operating system, and the build could still access ordinary Linux development tools. The experiment did not download the world again or rebuild the whole operating system a second time. These limits matter when interpreting a successful clean build.

## Reading back a Sculpt image

The application build installs two local packages. They refer to a common binary and common configuration but have different `index.html` and `role` files. The component's `runtime` description asks for GUI, real-time clock and region-management services. Its read-only inputs include the font, the engine's ICU data and the JavaScript that supplies the form operations. The virtual file system makes those inputs visible under the paths used by the C++ program.

The [image builder](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/tool/build-sculpt-source) takes a manifest directory and the profile `native`. It resolves the requested roots, compares the dependency closure to the pinned list and checks that each binary has a corresponding source directory and build metadata. It assembles separate boot images for seL4 and base-hw. The existing Genode services and boot components are locally compiled products from the source campaign. The ordinary native run reused those products. It rebuilt the new application and assembled the disks again.

Image assembly introduces two opportunities for accidental substitution. A package description could still refer to the Qt application. Alternatively, the local output could be correct but the disk could contain an earlier executable. Inspecting a worktree file after assembly would miss the second problem. The [image checker](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/tool/check-sculpt-image) reads the third partition's sector boundaries from the GPT and extracts the depot from the ext2 filesystem with `debugfs`.

The check has four independent parts.

1. Compare the installed local documents, role files, shared application data and window layout rules against the prepared inputs.
2. Scan the extracted depot paths for recognizable Qt libraries, QML, Qt Quick, integration plugins and Falkon. For each file beginning with the ELF magic, inspect the dynamic section and check its library names as well.
3. Require the client to have exactly `ld.lib.so`, `libc.lib.so`, `libm.lib.so` and `stdcxx.lib.so` as its direct dependencies. Construct the ordered path and SHA-256 list from the actual binary directories and verify those digests against the local outputs.
4. Compare the disk's boot loader file `/boot/bender` with the one supplied by the boot preparation step.

The checks counted 28 ELF files and 32 binary-directory files on each disk. All 32 binary paths and hashes agreed between the disks. The image digests themselves differ. That is expected because the boot contents include different kernels. Neither number describes how many ELF files the whole operating system loads. The scope of the executable scan is the extracted depot.

| Disk | SHA-256 prefix of disk | SHA-256 prefix of the client on disk |
|---|---|---|
| seL4 | `01a996aca12e2db8` | `272f222be267beed` |
| base-hw | `d4a64b80595970ab` | `272f222be267beed` |

The [disk record](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/disks.txt) and [per-file list](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/native-binaries.sha256) preserve the full values. A path scanner could miss a library deliberately renamed to obscure its identity. A static object could also lack an obvious dynamic reference. This is why the argument for the standalone build includes a fresh graph and compile and link records in addition to inspection of the deployed image. It is an audit of this controlled build, not a general procedure for identifying arbitrary binary provenance.

## Testing the engine after the link

An engine can have the right symbols and still fail on the first attempt to use its allocator. We know this because the initial version did exactly that. A good end-to-end test should exercise the operation that previously failed and then go far enough to distinguish a partially initialized client from an interactive one.

At startup the Genode component loads the font and HTML from read-only files. Parsing collects the page script and locates the elements used by the application. The engine then initializes its platform and ICU, supplies an array-buffer allocator and creates an isolate. The isolate owns the running virtual machine state. Within it the host creates a JavaScript context that persists across input callbacks. The functions and objects created by the page program must survive until those callbacks arrive.

The [embedding guide](https://v8.dev/docs/embed) describes V8's distinction between local and persistent handles. In the application a `v8::Global<v8::Context>` retains the context. Each call into the engine opens an isolate scope and a handle scope and enters that context. The client compiles the host definitions followed by the original inline program. Later calls look up `activate` and `displayed` in the same context. If the host were to reconstruct the context on every key, an edited amount would disappear before submission.

The host test extracts each packaged inline program and compares its exact string to the script in the original HTML file. It then exercises the form using Node's VM API. The host test is useful for detecting changes introduced when packaging the document. The Node process uses its own runtime. Only the guest test exercises the newly compiled engine with the Genode allocator and its startup data.

I used QEMU's q35 model, KVM acceleration, an 8,192 MiB guest and a 1024 by 768 VGA display in snapshot mode. The seL4 guest used one virtual processor and base-hw used two. The CPU choices follow the earlier successful runs. This is a functional comparison across two known guest configurations. Changing the number of virtual CPUs at the same time as the kernel precludes attributing measured cost differences solely to the kernel.

The test begins after both applications have printed their initial state and completed the first paint. It sends Enter to the first client, switches focus, submits the second form, switches back and closes the first. The surviving client receives another Enter and is then closed. The expected value after that last Enter depends on which client received the initial event.

| Test | First submission | After switching | First exit | Survivor | Final exit |
|---|---|---|---|---|---|
| seL4, Alpha selected | Alpha 42 | Beta 110 | Alpha 0 | Beta 120 | Beta 0 |
| base-hw, Beta selected | Beta 110 | Alpha 42 | Beta 0 | Alpha 43 | Alpha 0 |

![The base-hw trace immediately after the second Alpha submission. The other component has already exited.](_assets/genode-004-standalone-hw-survivor.png)

The two parent records in each case establish that each child terminated and the parent observed its return value. A hidden view would not supply that evidence. The [frame manifest](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/frame-pairs.sha256) also matched all sixteen corresponding PNGs from the earlier native client. This is a comparison of the two native builds. Neither run uses Blink for layout.

A separate base-hw boot tested the amount field. Starting with 10, we sent two Backspaces and Enter. The required input was empty and the page still displayed 100. Entering 7 and pressing Enter produced 107. A pointer press on the other client's button produced 42. After that client exited, submitting Beta again produced 114. This exercises persistent page state, script execution and the conversion of a hit on a rendered button into the same form operation as a key press.

### Inspecting memory before and after the change

The new executable is 13,114,496 bytes smaller than the first native version, a reduction of about 44.6 percent. That comparison uses the file lengths in the binary depot. The manager's measure of RAM charged to a protection domain is different. We sampled it immediately before the first close in the two short traces.

| Configuration | Bytes per counter | Capabilities per counter | Depot ROM bytes |
|---|---:|---:|---:|
| seL4, reused V8 objects | 37,310,464 | 416 | 53,747,712 |
| seL4, standalone V8 | 37,896,192 | 418 | 40,550,400 |
| base-hw, reused V8 objects | 35,811,328 | 61 | 53,395,456 |
| base-hw, standalone V8 | 36,360,192 | 59 | 40,243,200 |

Both clients had the same reported usage within each row. On seL4 the counter charge increased by 572 KiB while the depot ROM charge decreased by 12,888 KiB. On base-hw the corresponding differences were an increase of 536 KiB and a decrease of 12,844 KiB. The service that supplies program and data objects has a separate account. It would be wrong to subtract a reduction in that shared service from every counter's measured charge. The observations also cannot isolate the contribution of a single build flag because the archive selection, engine configuration and libc initialization changed together.

During the seL4 boot the mapping registry reported cache flushes. The [short serial record](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/sel4-events.txt) includes these messages and the subsequent state transitions. Genode's seL4 [memory space implementation](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/base-sel4/src/core/include/vm_space.h) can flush cached page entries and retry an insertion. A warning mentioning the depot ROM domain and RAM in that path identifies a different operation from the original V8 partial-unmap failure. Both native clients also recorded `minherit` as unimplemented. The experiment supplies evidence of functionality with these diagnostics present. It does not certify every libc or virtual memory operation.

For a longer operation we started Beta at 100 again. The first four-digit value reached by adding 10 is 1,000. This determines the number of inputs, `(1,000 − 100) / 10 = 90`. The test checked every result, closed Beta, submitted Alpha and checked the two parent exit records.

![The ninetieth input on the seL4 build made from the standalone archive. Alpha has not received a submission yet.](_assets/genode-004-standalone-thousand.png)

In the [standalone series](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/series-summary.txt), the manager supplied 22 samples per client for the comparison interval. Alpha's charge remained at 37,896,192 bytes. Beta went from 37,896,192 to 37,904,384 bytes. Its reported increase was 8 KiB and two capabilities. With the earlier build we measured 280 KiB and five capabilities over fifteen samples per client. Both programs produced the same ordered counter values.

The sampling interval begins with the latest available manager sample before the first submission and ends before Beta closes. Intermediate peaks can be missed. A JavaScript heap can also serve several requests from space obtained before this interval. Neither the small difference in the standalone build nor the larger one in the first build determines whether whole mappings are eventually reclaimed. A useful measurement for that question would record the creation, logical release and final free of each backing allocation. That requires observing the allocator itself.

## How much of the Chromium renderer could we have kept?

Removing the dependency on Qt and keeping the browser renderer are independent engineering requirements. The original full browser build made some Chromium components available in a configuration tailored to WebEngine. The new application takes only the JavaScript engine from that distribution for its web execution path. It does not instantiate a Blink frame or Chromium compositor.

We also investigated whether the same sources were sufficient to start a port retaining Blink. The correct first question is which target we want to build. Chromium's [Blink project description](https://www.chromium.org/blink/) states that “Blink is implemented on top of an abstract platform and thus cannot be run by itself.” Content provides the implementation normally used by Chromium. A typical browser executable has many dependencies outside the renderer.

### The old shell graph

The old WebEngine graph contained several optional executables. Requesting the content shell in a Ninja dry run encountered a missing animation test helper. Of 32 declared sources under `content/shell/`, 19 were absent. Requesting `headless_shell` stopped at `components/policy/resources/policy_templates.py`. That one diagnostic did not tell us how much else was missing. All 39 paths under the narrower `headless/` directory were present. That still left the shell's dependencies in other directories.

To count them, the [inventory program](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/09-headless-inputs.py) runs `ninja -t inputs headless_shell` against the old graph, selects the paths in the distributed Chromium source tree and tests each regular file relative to the build directory. There was a mistake in our initial result. Ninja can print a shell-quoted path. Six lines containing special characters retained a trailing quote in the original comparison. Those files were counted as missing even though the files were present.

The essential correction is to decode the path before extracting the portion below the source root.

```python
for line in ninja_input_lines:
    if marker not in line:
        continue
    path, = shlex.split(line)
    relative_name = path.split(marker, 1)[1]
    present[relative_name] = (build_directory / path).is_file()
```

The [corrected inventory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/headless-inputs.txt) has 29,193 source paths. Of those, 28,936 exist and 257 are missing. The first guide sent to the tablet reported 263. The breakdown after correction is 233 under sync, 22 under invalidation, one under policy and one under omnibox. Replacing the six false negatives with the actual file lookups matters for reproducibility. More importantly, most of the remaining names belong to features we might not request for a renderer library.

### Requesting only Blink core

To test that possibility, I generated a separate build with `//third_party/blink/renderer/core:core` as its root. The [probe](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/scripts/10-blink-core.py) imports Chromium's original dotfile, uses our host and target toolchains and removes two settings specific to the standalone engine, `v8_enable_lite_mode` and `v8_monolithic`. It selects headless Ozone with the Qt and GTK toolkits disabled. This graph lives in `build/blink-core-audit` and supplies no object to the counter application.

The first pass failed even before Ninja could enumerate the inputs. GN had to evaluate a Linux Screen AI data dependency in a test-only target. The distribution lacked the referenced resource description. Some QR generator targets also selected Rust bindings based on the WebEngine build switch. Disabling the Rust toolchain did not remove all the corresponding references from that part of the graph.

The probe makes two local GN edits in a private tree. It removes the missing Linux data dependency from the test-only Screen AI rule and selects the QR generator's Rust path according to `enable_rust`. Neither edit changes the distributed source files. Other failures involved a Dawn Vulkan dependency and a missing dependency path from the browser target to the generated `visual_debugger.h`. The probe disables the corresponding optional features.

When graph generation first succeeded, the input check still found 282 missing source paths. Of these, 280 belonged to SwiftShader. The other two were the expected host Node executable and an esbuild binary used by a DevTools action. Disabling the SwiftShader targets, choosing the other DevTools bundle path and supplying the installed Node executable in the expected private location removed those missing inputs. The [failure excerpts](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/blink-core-obstacles.txt) record the intermediate states.

| Question | Existing WebEngine Headless target | Separate Blink core target |
|---|---:|---:|
| Declared Chromium source paths in the inventory | 29,193 | 19,704 |
| Missing after decoding path names | 257 | 0 |
| Does Ninja produce the requested dry run? | No | Yes |
| Has this experiment built and run the target? | No | No |

The two columns of measurements concern different configurations and different output targets. The 257 original files did not reappear in the distribution. The narrower graph simply has different requirements. This is why a file inventory should always be accompanied by the exact GN arguments and target.

The [repeat dry run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/blink-core-dry-run.txt) generated 19,584 GN targets from 3,182 files. It produced a Ninja plan of 20,051 actions ending in `libblink_core.a`. The 66,449 names returned by the input tool included 19,704 source-tree paths. Every source-tree path in this last group existed. The generated core rules contained neither the toolkit definition `-DTOOLKIT_QT` nor `QtWebEngineCore`. No C++ compilation, library link, browser startup or painting is established by this dry run.

There is a useful comparison with the successful V8 port. Only after running the V8 compiler could we inspect its discovered headers. Only after making the archive could we check the target platform member. Only after linking and booting did we discover the mapping incompatibility. A successful renderer graph leaves all those stages ahead of it. The old Qt-integrated Blink objects cannot substitute for the outcome of a different toolchain configuration.

### The next experiment if Blink is required

A useful next milestone would be an actual rendered frame from the same trusted document. Begin with the new GN graph and compile the target, preserving the first failure with the exact command and toolchain. Audit generated headers and symbols before choosing the embedder. A successful archive would still need a program that can provide Blink's platform, scheduling, resource loading and frame lifecycle.

The simplest initial input is the existing local document. Its script, view size, event sequence and expected results are already specified. Presenting CPU-rendered output through the existing Genode GUI session would allow the same client-region tests to run. This time the DOM and form semantics would have to come from Blink. A screen drawn by the present litehtml host could not count as evidence of that integration.

For this experiment, a usable local application had higher priority than preserving the complete browser implementation. The independent V8 build was sufficient for that application. A general-purpose browser needs navigation, networking, permissions, storage, process isolation and the remainder of the platform supplied by the browser. The counter's runtime accepts no URL and contains no browser networking API. The earlier Falkon guest remains the project that tested ordinary websites.

## Reproducing the build and reviewing the evidence

The [project repository](https://github.com/wesen/2026-12-15--genode-falkon-sel4) pins the Genode tree as a submodule. The implementation described here is [revision e0f1fc4](https://github.com/wesen/genode-sculpt/commit/e0f1fc43202885fb2348217676490a0f2725f8fd). The two repositories require access. The [laboratory instructions](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/README.md) list the required paths, preparation steps and QEMU controls. On a prepared source checkout the central commands are the following. Set `ticket` to the absolute directory of GENODE-004 and run from the Genode root.

```sh
./tool/build-sculpt-source "$ticket/sources" native
node "$ticket/scripts/02-page.mjs"
python3 "$ticket/scripts/06-audit-v8.py"
```

To repeat the more demanding comparison, use a checkout with no prior `build/native-clean` or `build/native-clean-guest` directory. The additional commands create an independent program, locate differing bytes and assemble an additional disk. No previous WebEngine response files or Qt development tools are needed for these commands.

```sh
bash "$ticket/scripts/07-clean-build.sh"
python3 "$ticket/scripts/13-compare-v8.py"
bash "$ticket/scripts/12-clean-image.sh"
```

The tests can also be studied without compiling any software. From GENODE-004 compare [the ordinary audit](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/standalone-audit.txt), [the fresh build](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean-audit.txt) and [the precise byte comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean-comparison.txt). Recompute the paired screenshot digests and replay the traces. The test programs require Python 3 and ImageMagick and use the geometry checker from the preceding ticket.

```sh
python3 scripts/04-check-native.py sel4 sources/sel4-events.txt
python3 scripts/04-check-native.py sel4 sources/clean/sel4-events.txt \
    --frames sources/clean/screenshots
python3 scripts/04-check-native.py hw sources/hw-events.txt
python3 scripts/08-check-series.py sources/series-events.txt
python3 scripts/11-check-edits.py sources/edited-events.txt
```

These are useful exercises for a reviewer. First trace the guest executable's digest from the link record to both disks. Then trace the second executable to the clean disk. Finally compare the event order and images. The two input digests differ, yet the observed application results agree. This is the concrete distinction between the identity of a build product and agreement on a behavioral test.

## Sources and implementation references

| Material | Purpose |
|---|---|
| [Native build entry point](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/build), [bootstrap](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/build-v8.py) | Version pin, private source path, GN compilation and package generation |
| [GN root](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/gn/v8.gn), [arguments](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/gn/args.gn), [toolchains](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/gn/BUILD.gn) | Target selection and host versus guest rules |
| [V8 platform change](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/v8-genode.patch), [libc anonymous mappings](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/libports/src/lib/libc/file_operations.cc), [alignment configuration](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/libports/src/lib/libc/internal/config.h) | Allocation, partial unmapping, backing retention and decommit |
| [Client implementation](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/src/app/native_html/main.cc), [link rule](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/src/app/native_html/target.mk), [component runtime](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/repos/gems/experiments/native_html/pkg/runtime) | ICU, isolate lifetime, link map and service declarations |
| [Image build](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/tool/build-sculpt-source), [readback](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/tool/check-sculpt-image), [depot selection](https://github.com/wesen/genode-sculpt/blob/e0f1fc43202885fb2348217676490a0f2725f8fd/tool/run/depot.inc) | Package closure, disk validation and alternate depot |
| [Guest diagnostics](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/first-sel4-failure.txt), [seL4 trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/sel4-events.txt), [base-hw trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/hw-events.txt), [clean trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/sources/clean/sel4-events.txt) | Exact observed startup, arithmetic and exit records |
| [V8 build procedure](https://v8.dev/docs/build-gn), [embedding](https://v8.dev/docs/embed), [JIT-less execution](https://v8.dev/blog/jitless) | Upstream descriptions of generation, engine interfaces and execution choices |
| [Qt WebEngine overview](https://doc.qt.io/qt-6.8/qtwebengine-overview.html), [Chromium Blink project](https://www.chromium.org/blink/) | Responsibilities provided by the original browser and requirements of a renderer port |
| [The preceding desktop experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/17/GENODE-003--two-independent-html-applications-on-sculpt), [the native application study](ARTICLE%20-%20Running%20HTML%20applications%20on%20seL4%20with%20V8%20and%20litehtml.md) | The same page across the two rendering implementations |
| [Investigation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/17/GENODE-004--two-html-applications-on-sculpt-without-qt/reference/01-qt-free-runtime-investigation-diary.md) | Dated sequence of changes, failed attempts, commands and review questions |

The released Chromium source is supplied by the pinned depot archive listed earlier. The most useful locations within its `chromium` directory are `v8/BUILD.gn` for the archive and snapshot rules, `v8/gni/v8.gni` for lite-mode defaults, `v8/src/flags/flag-definitions.h` for the read-only flag, `v8/include/v8config.h` for the Genode selection and `v8/src/base/platform/platform-posix.cc` for the original allocation logic. The GN bootstrap sources live next to that directory under `gn/build/gen.py` and `gn/src/gn/gn_main.cc`. The archive itself is not duplicated in the project Git repository.
