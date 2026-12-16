---
title: "Running Chromium on seL4 with Genode, Sculpt OS and Falkon"
aliases:
  - GENODE-001
  - Sculpt OS and Falkon on seL4
tags: [article, genode, sel4, chromium, qemu, operating-systems]
type: article
status: active
created: 2026-12-16
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-001]
---

# Running Chromium on seL4 with Genode, Sculpt OS and Falkon

Falkon had obtained an IP address and loaded an extension. On the base-hw guest, all I could see was a dark grid and a mouse pointer. The missing window turned out to depend on a directory that the window layouter could not create because the ext2 filesystem was full.

That failure illustrates a practical difficulty in porting a browser. The application's own log describes only the services it can see. To explain what the user sees, we have to follow several independent paths through the operating system. One loads executable objects. Another supplies a window, routes input and repaints the display. A third resolves names and transfers web content. We can test each path separately.

> [!summary] Result on December 16, 2026
> Two x86-64 QEMU guests running Sculpt 26.10 rendered public HTTPS pages and completed a keyboard-driven JavaScript test. One ran on seL4, the other on Genode's base-hw kernel. The seL4 base and PC discovery component were compiled locally. Falkon, QtWebEngine and the embedded Chromium engine came from signed binary packages.

![Wikipedia in a Falkon window on seL4](_assets/genode-001-10-sel4-wikipedia.png)

*The seL4 guest displaying Wikipedia at 1024 × 768. The globe, search field and several language labels are visible. Square boxes in some labels and the active loading indicator are visible in the original capture.*

## What question did we answer?

The longer-term project asks what it would take to run Chromium on hardware without POSIX. That question contains three separable engineering problems. We need an operating system that provides memory, execution contexts and device access. We need an application runtime that implements the operations Chromium actually calls. We also need a browser product that can create a window, deploy resources and load a page. Replacing all three simultaneously would make even a black screen difficult to interpret.

This experiment fixes the browser distribution and most user-space components while changing the kernel. It gives us a working browser on a non-Linux guest and a concrete body of porting code to study. QEMU supplies the virtual PC. The Linux host provides KVM acceleration. The guest boots its own kernel. Nothing in the experiment establishes that the guest will boot unchanged on a particular physical PC.

The choice of browser matters. Falkon handles tabs, navigation and the application window. QtWebEngine supplies the embedded Chromium implementation. Blink handles web content and V8 executes JavaScript. We did not build the desktop Chromium product, and the project did not yet compile QtWebEngine. The distinction matters when someone asks which build step produced the browser being measured.

| Layer | What ran | Evidence of origin |
| --- | --- | --- |
| Host | QEMU 8.2.2, Q35 machine, Intel KVM | Host monitor reported `kvm support: enabled` |
| Kernel under study | seL4 at `cd6d3b8c25d49be2b100b0608cf0613483a6fffa` with Genode patches | Pinned port and local build of `base-sel4-x86` |
| Comparison kernel | Genode base-hw for PC | `genodelabs/bin/x86_64/base-hw-pc/2026-10-30` |
| System | Sculpt 26.10 with a local deployment and rebuilt PC discovery | Release commit `04b91c7` plus `422e426` and `c0cc72e` |
| Application | Falkon Qt 6 with jemalloc | `cproc/pkg/falkon_qt6-jemalloc/2026-10-27` |
| Engine | QtWebEngine 6.8.3, Chromium 122.0.6261.171 baseline | `.cmake.conf`, `CHROMIUM_VERSION` and `chrome/VERSION` in the corresponding source archive |

The Qt source metadata separately lists security patches through Chromium 134.0.6998.89. Its code baseline remains 122.0.6261.171. A backport level does not identify the feature set of a new engine release. The metadata describes the source package associated with the deployed binary. We did not independently rebuild that binary and compare its bytes.

## Following one boot from firmware to the address bar

A Genode system consists of components that provide and consume services. A component has a protection domain, a set of resources and access to services granted by its parent. A session represents a particular use of a service. A configuration can route two requests for the same service to different providers, selecting on labels such as `config` and `downloads`. A browser process can consequently use several filesystems without the system presenting one universal filesystem namespace.

On this PC target the disk boots through GRUB and Bender. GRUB loads the seL4 kernel and the initial user image as separate modules. The kernel initializes the machine, constructs the initial address space and enters user space. Genode core manages resources and implements the operating system services needed to start the component hierarchy. The line `Booting all finished, dropped to user space` locates a specific transition. It says nothing about whether a display driver has started.

```mermaid
flowchart TD
  Q[QEMU Q35 and KVM] --> G[GRUB and Bender]
  G --> K[seL4 kernel]
  G --> I[Initial image with Genode core and boot modules]
  K --> I
  I --> Init[Genode init]
  Init --> Model[Initial model and runtime policy]
  Model --> D[PC discovery]
  D --> Frame[Boot framebuffer and input]
  D --> Disk[AHCI and ext2]
  D --> Net[E1000]
  Disk --> Depot[Package metadata and ROMs]
  Depot --> Browser[Falkon with QtWebEngine]
  Browser --> GUI[Window manager and GUI]
  GUI --> Frame
  Browser --> Router[Network router]
  Router --> Net
```

The diagram shows dependencies across startup and steady state. Many service requests travel in the opposite direction to startup. For example, storage must be available before the browser can load its large shared libraries. Once running, the browser asks for a GUI session. The GUI provider can itself run before the browser exists.

### Boot modules and the depot solve different problems

The initial image must contain the code required to discover storage. If the only copy of the AHCI driver lived in a package on the AHCI disk, loading that package would require an already functioning driver. Sculpt avoids this dependency by importing its initial components and board drivers into the boot directory. Application packages can then be read from the disk once the filesystem becomes available.

The deployment we built is small enough to reproduce in full. In `repos/gems/sculpt/falkon-pc.sculpt` the option `depot_on_disk` is a local addition. The other fields select ingredients in the release's Sculpt tree.

```text
platform: pc
system: pc
gpu: intel
import: pkg/sculpt_drivers-pc
deploy: falkon_web_browser
depot_on_disk: yes
depot: genodelabs cproc
presets: empty falkon_web_browser
build: app/pc_discover
```

The `gpu: intel` line selects board configuration data. It does not describe a GPU detected during this test. The discovery component found `intel_gfx=0` and `boot_fb=1`. The Falkon deployment routes Mesa to the CPU implementation and the runtime requests software Qt Quick rendering. Confusing a configuration option with the detected device would lead to a wrong conclusion about accelerated rendering.

The release run script examines the deployment and its options to determine which packages to include. Genode packages name source archives and raw resources. The dependency tools expand source identities into architecture-specific binary archives and collect API dependencies. The dependency query for our Falkon package returned 96 entries. That number counts archives in different categories. It cannot be used as a count of shared objects, processes or components.

When building an image, `create_tar_from_depot_binaries` in `tool/run/depot.inc` excludes source and API archives from the runtime payload. This explains why resolving dependencies downloaded a multigigabyte Chromium source tree while assembling an image of approximately one gigabyte. The source archive also gave us the exact porting code discussed below.

### Why the placement of 576 MiB matters

The original plan used Sculpt's built-in RAM filesystem import. That path packages application content into `depot.tar` and makes the tar available as a boot module. It works well when the package set is small. The extracted depot for our browser measured 576 MiB. The PC seL4 boot script includes `phys_max=256M` in its Bender options. We chose to avoid placing that whole archive in the initial relocation area. We did not run an oversized-image failure experiment.

The local change in `repos/gems/run/sculpt.run` runs after the normal package selection and tar creation. It extracts the tar into `[run_dir]/depot` and removes the archived copy from `[run_dir]/genode`. Subsequent image creation includes the files in ext2. The initial seL4 ELF measured about 95 MiB. The main quantity that changed was how much data the boot path had to handle before it could use a disk driver.

Storage selection has a second requirement. Sculpt's `Discovery_state::detect_default_target` recognizes the partition label `GENODE*`. The last character is a literal asterisk. The build launcher sets that exact label on partition 3 of the output copy. Quoting it in the shell matters. With that label in place, the guest can select the partition automatically and find `/depot`.

### Keeping local builds separate from published inputs

The upstream binary depot had no seL4 base at the version requested by the release recipe. We prepared the seL4 port and built the base with Genode's 25.05 toolchain, whose x86 compiler reported GCC 14.2.0. The build yielded `sel4-pc`, `core-sel4.a`, `ld.lib.so` and `timer`. The seL4 boot script expected a module named `sel4`. The local boot change gives the imported board-specific kernel that name before the normal boot-image step.

A source recipe hash differed from the release value. We assigned the generated local recipe a distinct date and digest using `UPDATE_VERSIONS=1`. This made the local build identity explicit. The original mismatch has not been explained. A later clean bootstrap should compare the generated archive manifests before claiming reproducibility.

A separate problem occurred during parallel package verification. In the GPG fallback, two operations for the same publisher could both create and remove a temporary dearmored keyring at the same path. Verification failed in parallel and succeeded on the cached package in isolation. The local change adds a shell process ID to the temporary path. The verification and cleanup steps refer to that same per-process path. Retrying the missing archives completed the dependency set. Signature verification remained enabled.

This distinction between imported, generated and locally rebuilt content determines where a fix belongs. For an imported executable, editing a neighboring source checkout does nothing until the selected build path supplies a replacement. The display failure gave us a direct way to test that reasoning.

## What the display experiment established

On seL4 the first reproducible failure came before the browser could paint. GRUB had selected a valid video mode. Genode reported a framebuffer, initialized the AHCI controller and repeatedly warned that `boot_fb` had run out of RAM. Changing the board file alone left the display black. The decisive question was which component wrote the configuration last.

PC discovery reads the firmware mode and edits the board option at runtime. At 1024×768, the guest reported a pitch of 4096 bytes per row. Multiplying by 768 gives 3,145,728 bytes for the visible buffer. The existing calculation adds 1 MiB and produces 4 MiB. The previous callback discarded the board value, even when the operator had assigned more.

We changed `repos/pc/src/app/pc_discover/main.cc` to preserve the configured minimum. The essential expression in the callback is

```cpp
Num_bytes const quota { max(size_t(configured), mode.ram_quota().value) };
```

Adding `build: app/pc_discover` to the scenario matters as much as the expression. The run tool then builds the local component and copies it into the boot image. Otherwise a perfectly good source change can leave the deployed executable untouched.

The new executable logged `boot_fb RAM: 16M (mode requires 4M)`. The components view appeared and the F12 key toggled it. This identifies a working setting for the measured guest. Finding the minimum allocation would require a separate experiment. The result does not establish that four framebuffers are needed.

![Sculpt components on seL4](_assets/genode-001-02-sel4-components.png)

*The seL4 guest shows the AHCI partition, depot, network device and Falkon component. The diagram in the guest records service relationships. A visible browser requires a second check.*

## Why the running browser had no window

The base-hw comparison guest initially logged `Falkon: 1 extensions loaded`. It had an IP address. F12 exposed only the backdrop. Following the browser’s GUI connection led to the window manager, and from there to the layouter and its recall filesystem.

```mermaid
flowchart LR
  Browser[Falkon] --> WM[Window manager]
  WM --> Layout[Window layouter]
  Layout --> Recall[Recall filesystem]
  Recall --> Ext2[Writable ext2 partition]
  Browser --> RAM[RAM profile and downloads]
  Browser --> IP[lwIP]
  IP --> Router[Genode NIC router]
  Router --> NIC[E1000]
  NIC --> Host[QEMU user networking]
```

The browser’s profile lived in RAM, yet the desktop needed writable disk space. The serial console reported `rump: uid 0 on /: file system full` followed by a lookup failure in `recall_fs`. The small image was a valid filesystem with too little room for the first session. A partition-table check alone could never establish that the desktop could create its files.

The disk builder normally stages the run tree at roughly 1.5 times its size and shrinks the partition after copying. We measured a 672 MiB tree for seL4. Keeping a 1024 MiB partition approximately preserves the 1008 MiB staging allowance. Setting `RUN_OPT="--image-disk_size 1024"` uses the existing fixed-size branch. After rebuilding, both guests displayed Falkon's start page. Both final GPTs passed `sgdisk --verify`.

![Falkon start page on seL4](_assets/genode-001-03-sel4-start.png)

*This local page establishes that the browser can create a window and paint its own content. It says nothing about external connectivity.*

## Testing the network path

The PC driver connected to an emulated Intel E1000. QEMU supplied user-mode networking. Inside Sculpt, the router assigned Falkon `10.0.1.2` with gateway `10.0.1.1` and DNS server `10.0.2.3`. Both guests used independent virtual networks. Reusing an address across the guests was expected.

We checked the final page body together with the URL. One capture showed a Genode title over an earlier DNS error while the new page was still loading. The keyboard had delivered only `genod` on the first attempt. Slower delivery and another capture established what had actually rendered.

![Genode.org rendered on seL4](_assets/genode-001-05-sel4-genode.png)

*The seL4 guest rendered the [Genode site](https://genode.org/) over HTTPS, including navigation, body text and screenshots. Some resources were still loading at capture time.*

![Example.org on base-hw](_assets/genode-001-01-hw-example.png)

*The [Example Domain page](https://example.org/) provided a small network test on base-hw.*

![Wikipedia on base-hw](_assets/genode-001-04-hw-wikipedia.png)

*The [Wikipedia portal](https://www.wikipedia.org/) exercises an image, language labels and a search form. Some writing systems display boxes. The supplied DejaVu font package did not cover every glyph in this view.*

## A test whose result depends on JavaScript

A web page can render its initial HTML without ever invoking a script. To distinguish those cases, we served one small HTML file from a host loopback server on port 8181. Both guests reached it through `http://10.0.2.2:8181/`. The page gave a button keyboard focus and showed a waiting message. Pressing Enter ran the following handler.

```js
document.querySelector('button').onclick = async () => {
  const value = await Promise.resolve(6 * 7)
  document.querySelector('output').textContent = 'JavaScript result = ' + value
}
```

![seL4 before Enter](_assets/genode-001-08-sel4-dom-before.png)

![seL4 after Enter](_assets/genode-001-09-sel4-dom-after.png)

*On seL4 the focused button triggered the promise continuation and the visible output changed to 42.*

![base-hw before Enter](_assets/genode-001-06-hw-dom-before.png)

![base-hw after Enter](_assets/genode-001-07-hw-dom-after.png)

*The same action on base-hw gave the same result. The test covers input, JavaScript execution, asynchronous continuation, DOM mutation and repaint. It makes no claim about JIT configuration or browser performance.*

## Reading the existing Chromium port

The most useful result for a future port is the set of specific operations that Genode already implements. The signed source archive `cproc/src/qt6_webengine/2026-10-27-a` contains both the Qt integration and the embedded Chromium tree. Start in `src/lib/qt6_webengine` within that archive. The Chromium paths in this section are relative to `src/3rdparty/chromium` beneath it.

I counted files containing the literal text `OS_GENODE` under three source directories with `rg -l 'OS_GENODE' base v8/src content`. The search returned nine files under `base`, seven under `v8/src` and one under `content`. The separate `patches-issue440` directory had 62 filenames matching `*genode*`. These counts measure different things. A single patch can touch several files. A change can remove a call without leaving the name of the platform in the resulting source. Conversely, an architecture-specific branch may never be selected for x86-64.

The search is useful for choosing where to start reading. It cannot measure the size of a POSIX-free port. In fact, the code with no Genode-specific conditional can be the most dependent on the runtime. It can call a standard function whose entire implementation resides below Chromium.

### A service connection becomes a browser file

To understand the filesystem seen by Chromium, inspect two descriptions together. The deployment describes the connections available to the component. The application configuration builds a local namespace from them. In the Falkon preset, the `config` and `downloads` filesystem requests both go to `ram_fs`. The client receives a GUI service from `wm`, an RTC service from `system_clock` and a NIC service from `network`. None of those connections by itself determines the path used by a C library function.

The second description, `cproc/raw/falkon_qt6/2026-10-27/falkon.config`, mounts the connections, creates local services and tells libc where to find them. The application can then use paths and file descriptors familiar to portable C and C++ code.

| Application-visible resource | Configuration in this deployment | Consequence for a port |
| --- | --- | --- |
| `/.config` and `/downloads` | Labelled filesystem connections backed by `ram_fs` | The browser can write some paths even if another directory is inaccessible. |
| `/socket` | lwIP with DHCP | The browser uses socket operations above a user-space IP stack. |
| `/dev/pipe` | VFS pipe service | Synchronization code can use descriptors without a Unix kernel. |
| `/shm` | `qtwebengine_shm` VFS plugin | A restricted file interface supplies process-local shared memory. |
| `/dev/rtc` | RTC routed through the component graph | Reading wall time requires a configured provider. |
| Qt resources and fonts | Tar archives mounted in the local VFS | Missing glyphs require checking the supplied fonts as well as the renderer. |

The profile warning provides a useful counterexample to a common assumption. The application could create a new profile and render Wikipedia, yet it also logged `Cannot create directory //.local/share/falkon/QtWebEngine/Default. Error: FILE_ERROR_ACCESS_DENIED.` A successful write through one mount says little about a different path. The evidence establishes a failed directory operation. It does not isolate the contributing path, permissions or Qt behavior. A focused test would instrument each parent-directory creation and record the active VFS provider for that path.

### How two pipes implement a bidirectional endpoint

Chromium's `base/sync_socket_genode.cc` defines `SyncSocket::CreatePair` in terms of two calls to `pipe`. A pipe has a read end and a write end. An endpoint that can send and receive needs one end from each pipe. The assignment can be written in terms of the direction of the data.

```text
pipe P   B writes P.write  ───────>  A reads P.read
pipe Q   A writes Q.write  ───────>  B reads Q.read

endpoint A owns (P.read, Q.write)
endpoint B owns (Q.read, P.write)
```

The Genode implementation combines these two descriptor numbers into a single handle. The send helper extracts the write descriptor. The receiving code uses the read descriptor and the timed path uses `poll`. There is a second implementation detail outside the socket file. In `base/files/scoped_file.cc` the Genode close path recognizes a combined handle and closes both underlying descriptors. Looking only at `CreatePair` would miss what has to happen when ownership ends.

A native replacement would need to preserve blocking behavior, timeout accounting and closure semantics. The simplest experiment is to exchange two messages in opposite directions, close one endpoint and observe the other endpoint's blocked read. A successful exchange alone leaves the most delicate lifetime case untested. This is a proposed follow-up at the transport layer. We did not trace individual SyncSocket calls in the browser runs.

### Why QtWebEngine has its own shared-memory filesystem

The shared-memory plugin implements a smaller interface than a general file store. Christian Prochaska describes its purpose in the source header as a “Process-local shared memory file system for qtwebengine”. It lives in the separate source package `cproc/src/vfs_qtwebengine_shm/2026-10-22` at `src/lib/vfs/qtwebengine_shm/vfs.cc`.

A Genode dataspace is an object representing a region of memory that can be mapped. The plugin associates a filename with a RAM dataspace capability. The file starts with length zero. The first positive resize allocates the backing memory. Once the length is positive, the resize method rejects another resize. The method that returns a dataspace looks up the filename and returns the stored capability. Ordinary channel reads are denied. The useful operation here is obtaining a mapping.

The following pseudocode condenses the relevant lifetime rules. It omits path lookup errors and allocation details. Each transition describes the behavior of this particular plugin.

```text
resize(file, size):
    if file.length > 0:
        deny the resize
    file.length = size
    file.dataspace = allocate_ram(size)

unlink(file):
    if file.open_count == 0:
        destroy(file)
    else:
        file.unlink_on_last_close = true

close_channel(file):
    file.open_count -= 1
    if file.open_count == 0 and file.unlink_on_last_close:
        destroy(file)
```

The dataspace release callback does not free memory. Destruction of the file object frees the nonempty backing dataspace. This difference matters when designing tests. A program that merely opens a file, writes bytes and reads them back would exercise the wrong interface. A useful test would open the object from two threads, map it, modify one mapping, observe the change through the other, then vary the order of unlink and close.

The package selects Chromium's single-process mode. Sharing memory between threads in one process is a narrower requirement than passing a shared object to a separately isolated renderer. Extending this design to multiple protection domains would require explicit decisions about which process owns the object, how another receives access and what ends that access. Successful execution of the packaged application leaves those questions open.

## Three different meanings of memory pressure

The browser and kernel emitted several warnings containing the word “memory” or referring to a mapping. Treating those as interchangeable would obscure the fault. At least three quantities enter the experiment. An allocator asks for a range of virtual addresses. A component has quota for objects and backing memory. Genode's seL4 implementation also tracks the installed mappings using capability selectors. Each can become limiting while the other two have space.

### Reconstructing a PartitionAlloc warning

Both consoles printed the same allocation diagnostic. Its precise numbers are useful because the matching code appears in the downloaded source.

```text
AllocPagesWithAlignOffset(): making larger allocation for requested alignment.
Original size: 536870912, new size: 1073737728
```

In `base/allocator/partition_allocator/src/partition_alloc/page_allocator.cc`, the fallback computes a larger request when the requested alignment cannot be satisfied directly. Denote the requested length by L, alignment by A and allocation granularity by G. The source computes

$$
T = L + A - G.
$$

To see why this is sufficient, consider a starting address already aligned to G. For an alignment that is a multiple of G and a compatible offset, the possible amounts of leading padding are 0, G, 2G, and so on through A − G. Reserving that maximum extra amount guarantees room for an aligned interval of length L. The measured difference between the two numbers is 536,866,816 bytes. If G is 4,096 bytes, then A is 536,870,912 bytes. That is consistent with a 512 MiB alignment request. The larger request is exactly one 4 KiB page short of 1 GiB.

The calculation describes a request for address space. It does not show that a gigabyte of physical pages became resident. Measuring that would require recording the pages actually backed and the changes in quota over time.

The next part of the source is especially instructive. In `page_allocator_internals_posix.h`, `TrimMappingInternal` computes an adjusted return address. The Genode conditional excludes the ordinary calls that free leading and trailing slack. Elsewhere `FreePagesInternal` calls `munmap` without the normal success assertion on this platform. Both guests also reported a failed mapping lookup during `munmap`. These observations motivate tracking original base addresses, adjusted pointers and release lengths. They do not prove that the logged unmap belonged to the logged allocation.

### A page mapping consumes a selector

A capability selector identifies a slot in a capability space. In the seL4 version of Genode core, mapping a page consumes bookkeeping resources even when the physical page already exists. The relevant function is `Vm_space::_map_frame` in `repos/base-sel4/src/core/include/vm_space.h`. It first checks whether a mapping is already registered. Concurrent faults on the same page should not consume multiple entries. It then allocates a selector and installs a copy of the page-frame capability for use by this mapping.

Three distinct failure messages come from this path. A failed selector allocation can lead to `out of selector`. A failed registration can produce `out of RAM` or `out of CAP`. When flushing is supported, the recovery path flushes registered pages and retries. Thus a repeated warning can coexist with a working browser. It is evidence of recovery work, not a count of pages lost.

The x86-64 constants define 128 entries per leaf, 32 leaves per group and eight groups. Multiplying gives 32,768 selector slots. If every slot described one 4 KiB frame, the product would be 128 MiB. The code also accounts for page tables, so that product is a useful upper-bound illustration rather than a guaranteed resident working set.

The QtWebEngine core library file measured 237,620,128 bytes. A file larger than 128 MiB can run with fewer simultaneous translations. Parts of the file may never be touched, mappings can be recreated and the active set can change over time. A comparison of those two sizes cannot establish the cause of slow interaction.

I retained 20 lines ending in `out of selector` for the browser in the filtered seL4 console capture. This is a count of lines in a finite tmux history after adjacent duplicates were collapsed by `uniq`. It is not a total event count, a rate or a comparison of kernel throughput. The base-hw console did not print that seL4-specific diagnostic. Rapid key injection sometimes produced incomplete or repeated text. Correlating the two requires an experiment with timestamps and counters.

### V8's stack budget and the native thread stack

A thread needs memory for native frames. V8 also maintains a limit on how much stack it may consume before it stops entering deeper calls. The two settings solve related problems at different levels. One determines the space available to a native thread. The other attempts to leave enough space for runtime and native work when JavaScript reaches its limit.

The downloaded `v8/src/common/globals.h` defines a Genode default of 250 KiB in the ordinary x86-64 branch, alongside a comment about a 256 KiB platform default. The neighboring generic branch specifies 984 KiB. In `base/threading/platform_thread_linux_base.cc` the Genode path for the non-glibc, non-ThreadSanitizer case returns 1 MiB less four 4 KiB pages, or 1008 KiB. Those constants describe different call sites and compile conditions. Neither number is a measurement of the stack used by our button handler.

For a future runtime the useful experiment is to record actual bounds at thread creation, at isolate entry and on a native callback from JavaScript. Changing one default without checking the others could leave less room for native work precisely where the engine expects to recover from recursion.

## What the comparison establishes

The two guests show that the chosen application bundle can run on different Genode kernels without changing its web content. They also demonstrate that the sources of a failure can be distributed across configuration, generated disk layout and the platform implementation. The most effective checks were small and observable.

| Observation | Supported conclusion | Still unknown |
| --- | --- | --- |
| seL4 entered user space | The boot modules could start the initial task | Whether device discovery and GUI services would finish |
| The components panel responded to F12 | Input and display worked together | Whether an application window could be laid out |
| The start page appeared | QtWebEngine painted a local document | Whether external name resolution and HTTPS worked |
| Wikipedia rendered on both guests | The public request and a substantial page paint succeeded | Whether every resource and writing system worked |
| The calculated result appeared after Enter | The JavaScript handler ran and the page repainted | Whether another V8 execution mode or a second renderer would work |

The packaged engine requests `--single-process` and `--no-sandbox`. Its services include a network connection. The test used publicly accessible pages with no user accounts. Disposable disk snapshots allow repeatable tests without preserving profile state. They do not limit the network destinations the browser can reach.

The experiment leaves two useful next steps. First, rebuild the application packages from the exact source identities and repeat the same acceptance tests. That would separate build-system dependencies from runtime dependencies. Second, measure the small operations behind the Genode implementations. A POSIX-free design needs to know which semantics the application relies on, including ownership, waiting and object lifetime. The two-pipe endpoint and the shared-memory plugin provide concrete, bounded cases for that investigation.

## Running the prepared images

The local lab resides at `/home/manuel/code/others/sculpt-lab`. The Genode source branch `sculpt-falkon` contains `422e426` for image integration and `c0cc72e` for discovery. The lab launchers use raw disk images with temporary snapshot overlays. Exiting QEMU discards guest changes.

```sh
cd /home/manuel/code/others/sculpt-lab
tmux new-session -s sculpt-interactive './run-falkon.sh'
```

For the comparison use `tmux new-session -s sculpt-hw-interactive 'KERNEL=hw ./run-falkon.sh'` instead. F12 switches between the control panel and the application view. Wait for the browser window, use Ctrl+L to select the address bar, then enter a URL. On seL4 verify the text before pressing Enter.

Rebuild in the prepared checkout with `./build-falkon.sh` or `./build-falkon.sh hw` inside tmux. Stop guests using the destination image before rebuilding. Serialize builds because the publication slot uses the board name and date. The launchers retain independent final disk files. The archived scripts require the prepared local toolchain, build configuration and package depot.

### Reproducing the browser test

The launchers default to the seL4 image. The corresponding QEMU command below shows all settings that affect the virtual hardware. Run it inside a terminal multiplexer from the lab directory if you want to vary a single setting. The launcher and this command describe the same guest.

```sh
qemu-system-x86_64 \
  -machine q35,accel=kvm -cpu host -smp 2 -m 6144 \
  -vga none -device VGA,xres=1024,yres=768 \
  -drive file=sculpt-falkon-sel4.img,format=raw,snapshot=on \
  -nic user,model=e1000 -serial stdio
```

The two virtual CPUs allow the GUI components to use their configured affinity at CPU index 1. The 6 GiB allocation yielded 5728 MiB for init in our seL4 boot. The browser package declares a 2 GiB RAM quota and 10,000 capabilities. The VM size provides room for the operating system, filesystem services and the package cache as well as the browser. It is a tested configuration. No minimum-memory search was performed.

The local JavaScript test is small enough to inspect. The following is the functional part of `scripts/03-web/index.html`. The archived file also sets a typeface and spacing. Its initial HTML contains no calculated result.

```html
<!doctype html>
<meta charset="utf-8">
<title>Falkon DOM test</title>
<h1>Falkon DOM test</h1>
<p>Activate the button with Enter.</p>
<button autofocus>Calculate 6 × 7</button>
<output>Waiting for input</output>
<script>
document.querySelector('button').onclick = async () => {
  const value = await Promise.resolve(6 * 7)
  document.querySelector('output').textContent = 'JavaScript result = ' + value
}
</script>
```

Serve the directory containing just that file. The example starts the same loopback-only service used for the screenshots. The guest address below relies on the QEMU user network in this configuration.

```sh
cd /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/16/GENODE-001--run-falkon-on-sculpt-os-and-sel4/scripts/03-web
tmux new-session -d -s sculpt-dom 'python3 -m http.server 8181 --bind 127.0.0.1'
```

Open `http://10.0.2.2:8181/` in the guest. Confirm the waiting message and the focus border around the button, then press Enter. The page should display `JavaScript result = 42`. A second request for a favicon may return 404 because this test supplies only one document. Stop the test server with `tmux send-keys -t sculpt-dom C-c`.

For a headless test, append `-display none -monitor unix:sel4.sock,server=on,wait=off` to the launcher. Use distinct monitor sockets for each guest. From the lab directory the following commands issue a key event and then take a separate screenshot. Wait for the requested state before retaining an image as evidence.

```sh
printf 'sendkey f12\n' | socat - UNIX-CONNECT:sel4.sock
printf 'screendump guest.ppm\n' | socat -t 1 - UNIX-CONNECT:sel4.sock
convert guest.ppm guest.png
```

A monitor screenshot contains the virtual framebuffer. It cannot by itself identify which kernel is running. Keeping distinct socket names, serial histories and kernel-specific disk hashes is part of the procedure. In our run `falkon.sock` belonged to the seL4 session `selspace` and `hw.sock` belonged to `hwspace`.

### Evidence and limits of reproduction

The project directory carries the requested December 15 prefix. The tests and captures are from December 16. The original system tree and the research repository serve different purposes.

| Local location | Contents |
| --- | --- |
| `/home/manuel/code/others/sculpt-lab/genode-26.10` | Local Genode Git branch, prepared ports, signed depot and build trees |
| `/home/manuel/code/others/sculpt-lab` | Guest launchers and kernel-specific disk images |
| `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4` | Project ticket, design, diary, scripts and experiment records |
| `ttmp/2026/12/16/GENODE-001--run-falkon-on-sculpt-os-and-sel4/sources/` in the project | Filtered serial output, capture checksums, source changes and disk identities |

The archive contains a patch from the upstream tag to the local implementation commit. The scripts assume a prepared lab. They do not reinstall the toolchain or reconstruct every downloaded archive on an empty host. A new build may have different bytes because the tools generate dates and filesystem metadata. The checksums below identify the exact disks used for verification.

```text
base-hw  d114ab692748b97d1bf888b8675caf5dc3c8fec272675b61ef273ab5ecbce84b
seL4     6b30698d23cc5701d1d36186113b8af81a0272b6ded43287a10aa00d7d776434
```

## Where to continue reading

The release tree explains the boot and service model. The source archives explain the parts specific to the packaged browser. Keeping those two identities distinct avoids accidentally reading a current Chromium checkout to explain an older packaged binary.

| Question | Source to inspect |
| --- | --- |
| Which exact changes were local? | `sources/sculpt-falkon.patch` and Genode commit `c0cc72e9ad5fe323333946fd1006e0af87d26df3` |
| How did the initial image get built? | `repos/gems/run/sculpt.run`, `tool/run/boot_dir/sel4` and `tool/run/image/disk` |
| Why did the framebuffer quota change? | `repos/pc/src/app/pc_discover/main.cc` and `boot_fb.h` |
| Why was a writable disk necessary? | `repos/gems/sculpt/option/window_manager`, `option/recall_fs` and `depot/genodelabs/pkg/recall_fs` |
| What does the browser see? | `depot/cproc/raw/falkon_qt6/2026-10-27/falkon.config` and `repos/gems/sculpt/deploy/falkon_web_browser` |
| Where are Chromium's Genode changes? | `depot/depot/cproc/src/qt6_webengine/2026-10-27-a/src/lib/qt6_webengine/src/3rdparty/chromium` |
| What measurements can be checked independently? | `sources/selspace.txt`, `sources/hwspace.txt`, `sources/provenance.txt` and `sources/screenshots.sha256` |

The broader result is that a non-Linux kernel can support this browser when the user-space components implement the semantics its libraries use. The next useful unit of work is small enough to test independently. Reproduce the shared-memory file lifecycle against the existing port, then compare its observable behavior with a direct dataspace implementation. That comparison would show exactly which part of the file interface can be removed without changing the browser's behavior.

## References

- [Sculpt 26.10 manual](https://genode.org/documentation/articles/sculpt-26-10) for the release image workflow.
- [Sculpt on seL4 at the seL4 Summit](https://sel4.systems/Summit/2025/slides/sculpt-os.pdf#page=17) for the earlier native browser demonstration.
- [Genode source release](https://codeberg.org/genodelabs/genode/src/tag/sculpt-26.10) for the baseline PC discovery, Sculpt configuration and run tool.
- Local ticket `GENODE-001` contains the investigation diary, the source patch, both launcher scripts, the HTML test and native QEMU captures.
