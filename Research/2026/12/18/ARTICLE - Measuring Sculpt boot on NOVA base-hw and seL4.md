---
title: "Measuring Sculpt boot on NOVA, base-hw and seL4"
aliases: [Sculpt kernel comparison]
tags: [article, genode, sel4, chromium, profiling, virtualization]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-014, GENODE-015]
---

# Measuring Sculpt boot on NOVA, base-hw and seL4

The Qt-free Chromium desktop now runs on Genode’s own kernel by default. Three independent QEMU launches produced content in both windows within 10.38–11.15 seconds. The decision to make base-hw the development target followed two experiments. The first compared official releases and two locally built Falkon images. The second tested our actual Chromium deployment on base-hw with the application binaries held constant.

This article follows [[ARTICLE - What optimization means for a Chromium desktop on seL4]]. Its starting question is how much of the time measured there could be explained by the host, QEMU settings and the endpoint chosen for boot.

## The choice of kernel

[Genode’s Sculpt 26.10 announcement](https://genode.org/news/sculpt-os-release-26.10) identifies CPU scheduling and management of kernel memory as reasons to adopt a smaller kernel designed specifically for Genode. [The preparatory work in 26.08](https://genode.org/documentation/release-notes/26.08) included power management and optimizations for x86. The change in default left a [NOVA variant available](https://genode.discourse.group/t/sculpt-26-10-1-release/463), including for machines that need AMD IOMMU support. NOVA itself continued to develop. The [upstream history](https://github.com/udosteinberg/NOVA/commits/) and the [branch used by our Genode port](https://github.com/alex-ab/NOVA/commits/r10/) are separate histories. When identifying a kernel, record the repository and revision selected by repos/base-nova/ports/nova.port.

## Match the endpoint first

The [Genode 21.05 report](https://genode.org/documentation/release-notes/21.05) gives 2.3 seconds from entering the kernel to the Sculpt GUI. The [author’s account](https://genodians.org/nfeske/2021-04-07-performance) describes a Lenovo X250 as his test machine. We have neither his exact build nor an identical hardware endpoint. The [21.10 archive](https://genode.org/download/sculpt-archive) is a nearby release. The [26.10 release](https://genode.org/download/sculpt) is the control for our own images. Both disk hashes were checked against Genode.

Three interleaved trials per condition expose variability missed by a single observation. The sample is descriptive. Each boot uses disposable writes, Q35, host CPU passthrough, e1000 and off-screen graphics. The lab recipe uses memfd and requests 1920×1080. Both official images settled at 1024×768. The local pair displayed at 1920×1080. The upstream recipe uses the published KVM variant, one CPU, default VGA and default memory backing. QMP screenshots sample the Files and Components buttons at about 0.2 s intervals as in the previous experiment. The table reports median completion of the first matching sample.

| QEMU launch to menu | CPUs | MiB | Median | Range |
|---|---:|---:|---:|---:|
| Official 26.10, upstream recipe | 1 | 1024 | 5.61 s | 5.39–6.82 |
| Official 26.10, lab | 1 | 8192 | 5.52 s | 5.09–5.75 |
| Official 26.10, lab | 2 | 8192 | 5.63 s | 5.14–7.21 |
| Source Falkon, base-hw | 2 | 8192 | 5.63 s | 5.29–5.75 |
| Source Falkon, seL4 | 2 | 8192 | 16.81 s | 16.41–17.72 |

The difference between one and two virtual CPUs for stock Sculpt is smaller than the sampling interval. This does not predict SMP scaling for seL4. Both local images came from the source-built Falkon profile at Genode sculpt-26.10-2-gc0cc72e. No JavaScript workload was required for the endpoint. The medians of the serial time to initial resource assignment were 2.16 s on base-hw and 9.02 s on seL4. The [init excerpts](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/3383a40/ttmp/2026/12/18/GENODE-014--optimizing-the-chromium-desktop-from-rom-delivery-to-presentation/sources/official14-init.txt) show a 2,214 MiB difference in available quota. It does not measure live heap. Aggregate runnable wait in QEMU threads still alive at capture remained below 0.16 s in the launch series. Restic-specific counters were unavailable. We cannot exclude host clock, scheduling or storage variation.

## Measure from the bootstrap

Serial output was absent on the official current release. A separate series paused QEMU before startup, attached GDB over a private Unix socket and used a hardware breakpoint at the first instruction of the loaded ELF. We extracted the third GPT partition with dd, inspected its GRUB config and read the entry address from the ELF header with debugfs and Python struct or readelf. On NOVA this is /boot/hypervisor at 0x202cb6. On base-hw this is the decompressed /boot/image-hw.elf.gz at 0x200078, including Genode bootstrap work. Neither disk was modified. GDB checked the program counter and detached. The host monotonic timestamps around detach bracket resume. The previous negative sample start minus detach completion and the first positive completion minus detach start form an observation interval. This assumes the buttons remain visible once drawn.

| Official release, 2 CPUs, 8 GiB | Median observed interval | First positive upper bounds |
|---|---:|---|
| 21.10 NOVA | 3.13–3.35 s | 3.337, 3.353, 3.347 s |
| 26.10 base-hw | 4.30–4.51 s | 4.409, 4.817, 4.508 s |

![[genode-015-nova.png]]

*Figure 1. Sculpt 21.10 on NOVA. The indicator is the appearance of the Files and Components buttons at the top of the screen.*

![[genode-015-hw.png]]

*Figure 2. Sculpt 26.10 on base-hw. The corresponding buttons use a different font rendering. Each release has its own reference pixels.*

The historical release approaches the published time. The residual includes the version, boot policy, hardware, virtualization and endpoint differences. The actual virtualization penalty requires the same image and start/end markers on native hardware. The debugger trials and normal launches are independent samples.

## What changes with the kernel

Both configurations keep isolated address spaces and capability-mediated RPC. In base-hw, repos/base-hw/src/core/kernel/pd.h stores a capability allocator and object reference tree per protection domain. The lookup in thread.cc uses the sender’s own tree. An integer copied into an ordinary message does not transfer authority. A service must explicitly delegate the capability. Genode documents [kernel capability protection](https://genode.org/documentation/release-notes/15.05) and [core’s shared privilege with base-hw](https://genode.org/documentation/genode-foundations/24.05/under_the_hood/Execution_on_bare_hardware_%28base-hw%29.html).

With [seL4](https://www.genode.org/documentation/articles/sel4_part_3), core runs in user mode with considerable authority over system resources. Genode builds on seL4 kernel objects, capability spaces and untyped memory. The initial subdivision work appears in repos/base-sel4/src/core/include/initial_untyped_pool.h. The extra work measured here is specific to this port and configuration. [Proof coverage varies by configuration](https://docs.sel4.systems/Hardware/) and [multicore configurations lack verification](https://docs.sel4.systems/projects/microkit/roadmap.html). Our modified SMP guest and the whole desktop carry no such proof.

For interactive browser development, use base-hw as a performance baseline. Keep seL4 for independent kernel enforcement and experiments on capability allocation, mapping and accounting. Components that share one Chromium address space still share its authority on either kernel.

## Controlling for the desktop payload

The earlier local pair started a Falkon deployment. Switching the kernel for daily work required a separate experiment with the Qt-free browser, Folio and the standalone JavaScript services. A source checkout can contain edits made after an executable was built. The package manifest therefore identifies the actual application binaries. Before assembling the new boot image, the build checks the staged files against the seL4 manifest. After packaging, the checker extracts the depot from the guest filesystem, examines the ELF dependencies and computes the manifest again.

All 41 runtime files matched. The dependency check covered 37 ELF files, including the browser, panel and service host. The browser executable’s SHA-256 starts with 93c35af1248e11d4. The boot image includes a newly linked Sculpt manager and the base-hw kernel. The cached ROM server starts with the same 416 MiB RAM allocation and 464 capabilities used in the seL4 reference. The seL4-specific core archive is omitted. See the [packaging script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/5f2394d/ttmp/2026/12/18/GENODE-014--optimizing-the-chromium-desktop-from-rom-delivery-to-presentation/scripts/06-pack-hw.sh).

The recorder timestamps messages as the host receives them. A first-frame marker indicates that the application produced content. It cannot establish display scanout or the time of the first accepted keystroke.

| Launch | Initial resource assignment | Storage scan | Folio frame | Browser start | Browser frame |
|---|---:|---:|---:|---:|---:|
| A | 1.952 s | 3.666 s | 9.947 s | 10.631 s | 11.102 s |
| B | 2.287 s | 4.168 s | 10.136 s | 10.734 s | 11.150 s |
| C | 2.267 s | 3.772 s | 9.356 s | 9.972 s | 10.380 s |

Subtracting the last two columns gives 471, 416 and 408 milliseconds of elapsed time from the browser’s own startup marker to the first content frame. In contrast, the interval after the storage scan and before the browser marker took 6.20–6.97 seconds. It includes other work, including the first frame of Folio. Attribution requires tracing which operations overlap and which dependencies prevent the browser from executing sooner.

![[genode-015-desktop.png]]

*Figure 3. In a separate launch, Chromium navigated to example.org and emitted a second frame while Folio reported its services online. The HTTP response succeeded. Missing glyphs are visible in multiple lines of the document.*

The [measurement plan](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/design-doc/01-measurement-plan-for-base-hw-and-sel4-desktop-performance.md) starts with the memory available to init. It then isolates seL4 IPC, Genode RPC and capability operations, executable delivery, V8 initialization and framebuffer presentation. The [raw timing summaries](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/main/ttmp/2026/12/18/GENODE-015--isolating-desktop-costs-from-memory-initialization-to-framebuffer-updates/sources/primary-hw.csv) preserve host counter intervals. They support follow-up experiments without treating any one interval as proof of a particular cause.

## Reproducing the development launch

On the prepared machine, run `~/code/others/sculpt-lab/try-web` for base-hw or append `--sel4` for the reference image. The experimental seL4 clock remains available through `--fast`. All three modes use two virtual CPUs by default. The images run with disposable writes. Use the [control scripts](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-014--optimizing-the-chromium-desktop-from-rom-delivery-to-presentation/scripts) for measurements so that the exact image is recorded.
