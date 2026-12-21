---
title: "Building a low-memory Blink desktop on Genode"
aliases: ["GENODE-063", "Fleet desktop build and memory verification"]
created: 2026-12-20
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, blink, v8, memory, performance]
tickets: [GENODE-063]
---

# Building a low-memory Blink desktop on Genode

> [!summary] What changed
> Two fresh boots charged the Tasks window 19.016 and 20.004 MiB after its first edit. Its standalone V8 service used 5.754 MiB. Six windows and seven services together used 164.949 MiB in the tiled desktop. The same Tasks window reached 59.629 MiB after filling the list and changing the last row 100 times.

## 1. The cost of a working desktop

A memory experiment on a desktop normally starts with a running application. This one started with a second source checkout and an empty application depot. The previous investigation had reduced the mean first-edit cost of the Tasks window from 39.72 to 18.92 MiB. Some of the changes lived in an experimental build directory. Others took effect only when a script replaced files in a disk image. Repeating a successful boot of that image could tell us little about what a new developer would get from the repository.

The engineering problem was to keep the memory reductions while restoring the ordinary development cycle. A developer should be able to compile the engine, edit the UI, build the applications and generate a boot disk. The resulting window should display the same task, use the service's real data and update when that data changes. The application service must remain usable in a headless configuration. No step in the normal build should need a previous research disk or measurements from an archived executable.

![The first Tasks edit in a Genode guest](_assets/genode-063-after.png)

*Figure 1. The guest display after a call to the Tasks service added First light. The window runs Blink with its own V8 instance. A second V8 instance owns the task list in another protection domain. The shell is a separate client of the window manager.*

### What the numbers cover

The supported system for this study is the trusted local Fleet desktop on x86-64 Sculpt with the base-hw kernel. The tests use QEMU with KVM, two virtual CPUs, 12,288 MiB of guest RAM, the same boot template and a fresh writable overlay for each run. Both desktop presentations, Tiles and Atlas, are included. The test applications use local application packages. The experiment covers the initialized desktop, a bounded Tasks workload, concurrent views and a headless service. It establishes no results for arbitrary Internet content, account login, other kernels or physical hardware.

The observation unit is a **child's used RAM** as charged by Genode. A child may be a view or a service. I report the two separately because their code, initial data, allocation policies and lifetimes differ. A figure for their sum still excludes the shell, the manager, the database, the shared file cache, the kernel and the rest of Sculpt. The distinction also matters for a comparison with the host's view of QEMU.

The result is a build of a Qt-free application renderer, a standalone service engine and their local desktop environment. It still uses parts of Genode's libc. The larger question of replacing libc can be studied independently because this implementation exposes which classes of memory already bypass it and which still depend on it.

### How to read the investigation

Sections 2 and 3 follow an application command and its corresponding build inputs. Sections 4 through 9 explain the cost of a single window, down to its load segments, page allocator, data files and raster surface. Section 10 examines the integration defects that survived successful rendering. Section 11 compares the resulting guests. Section 12 gives the build and verification procedure.

## 2. Follow one edit through the system

Start with a task called *First light*. A person can type the title in a graphical window. A test driver can also send the same command to the running service. The second path gives a reproducible test of the service, display update and memory cost. The first also exercises input delivery and focus. Keeping the distinction explicit makes it possible to say what a passing test establishes.

**Genode** supplies the component model and the interfaces that components use to request resources. A protection domain, or PD, owns an address space and has accounts for RAM and capabilities. A capability designates an object that its holder can use through a defined interface. **Sculpt** is a system built out of these components. Our image runs on the Genode base-hw kernel inside a two-CPU x86-64 KVM guest. The operating system that launches QEMU also runs the build tools and a small client of the guest's administrative protocol.

**Fleet** is an application environment inside Sculpt. The manager keeps a catalog of packages and controls which applications run. It generates a configuration for a nested instance of Genode init. Init starts and stops children, assigns resources and connects each client's requests for services to the selected providers. A package describes a logical application. A running package can have more than one child.

**Studio** supplies a common document for the graphical part of most applications. **Blink** parses that document, constructs the DOM, calculates style and layout, and produces paint operations. V8 runs the script in the document. The worker also uses V8, in a different PD with an independent isolate. An isolate owns the managed objects and execution state of an instance of V8. There is no cross-process JavaScript object identity in this design.

```text
                           Sculpt runtime
                    ┌─────────────────────────┐
  operator ─ UART ─►│ manager  (catalog, RPC) │◄── shell commands
                    └────┬──────────────┬─────┘
                         │ init config  │ requests
                         ▼              ▼
                   Fleet init       records ──► SQLite
                    /       \
                   /         \
       tasks · js_service   tasks_ui · blink_window
       service isolate ◄──── call ──── view isolate / DOM
             │                              │
             └──── application state ──────►│
                                            │ Gui
                                            ▼
         Atlas or Tiles ── layout ──► window manager ──► display
```

The arrows describe the direction of information. A service call can pass through several components. In particular, the manager mediates requests from a worker for a data store. A view cannot pass a worker a pointer into its DOM. The representation changes at the service boundary.

### Two independent runs of JavaScript

The [Tasks package](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/apps/tasks/manifest.json) declares a private database, a graphical window and exported operations. One export is `add`. Its argument is a string and its result is a number. The [worker implementation](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/apps/tasks/service.ts) adds a row and obtains the new size. The first successful invocation on the initial empty database returns 1. A host test can check that value without reading the worker's process memory.

The return value answers a question about the worker. To check the view as well, the test follows a sequence of observations.

1. The manager accepts the package and starts its worker. The configured graph also starts `tasks_ui`.
2. The worker reaches its ready state. The window reports that it has applied generation zero. At this point a document exists, but the test still allows time for the image to settle.
3. The test calls `add("First light")`. The worker replies with the new count. The view applies the next generation and the renderer presents the changed region.
4. The test reads the child resource report and captures the QEMU display. These are separate observations. The test does not suspend every guest thread to obtain an atomic snapshot.

This is a useful place to inspect the [manager](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/manager.js) and [routing policy](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/policy.js). The manager controls the lifetime of a package. The policy turns the catalog entries into a graph of children and routes. A simplified description follows.

```text
for each running package and its current epoch
    emit worker named package.id, using js_service
    route its requests for the service program, role and worker libc
    if the package declares a window
        emit view named package.id + "_ui", using blink_window
        route the view's call service to its own worker
        route the view's libc to the UI library
        select its document and role
        route GUI and clipboard requests
```

Each policy has a corresponding place to look in the finished machine. If the worker reaches ready and the window never appears, inspect the child list, the selected role and the first frame marker. If the window appears with stale content, check the worker reply and the generation observed by the view. The two cases can produce similar screenshots while requiring changes in different code.

### The shared shell and the individual windows

The shell also runs `blink_window`. Its configuration selects the Atlas entry point. Its HTML contains two implementations of desktop behavior. Tiles allocates screen space to a set of windows. Atlas provides a floating layout. The [switch implementation](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/desktop_shell/ui/switch/switch.js) installs the active shell's callbacks and retains the state needed to change presentation. Super+W changes the current shell.

A graphical client produces its own pixels. The native [window manager](https://github.com/wesen/genode-sculpt/tree/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/src/server/wm) and the [shell integration](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/src/app/blink_window/atlas.cc) place views and decoration in the display. The shell can therefore change the visible arrangement while the worker and its document continue running. The appropriate test is to save a task, change shells twice and read back the task count after each change. A photograph of two different layouts alone would provide no evidence of state continuity.

## 3. Decide what belongs to the normal build

The earlier study could replace one object file in a private copy of a Chromium archive and then measure the resulting program on a prepared disk. That procedure was effective for isolating causes. A developer editing `client.tsx` needs the build to determine the correct script length automatically. An update to a codec library needs to force a review when it changes the layout assumed by the pager. Those requirements determined where the implementation belongs.

The integration uses one source fork and one research repository. The fork contains the code that builds the desktop. The research repository pins the fork as the `genode` submodule and keeps the measurements, experiments and diary. In particular, the fork needs no knowledge of an experiment directory or a file called `normal61`.

| Decision | Simplest alternative | Reason for the selected implementation |
| --- | --- | --- |
| Preserve each application's PD and worker | Put all six documents in one process | The question concerns the cost of retaining independent lifetimes, address spaces and service routes. A single PD would change the unit being measured. |
| Apply two desktop changes in the GN overlay | Substitute already compiled objects in a copied archive | Source-level inputs let Ninja propagate changes to every translation unit that depends on the altered header. |
| Keep a selectable stock profile | Remove all previous choices | A local comparison helps diagnose a layout or allocator regression after a Chromium update. Both profiles share the same packaging code. |
| Build the UI library from the existing slab recipe | Give every child a different copy of the platform libc | The view needs two specialized policies. The worker, loader and other guests already have suitable allocators. |
| Keep resource lengths with their producers | Record offsets and sizes observed during a single run | A script edit or a regenerated resource pack can change a byte count independently of the other inputs. |
| Assemble an image with the Sculpt tools | Replace files in the old trial image | Rebuilding the deployment tests the package descriptions, core, placement of the new files and ability to boot a fresh image. |

### The supported build

The supported domain is the trusted local Fleet desktop on PC base-hw with the pinned x86-64 Genode inputs. The tested environment includes the two desktop presentations, graphical Studio applications, a separate local Desktop Notes document and headless V8 services. It uses the US English Blink locale, the staged immutable font directory, the native software rendering path and a non-forking UI libc. The code keeps Chromium's existing stack requests and the V8 JIT.

The existing source archive carries a Qt WebEngine name because that is how the Chromium sources are distributed in this depot. The [Blink GN entry point](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/renderer/BUILD.gn) builds a complete static document library from Chromium components. The host program links that library into a Genode executable. The build and the deployment verifier examine different facts. The GN graph identifies the code compiled into the archive. The ELF audit identifies the dependencies of the programs on the resulting disk. A filename in the source depot settles neither question.

This port deliberately uses the local-document client. It installs native bindings into a trusted main world. It does not expose them to arbitrary Internet documents. The separate browser graph is relevant because the two builds can share an output tree. This report makes no claim about the memory use of a network browser rendering an arbitrary site.

### Four stages, four kinds of output

```text
cproc Chromium archive + local patches + toolchain
                     │
              configure.py ──────────────► window.profile
                     │                        │
                GN and Ninja                  │
                     │                        │
             libdocument.a + PAKs ─────► blink/link
                     │                        │
                     │                 ELF + raw resources
                     │                        │
 workers, fonts, UI source ────────────► tool/stage-fleet
                                              │
                                     package descriptions
                                              │
                                    tool/pack-sculpt-image
                                              │
                                       base-hw disk
```

1. **Configuration.** [configure.py](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/configure.py) constructs the private source view. It reuses the native V8 preparation step and creates real directories along paths that need patched files. Siblings can remain symbolic links into the immutable source archive.
2. **Engine compilation.** The [build command](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/build) asks for the Blink document library, ICU data and two PAK files. Chromium's generators run on Linux. The generated source is an input to the Genode compiler. A host executable and a guest object may therefore appear next to each other in the same progress log.
3. **Final link.** [blink/link](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/link) generates a small header with the exact lengths, chooses the linker script for the profile and invokes the standard Genode binary archive build. It verifies the ELF before staging the resources.
4. **Composition.** [tool/stage-fleet](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/tool/stage-fleet) composes the shell, applications, graph, fonts, platform helpers and two libc variants. [tool/pack-sculpt-image](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/tool/pack-sculpt-image) runs the Sculpt image recipe and reads the disk back through a separate check.

### Why switching profiles needed a test

A symbolic link can represent a complete unmodified source directory. A patch to a descendant changes what that directory has to represent. The build must provide a private directory containing an updated file and links to the siblings. Replacing a file through a link into the original directory risks changing the source used by other builds. Attempting to recreate the original directory link over a previously expanded tree also fails.

The first change from the browser graph back to the desktop encountered this second problem in `components/omnibox`. The fix preserves the split paths when an existing browser overlay is present. A separate concern is patch order. The desktop revision of a PartitionAlloc header follows the common port changes to the same header. For each private file the generator starts with the immutable file, applies the ordered series, and compares the result before replacing the destination. An empty desktop series in the control profile must restore the common version.

The [configuration experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/09-profiles.sh) used its own source directory to avoid running a second generator over the active build. Fresh desktop and stock each generated 19,230 targets. Adding the browser generated 19,231. Switching back generated 19,230. The final Gin source and the page allocator header had the same hashes as the initial desktop and the active build. The [captured checks](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/checks.txt) include those hashes. This checks configuration reversibility. It does not constitute a boot test of every configuration.

### Two compilers on a second machine

The build used the existing SSH-based distcc service on uu. The target compiler test compared a local and remote Genode object. That tells us little about the Linux compiler used to build host tools. The [second probe](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/03-host.sh) repeated a completed ICU compilation on the other machine. Both files contained 7,752 bytes and had SHA-256 `0f3015b285028567e13b358cb2ba6e23c8a585fb695730837b78ee2bf487ba9c`.

The [distributed build harness](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/01-distributed.sh) kept the commands for the already completed local objects. I stopped one Ninja writer after 9,732 of 21,193 actions, verified it had exited and started the adjusted graph. Its dry run requested 11,461 actions. The two counts add to the initial total. The remote policy used a ceiling of 28 build jobs with local preprocessing limited to five slots per dispatch pool. Matching a probe and reusing the prior graph are consistency checks. A byte-for-byte reproducible build of every translation unit would require a second complete build.

The usual fork build invokes local Ninja directly. The distributed scripts record the lab arrangement and are unnecessary on a machine with another suitable build configuration.


## 4. Read the memory report before interpreting the savings

A configured RAM assignment describes how much a child may receive. It does not say how much that child has used. The distinction matters for a desktop in which each UI child receives a large budget, a worker receives a smaller one, and many children use the same executable.

Here is a shortened version of the [fresh reference report](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/reference.json) immediately after the first task was added.

```text
+ child tasks_ui | binary: blink_window | version: 1 | id: 2
  + ram  | assigned: 704M | … | used: 20496K | …
  + caps | assigned: 2048 | … | used: 172    | …
+ child tasks | binary: js_service | version: 1 | id: 1
  + ram  | assigned: 64M | … | used: 5892K | …
  + caps | assigned: 1024 | … | used: 76   | …
```

The parent uses base-1024 suffixes. The UI charge is 20,496 × 1,024 bytes, or 20.015625 MiB. The worker charge is 5.75390625 MiB. The sum for this pair is 25.76953125 MiB. Other PDs have their own accounts. It would be incorrect to call this sum the physical cost of the complete task application on an otherwise empty machine.

| Quantity | Observation point | Interpretation |
| --- | --- | --- |
| Assigned RAM | Parent configuration | Budget for a child. The child's usable quota can differ after provisioning. |
| Used RAM | Child entry in the nested init report | RAM charged to the child at observation time. Includes allocations for which an allocator still holds the backing. |
| Used capabilities | Same report, separate account | Occupied capability resources. A value of 172 carries no byte conversion factor. |
| Virtual capacity | Address range and allocator metadata | Address space available to the allocator subject to its ability to supply memory behind those addresses. |
| Live objects | Allocator- or VM-specific inspection | Objects that a particular allocator or runtime still considers live. The definition depends on which heap is being inspected. |
| Host resident memory | Linux view of the QEMU process | Host pages resident on behalf of the guest and emulator. This report makes no per-child RSS attribution from QEMU. |

The report for a UI child includes the effects of native code even when a developer has written the application entirely in JavaScript. A small count of JavaScript objects cannot explain the complete cost of initializing the renderer. Conversely, bytes attributed to an address range may remain unbacked. We need to know how each range was obtained.

### One allocation, three observations

Consider a UI allocation that fits in an existing slab. A slab supplies fixed-size slots from a larger block. Allocating a slot can increase live application memory with no change to the PD's RAM charge. Freeing the slot can decrease live memory while the same backing remains attached. Only when the backing allocator gives a dataspace back to its provider can that part of the charge be recovered.

A **dataspace** is the Genode object that represents a range of memory one can attach to a region map. A region map associates a range of local addresses with the contents of a dataspace. A mapping can refer to an existing ROM object, a newly allocated RAM object or a managed region whose contents will be resolved by another component or thread.

```text
call to allocate a small object
    use a free slot if one exists
    otherwise obtain a slab from the heap
        use a free heap range if one exists
        otherwise request RAM and attach the new dataspace

call to free that object
    return the slot to the slab
    if the slab can be released, return its block to the heap
    if the block owns an individually releasable dataspace
        detach and release the dataspace
```

The last event is not implied by the first one. This explains why comparing two screenshots or counting JavaScript objects alone is insufficient to diagnose a memory increase. In this system the render surface, the allocator's free space and the service heap have different owners and different release rules.

### Three ways to map the same number of addresses

Suppose a component needs a contiguous address interval. Choosing an ordinary RAM allocation supplies backing for the allocation. Attaching a ROM already provided by the parent lets a child read immutable bytes without allocating a private copy of the entire object. Attaching a managed sub-region reserves a mapping in which the handler can supply backing later. The CPU may still encounter a translation fault on an existing dataspace. A translation fault alone does not establish that a new RAM object was allocated.

The implementation uses all three mechanisms. The raster scratch area is ordinary RAM. The Studio source and the resource packs are ROM attachments. The codec tables use a managed region. PartitionAlloc and the V8 code range also use managed mappings, but receive explicit decisions from their respective allocators. Those decisions make it possible to return storage when an owner knows that a range has been abandoned.

## 5. A fixed-address executable with fewer private pages

Examine the [linker change](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/desktop.ld.patch) before looking at JavaScript. The loader sees an ELF executable with loadable segments. Sections describe the roles of the bytes inside the ELF. The program headers tell the loader which intervals to establish and with which permissions. An output section containing constant-looking data can still require writable private memory when the loader must relocate a slot in it.

The Genode desktop profile makes a stronger assumption than a general-purpose loader can make. It links one fixed-address executable for this port. The build then proves a small number of properties of that specific output before using it. This permits sharing data that had previously occupied the writable image of every window.

### Unwind information and compiler dispatch tables

The compiler emits unwind records to describe how a stack frame can be traversed. Language-specific exception tables describe additional handling decisions. In this executable those records occupy `.eh_frame` and `.gcc_except_table`. Their size is determined by the native code in the linked program. Reducing the number of controls on the Tasks screen has little direct effect on these sections.

The desktop script binds these sections to the read-only executable segment. It also collects a reviewed set of address-bearing objects in `.blink_fixed`. A virtual function table contains addresses of functions. When the linker knows all the relevant addresses at static link time, these bytes can remain read-only. A table with a method that the runtime loader must resolve requires a different treatment.

Two details illustrate the limit of the approach.

* The script excludes the relevant virtual tables from `ostreams.o` because those methods still need dynamic resolution.
* The executable supplies a local `__cxa_pure_virtual` handler under the desktop policy. This binds a common dispatch target without pulling all the unrelated definitions from the Genode C++ runtime object into the window. The [host source](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/src/app/blink_window/main.cc) shows the actual implementation.

The [layout verifier](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/verify-layout.py) reads the finished program with `readelf`. For the optimized layout it requires two load intervals and checks that the first is read-only and executable. It locates each of the three sections by name and checks the entire interval. Checking only the starting address would miss an output section that crossed the end of its segment.

```text
for section in {blink_fixed, eh_frame, gcc_except_table}
    require a nonempty section with file contents
    require text.start <= section.start
    require section.start + section.size <= text.end

for each dynamic relocation in the executable
    inspect the address where the loader would write
    reject a write to text or the managed codec interval
```

The check also rejects text relocations and any unbound reference to the pure-virtual handler in the inspected relocation records. The exact symbols and placement are properties of this executable, toolchain and patch set. They require another review when those inputs change.

### An uninitialized table still needs a backing policy

A `NOBITS` section does not require a corresponding run of data bytes in the file. It can still be part of a writable load interval that the loader has to provision. Simply creating a large zero-initialized global is therefore insufficient to obtain sparse backing.

The desktop linker script groups six FFmpeg transform tables and four additional codec data regions in `.ff_tables`. It puts this range at `0x18000000` outside both loadable intervals. The linker checks the measured size of 4,628,480 bytes. That is 1,130 pages of 4,096 bytes each. The [C++ header](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/src/app/blink_window/table_pages.h) computes the expected page count from the constituent sizes and alignment. The first six arrays share a rounded span. The later regions are page aligned. A developer changing an upstream table has to reconcile the linker, the C++ calculation and the inspected ELF.

The runtime first creates a private range using the existing [sparse memory service](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/services/include/sparse_memory.h). It attaches the range at the address used by references in the executable. The service handles faults on a dedicated entry point. When a thread accesses a hole in this private range the fault handler obtains writable, zero-initialized RAM and maps it at the required offset. The handler and its state must be accessible before the application starts using those globals.

```text
application thread             managed range             fault entry point

load a table element ────────► missing translation
         │                              └───────────────► inspect fault offset
         │                                                allocate backing
         │                                                attach at offset
resume and retry ◄─────────────────────────────────────── mapping available
```

The policy for this range is `PRIVATE`. Under that policy a first read can obtain private backing too. The shared-zero and growth modes in the general service serve other experiments. They are not active here. We therefore cannot infer that the application wrote to every page that the private pager supplied.

The range size sets an upper bound on the data pages deferred by this particular change. It says nothing about how many of them a media workload would eventually use. The service and its metadata also cost memory. Measuring the PD after a realistic startup automatically includes those costs.

## 6. How the native allocator and V8 use the address space

The renderer has more than one allocator. A program can pass through a conventional `malloc` interface, through Chromium's PartitionAlloc, or through a V8 platform operation for executable memory. Replacing the general heap cannot change the behavior of all of these paths.

### PartitionAlloc

The [pool implementation](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/pool/pool.cc) reserves a 512 MiB virtual pool. It preserves the allocator's 2 MiB superpage layout and tracks 4 KiB attachments. The unit in which the Genode client asks for RAM is another quantity. The stock window obtains a 512 KiB dataspace for a chunk of the superpage. The desktop profile reduces the chunk to 128 KiB.

| Policy | RAM per backing object | Pages represented | Objects in one fully backed 2 MiB superpage | Objects in a fully backed 512 MiB pool |
| --- | ---: | ---: | ---: | ---: |
| Stock | 512 KiB | 128 | 4 | 1,024 |
| Fleet desktop | 128 KiB | 32 | 16 | 4,096 |

A single mapped 4 KiB page in an otherwise empty chunk can require the entire backing object. A second page in that chunk can use the existing dataspace. A third page in another chunk can require another capability and another allocation. The change reduces the cost of sparse use at the price of more objects for dense use.

This is a concrete limitation. The UI starts with 2,048 assigned capabilities, some already consumed by normal runtime activity. Fully backing the entire pool at 128 KiB granularity would require more capabilities than that. The 512 MiB reservation should never be advertised as a promise that an application can commit 512 MiB. The test workloads use a fraction of this range.

The [desktop PartitionAlloc patch](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/desktop-patches/base/allocator/partition_allocator/src/partition_alloc/page_allocator_internals_posix.h.patch) requests paired access changes on decommit and recommit. With that policy a release can reach the Genode mapping code. The opposite transition must also reach it if the same addresses are subsequently reused.

```text
enable(page interval)
    attach the missing pages, obtaining backing chunks on demand
    keep the old page bitmap until all requested attachments succeed
    on success mark the new pages present

disable(page interval)
    clear bytes that might survive inside a partly retained chunk
    detach the selected pages and clear their bits
    for each affected chunk
        if it has no remaining mapped pages, release its dataspace
```

The bitmap records membership at the page level. The capability array records ownership at the chunk level. The implementation can undo a partial enable by detaching only the pages it just added. In the whole-superpage discard path all affected backing can be returned. That path avoids clearing the old bytes itself because fresh backing will be supplied on the next use.

### The V8 code range and the young generation

The [V8 code interface](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/pool/code.h) names a 64 MiB capacity. The [code range implementation](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/pool/code_range.h) uses 256 KiB backing units and separately tracks access rights. V8 can rely on a contiguous code address range while the platform supplies only the backing units it requests. An address capacity of 64 MiB is compatible with a complete UI charge below 64 MiB. No arithmetic on the reservation alone gives the number of live compiled code bytes.

The JavaScript heap is separate again. The [Gin patch](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/desktop-patches/gin/isolate_holder.cc.patch) sets an initial young-generation size of three times 256 KiB. In this configuration V8 divides that initial budget between the two semispaces and a young large-object allowance. The aim is to start with one page per semispace. The patch changes an initial sizing input and leaves the maximum unchanged. A workload that creates many temporary objects can cause a smaller initial nursery to collect more frequently.

The code keeps the existing Chromium thread stack request of 1,008 KiB on the path measured in the earlier experiment. That request is 1 MiB less four 4 KiB pages. A smaller request performed well for an empty window in the earlier study. That experiment provided no upper bound on stack depth under more complicated parsing, script or callback workloads. The retained build also keeps JIT compilation. These choices matter when comparing the numbers with a minimum-memory demonstration.

### Why direct mmap counts are insufficient

A diagnostic link can wrap direct `mmap` and `munmap` calls in the executable. The [mapping probe](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/src/app/blink_window/mapping_probe.h) records an anonymous mapping after the real call succeeds and removes it on a successful unmap. Its 2,048-entry array is protected by a mutex. Calls made entirely inside a shared library do not pass through that link boundary. Neither do explicit `pd.alloc_ram` calls issued by the managed pools.

While reviewing the earlier link flags I found that this mapping probe was active even without a consumer for its detailed heap reports. The production recipe omits the diagnostic wrapper. The code range and PartitionAlloc operations remain part of the normal client. The relevant test is to inspect the link map for wrapper symbols and to check guest operation. I have no isolated estimate for the CPU cost of the removed wrapper.


## 7. Keep the worker's libc and specialize the UI

A worker can do substantial work without a graphical surface. In this project it runs a service program, receives requests and makes calls through the service API. A UI child has different needs. It parses style information, shapes text, creates temporary rendering objects and loads fonts. A global change to the system's allocator would affect both, as well as unrelated services.

The solution uses Genode's existing ROM routing. The executable asks the loader for `libc.lib.so`. The graph specifies which ROM should satisfy that request. The package contains both libraries and the route appears before the general ROM route. The selected library is fixed for that child.

| Consumer | Requested module | Destination in the desktop profile |
| --- | --- | --- |
| `tasks` or another Fleet service | `libc.lib.so` | `worker_libc.lib.so` |
| `tasks_ui` or another Fleet window | `libc.lib.so` | `ui_libc.lib.so` |
| The separate Atlas shell | `libc.lib.so` | Its existing Sculpt package |
| Manager and platform components | Their own normal requests | Their existing deployment routes |

The two Fleet builds start from the same versioned libc archive. The [build script](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/build-worker-libc.sh) creates private source directories and applies the existing worker patch. It verifies that `malloc` is present and checks for symbols that would indicate an unexpected jemalloc dependency. The UI variant additionally runs [ui_heap.py](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/ui_heap.py).

### Why the UI has a separate heap class

The standard [Genode heap implementation](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/base/src/lib/base/heap.cc) obtains dataspaces and uses a range allocator to satisfy requests. Larger allocations can receive individually releasable dataspaces. Smaller allocations share ranges supplied to the heap. The allocation and release behavior of a 32 KiB block depends on which side of that decision it falls.

The specialization uses the actual heap source and declaration from the checked-out Genode tree. It gives the generated class its own name, `Ui_heap`. It also gives it a distinct header and compilation unit inside the private libc build. The normal base class remains in the loader and in the rest of the system. This avoids changing a shared class's layout or replacing the allocator used to construct libc itself.

| Choice | Original heap | Private UI malloc heap |
| --- | ---: | ---: |
| Maximum growing chunk, machine words | 262,144 | 16,384 |
| Same quantity on x86-64 | 2 MiB | 128 KiB |
| Threshold for an individually allocated large block | 64 KiB | 32 KiB |

The units matter. `MAX_CHUNK_SIZE` counts machine words. `BIG_ALLOCATION_THRESHOLD` counts bytes. The UI changes the point at which a slab of 16 × 2,048 bytes can be handled as an individually returnable block. A 16 × 1,024-byte slab remains below that boundary. The earlier study measured this intermediate policy in the actual client. The smaller chunk ceiling also limits the amount by which retained capacity grows on one expansion.

The build uses guarded source substitutions. A missing or ambiguous source fragment produces an error naming the fragment. These checks are useful during source upgrades, but they do not establish semantic compatibility with an arbitrary future release. This is a bounded specialization of the existing implementation. In particular, only the ordinary malloc initialization is redirected. Fork support is outside the non-forking application model of these clients.

The cache key includes the worker patch and builder. The UI key adds the generator and both Genode heap source files. An initial test exposed a property of the hash command. Its normal output includes the path spelling. Invoking the same builder once with a relative path and once with an absolute path therefore missed the cache. Hashing the ordered input digests fixed the problem. I built through both path spellings and compared the outputs.

### Fonts are a separate ownership decision

An application may request a private, read-only mapping of an entire font file. The VFS implementation can satisfy a private file mapping by allocating RAM and copying data. Several clients rendering the same font can then pay for multiple copies of immutable bytes. The installed font set gives us a stronger contract than an arbitrary file path provides.

The Fleet package stages Vera, Vera Mono, DejaVu Sans, three Lato weights and three Inter weights. The UI build and the Python packager share the same list of nine paths. The packager checks that the expected VFS directory consists of the ROM entries in that order. The mapping path tests additional conditions at runtime.

```text
borrow the file mapping only when
    the path is one of the checked fonts
    the mapping is private and read-only
    the descriptor is read-only
    the offset is zero
    the file has a positive size equal to the requested length
```

When those conditions hold, the implementation follows the existing VFS path for retaining a reference and attaching the file's dataspace. It explicitly requests a non-writable attachment. The existing unmap path releases the VFS reference. Other file requests continue through the ordinary code. This policy depends on the contents being immutable throughout the lifetime of the view. A mutable file mounted under a trusted name would violate that premise.

There are still private costs associated with fonts. A glyph cache, shaping results and layout structures describe work performed in a particular document. Sharing the underlying file bytes does not imply sharing all those results.

## 8. Deliver resources to Blink and V8 without repacking them into strings

Chromium and the application have different resource producers. Chromium generates binary data packs. The Studio build emits JavaScript and HTML. Both are delivered as ROMs, but the consumer of a resource must know its logical length and the lifetime of its storage.

### Generated Chromium resources

The two files in this build have lengths of 231,280 bytes for `blink_resources.pak` and 4,279 bytes for `blink_strings_en-US.pak`. The capacity of a page-rounded attachment can exceed the useful length. A binary decoder that receives the capacity can interpret unwanted bytes at the end of a resource.

The final link generates `pack_sizes.h` from the files produced by Ninja. [Rom_packs](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/renderer/local_input.h) attaches both ROMs, verifies that the lengths are positive and within their attachments and passes pointer-length pairs to the renderer. The shell and the window both retain the attachment objects.

The [renderer](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/renderer/document.cc) initializes the Chromium resource bundle with the locale buffer and adds the resource buffer. It performs two checks that exercise real consumers. The English label for a form reset must resolve to `Reset`. The built-in HTML stylesheet must also be available. This tests more than the existence of two files in the depot.

The lengths are a contract between the linked executable and the staged files. A valid length alone does not prove that two packs belong to the same Chromium version. The builder stages them together. The final inventory records their hashes, so a subsequent investigation can detect substitution.

### The common application document

The ordinary inline Studio page was convenient for delivery over HTTP. Its script was part of the string passed through the HTML parser. The optimized local build gives Blink a shorter document and V8 a separate view of the original script bytes.

| Generated file | Size in this build | Consumer |
| --- | ---: | --- |
| `index.html` from the Studio builder | 356,589 B | Complete inline document for HTTP and the control profile |
| `studio.html` | 15,358 B | HTML, style, root element and start call for the desktop view |
| `studio.js` | 341,251 B | V8 source backed by an immutable ROM attachment |

The [Studio builder](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/build.mjs) produces the three files together. The [packager](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/stage.py) installs `studio.html` under the view's expected label `index.html` and adds `studio.js` to the Fleet runtime. This explains why the same filename refers to different documents in the HTTP and Fleet raw packages. An unqualified search for `index.html` can easily measure the wrong file.

For the role `studio` the window reads the `script_bytes` attribute, attaches the source, verifies the extent and rejects zero or non-ASCII bytes inside the declared region. The document calls `genode.startStudio()`. The binding accepts neither a filename nor a source string from the page. It uses the source selected by the trusted host.

```text
Window                         Blink                         V8
  │                              │                            │
  ├─ attach studio.js            │                            │
  ├─ supply pointer and length ─►│                            │
  │                              ├─ install local HTML         │
  │                              ├─ enter main world ─────────►│
  │                              │◄──── startStudio() ─────────┤
  │                              ├─ check context and attempt  │
  │                              ├─ NewExternalOneByte ───────►│
  │                              ├─ compile and run ──────────►│
  │◄──── document installed ─────┤                            │
  │   retain attachment while the isolate can use the source   │
```

The callback verifies that the current context is the recorded main world and that this is the first attempt. The source is represented by a `v8::String::ExternalOneByteStringResource`. Its `data()` and `length()` methods refer to the application's retained bytes. The binding requires an external one-byte string, compiles it and runs it. If the document requested a script but execution did not complete, installation fails with `Studio script did not run`.

The mechanism shares the source storage. V8 still allocates objects, compilation state and executable code. Each view still owns a distinct DOM and isolate. Only the local Studio role uses this callback. Desktop Notes, Relay and the Relay preview receive separate document and role labels. In the mixed workload the first of those provided an independent check that a client can use its own inline document in the same deployment.

### An experiment with a changed user interface

A change of script length is a useful integration test because hard-coded offsets can survive repeated launches of an identical image. The [edit experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/08-edit.py) made a private copy of the UI source, appended a logging statement and rebuilt it using the same dependencies.

| Observation | Result |
| --- | --- |
| Initial source | 341,251 bytes |
| Edited source | 341,282 bytes |
| Changed files among the original Fleet raw files | `studio.js` and `notes.config` |
| Script with an additional zero byte in the logical payload | Rejected by the packaging check |
| Restaging the original source | Every original raw file digest matched again |

This experiment checks the generated bytes, their declared length and the separation of the page from the script. The guest workload uses the restored normal application. No byte count from this test has to be copied into the C++ sources.

## 9. Render a complete frame with a smaller temporary surface

An edit to a task can change a few rows of pixels while the renderer has to evaluate the document as a whole. There are three separate opportunities to reduce work or memory. The browser can avoid repeating layout and script execution. The client can limit the size of its temporary pixel storage. It can also avoid publishing rows that compare equal to the previous frame.

The [window implementation](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/src/app/blink_window/main.cc) obtains the GUI framebuffer through a session with the display system. This remains the persistent image of the window. For a Studio client, the renderer uses a separate scratch allocation for software rasterization. The number of rows in the scratch allocation is a configuration input.

### Calculate the byte cost using the actual stride

For the first tiled task view in the reference workload, the visible dimensions are 952 × 1,023. The backing canvas has grown to those dimensions. Each pixel occupies four bytes. The stride is 3,808 bytes.

| Temporary storage calculation | Bytes |
| --- | ---: |
| Entire surface, 3,808 × 1,023 | 3,895,584 |
| Band, 3,808 × 66 | 251,328 |
| Difference before allocator rounding | 3,644,256 |

These calculations concern scratch storage alone. The screen still needs complete pixels, and the GUI buffer still exists. Also, the window retains the largest canvas dimensions it has needed. After expansion to 1,918 × 1,031 and restoration, multiplying the smaller visible width by four no longer gives the retained stride. This is one reason to measure after a resize cycle.

### Replay one paint record

The renderer advances animation, runs the document lifecycle and obtains a paint record once. It replays the record into successive clipped areas of the scratch surface. Translation makes document coordinates land at the correct row in that surface. Each invocation of the consumer receives the starting row in the final document and a pointer to the bytes it should consider.

```text
record = paint the current document once
first = 0
while first < height
    count = min(64, height - first)
    above = one row if there is a preceding row, otherwise zero
    below = one row if there is a following row, otherwise zero
    wrap the scratch bytes in a surface of height above + count + below
    translate the canvas by above - first rows
    replay the record
    compare and publish only the count interior rows
    first += count
```

The 66-row setting follows the earlier 64-row experiment. The extra rows address a measured error at antialiased edges near a band boundary. The drawing operation can see one additional row on either side. The consumer excludes both guard rows. At the outer edges of the document only existing neighbors are used. At a height of 1,023 the client performs 16 replays. Calling layout or JavaScript 16 times would change the semantics of a single frame. Replaying one recorded set of operations keeps that distinction explicit.

The [row comparison](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/blink/src/app/blink_window/damage.h) inspects the visible bytes at the correct stride. Equal rows are left alone unless the window has invalidated the buffer. The damage record stores the first changed row, the end of the changed interval and a count. A span containing unchanged gaps can therefore be taller than the count of copied rows.

Repeated playback consumes CPU. The number of replays depends on height, and each pass can visit paint operations outside its visible interval. A memory improvement is not a throughput measurement. The experiments here run in KVM with software rendering. They do not establish a GPU acceleration result or a frame-rate target.

### Keep time-dependent updates visible

A service reply is one reason to paint. A CSS transition or a scheduled animation callback can also need a later frame after the last reply. The local document has no conventional browser compositor driving it. `AppChromeClient::ScheduleAnimation` records the earliest pending deadline. The window's existing Studio timer checks it. A due deadline triggers paint, which advances the page and allows another request to be scheduled.

The timer interval on this path is 250 milliseconds. The resulting behavior is suitable for the tested state transitions. It cannot be taken as evidence of 60 Hz animation. The guest test captures both the first toggle and its inverse and compares the final frame after 100 updates. A test that captured only the last image could miss an application that never painted either change.


## 10. What the clean build uncovered

An application may run from an existing binary depot even though the source tree lacks the steps required to reproduce it. The integration therefore used a second worktree, its own build and a private `depot/lab`. The Genode and cproc vendor archives were read-only inputs to the experiment. The original desktop remained bootable.

### Two examples of missing build dependencies

Sculpt's [deployment](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/sculpt/deploy/fleet) includes the [atlas_wm option](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/sculpt/option/atlas_wm). That option starts a native client named `pad` from the Sketch package. A dependency check in the shell stage reported that the binary package was missing. I initially treated Sketch as a client of the standalone desktop and tried omitting it from that stage. The complete Sculpt build reported the same missing archive. Following the option from the deployment explained why.

The [shell stage](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/desktop_shell/stage) now builds Sketch from its source before validating the archive list. The [serial stage](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/build-serial) creates a dedicated terminal provider using the Genode PC UART driver. The [service builder](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/services/build) builds the SQLite records process. These steps allow a prepared checkout to assemble its own application depot rather than copying an earlier collection of programs.

There is a separate risk when a package is present but incompatible. In a rehearsal the old `blink_window` still listed `nss3.lib.so`. The new Fleet package no longer included that library. The old disk audit allowed the name because it checked a group of browser-related targets together. The new stage examines the ELF before replacing deployment assets. The [image verifier](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/tool/check-sculpt-image) also rejects an NSS dependency in the deployed Fleet window. Rerunning the audit on the same preview image produced the expected rejection. The runtime requires the union of the files used by all of its actual consumers.

### A worker regression hidden by a correct screen

The experimental workflow had selected a more recent worker by replacing a file in a disk. I initially assumed that the binary already installed in the prepared source depot was the same worker. That assumption was false. A run with the new Blink code produced the expected post-edit pixels while the service consumed substantially more RAM.

The first indicator was a child report. The retained reference charged 5,892 KiB to the Tasks worker. The [initial integration run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/initial/growth.json) charged 17,248 KiB at the first edit. The difference was 11,356 KiB. Switching the view to a different renderer could not by itself explain why the charge had appeared in the worker account. I compared the two actual on-disk programs with [18-worker.sh](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/18-worker.sh).

| Property | Existing depot worker | Worker in the retained research disk |
| --- | --- | --- |
| First digits of SHA-256 | `e92051a6` | `42214709` |
| Location of `.eh_frame` | Writable load interval | Read-only executable load interval |
| Writable segment memory size | `0x12e644` | `0x05e644` |
| Strings for the shared ICU initialization path | Absent | Present |
| First-edit charge | 16.844 MiB | 5.754 MiB |

The [ELF comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/worker-comparison.txt) provides the section addresses and the load intervals. Subtracting the segment lengths gives `0xd0000` bytes, or 832 KiB. That amount is much smaller than the observed 11,356 KiB difference. It would be a mistake to give the linker credit for all of the improvement.

The other significant input is `icudtl.dat`. The [current worker source](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/js_services/src/app/js_service/main.cc) opens the file read-only, obtains its length, maps it with `MAP_SHARED` and `PROT_READ`, and supplies the pointer to ICU through `udata_setCommonData`. The mapping remains available after the descriptor is closed. This avoids a private copy of a roughly ten-megabyte file. The segment evidence, file size and changed program explain the scale of the regression. They do not apportion every differing page between the two mechanisms. An isolated estimate would require changing only one of them at a time.

The correction was to build the standalone V8 monolith and link the worker from the checked-out source. This is a separate engine build. The [standalone GN settings](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/native_html/gn/args.gn) select V8 lite mode. The [service build](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/js_services/src/app/js_service/target.mk) defines `V8_JITLESS`. The Blink window continues to use JIT compilation.

Both programs need a read-only unwind section. I extracted that part of the linker policy into [one shared patch](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/ro-unwind.ld.patch). The second patch now adds only the Blink-specific changes to that result. The composed Blink script compared byte for byte with the first version. Relinking Blink reproduced SHA-256 `93cdf3129dd99339c69b5422d0c08a3c2d3f6c38abefd0b011effbe46f917c90`. The common verifier rejects the old worker with `.eh_frame must reside entirely in ROM`. Checking the actual program at the start of staging is important because a valid path in an older depot is otherwise easy to reuse.

### What the final disk audit covers

The [artifact inventory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/build.txt) records the profile, lengths, selected ELF fields, binary digests and disk hash. The [file manifest](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/image.sha256) comes from the disk after assembly. The audit extracts the partition, compares the deployed raw files against the staging tree, reads the dynamic dependencies and compares the binary hashes. The subsequent guest starts from that disk with its own writable overlay.

There is a separate result for the thin archive used during linking. The archive is an index referencing object files. Retaining that index after deleting the object tree would not preserve a reusable library. The durable inputs in this project are the fork, its pinned dependency versions, the build recipe and the evidence from the finished machine. The runnable deliverable is the disk.

### A managed quota that changed twice during boot

The first image with the rebuilt worker solved the memory regression while exposing a separate problem. Three boots printed a warning from base-hw about the RAM available to the protection domain named `depot_rom`. A second line announced a page-table flush. All three boots delivered the expected application state. Looking only at the final screen would have missed this condition as well.

Sculpt starts `cached_fs_rom` under the name `depot_rom`. This service reads files from the package store and supplies ROM sessions to consumers. A page used here is accounted to a different component from the window that later reads it. The first large request in one run asked for 135,374,000 bytes. The window executable alone contains 135,369,904 bytes. The 4,096-byte difference is one page. This numerical match suggests a source for the request. The request record alone does not identify the file.

[Platform_pd::map](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/base-hw/src/core/platform_pd.cc) shows the consequence of a shortage while setting up a mapping. On the applicable quota errors the kernel-side core implementation reports the warning once for the PD, flushes mappings and retries. The printed warning count cannot measure the number of flushes. The warning identifies the PD whose mapping needed resources. It says nothing about whether the host exhausted its physical RAM.

Sculpt already supports managed increases. The [standard option](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/sculpt/option/sculpt) supplies an initial 24 MiB and permits growth up to 2 GiB. In the [three control boots](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/startup.json) I summed the `ram_quota` request fields separately for each guest. The largest sum was 167.073 MiB. Repeated requests may represent the same pending need. Their sum gives a reproducible input for this test, with no claim that it equals the live working set. Rounding 24 + 167.073 up to the next whole MiB gave 192 MiB.

I tried making that amount available before loading the large programs. This assigns another 168 MiB of the system's quota to the shared provider at startup. There is one such assignment for the system. A process does not acquire an extra 168 MiB charge when it opens a window. Reserving that budget early may restrict what other components can receive on a small machine. Leaving automatic growth alone is reasonable for a different workload.

The [image recipe](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/run/sculpt.run) reads the optional `depot_rom_ram` ingredient from the scenario and uses the existing HID editor on the generated model. Only Fleet specifies the larger initial value. To check the effect of this change I compared the program manifests, booted the disk and counted exactly the same messages. Inspecting the boot module confirmed the value `192M`. The large resource request and warning still appeared.

The missing operation was a reset. The [storage selection handler](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/src/app/sculpt_manager/main.cc) calls `_restart_from_storage_target`. That method calls [Deploy::reset](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/src/app/sculpt_manager/deploy.h). The previous code incremented the provider versions and assigned the two hard-coded original budgets again. A generated configuration was correct when the boot image was produced and incorrect by the time Fleet started.

```text
Sculpt scenario         Immutable boot model    Writable model      Startup
depot_rom_ram: 192M --> orig/option/sculpt ---> option/sculpt ---> choose disk
                               |                      ^                 |
                               |                      |                 |
                               +--- initial budgets --+--- reset <------+
                                                      |
                                               managed increases
```

Reset must restore the initial budgets even after the running model has accumulated upgrades. Reusing the current live value could retain those upgrades across a storage change. The model filesystem already mounts the original archive under `orig`. The revised reset reads the two initial RAM attributes from `/model/orig/option/sculpt` and updates only the corresponding fields in the live model. The existing version increments and resource management remain in place. A scenario without an override supplies the standard values from its model.

| ROM policy | RAM requests | PD quota warnings | Failed file-system upgrades |
| --- | ---: | ---: | ---: |
| Standard 24 MiB | 45 / 36 / 36 | 1 / 1 / 1 | 7 / 5 / 4 |
| 192 MiB in model only | 37 / 47 / 46 | 1 / 1 / 1 | 6 / 10 / 8 |
| 192 MiB restored on reset | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

Each cell lists the long Tasks run, the independent repeat and the six-application desktop, in that order. After the reset change, none of the three boots logged a request for additional ROM RAM, a page-table quota warning in this provider or a failed file-system upgrade.

The [quota experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/21-quota.sh) and [reset trial](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/23-reset-trial.sh) retain each configuration separately. The disk contents differ in boot code and model data. The 26 entries covered by the deployment manifest compare byte for byte. This comparison isolates the boot-policy change from any further change to the Fleet executables. The observations measure requests and diagnostics. No wall-clock speedup follows from these counts alone.

## 11. Results from the guest

### Method and controls

A run starts from an independent writable disk overlay. The driver waits for Fleet and the shell, installs the Tasks package, starts it and waits for the worker and first view. It adds one row through the service, waits for the generation carrying that edit, and sends the shell's expand and restore commands. Each captured checkpoint uses the same twelve-second settling interval as the preceding desktop study. This gives comparable samples. It does not force a garbage collection or ensure that the renderer has discarded every reusable region.

The [retained image](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/reference.json) supplied a fresh comparison. The [long trial](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/growth.json) and [independent repeat](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/repeat.json) used the integrated build, the same application package digest and no HTML override. The second run stops after the first four checkpoints. The long run adds tasks up to the application's 100-item limit and then toggles the newest row 100 times. These two operations make different demands on the application. The first enlarges its state. The second revisits two states of the same size.

| Checkpoint | UI MiB | UI caps | Worker MiB | Worker caps | Pair MiB | Repeat UI MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Empty list | 18.762 | 171 | 5.754 | 76 | 24.516 | 19.750 |
| First addition | 19.016 | 173 | 5.754 | 76 | 24.770 | 20.004 |
| Zoom | 19.313 | 170 | 5.754 | 76 | 25.066 | 19.313 |
| Restore | 19.313 | 170 | 5.754 | 76 | 25.066 | 19.313 |
| 10 rows | 22.152 | 181 | 5.754 | 76 | 27.906 | — |
| 100 rows | 44.109 | 320 | 6.781 | 83 | 50.891 | — |
| Toggle 1 | 43.969 | 316 | 6.781 | 83 | 50.750 | — |
| Toggle 2 | 47.426 | 347 | 6.781 | 83 | 54.207 | — |
| Toggle 100 | 59.629 | 443 | 6.781 | 83 | 66.410 | — |

The mean of the two UI samples immediately after the edit is **19.510 MiB**. The new run of the old image measured 20.016 MiB at that point. Two samples describe the scale and variability of these particular launches. They do not support a claim about a small performance or memory difference between builds. The earlier 39.72 MiB figure came from the previous stock comparison. I did not rerun a freshly linked stock guest for this study.

![The expanded Tasks view](_assets/genode-063-zoom.png)

*Figure 2. The same document after the shell expands the selected view. Comparing the expanded and restored screens checks the presentation path at two geometries.*

### What grew after the first edit

The long run charges 44.109 MiB to the UI at 100 tasks. Toggle 1 draws a changed state, and toggle 2 draws the original state again. The 100th toggle restores exactly the same RGB image as the 100-row checkpoint. At that point, the UI has 15.520 MiB more RAM and 123 more capabilities charged to it than at the start of the toggle sequence.

![The list after the application reached 100 rows](_assets/genode-063-rows100.png)

*Figure 3. The list has 100 entries. Only the visible portion contributes pixels at this instant. A renderer may keep document nodes, style data, JavaScript objects and allocator regions for much more than the visible rows.*

The pixel comparison operates on all 2,073,600 RGB triples in the 1,920 × 1,080 display. It includes shell chrome. The first four checkpoints in both runs matched the newly acquired reference frames exactly. Six frames in the long run could also be compared with the archived experiment, including the first toggle and the 100th toggle. All six matched. The saved [first change](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/screenshots/toggle1.png) and [end state](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/screenshots/toggle100.png) let a reader inspect both cases. Comparing decoded samples avoids treating a difference in PNG metadata as a visual defect.

This experiment rules out a larger list and a larger final framebuffer as sufficient explanations for the growth during toggling. It leaves open the lifetime of replaced application state, allocation retained by the JavaScript and C++ runtimes, page backing held for reuse, and the cost of rendering updates. To separate them, a follow-up should collect live-object and backing counters for the same generation before and after an idle period, then repeat the sequence without increasing the row count. A stable high-water mark and a steady increase across repetitions would call for different investigations.

### Six windows and seven workers

The [multi-application run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/mixed.json) first starts Tasks and stores one row. It then brings up the headless indexer, Notebook, Files, Monitor, Console and Desktop Notes. It checks that five views run the external Studio script and that Desktop Notes uses its own document. It asks the service for the number of tasks before and after each shell change. A successful reply verifies continuity of the stored task through the change of presentation. It is not a power-loss durability test.

![Six graphical child views arranged in Tiles](_assets/genode-063-tiles.png)

*Figure 4. The Tiles presentation during the mixed workload. The Monitor title rounds its sample to 165 MB. Its [view](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/apps/monitor/view.tsx) sums the per-process MiB fields and displays that sum as a whole number. The indexer appears in the child report without a corresponding window. Desktop Notes uses the separate application document path.*

| Application | View MiB | View caps | Worker MiB | Worker caps | Combined MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tasks | 18.871 | 171 | 5.754 | 76 | 24.625 |
| Notebook | 19.965 | 174 | 5.754 | 76 | 25.719 |
| Files | 19.109 | 171 | 5.754 | 76 | 24.863 |
| Monitor | 26.313 | 218 | 5.754 | 75 | 32.066 |
| Console | 24.715 | 213 | 5.754 | 75 | 30.469 |
| Desktop Notes | 15.836 | 151 | 5.754 | 76 | 21.590 |
| Indexer | — | — | 5.617 | 67 | 5.617 |

This table separates two costs that would otherwise be assigned to one application. The indexer has no Blink UI. Its worker still creates an isolate, receives service requests and holds its own runtime data. The smallest view is useful evidence about this particular application mix. Since the applications use different scripts, documents and geometries, the table cannot identify an isolated cost for a framework or a single widget.

![The same running applications after switching to Atlas](_assets/genode-063-atlas.png)

*Figure 5. Atlas after Super+W. Atlas counts seven windows because Sketch is a native client outside Fleet. Fleet counts seven services because the indexer is headless. Only six of those services own Blink views.*

| Disk and checkpoint | Views MiB | View caps | Workers MiB | Worker caps | Sum MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Retained research disk, Tiles | 128.453 | 1091 | 40.141 | 521 | 168.594 |
| Stale worker, Tiles | 128.176 | 1093 | 117.770 | 542 | 245.945 |
| Rebuilt desktop, Tiles | 124.809 | 1098 | 40.141 | 521 | 164.949 |
| Switch to Atlas | 126.688 | 1109 | 40.141 | 521 | 166.828 |
| Return to Tiles | 123.801 | 1097 | 40.141 | 521 | 163.941 |

The [old mixed run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/oldmix.json) supplies the first row. The [rehearsal with the stale service](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/initial/mixed.json) supplies the second. The final Tiles run charges **124.809 MiB** to the six views and **40.141 MiB** to the seven workers. The change in total worker charge from the rehearsal was 77.629 MiB. All seven service processes used the rebuilt binary. Sharing the executable does not eliminate the private memory that each instance would otherwise allocate while initializing data.

The results answer a narrower question than the total RAM required to boot Sculpt. They count exactly 13 children in the inner init report. There is a separate charge for the ROM provider discussed in section 10. Adding its entire assigned quota to this table would mix two different measurements. Counting the executable file once per view would also double-count shared data.

### Limits of the validation

The [host-side tests](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/checks.txt) exercised application and shell behavior, including independent drafts, service operations and window geometry. The Node suite reported 37 passes. The guest workload independently exercised the actual engine and service binaries, software rendering, shell changes and serial commands. A service call from the driver does not test every keystroke, focus interaction or mouse gesture a human can produce.

Several diagnostics remain in the [boot summary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/startup.json). Each release boot reported 17 unknown descriptor calls to `fcntl` during preparation, as did the reference. The loader reported unresolved allocation hooks marked `WEAK` and `UND` by `readelf -Ws`, including `sdallocx` and the `OPENSSL_memory_*` names. The traces also contain a failed `munmap` lookup and nested signal warnings. The applications completed their tested operations despite those messages. Their effect on other operations and on longer runs remains unmeasured.

The most defensible conclusion is that the normal build preserves the earlier low first-edit cost with independent services, ordinary thread stacks and a JIT-capable UI. The measurements also show why a fixed per-window estimate of ten or twenty MiB would be a poor capacity plan for a busy desktop.

## 12. Rebuild the system and repeat the measurement

The [Fleet build instructions](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/experiments/workspace/studio/fleet/README.md) describe the inputs to the system build. The [desktop configuration](https://github.com/wesen/genode-sculpt/blob/f74d0f7c9ca8861931f4d5f382216148bb1d1750/repos/gems/sculpt/fleet-pc.sculpt) selects PC hardware. Check out the source revision recorded in the [artifact inventory](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/build.txt). Use the Genode 25.05 x86 toolchain and the matching prepared depot. The compiler, vendor archives, runtime and boot files are external inputs. The Git submodule pins the changes to Genode. It does not contain a populated binary depot.

### Rebuild from a prepared Genode root

Use one checkout for the whole sequence. The two V8 builds have different configurations. An existing copy of `build/blink/out` does not provide the standalone archive used by the service. A pre-existing `js_service` with a matching filename is insufficient evidence of freshness. Rebuilding the service is the most direct way to know which code is in it.

```bash
x=repos/gems/experiments
export PATH="$PWD/build/venv/bin:$PWD/build/utils/usr/bin:$PATH"

(cd "$x/workspace" && pnpm install --frozen-lockfile)
(cd "$x/desktop_shell/ui" && pnpm install --frozen-lockfile)
python3 "$x/native_html/build-v8.py"
"$x/js_services/build"
"$x/blink/build"
tool/stage-fleet /home/manuel/code/wesen/slop-computer
tool/pack-sculpt-image fleet hw "$PWD/build/fleet.img"
```

The absolute directory passed to the stage command names the Slop Computer checkout used for the additional documents. It supplies the apps for the six-view test. Omitting it gives the Studio-only application selection. Engine compilation, final linking, package assembly and disk inspection are separate operations. Changing TypeScript in an installed app need not involve an engine build. Changing the common Studio document requires a new stage and disk because the generated configuration and served bytes must agree.

This is the ordinary local build recipe. For this experiment I configured the browser-capable source graph with the desktop policy, built the document and resource targets with distributed Ninja, and invoked the same final link. The [link rehearsal](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/13-link.sh) exercises both forms of staging. The [standalone build](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/17-v8.sh) uses the other GN output directory. The [release step](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/19-release.sh) rebuilds the service, stages with the additional documents and checks the disk. The [final inspection](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/16-proof.sh) records the inputs. For a control configuration, `blink/build --stock` selects the other policy. This investigation exercised control generation and restoration. The guest measurements here use the desktop profile.

### Run an independent trial

The research checkout has a second purpose. It holds the guest controller and the evidence for the comparisons. The [launcher](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/06-trial.py) uses the earlier Tasks workload so that both disks receive the same commands. It runs from a prepared Genode root with the Studio dependencies installed. Supply a new run name for each automated acquisition. The script expects a directory named `sources/local` under the ticket, which the repository ignores.

```bash
ticket=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop
mkdir -p "$ticket/sources/local"
python3 -B "$ticket/scripts/06-trial.py" verification --quick --image "$PWD/build/fleet.img"
```

The retained lab image is `sources/local/desktop.img`. Omit `--image` to use it on the build machine. Use `--play gtk` for a session with a visible Tasks window. Closing QEMU discards the session overlay. Running with no display flag performs the automated actions. The longer run omits `--quick` to add the fill and toggle phases.

The [full sequence](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/15-guests.sh) assumes fresh output directories and the earlier comparison runs. [07-evidence.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/07-evidence.py) reads each report, records the two charges and compares decoded RGB samples. [11-desktop.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/11-desktop.py) checks shell switches and the live service set. [14-mixed.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/14-mixed.py) separates views from workers by the binary in each child report. The [acceptance checks](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/22-acceptance.py) compare independent measurements and count selected boot messages. The scripts record measured values. The only exact size equivalences used for functional verification concern immutable build inputs and image dimensions. Differences in measured RAM across boots are expected.

After merging the tested commits I ran [a fourth boot](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/sources/retained.json) from the main checkout. All four screens matched the reference. [Cleanup](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/scripts/24-clean.sh) removed 9.38 GiB of build and trial files. The retained raw disk occupies 227 MiB on the host and has no backing chain. The checkout includes the build recipes. Building a new image requires regenerating the engine objects and staging the applications.

### Interpreting a later change

When a future build grows, identify the first point at which it diverges. A larger writable ELF segment can affect every process before script execution. A larger Studio document can raise the cost of every view. A different worker can change application cost while leaving the entire screen identical. A larger ROM requirement can affect startup even if the app totals remain unchanged. Each explanation calls for a different measurement. The article's [investigation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop/reference/01-investigation-diary.md) records the sequence in which the checks exposed these cases.

### Later

- Sample retained pages by allocator over repeated fill, toggle, clear and idle cycles to separate allocator reuse from unbounded retention.
- Test frame latency and missed animation deadlines under load before changing the timer or the band size.
- Investigate the remaining startup diagnostics independently of the display and memory checks.
- Exercise any new trust model or remote document path under its own deployment policy. These local bindings serve trusted desktop applications.

## Companion material

The [investigation](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/23e0ee48ab536739891e7f6baf793555328d712a/ttmp/2026/12/20/GENODE-063--integrate-the-low-memory-blink-desktop) contains the build scripts, diary and guest reports. The original measurements and individual experiments are in [[ARTICLE - GENODE-061 - Reducing private memory in independent Blink windows on Genode]].
