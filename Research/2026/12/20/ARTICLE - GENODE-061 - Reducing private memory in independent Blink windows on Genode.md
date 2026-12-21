---
title: "Reducing private memory in independent Blink windows on Genode"
aliases: ["GENODE-061", "The private RAM cost of an independent Blink view"]
created: 2026-12-20
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, blink, memory, performance]
tickets: [GENODE-061, GENODE-062]
---

# Reducing private memory in independent Blink windows on Genode

> [!summary] What the guest measured
> The default edited Tasks window fell from 39.72 to 18.92 MiB with normal thread stacks. The largest single change was how the renderer delivered a 341,251-byte script to V8. Filling the list and changing it repeatedly showed why startup alone is an incomplete memory budget.

## 1. The result and the unit of measurement

A simple Tasks view on the Sculpt desktop starts a complete local Blink renderer. The process loads C++ libraries, creates a JavaScript runtime, initializes a document, parses the application's framework, receives state from a second process and renders pixels for a Genode GUI session. The text displayed in the window accounts for very little of this work. To understand the size of the application we have to follow both the objects that the renderer uses and the memory that its allocators retain.

**With the normal Chromium thread stacks, the mean charge after a visible edit fell from 39.72 to 18.92 MiB.** The two default launches cost 19.03 and 18.82 MiB respectively. That is a 52.4% reduction in the window's private RAM. The worker added 5.75 MiB. The application kept normal V8 code generation, and all four screens matched the stock program.

The largest isolated reduction came from giving V8 the application script separately from the HTML that Blink parses. The same script bytes produced the same view at a cost 6.64 MiB lower in one comparison. The next changes shared immutable data, bounded scratch storage and returned allocator regions earlier. The earlier **16.83 MiB** result used smaller thread stacks. The retained build restores the upstream 1,008 KiB requests because these tests do not establish that a 256 KiB stack can handle all the relevant call paths.

The 10 MiB objective was reached for a static document with no application script. A minimal live text UI needed 11.69 MiB even under restrictive settings. In the full application a more consequential observation was that a list of 100 tasks could occupy 44.15 MiB at rest and later occupy 60.31 MiB with the same pixels and the same task count. Sections 9 through 12 explain both results and the choice of default.

![Stock and retained default on one launch each, from the first edit through 100 tasks](_assets/genode-061-default.png)

The 10 MiB target in this investigation means 10,485,760 bytes charged to **one UI protection domain after it has displayed an update**. We report the worker separately. If the question is how much a new application costs the machine, both charges matter. A component can also cause other components to allocate resources. An exact whole-machine figure would include those additional costs.

### Supported workload

This investigation covers the trusted local Studio page, its Tasks package and the fixed diagnostic documents in [documents.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/documents.py) and [01-document.ts](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/01-document.ts). It uses x86-64 Genode base-hw in a two-vCPU QEMU/KVM guest. The input package, document and resource hashes are stored with the observations. The single-window test runs at 952 × 1023 pixels, expands to 1918 × 1031 and then restores. The multiple-window test uses up to six 624 × 524 tiles. The original and experimental loads use the same guest fonts.

This is the local document program. It shares Blink and V8 source with our browser work. A general network browser has additional requirements for navigation, resource loading and scripts from different origins. The choices below apply only to the packaged application. In particular, the script extraction experiment depends on a specific known Studio build.

Our source checkout was Genode `e9d3b36147b8a225de9b015bdb1a540d7165bd02`. The [build evidence](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/build.txt) records the completed V8 host tools and Blink library. The guest runs the cross-compiled renderer. It also uses the existing Sculpt image, its driver and service packages and, except where the trial changes it, the existing worker. Rebuilding a renderer is a narrower operation than rebuilding every package on the disk.

### Which application owns which memory?

Sculpt is the operating system distribution. Genode supplies the component model and the base-hw kernel in this test. Fleet is our manager for application services and windows. Atlas is the desktop shell that places the views. Each Tasks instance has a JavaScript worker for state and persistent operations. Its UI is a different component. Blink is the Chromium engine responsible for the document and its layout. V8 executes JavaScript in the UI and in the separate worker. The two V8 instances exchange messages. They have separate heaps.

```text
Sculpt / Genode base-hw
  ├─ Fleet manager and nested init
  │    ├─ tasks       js_service       state, operations, JavaScript
  │    │      │
  │    │      └── generation and state over a local channel
  │    │                  ↓
  │    └─ tasks_ui    blink_window     document, V8, layout and paint
  │                       │
  │                       └── Gui session, pixels and damage
  │                                      ↓
  ├─ Atlas            desktop shell, geometry, mounted views
  └─ window manager and display services
```

A protection domain (PD) is the scope for the component's memory and capability accounting. The `ram.used` counter records the RAM charged to that account. A capability is a reference to an object that the component is permitted to use. The process has a budget for these references as well as a budget for bytes. Genode describes the cost of creating a dataspace in [Physical memory allocation](https://genode.org/documentation/genode-foundations/24.05/api/Physical_memory_allocation.html) and the attachment of that dataspace in the [Region-map interface](https://genode.org/documentation/genode-foundations/24.05/api/Region-map_interface.html). Sharing a read-only ROM dataspace avoids creating a private copy of its contents. Mapping it still needs references and mapping metadata.

The child's `env.pd().stats()` and the parent’s nested init report are two observations of the same account. The assigned quota is a limit. The size of a reserved virtual interval is an address range. The size of a backing dataspace is the storage allocated to that part of the range. A page can be backed while the allocator considers its contents free. A host-side QEMU RSS sample cannot tell us which of those pages belongs to Tasks.

## 2. Establish a comparable observation

The most useful evidence here is a pair of observations at the same application state. The first screen may depict an initial empty view. The UI also makes allocations when the worker responds and when the user resizes it. The following sequence is implemented in [02-run.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/02-run.py).

```text
boot a fresh overlay from the selected image
wait for the Fleet operator and an Atlas frame
install and start the same Tasks package
wait for worker readiness and generation 0
record image and parent report
call tasks.add("First light") and check the returned list length
wait for the next generation and record the edited view
expand the window and record it
restore the window and record it
stop the guest and discard the overlay
```

The waits before collecting a report use the same 12-second observation interval as GENODE-060. This choice lets us compare an earlier data series. It provides no guarantee that V8 has finished garbage collection. The boot watchdog and the host's polling delays are excluded from frame times. Each launch uses its own file-backed working directory. The shared Fleet port and operator are protected by the existing guest lock.

[12-samples.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/12-samples.py) retains the raw nested report, the digest of the RGB values for the whole 1920 × 1080 screen, a separate interior digest and selected serial lines. A test of a new renderer checks the package, both data packs and ICU as well. A visually correct frame alone would miss a worker that had failed to process the operation. A successful RPC alone would miss a renderer that stopped painting. Checking the two together addresses both cases.

### What can go wrong when two counters describe the same process?

An early run called `compactapp` recorded 36,909,056 bytes in the parent and 34,779,136 bytes in the last idle sample near the reply. A V8 callback shortly after that sample saw 34,844,672 bytes. We cannot assign all three readings to a single instant. Using a different sample just because its number agrees would bias the result.

We retained [the disagreement](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/sample-disagreement.txt) and repeated the test as `compact2`. The runner now records the serial byte offset immediately before and immediately after the inspect request. On the repeat the idle sample number was 25 at both boundaries. Samples 24 and 25, the corresponding engine reports and the parent agreed at 36,909,056 bytes. The rejected run remains available for checking the images and the sampling method. The matched table uses the repeat.

The diagnostic build also changes the program. Two runs can differ by an allocator expansion, a worker thread or collection timing. The numbers below are observations at explicit points. The clean series in Sections 9 and 12 are the check on how much of the difference survives removal of the new probes.

## 3. Construct a memory account from the bottom up

The first table uses the source build with the phase probes enabled. These probes run inside the process. They begin at the first instrumented statement of libc component construction, before libc finishes setting up the application. The "entry" amount includes what the loader and runtime have already charged at that point. It is larger than the executable’s writable segment.

| Contribution, KiB | Empty | Color update | Plain text | 1,024 cells | Tasks edit |
|---|---:|---:|---:|---:|---:|
| At entry | 6,428 | 6,428 | 6,428 | 6,428 | 6,428 |
| Malloc backing store | 2,152 | 2,152 | 2,152 | 4,200 | 6,380 |
| Live libc page allocations | 4,612 | 4,612 | 4,612 | 9,392 | 7,820 |
| Pthread stack requests | 2,016 | 2,016 | 2,016 | 2,016 | 4,032 |
| PartitionAlloc backing | 1,536 | 1,536 | 1,536 | 2,816 | 7,680 |
| V8 executable backing | 0 | 0 | 0 | 0 | 512 |
| Private raster | 3,808 | 3,808 | 3,808 | 3,808 | 3,808 |
| Remaining charge | 1,252 | 1,252 | 2,012 | 2,220 | 4,016 |
| **Total** | **21,804** | **21,804** | **22,564** | **30,880** | **40,676** |

In the [earlier HTML and CSS controls](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/design-doc/02-how-memory-grows-with-html-css-and-simultaneous-genode-views.md), the 66-byte empty document contained a trivial script, so Blink established its main JavaScript world. Plain text and the first cell both cost 22.04 MiB. At 32 cells we measured 22.29 MiB and at 1,024 cells 30.16 MiB. Adding 32 style rules to the larger grid left its total unchanged. Adding 1,024 rules raised it to 31.40 MiB. The fixture with the script removed appears separately in Section 8. The original controls are useful because a small increase in input length can cause an allocator to grow by a full region.

These are conditional estimates from [the saved ledger](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/accounts.txt). The guest reports the total directly. We derive the last contribution by subtraction. The size requested for a thread is a proxy for its backing cost. The libc counter follows allocations and successful removals in the page store. A second counter sees only direct anonymous mappings through the renderer link. It is a cross-check on the first counter. The separate V8 native data store is disabled for this table.

The pack, font, worker and JavaScript numbers need careful treatment. A read-only resource may be present in multiple address spaces with only one set of backing pages. Conversely, an engine object can have an entry in several measurements at once. For example, a JavaScript string lives in a V8 heap space, which occupies a virtual range supplied by a page allocator, which can in turn own one or more dataspaces. Its size should enter a physical backing account at only one level.

The modified Blink host calls the following APIs. The complete joins are implemented in [16-ledger.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/16-ledger.py), [26-results.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/26-results.py), [28-detail.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/28-detail.py) and [29-assess.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/29-assess.py).

| Source of evidence | Question answered |
|---|---|
| `Genode::Pd_session::stats()` and the Fleet report | How much RAM and how many capabilities are charged to this PD? |
| `Libc::Malloc` in `repos/libports/src/lib/libc/malloc.cc` | How many bytes do live objects need with allocator metadata and with size-class rounding? |
| `internal/malloc_ram_allocator.h` | How many bytes of malloc backing remain allocated? |
| `file_operations.cc` and `mapping_probe.h` | How much managed page storage exists, and what part is visible to the directly linked anonymous-mapping probe? |
| `report_chromium_pool()` in `blink/pool/pool.cc` | How much Genode storage currently backs the PartitionAlloc pool? |
| [detail61.h](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/detail61.h) and [detail-host61.h](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/detail-host61.h) | What do the Blink roots, C++ garbage collector and V8 themselves report after painting? |
| [phase61.h](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/phase61.h) and [phases.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/phases.py) | At which source checkpoint did the observed charge change? |

![Breakdown of one edited client in two diagnostic builds](_assets/genode-061-account.png)

This figure compares the measured control with the one-page young-generation diagnostic build described in Section 8. The remainder includes the private file pool where it exists. The comparison is between instrumented clients.

### V8, Blink and the allocator report different quantities

In one empty displayed document V8 reported 1,267,488 used bytes. The sums of new space, old space and trusted space were 431,736, 635,464 and 200,288 bytes. The space capacities totaled 2,621,440 bytes. V8's physical-space estimate was 2,113,536 bytes. The C++ garbage-collected heap independently reported 1,183,432 used bytes. Its 1,310,720-byte allocation was already substantial before any grid or task row existed.

The 1,024-cell grid left JavaScript usage unchanged in this pair of runs. Parsing those elements and styling and laying them out increased costs elsewhere. This explains how two pages with the same JavaScript total can differ by nearly 9 MiB in charged RAM.

At the edited Tasks checkpoint the sum of reported V8 space use was 3,432,120 bytes in `detailapp`. The three named Blink allocation roots reported 1,308,000 active bytes. The [engine report](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/engines.txt) distinguishes active bytes from committed bytes and gives the peak allocated byte total for each root. One cannot infer a 7.5 MiB set of live DOM objects from the 7.5 MiB of dataspaces that back the wider pool.

## 4. Remove costs that occur before a useful view exists

A useful first implementation exercise is to run one change at a time. The [individual experiments](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/trials-first.txt) use the same edited Tasks input. Positive numbers below are reductions relative to the source build. The combined result is measured independently because changes can affect the same bytes.

| Change | Saved at edit, KiB | Mechanism |
|---|---:|---|
| Local constant pointer tables | 1,412 | Resolve local addresses in the executable at link time |
| Local tables and eligible virtual tables | 2,696 | Extend the same classification to locally bound dispatch entries |
| Smaller default stacks | 3,008 | Leave four default stack sizes to Genode libc |
| Four more deferred codec tables | 468 | Give cold zero-initialized tables fault-backed virtual addresses |
| Omit the local NSS link | 356 | Avoid loading this dependency in the local document target |
| Borrow the two resource packs | −4 | Use ROM buffer interfaces in Chromium |
| Raster in 128-row bands | 3,348 | Reuse the same scratch rows across the frame |
| All six changes, including the larger table set | 9,872 | 30,804 KiB remain at the edited checkpoint |

### Writable executable data

A fixed-address executable has pointer tables whose values are already known at final link. The default placement groups some of these with data that must accept runtime relocations. The loader's mapping decision occurs at the segment boundary. Marking a C++ declaration `const` alone cannot change the mapping decision for the surrounding segment.

[14-variant.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/14-variant.py) moves the locally resolved sections into a dedicated read-only output section in the existing read/execute segment. [24-vtables.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/24-vtables.py) examines the dispatch-table candidates. The lab links the same pure-virtual handler used by the Genode runtime and excludes `ostreams.o`, which has externally resolved methods. The build rejects dynamic relocation destinations in the read-only load. It also verifies the output section and the remaining import set. Copying every section named `.data.rel.ro` into ROM would lose the distinction between local constants and runtime writes.

In the [candidate executable](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/elf-lean.txt), 2,759,568 bytes fall in `.fixed61`. Virtual tables account for 1,782,664 bytes of that section. The writable load rounds to 1,527,808 bytes. [21-segments.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/21-segments.py) compares the loadable bytes of the unstripped link with those of the actual guest file before assigning symbol names. The ability to share these bytes depends on this executable layout and the final link. Recompute the checks after changing the compiler or library set.

### Thread stacks, codec tables and resource access

The Chromium Linux default in `base/threading/platform_thread_linux_base.cc` asks for one MiB minus four pages. On this build the request is 1,008 KiB per thread. Selecting the platform default at that call site yields a 256 KiB request from Genode libc. Four times the 752 KiB difference accounts exactly for the measured 3,008 KiB reduction. This decision preserves explicit stack requests. A hard limit applied to every pthread would change clients that requested more space for a reason. These workloads do not establish worst-case stack use for deep parsing or arbitrary scripts.

The codec experiment extends the private table pager introduced in GENODE-056. It moves `dav1d_masks`, `smooth_interintra_mask_buf`, `wedge_mask_buf` and `ff_table_4_3_value` out of the always-backed writable load. The transformation verifies their NOBITS type, computes their page-aligned lengths and checks that no dynamic relocation targets the deferred interval. This adds 121 possible pages to the existing 1,009-page region. The edited workload did not fault those tables in. Moving every zero-initialized object would also move structures required to initialize the pager.

The two dependency changes have different motivations. Removing `nss3` from the local link changes the actual dynamic dependency list. Supplying checked ROM spans to `ui::ResourceBundle` changes how two files are read. The original VFS path is adequate if RAM is the only objective. Direct ROM is useful for the incremental libc port. The [GENODE-062 guest addendum](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-062--removing-libc-from-blink-on-genode/reference/02-guest-results-for-nss-and-direct-rom-resource-access.md) gives the API calls, pack lengths and invalid-length experiment. The window still links libc.

## 5. Avoid large private copies of markup and pixels

### One paint record and a bounded scratch surface

The layout and paint machinery builds a display record. The original window rasterizes it into a complete private surface and compares the result with the previously displayed pixels. The comparison lets the program publish only changed rows. At 952 × 1023 and four bytes per pixel, a tightly packed surface holds 3,895,584 bytes. Rounding to a 4 KiB page gives 3,899,392 bytes, or 3,808 KiB. This is the private scratch surface. The GUI server also manages storage for display.

The simplest low-memory experiment paints directly into the GUI buffer. It removes the old image needed by the comparison. A sparse edit then incurs a full refresh. [The renderer change](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/bands.patch) keeps comparison and bounds the scratch height instead. It is also available as [the separate Genode branch commit](https://github.com/wesen/genode-sculpt/commit/e3d0b2ca8363ce02f0e841a9d193e8e083b065c7).

```text
record = paint_document_once()
for first in successive vertical offsets:
    count = min(configured_rows, document_height - first)
    attach a canvas to the reusable buffer for count rows
    clear to the same background as a whole frame
    translate the canvas by (0, -first)
    play record on that canvas
    compare with destination rows [first, first + count)
    copy the changed rows and merge their damage in global coordinates
publish the resulting vertical damage interval once
```

The recording is reused. The renderer still has to replay it for each band. Smaller bands reduce the size of the scratch surface and increase the number of replays. The table tests successive halvings around 128 rows. At the normal tile size, 256, 128 and 64 rows require four, eight and sixteen replays. This establishes a measured range for this document.

| Trial | Private raster, KiB | Edited PD, KiB | Reduction, KiB |
|---|---:|---:|---:|
| Original | 3,808 | 40,676 | 0 |
| 256 rows | 952 | 37,808 | 2,868 |
| 128 rows | 476 | 37,328 | 3,348 |
| 64 rows | 240 | 37,092 | 3,584 |
| Direct | 0 | 37,112 | 3,564 |

The PD totals include all the other activity in that launch. A difference of 20 KiB between direct and 64 rows does not demonstrate a cheaper rasterizer. The useful result is that the 64-row variant reproduced the four complete screens while preserving row comparison. At the edited frame the normal and banded paths both reported 111 changed rows. The direct control reported the full 1,023. See [the host damage test](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/15-damage.cc) for exercises of row offsets, band edges, padding and resize behavior.

### What happens to a 341,251-byte script?

The original package contains an HTML document ending with a large inline script. The HTML tokenizer, Blink's string buffers and V8 can each require storage while the script is being parsed. Some of the storage allocated during a transient peak stays in the allocator after those strings become unreachable. It would be a mistake to bound the improvement by the file size alone.

[studio_rom.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/studio_rom.py) extracts the exact extent for the shipped page. It finds the Studio root followed by the opening script delimiter, checks the final closing delimiter and validates the digest of the ASCII script. A search for the last opening tag would be wrong here. The script itself contains that string. The resource starts at byte 15,329 in the original 356,589-byte document. The runtime checks the bounds and both delimiters against the attached ROM. It keeps the root and the small HTML prefix, replacing the inline body with a single call to the host.

```text
index.html ROM ── checked prefix ──► Blink builds the Studio DOM
       │                                     │
       │                            genode.startStudio()
       │                                     │ main world, one call
       └── checked ASCII extent ──► V8 source string ──► compile and run
```

Only a fixed main-world context can make the one-shot call. It cannot choose another ROM, an address or arbitrary source. The owner maintains the attachment for the lifetime of the V8 resource. For a mutable ROM, retaining an external pointer across an update would require a different ownership decision. This experiment uses the immutable page in the disk image.

We compared two ways of providing exactly the same bytes to V8. The first uses `v8::String::NewFromOneByte` to copy the source. The second uses `v8::String::NewExternalOneByte` with a `v8::String::ExternalOneByteStringResource`. Both call `v8::Script::Compile` and `Run` in the current main world.

| Edited Tasks workload | UI KiB | Pool KiB | Saved from stock KiB |
|---|---:|---:|---:|
| Normal inline source | 40,676 | 7,680 | 0 |
| Short HTML and copied V8 string | 35,560 | 2,176 | 5,116 |
| Short HTML and external V8 string | 33,872 | 2,176 | 6,804 |
| External V8 string with the bitmap diagnostic | 35,152 | 2,176 | 5,524 |
| Six earlier changes plus external script | 25,544 | 2,176 | 15,132 |

The robust result is the reduction in parser-related pool backing in both paths. The difference between the two unpaired V8 totals also includes the state of the garbage collector, thread activity and other allocator decisions. In particular, 1,688 KiB is the difference between the two original PD observations. It cannot be assigned to a single 341,251-byte string. The [second run with the bitmap diagnostic](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/romslotsapp.json) makes the sensitivity of the total visible. All four frames agree in each case.

## 6. Find the unused pages inside the PartitionAlloc charge

PartitionAlloc (PA) groups allocations of similar sizes into slots. A slot span contains slots of a given size. The [PartitionAlloc design](https://chromium.googlesource.com/chromium/src/%2B/main/base/allocator/partition_allocator/PartitionAlloc.md) describes the general arrangement. The sizes below come from the Genode build. This Genode port reserves an aligned 512 MiB virtual interval for its regular pool. Its superpages are 2 MiB. A superpage is a unit of address layout. It need not have 2 MiB of allocated RAM. In the starting Fleet configuration, the port allocates backing dataspaces in 128 KiB units and attaches 4 KiB pages individually. Individual attachments let the port detach a page without disrupting a neighbor that another thread still uses.

```text
Blink partition root     active slots and committed spans
            │
Page allocator           decommit or recommit a range
            │
Genode pool              one mapped bit per 4 KiB page
            │
PD RAM allocator         one dataspace per occupied backing group
```

Consider a 128 KiB group that has only a single accessible 4 KiB page left. Its charge is still 128 KiB. Decommitting the final accessible page enables `Pool::free_unused` to release the dataspace. There are two independent variables. First, does a logical decommit actually remove access on this port? Second, how many other pages share the allocation that the port might now release?

### Test the map and the release separately

The host cannot reconstruct this map from the QEMU process. The [bitmap diagnostic](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/pa61.py) reads it under the existing pool lock in `repos/gems/experiments/blink/pool/pool.cc`. The diagnostic uses the same `Bit_array::get(start, width)` predicate as the pool. The predicate returns true when **any** bit in that group is set.

```text
for each occupied superpage:
    for width in 1, 2, 4, 8, 16, 32 pages:
        for each aligned group of that width:
            if any page is accessible:
                projected[width] += width * 4096
check projected[actual group width] against live dataspace count * group size
```

The widths are the powers of two from one machine page through the tested initial unit. All divide the superpage. The method predicts the exact grouping cost for that frozen bitmap. It excludes capability references, metadata and any behavioral change caused by switching allocators. We tested the prediction in separate boots.

The upstream allocator allows a decommit path that retains access for performance. In the local build the discard path alone can leave mappings intact. [The intervention](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/pa61.py) requests `PageAccessibilityDisposition::kRequireUpdate` in `DecommitSystemPagesInternal`, `RecommitSystemPagesInternal` and `TryRecommitSystemPagesInternal` in the private `partition_alloc/page_allocator_internals_posix.h` copy. All three paths must agree. A caller of a discard-only hint can still use the address. Treating every hint as a decommit would violate that expectation. No new page fault policy is introduced.

The underlying Genode implementation continues to clear retained pages where needed, detach the region and return fully unused groups. Changing that behavior to skip zeroing would require a separate correctness argument and is outside these experiments.

| Matched Tasks builds | Mapped KiB | Backing KiB | Table KiB | PD KiB | Caps |
|---|---:|---:|---:|---:|---:|
| Original releases, 128 KiB | 6,892 | 7,680 | 32 | 41,004 | 209 |
| Original releases, 32 KiB | 6,892 | 7,392 | 128 | 40,576 | 392 |
| Explicit releases, 128 KiB | 2,280 | 4,736 | 32 | 37,728 | 182 |
| Explicit releases, 32 KiB | 2,280 | 2,944 | 128 | 36,044 | 240 |

The four tests reported exactly 4,658 active objects, 1,308,000 active bytes and 2,260,992 committed bytes across the three instrumented roots. Their C++ garbage-collected heaps each reported 1,396,216 used bytes. The original and changed backing therefore differed substantially at the same observed object counts and sizes. This separates a port-level decision from the application’s object demand.

The [measured bitmap](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/mapping.txt) after explicit release predicted 2,944 KiB of backing at 32 KiB. The boot at that size produced the same number. For 16 KiB the estimate was 2,496 KiB. The table then costs 256 KiB, and smaller groups require more live capabilities. The 16 KiB variant is a useful experimental point. It is a poor universal default for a 512 MiB pool with a finite capability quota.

### Why two large savings do not add

With the external Studio source, far fewer PA pages were in use before changing the page policy. The 128 KiB pool now used 2,176 KiB. Combining an external script, explicit releases and 16 KiB groups reduced this to 1,584 KiB. The larger group table consumed an additional 224 KiB at entry. The measured window charge fell just 348 KiB, from 25,544 to 25,196 KiB, while the capability count increased from 157 to 245. I retained explicit releases and the original 128 KiB backing size for the clean candidate.

## 7. Change the storage policy under malloc

The C allocator and the engine page allocator are separate parts of the program. When a caller requests a small object, `Libc::Malloc` adds a header and alignment room, rounds to an appropriate size class and obtains an object from that class's slab. A slab needs backing blocks. Large allocations go directly to the backing allocator. `Genode::Heap` obtains RAM dataspaces and uses an AVL allocator inside the smaller ones. It can put a large request in a separate dataspace and release it on free.

```text
small object ─► libc size class ─► slab block ─┐
                                               ├─► Genode::Heap ─► PD RAM
larger object ──────────────────────────────────┘
                         V8 data page ─► Gin ─► mmap or native page window
```

The Heap allocator doubles its small-block expansion size up to a maximum. Both limits are in machine words in `repos/base/src/lib/base/heap.cc`. The separate-dataspace threshold is in bytes. On this machine the normal expansion sequence begins at 32 KiB and can reach 2 MiB. A request of at least 64 KiB takes the separately returnable path. An object can disappear while its region still serves neighbors or remains in the heap for future requests.

The test changes only the non-forking UI's malloc backing store. The worker keeps its normal libc. The region-acquisition counters are the same in each measured store. [10-libc.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/10-libc.py) uses the existing Fleet library build and [arena61.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/arena61.py) generates a private, separately named copy of the actual Genode Heap for the policy test. That duplication is confined to the build directory. Changing the runtime loader's exported Heap implementation would affect unrelated consumers and destroy the comparison. A production implementation would expose a policy on the existing Heap with a default for its other users.

### What do smaller dataspaces cost?

The largest two slab classes have 1,024 and 2,048 byte objects. Libc uses a block of sixteen objects rounded to whole pages. That gives 16 and 32 KiB as meaningful alternative thresholds. We also tried limiting the normal expansion sequence to 128 KiB, twice the original large-request threshold. The simplest alternative, `Genode::Sliced_heap`, provides the other extreme by allocating separately for every backing request.

| UI store at the same edit | Acquisitions | Releases | Retained KiB | UI caps | UI KiB |
|---|---:|---:|---:|---:|---:|
| Metered default | 23 | 12 | 6,380 | 207 | 40,740 |
| Cap expansions at 128 KiB | 53 | 12 | 4,972 | 240 | 39,364 |
| Return requests from 16 KiB separately | 493 | 461 | 2,960 | 235 | 37,376 |
| 32 KiB threshold plus 128 KiB ceiling | 265 | 240 | 2,272 | 232 | 36,924 |
| Separate every request | 4,019 | 3,712 | 2,264 | 543 | 38,136 |

The 32 KiB policy kept 2,326,528 bytes for 1,920,405 bytes of rounded chunks. It reduced the window by 3,816 KiB relative to the matched metered control. Giving every request its own allocation saved only another 8 KiB in the store. That run had a fifth thread and many more capabilities, and its total PD charge was larger. The count of acquisitions measures additional work. It does not determine throughput, tail latency or CPU time.

The selected policy has a specific limitation. Keeping the original fork support wired to one allocator while directing a non-forking window to a separate store is suitable for this experiment. A runtime that clones address spaces would have to enumerate and restore the right regions. The branch does not expose fork as part of the UI contract.

### Is the rest of the charge inside libc itself?

The libc kernel has a second heap. The library creates this one in `component.cc` for the runtime and VFS. A counter on the malloc backend will never see these regions. In the `system` build, the hook obtains a pointer at construction and visits the regions in `Heap::for_each_region`. The visitor updates local counters only. Logging from inside the visitor could reenter the allocator while its mutex is held.

| Measured UI | Unassigned KiB | Kernel heap KiB | Still unassigned KiB |
|---|---:|---:|---:|
| Color | 1,252 | 420 | 832 |
| Plain worker update | 2,012 | 420 | 1,592 |
| Tasks | 4,016 | 420 | 3,596 |

Each [walk](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/internal.txt) found five regions and a largest region of 128 KiB. That result is useful because the first two controls differ by 760 KiB after the subtraction. The two clients receive the same worker update, and only one draws text. A likely source is a font mapping. Measuring the font list alone cannot settle the question. The allocation can persist after a file closes, and a loaded font may instead have been mapped directly from ROM.

### A separate pool for file-backed mappings

A useful place to start reading is the distinction in `repos/libports/src/lib/libc/file_operations.cc` between an anonymous mapping and a call to `fs().mmap`. In the Fleet library the configured managed anonymous path allocates a dataspace and registers its address, capability and size. Its removal detaches that address and frees the capability. The code for a file lives in `src/lib/libc/fs.cc` in the packaged libc tree.

The filename and the requested protection matter. A private mapping asks for file contents that remain private to the caller. For a writable file that can mean caller-specific changes. For a read-only file on mutable storage it can mean preserving data across updates. This lab has a more restrictive case. The nine named fonts are immutable ROM modules for the entire session. All requests in the trace were for the complete file at offset zero, with read access only.

```text
Libc::Fs::mmap
    ├─ ordinary MAP_PRIVATE
    │   └─ Mem_alloc_impl::alloc → pool expansion when necessary
    │       └─ pread copies the bytes into private storage
    └─ complete, immutable font in the experiment
        └─ take a reference on the VFS file
            └─ obtain its ROM dataspace and attach it read-only
```

The pool in `libc_mem_alloc.cc` is a separate instance from the libc kernel's heap, from malloc's store and from the managed anonymous allocations. `Mem_alloc_impl::free` hands a block back to the range allocator. The pool's dataspaces remain available to the process. This explains why the sum of the file lengths is a poor estimate of the charge. Several short-lived mappings can reuse the space obtained for the first file.

[font61.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/font61.py) instruments the allocation that adds a dataspace to the pool. It measures that operation in addition to the request at `Fs::mmap`. The runner checks the full `/fonts` section of the deployed configuration against the known nine ROM modules. The experiment then uses the existing VFS dataspace and reference-management path for the eligible case.

```text
eligible = exact named font in the immutable configuration
           and private read-only mapping of a read-only descriptor
           and offset zero and length equal to positive stat size
if eligible:
    attach via existing VFS mapping path with writeable = false
    retain VFS handle until munmap
else:
    use the original path
```

The established shared mapping path already handles references and detach. Implementing an additional mapping registry would create two owners for the same mapping. Simply changing all private mappings into shared ones would violate the caller's semantics for mutable or writable data. The experiment is a local UI library with a verified, fixed configuration. A general-purpose libc would need an explicit, reliable guarantee from the VFS that the file's bytes remain immutable for the mapping lifetime.

The [paired traces](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/file-pool.txt) include 23 requests in each Tasks boot. ICU used a single shared mapping for 10,719,232 bytes. The other 22 requests were for the nine fonts, including the two additional accesses each for Inter Regular and Inter Bold. The original allocator expanded four times, by 756, 604, 624 and 624 KiB. The changes used the same files and incurred no file-pool expansion.

| Edited Tasks with counters | Original file path, KiB | Read-only ROM fonts, KiB |
|---|---:|---:|
| At entry | 2,916 | 2,916 |
| Malloc store | 2,272 | 2,272 |
| Managed anonymous mappings | 7,820 | 7,820 |
| Pthread requests | 1,024 | 1,024 |
| PA and executable backing | 2,560 | 2,560 |
| Raster | 240 | 240 |
| Libc kernel heap | 420 | 420 |
| File pool | 2,608 | 0 |
| Remainder | 1,012 | 992 |
| **Total** | **20,872** | **18,244** |

The difference is 2,628 KiB in total, of which the measured file pool explains 2,608 KiB. This leaves less than 1 MiB outside the named estimates in the ROM trial. The remainder includes measurement uncertainty. The [ledger](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/balance-fonts.txt) includes the live malloc chunks and observed JS usage separately. Adding either to the total above would count part of the same storage twice.

The [text and color pair](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/font-small.txt) isolates the smaller difference. The text view made 20 font mapping calls and the color view made none. In this pair the file pool explains 756 KiB of the 756 KiB difference in the unassigned column. Changing to ROM reduced the measured text window from 13,232 to 12,480 KiB. The color control stayed at 12,284 KiB in both cases. The remaining 196 KiB difference between the ROM builds includes an additional 160 KiB of malloc backing and 32 KiB in the PA pool.

## 8. Give V8 less storage at startup

Changing the route through which V8 obtains backing memory and changing how much memory V8 asks for are two different experiments. An allocator can make a region easier to return. The engine still chooses which pages contain its objects and when a collection can reclaim them.

### What happens under an explicit pressure request?

The existing GENODE-059 pressure path in `repos/gems/experiments/blink/src/app/blink_window/main.cc` runs at the UI's event loop. The bridge requests a collection from the running isolate with `v8::Isolate::LowMemoryNotification()`. The renderer then requests a purge of eligible allocator storage. We measured the PD around each operation and again when the edit had settled.

| Same experiment, KiB | Before | After GC | After purge | At edited sample |
|---|---:|---:|---:|---:|
| Tasks, managed V8 data | 24,804 | 23,272 | 22,968 | 23,336 |
| Tasks, native V8 data | 24,620 | 22,828 | 22,524 | 23,148 |
| Color, managed V8 data | 12,432 | 12,664 | 12,584 | 12,600 |
| Color, native V8 data | 11,936 | 12,160 | 12,080 | 12,096 |

For the first Tasks launch the guest measured 46,745 microseconds in the collection and 3,514 in the purge. The equivalent native trial took 101,290 and 3,740 microseconds. The trials were individual boots on a shared workstation. They establish the magnitude of the pauses we observed. They cannot assign the timing difference to the allocator. A pressure request would be a poor default before each user interaction.

The small color case shows why an immediate and a later measurement are both necessary. In the managed case the JavaScript heap fell from 1,460,848 to 1,093,184 bytes while the PD rose by 232 KiB at collection. The process has to run the collection, change allocator state and maintain runtime resources. In the earlier [matched small tests](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/pressure-first.txt), adding the request increased the later color window by 208 KiB and the text window by 240 KiB relative to the same setup without the request. There was another thread request in those observations.

The first attempt to request collection also illustrates a testing problem. The experiment supplied the implementation but omitted the define that activates the one-shot request. The [negative run](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/no-pressure.txt) lacked the expected event. [29-assess.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/29-assess.py) now checks the order and number of the three engine records and the single `PRESS59` timing record before computing a result.

### Removing an allocation path

The Gin page allocator is a useful boundary because V8 supplies it with addresses, lengths and page-permission changes. The experiment selects the previously implemented native data path from GENODE-059 by recompiling `gin/v8_platform_page_allocator.cc` and linking the matching native implementation. Executable pages have their own existing pool. This switch applies to eligible data pages. Malloc, private file mappings and the PA pool have separate owners.

| Full Tasks after pressure | Managed data | Native data |
|---|---:|---:|
| Managed page storage, KiB | 6,412 | 4 |
| Native V8 data, KiB | 0 | 6,144 |
| At entry, KiB | 3,132 | 3,276 |
| Total charge, KiB | 23,336 | 23,148 |
| Capabilities | 226 | 296 |

The [paired account](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/balances-v8.txt) shows a 6,408 KiB decrease in managed storage. Native backing of 6,144 KiB absorbs most of it. There is also a 144 KiB increase at entry and a 68 KiB decrease in the remaining charge. The net saving is 188 KiB at the cost of 70 more capabilities. In the color pair the corresponding saving was 504 KiB for 42 more capabilities. Eliminating the libc call boundary alone is an imprecise way to target V8's heap size.

### Engine mode and young-generation capacity

V8 initially allocates many short-lived objects in a region called the young generation. With the scavenging collector, the engine can copy the survivors of a collection between two areas called semispaces. Objects that persist can move into the old generation. The V8 team's [description of scavenging](https://v8.dev/blog/orinoco-parallel-scavenger) explains the copy and promotion operations. What matters here is that our configuration can assign a sizeable area even when live objects occupy only part of it.

There are three different parameters to consider. The initial size determines how much space the engine starts with. The maximum sets a separate growth constraint. A collection can change the capacity seen by a later observer. The C++ API lets us change the first of these without changing the second.

The [standalone flag trials](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/trials-script.txt) used the program's existing command-line processing. `gin/v8_initializer.cc` separates the comma-delimited V8 flags, and `v8/src/flags/flag-definitions.h` states their implications. In this build the single-threaded flag saved 1,280 KiB, the size setting cost 120 KiB and Lite saved 920 KiB when tried individually. Single-threaded V8 limits background work in the engine. Other renderer threads can remain. Lite implies size optimization and disables just-in-time compilation. These are changes to execution behavior.

We also tested the supported embedder interface in `gin/isolate_holder.cc`. After `ResourceConstraints::ConfigureDefaults`, the generated test source adds a single call to `v8::ResourceConstraints::set_initial_young_generation_size_in_bytes`. On this x86-64 build `v8/src/base/build_config.h` selects a 256 KiB V8 page. This is a heap allocation unit, larger than the 4 KiB Genode mapping page. In `v8/src/heap/heap.cc`, the normal scavenger divides the requested capacity between two semispaces and an equal allowance for young large objects.

```cpp
// Experimental configuration in gin::IsolateHolder::getDefaultIsolateParams.
// The local build uses the scavenger and 256 KiB V8 pages.
constexpr size_t page = 1u << 18;
params->constraints.set_initial_young_generation_size_in_bytes(
    3 * pages_per_semispace * page);
```

The control starts with four pages per semispace. The one-page case is the smallest positive whole-page test for this collector. Two pages test the intermediate power of two. Neither case fixes the size after startup. Re-evaluate the calculation if the collector, pointer representation or V8 page size changes.

| Instrumented Tasks, KiB | Initial semispace | New space before edit | New space at edit | New space on restore | Edited PD | Restored PD |
|---|---:|---:|---:|---:|---:|---:|
| Ordinary configuration | 1,024 | 2,048 | 2,048 | 1,024 | 18,244 | 17,348 |
| Two initial pages | 512 | 2,048 | 2,048 | 512 | 18,828 | 17,096 |
| One initial page | 256 | 1,024 | 256 | 256 | 16,328 | 16,824 |

The [per-space samples](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/young.txt) are especially informative here. In the one-page trial the young space was already four times the starting size at the first displayed state. At the edit, V8 reported zero young bytes used and 2,243 KiB of old bytes. The other builds had hundreds of KiB of young objects at the same application state. The two-page run also had one more 256 KiB thread request at the edit. The difference in total cannot be attributed solely to the size parameter. A test with further allocations is necessary.

![Observed V8 new-space capacity versus the initial size of a semispace](_assets/genode-061-capacity.png)

### Where the 10 MiB boundary falls

A smaller script can tell us what the application runtime costs even when it draws very little. A script-free document answers a different question. For this control we supplied a dedicated renderer that accepts a document without a main-world binding. It verifies that no binding was created. The regular program expects a binding and rejects that fixture. The static path still initializes the Blink platform and V8. It cannot receive a Tasks update.

The final small controls use the same banded renderer, the 32 KiB malloc policy, the read-only font path, 32 KiB PA groups, explicit page detachment, V8 Lite with its single-threaded setting, one initial page per semispace and native data backing. The static document disables the binding. The live one uses [the diagnostic script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/01-document.ts) to handle the initial notification and the next response. These controls isolate the cost of starting a functioning program under that particular configuration.

| Observation | UI KiB | UI MiB | What the guest displayed |
|---|---:|---:|---|
| Static blank | 9,640 | 9.41 | An empty document with no script |
| Static text | 9,964 | 9.73 | A text document with no script |
| Live color | 11,520 | 11.25 | A background changed by the worker |
| Live text | 11,972 | 11.69 | The task title returned by the worker |

The two text cases now use zero private font-pool backing. The static view used 2,240 KiB of native V8 data. The live text view used 3,776 KiB. The increase in total charge was 2,008 KiB. Several things change in the live case. The program installs a context, exposes its bindings and uses the state channel. The change in PD charge therefore measures the addition of the running UI and its work. It is too broad a measure for the cost of a single JavaScript object or API function.

The [same small fixtures with other configurations](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/small-final.txt) clarify how close to a limit we are. In a text application with ordinary single-threaded V8 and the managed data path, changing the initial setting from four pages to one saved only 4 KiB. The anonymous store fell 256 KiB and the thread requests rose 256 KiB. The dedicated [per-space report](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/young-small.txt) records both generations and the changes on resize.

The most restrictive full Tasks boot in the initial trials used 15.50 MiB. It combined the lean build with single-threaded Lite mode, direct font sharing and a forced collection. The collection alone took 98,509 microseconds. We selected a different configuration for the repeated experiment. It keeps V8's code generation and normal threading, shares the same immutable font data and starts the young generation with a single page per semispace. This choice tests the size change without requiring the application to give up the JIT or stop for an explicit collection.

## 9. Test the complete application without the new probes

A diagnostic that runs inside the UI can alter the binary's writable data, change the number of allocations and make a collection occur at a different point in the frame sequence. The final checks use the existing Fleet parent and the normal presentation records. The candidates retain ordinary V8 background work and code generation. There is no manual collection or synthetic pressure during these measurements.

### Which changes belong to each build?

The names in the data are short identifiers for a source transformation and an image configuration. The stock control comes from the same successful source build as the experimental programs. Supplying its own packs matters because the resource indices are assigned at build time.

| Name in the results | Local program and private library |
|---|---|
| `cleanref`, `romref` and repeats | Rebuilt stock renderer and normal Fleet UI library |
| `cleanlean` and repeat | Local table layout, smaller Chromium default stacks, deferred codec data, no NSS, direct packs, bounded raster, external Studio script, explicit PA release and the 32 KiB malloc policy |
| `romclean` | The same renderer with the nine eligible fonts mapped read-only |
| `reduced` and repeat | The preceding configuration with a one-page initial V8 semispace |
| `realstock6`, `reallean6`, `romsix` | The stock, lean and reduced configurations, each tested with six workers and six clients |

In this section the configurations called *lean* and *reduced* use the smaller experimental stack setting. Section 12 repeats the tests with the upstream stack size and the final rendering corrections.

The first [four uninstrumented tests](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/clean.txt) ran in stock, lean, lean, stock order. The mean edited window fell from 39.85 MiB to 20.51 MiB. That is a 48.5% reduction. Both the full screen and the tile interior matched at each of the four checkpoints per run. `romclean` then measured 17.82 MiB at the edit, the same 18,244 KiB observed in the diagnostic read-only font case.

We then placed two new stock launches between two reduced launches. In this order a gradual change in host load does not always favor the same configuration. Two observations per configuration expose gross instability. They do not establish a confidence interval. The [guest records](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/final-clean.txt) give the following results.

| Series | Empty list, MiB | First edit, MiB | Expanded, MiB | Restored, MiB | UI caps at edit |
|---|---:|---:|---:|---:|---:|
| reduced | 16.586 | 16.840 | 16.395 | 16.395 | 172 |
| romref | 39.586 | 39.723 | 42.266 | 42.266 | 205 |
| romref2 | 39.586 | 39.723 | 42.266 | 42.266 | 205 |
| reduced2 | 16.562 | 16.816 | 16.371 | 16.371 | 170 |

The four clean launches produced the same 1920 × 1080 pixels at each of the four corresponding points. The mean charge at the edit fell by 22.895 MiB, or **57.6%**. Each run also used 5.754 MiB for the worker. Counting the client and its worker together gives 45.48 MiB for stock and 22.58 MiB for the reduced case. Atlas and the display services require additional memory.

These values describe settled states. They do not establish the peak quota needed to start a component. In particular, the application's temporary parsing buffers and V8's work during a collection can exceed their later sizes. The experiment reduces private charge under the existing quota. It does not establish that an equally small quota would boot.

### What does the user see?

The worker's first task is visible in the right-hand tile. The shell and the empty neighboring pane remain on the screen so that the comparison includes layout and composition. The same client is resized in place. Our screenshot comparison covers the rest of the desktop as well as the content.

![Tasks showing First light in the tiled desktop](_assets/genode-061-reduced-after.png)

The following operation tests something that a blank-window benchmark omits. Studio renders changes as the worker's persistent list grows. The service caps its list at 100 rows. The driver starts with the restored one-row state and records the next two decimal orders of magnitude through that cap. The test uses a short, deterministic title for each item. All inserts fit the service's character budget.

```text
after the one-row restore:
    for n from 2 through the service limit:
        size = tasks.add("Check window " + n)
        check that size equals n
        wait until the same UI reports generation n
        if n is 10 or 100:
            record the parent and display after the usual wait
```

The request is serialized because each state change drives the same client. `studio/apps/tasks/service.ts` uses the service's SQL action and then returns the new count. `studio/client.tsx` dispatches the response inside `flushSync` and logs the generation after the synchronous update. That log confirms the state was applied. The screenshot is the separate check on the displayed pixels. It includes only the visible part of a scrollable list. The size responses and sequence of generations establish that the other items reached the program.

| Tasks held | Stock UI, MiB | Reduced UI, MiB | Worker, MiB |
|---:|---:|---:|---:|
| 1, after restoring the tile | 42.266 in both runs | 16.371–16.395 | 5.754 |
| 10 | 44.711 in both runs | 18.492–19.020 | 5.754 |
| 100 | 65.324–66.082 | 39.277–39.520 | 6.781 |

The [stock](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/filled-reference.txt) and [reduced](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/filled.txt) runs agree on the cost of the worker. Each build produced the same pixels on both repeats. Comparing the builds revealed a rendering difference at the two larger list sizes, discussed below. The size difference in the table includes the effects of all previous updates. It gives no direct estimate of how much storage the data structure for one task occupies.

![Tasks after the worker accepted the hundredth item](_assets/genode-061-reduced-100.png)

### How much time did the smaller renderer spend painting?

The normal renderer logs its first twelve presentations. The guest records elapsed microseconds, including the time to paint and to publish the changed pixels. The banded implementation performs comparisons as it goes, which changes where the boundary between the two recorded intervals falls. Adding the intervals compares the whole operation. The span of the refresh covers rows 15 through 183 in the single edit, with 111 changed rows within it. Identifying the update by this signature avoids guessing that a specific frame number always represents the edit.

The first clean stock pair measured 3,259 and 3,240 microseconds. The corresponding lean pair measured 5,219 and 3,873 microseconds. The new stock pair measured 3,012 and 2,998 microseconds, compared with 3,627 and 3,403 for the reduced pair. The two means for this last comparison were 3.005 and 3.515 ms, a difference of 0.51 ms for one edit. These observations do not include the full worker transaction, the JavaScript state change or host presentation. There are too few samples to estimate a latency distribution. The banded raster has a real source of extra work because the same drawing operations are replayed several times. A latency-sensitive application should compare a range of band sizes with a representative sequence of changes.

### How much does a second process cost?

It is possible to give one Blink document several apparent windows. In the first control Atlas painted six static cards in the same document. Genode placed six distinct views of the framebuffer on the screen. The second control painted the same cards into a single large view. The third put one card in each of six independent clients. These arrangements answer the common question about whether the graphics system forces us to start another process for each visible window.

In the original configuration the six separate views of one document and the single flat view both charged Atlas 30.97 MiB. The separate-process control charged Atlas and its six clients 155.03 MiB in total. In the latter case the six worker processes added another 34.52 MiB. One document shares JavaScript state, lifetime and authority. Separate views do not provide independent application isolation. A dashboard containing several trusted panels is a suitable use of the shared arrangement.

For interactive Tasks we retained a separate UI and a separate worker for each tile. Each client received its own title. The [multiview driver](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/multiview.py) checks application responses. [07-collect.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/07-collect.py) saves the client identities, the parent reports and a digest for each tile. The comparison in [29-assess.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/29-assess.py) requires six distinct results and compares both screen states across builds. A single screenshot cannot establish these properties.

![Six independent Tasks clients after six different worker edits, captured on the retained default](_assets/genode-061-studio-5.png)

| Six clients after editing, MiB | Stock | Lean | Reduced |
|---|---:|---:|---:|
| All six UI clients | 224.125 | 118.242 | 98.133 |
| Mean per UI client | 37.354 | 19.707 | 16.355 |
| Atlas | 29.594 | 23.219 | 21.430 |
| Atlas and clients | 253.719 | 141.461 | 119.562 |
| Six workers, separately | 34.523 | 34.523 | 34.523 |
| UI client capabilities, count | 1,204 | 1,040 | 1,011 |

The [parent reports after editing](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/edited-final.txt) show that the client sum fell by 125.99 MiB. Atlas runs the same executable in its desktop role, so changing the renderer can also change its cost. The desktop role draws directly into its own framebuffer. It does not reserve six copies of each child's private comparison surface.

![Measurements of list growth in one client and of independent client count in a desktop](_assets/genode-061-scale.png)

The figure separates two experiments. Each pair of bars on the left compares two means after the list has grown in a single running application. Each line on the right shows the sum of all the **UI clients** as the system starts more of them. The right-hand series ends before the six edits. The actual count of clients comes from the parent. The connecting lines simply identify measurements from the same boot.

A related question asks what adding a client costs the desktop. The simplest estimate from [the growth records](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/growth-final.txt) includes Atlas and uses the change between one and six clients. There are five additions in that interval.

```text
mean additional UI cost = (UI at six clients − UI at one client) / 5

Stock     (255.188 − 63.898) / 5 = 38.26 MiB
Reduced   (119.406 − 37.176) / 5 = 16.45 MiB
```

This estimate concerns the measured sequence of 624 × 524 tiles. It differs from the previous 16.36 MiB average for edited clients because it includes the shell's growth and uses a different state. For a capacity calculation, add approximately 5.75 MiB per worker for these empty or one-row applications and budget the shared services independently. The experiment has no observation at a seventh client.

## 10. Separate list length, update history and retention

A list of 100 tasks changes several variables at once. There are more nodes in the document, more work for style and layout, a larger state snapshot and a longer history of React updates. A plausible explanation for the 23 MiB increase in one client is that each task needs about 230 KiB. We can test whether that interpretation accounts for the observation by holding the length constant.

A **toggle** changes the completion state of one task. Checking it once marks it complete. Unchecking it restores the previous state. The service exposes a numeric `toggle` method in `studio/apps/tasks/manifest.json`. Its implementation updates the SQLite row and returns the identifier. The test changes the newest item, waits for the next generation in the UI and checks the returned identifier. The first call and its inverse provide one complete pair of states. The test performs 100 calls, equal to the number of insert operations used to build the full list. No item is added or deleted during those calls. The toggle experiment uses the same title, checkbox and worker each time.

Two diagnostic launches cover different amounts of application state. Each counter in these tables uses the same definition as it did at the first edit. The RAM values are measured after the update has reached the view. **Anon** is the libc page store, **PA** is private backing for PartitionAlloc and **CppGC** is Blink's garbage-collected C++ heap. The last two columns measure bytes occupied by objects within the storage described by the other columns. They must not be added to the PD charge.

| One task, KiB | UI charge | Anon | PA | V8 used | CppGC used |
|---|---:|---:|---:|---:|---:|
| Restored | 16,700 | 5,772 | 2,176 | 3,100 | 1,035 |
| Second toggle | 16,828 | 6,028 | 2,048 | 3,326 | 1,131 |
| Hundredth toggle | 22,224 | 9,740 | 2,432 | 3,906 | 3,745 |

| Growing to 100 tasks, KiB | UI charge | Anon | PA | V8 used | CppGC used |
|---|---:|---:|---:|---:|---:|
| One restored | 16,828 | 6,028 | 2,048 | 3,100 | 1,035 |
| Ten tasks | 18,936 | 7,052 | 2,176 | 4,071 | 1,489 |
| Hundredth task | 39,932 | 24,460 | 3,456 | 9,588 | 7,289 |
| Second toggle | 43,536 | 26,764 | 4,224 | 6,273 | 4,087 |
| Hundredth toggle | 54,864 | 34,828 | 7,168 | 8,913 | 11,130 |

For the longer list the measurements from one to 100 tasks show 23,104 KiB of total growth. Anonymous backing accounts for 18,432 KiB of this change. The V8 heap's reported physical size rose from 3,596 to 16,488 KiB. CppGC's physical measure rose from 1,416 to 8,192 KiB. These engine counters describe their own concepts of commitment, and the samples occur at slightly different times. The parent remains the authority for how much Genode charged.

The [fixed-count experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/cycle.txt) gives a useful comparison between the second and hundredth toggle. At a constant list length of one, the charge grew by 5.27 MiB. At a constant list length of 100, it grew by 11.06 MiB. The full desktop was identical at the two even-numbered observations within each run. More RAM was charged for the same visible state. Dividing the original 23 MiB by the number of new items cannot yield the retained size of one task.

This is also insufficient evidence of a leak. Used heap at an arbitrary time includes objects that have not yet been collected. A retained allocator region may contain no live objects at all. A leak investigation would need comparable points after collection and evidence about what keeps particular objects reachable.

### How much of that charge can the guest give back?

The earlier pressure experiment ran near startup. This one uses exactly the same pressure functions after 100 inserts and 100 toggles. [14-variant.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/14-variant.py) enables the existing `FLEET_PRESSURE` handler and leaves its startup replay disabled. [02-run.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/02-run.py) sends F6 through QEMU after recording the hundredth toggle. The key is bound only in this test program. The normal application has no such intervention.

```text
Window::on_input receives KEY_F6
   └─ Window::reclaim on the UI entrypoint
        ├─ sample_heap("before")
        ├─ blink_low_memory → v8::Isolate::LowMemoryNotification
        ├─ sample_heap("collect")
        ├─ blink_reclaim → partition_alloc::MemoryReclaimer::ReclaimAll
        └─ sample_heap("purge")
host later obtains the ordinary settled parent report
```

| Checkpoint in the same client | Genode KiB | V8 used bytes |
|---|---:|---:|
| Before intervention | 55,256 | 9,124,176 |
| After the V8 notification | 42,592 | 6,418,296 |
| After the PA purge | 42,080 | 6,418,296 |
| Settled parent observation | 42,208 | 6,421,120 |

The V8 operation took 83,955 microseconds. The PA operation took another 7,444 microseconds. The immediate drop was 12.87 MiB. At the settled observation the total remained **12.74 MiB lower** than before the intervention. The client had 383 capabilities in use, down from 438. The two timed calls together occupied the UI entrypoint for 91.4 ms. We did not enable this procedure on every edit. That would introduce a synchronous pause in the path of a user action.

The longer run also demonstrated a detail of sampling. The idle callback and F6 use the same engine-report functions. An interval from one PD heartbeat to the next can therefore contain four sets of engine counters. [28-detail.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/28-detail.py) closes the idle group at its `JSHEAP window` record and [29-assess.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/29-assess.py) reads the three pressure observations separately. This prevents the collector from associating a post-collection heap with the pre-collection parent value.

## 11. Fix two errors an empty document did not expose

### A checkbox edge at a raster boundary

The initial stock and reduced images differed in an exact RGB comparison after the list acquired enough rows. At ten tasks there were five different pixels. At 100 tasks there were ten. In both cases the maximum absolute difference was one unit in each eight-bit color channel. The [comparison program](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/33-scroll.py) uses decoded RGB, checks the SHA-256 of the screen and the tile interior and counts a differing pixel only once. There is no similarity threshold.

The first affected pixels appeared at screen coordinates (976, 244) and (976, 692). The client begins at y = 52. Subtracting 52 gives 192 and 640. Both are multiples of the selected band height, 64. Inspection of the image places the two regions on the upper edges of checkboxes. A separate control called `wholelist` ran the same program without a short raster. It matched every stock pixel at both list lengths. That isolated a dependence on the way we partitioned the raster.

A simple remedy is to allocate the full private buffer again. The [control measurements](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/borders.txt) show that the whole-buffer version still charged 23.45 MiB for one task after a resize. The next alternative keeps the display record and its 64-row publication interval. It supplies one neighboring pixel row above and below that interval to the software rasterizer. This is the smallest positive overlap in an integer-row interface. We measured the result on the exact two failing frames.

```text
scratch row    role at an interior band
      0        preceding row, rendered only
      1        first published row     ← consumer source address
      …        published rows
     64        last published row
     65        following row, rendered only
```

The caller supplies room for 66 rows. For a 952-pixel width the allocation is 251,328 bytes before page rounding, or 248 KiB charged, up 8 KiB from the original short raster. The start and end of the document use only the neighboring rows that exist. When the full image fits, there is no extra pass. The callback receives the pointer to the first published row and its global row index. As in the earlier experiment the destination is advanced only by the number of published rows.

[The change](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/edge.patch) restored exact agreement on both larger frames, including the two previously failing checkboxes. The [guarded client](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/coverage.txt) charged 16.39 MiB at restore and 39.27 MiB with 100 tasks. Wider spatial filters can sample more than one neighboring row. These results establish the behavior of the measured pages. They do not bound the required overlap for arbitrary effects.

### A progress meter that needs another paint

The same list also exposed a scheduling issue. `Tasks` uses `Meter` from `repos/gems/experiments/workspace/ui/atoms.tsx`. The associated rule in `atoms.css` transitions the width over 250 ms. At 100 items one completed task covers roughly nine pixels of the horizontal meter. The screen after reversing the first toggle differed from the initial one in exactly this area. The subsequent hundredth toggle repeated the same stale state. The worker had processed the command correctly.

The window calls `blink_pump()` on its 250 ms Studio timer. That call drains the base run loop. Document animation advances inside `blink_paint()`, where the host calls `Page::Animate`. The original client inherits the empty implementation of `ChromeClient::ScheduleAnimation`. Running the event loop again is insufficient when the document needs a new paint.

The simplest fix is to paint on every tick. That repeats a full raster even when a static page has no animation. [The chosen fix](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/schedule.patch) retains Blink's request on the existing application object. The callback records the earliest outstanding deadline. When the Studio timer sees that deadline, the normal paint function consumes the due request before calling `Page::Animate`. That order preserves a new request made by the current frame.

```text
ScheduleAnimation(view, delay):
    next = min(next, now() + delay)

on existing Studio timer:
    if a paint is due:
        paint()
    else:
        pump pending callbacks

at the animation step of paint:
    if next is due:
        clear next
    page.Animate(now)
    update lifecycle, record, raster and publish
```

With both fixes the initial and final full screens are identical after 100 toggles on a list of one and on a list of 100. The first toggle changed the screen in both tests. [The results](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/scheduled.txt) include capability counts and the separate worker charge. The scheduling fix corrects the settled state. The Studio timer still limits the cadence of animation without input. This is insufficient for smooth high-rate motion.

The C++ sources for these two changes are on [the experimental Genode branch](https://github.com/wesen/genode-sculpt/tree/91b80bf873bac5b7e95640c324b464994a1028e9/repos/gems/experiments/blink). The separate allocator and linker choices are reproducible build inputs in the ticket. Checking out the branch by itself does not activate all those policies.

## 12. Choose an operating point

### What did we remove from libc?

This renderer still uses Genode libc. The largest savings came from changing which objects needed private storage and how long the underlying pages remained charged. The dependency question is distinct. A program can require the same library after its RAM use has fallen substantially.

GENODE-062 introduced an ELF dependency audit. [34-linkage.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/34-linkage.py) reuses its module reader, boot loader extraction and dependency traversal. It opens the recorded GPT partition through `debugfs`, checks the Fleet manager's UI route and hashes the routed program and library. The link label is `libc.lib.so`. In the experiment that label resolves to `ui61.lib.so` for the window and to `worker_libc.lib.so` for the service. Counting exports from the worker's provider would be an audit of the wrong binary.

| Names matching the routed libc | Original UI graph | Reduced UI graph |
|---|---:|---:|
| Imported by the executable | 251 | 251 |
| Direct names beginning with `pthread_` | 42 | 42 |
| Additional names imported only by other libraries | 73 | 39 |
| Distinct names across the graph | 324 | 290 |

The [reduced build](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/reduced-linkage.txt) and [retained default](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/normal-linkage.txt) have the same 290 matches. Removing the NSS dependency eliminated 34 distinct indirect names. Among the executable's 251 matches, 242 refer to functions and nine to objects. A matching relocation shows a linkage requirement. It does not tell us how many times a function ran. Expat, libm and the C++ standard library still depend on libc. Removing the direct edge from the executable in the graph would leave the same modules reachable.

In the original program the writable libc load span was 376 KiB. In the private UI library it is 384 KiB. A diagnostic build with the same mapping policy measured 420 KiB for the internal libc heap. These quantities suggest the scale of the runtime itself. They are neither a prediction of total savings nor an upper bound for a redesign of the application. Some support code and storage would need a replacement. The worker and the browser have additional dependencies outside this local renderer.

A libc-free local window remains a reasonable architectural goal. A practical sequence moves immutable resources, time and diagnostics, and ownership of engine pages to native suppliers. Threads, thread-local storage, synchronization, C++ runtime support and the dependent libraries remain separate porting projects. The [GENODE-062 implementation guide](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-062--removing-libc-from-blink-on-genode/design-doc/01-how-to-run-blink-on-genode-primitives-without-libc.md) describes that sequence. Its 412 KiB native control is a ROM reader with a timer. It contains no Blink code.

### Which savings justify their costs?

| Change | Observed benefit | Cost or obligation |
|---|---|---|
| Extract the Studio script and bind its ROM bytes | 6.64 MiB saved in the separate trial | The package format, extent, encoding and ROM lifetime must be valid for this exact script. |
| Share local C++ tables | 2.63 MiB saved in the dispatch trial | Check dynamic relocations and segment permissions after every relink. |
| Return larger malloc requests separately | 3.73 MiB saved against the matched metered control | The backing allocator acquired 265 regions instead of 23. Measure service calls and latency under load. |
| Release inaccessible PA pages | 2.88 MiB saved in the isolated trial | Reuse can require another mapping and fresh backing. Finer groups add capabilities. |
| Paint a short raster | 3.50 MiB saved by the initial 64-row experiment | More CPU work per update and a need to check clipping. The fixed build adds two guard rows. |
| Borrow immutable fonts | 2.57 MiB saved in a matched pair | The provider must preserve the original bytes until the last reader detaches. |
| Start the young generation smaller | A lower charge in one full-app comparison | Earlier collections are possible. The two-page result already showed that smaller initial settings need not reduce the observed total. |
| Shrink the default thread request | 2.94 MiB saved with four requests | No worst-case stack bound for deep scripts, recursive parsers or unusual callback paths. |
| Trigger explicit pressure after repeated edits | 12.74 MiB still returned at the settled observation | 91.4 ms inside synchronous memory operations on this run. |

The amounts come from different controls. They overlap. A budget should use a complete measured configuration and state which workload produced it. In particular, the malloc comparison uses the metered default in Section 7. Using the uninstrumented stock value as its reference instead gives 3.66 MiB.

### The retained default

The launcher for this experiment uses the original Chromium thread stack requests. The saved configuration keeps the V8 JIT, the one-page initial semispace, the shorter document, the immutable script and font mappings, explicit page release, the revised malloc backing policy and both rendering fixes. It makes no system-wide change to the thread library. Choosing this default trades some memory for the stack space that Chromium normally requests. The experiment supplied no worst-case stack bound that would justify choosing the smaller value.

The [two launches](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-visual.txt) used the ordinary parent report. For comparison the same table includes the source-built controls from Section 9. Each pair of screenshots matched at all four stages.

| Launch | Before, MiB | First edit, MiB | Expanded, MiB | Restored, MiB | UI caps at edit | Paint and publish, ms |
|---|---:|---:|---:|---:|---:|---:|
| romref | 39.586 | 39.723 | 42.266 | 42.266 | 205 | 3.012 |
| romref2 | 39.586 | 39.723 | 42.266 | 42.266 | 205 | 2.998 |
| normal | 18.773 | 19.027 | 19.324 | 19.324 | 170 | 3.817 |
| normal2 | 18.520 | 18.820 | 19.312 | 19.312 | 166 | 4.334 |

At the first edit the client saved **20.80 MiB on average**. Its mean charge together with the 5.754 MiB worker was 24.68 MiB. The corresponding paint and publish times averaged 4.076 ms in the default build and 3.005 ms for stock. Both timing means describe two presentations of the same small change. They cannot predict the cost of scrolling or the distribution of input latency.

We can check the stack decision independently in the [matching diagnostic launch](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/normalprobe.json). Its idle record contains `stacks=3096576 threads=3`. Dividing by three gives 1,032,192 bytes per request, or 1,008 KiB. The number of observed threads differs from the four in the isolated experiment in Section 4. Multiplying the earlier saving by the number of clients would therefore give a misleading estimate.

| Diagnostic client after the edit | KiB charged |
|---|---:|
| At entry | 2,916 |
| Malloc backing | 2,272 |
| Anonymous page backing | 7,052 |
| Three thread stacks | 3,024 |
| PartitionAlloc pool | 2,048 |
| Code backing | 512 |
| Raster scratch | 248 |
| Other and residual | 1,412 |
| **Total** | **19,484** |

The [reconciliation](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-account.txt) also found 3,372 KiB of used V8 heap and 1,870 KiB in rounded malloc chunks. These objects already occupy storage counted in the table. Fitting this particular program in 10 MiB would require removing another 9,244 KiB from the total. The three stacks, the entire malloc backing and the entire raster scratch together account for only 5,544 KiB. Even removing all three, which the program cannot do, would leave the charge above the target.

#### How much does repeated use cost?

[Growing the list](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-list.txt) on the first launch took the restored client from 19.324 MiB to 22.430 MiB at ten tasks and 44.152 MiB at 100 tasks. The worker reached 6.781 MiB. The [two larger frames](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-pixels.txt) now match stock in all 2,073,600 pixels.

The next operation was to mark task 100 complete and then mark it incomplete. It is the same checkbox on the same task throughout the test. The driver issued these changes through the service so that it could verify each response and wait for the matching UI update. After the first change the header reads “99 tasks to do” and “1 of 100 done”. Task 99 is now the first open task.

![The first checkbox change on the retained build, with one item complete](_assets/genode-061-normal-toggle1.png)

| Number of checkbox changes | Completed tasks | UI, MiB | Worker, MiB | UI capabilities |
|---:|---:|---:|---:|---:|
| 0 | 0 | 44.152 | 6.781 | 321 |
| 1 | 1 | 44.012 | 6.781 | 317 |
| 2 | 0 | 47.461 | 6.781 | 346 |
| 100 | 0 | 60.309 | 6.781 | 447 |

The [final capture](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-toggles.txt) after 50 pairs of changes was identical to the initial frame. The parent records show an increase of 16.156 MiB and 126 capabilities. The calculation uses unrounded bytes. A screen comparison can exclude a different visible result. It cannot tell us which objects remain reachable, which await a collection and which pages an allocator has retained for reuse. The explicit collection in Section 10 used a separate diagnostic client with smaller stacks. Its measured release cannot be subtracted from this run.

#### How much does a desktop cost?

The [six-window experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-six.txt) used the same six titles as Section 9. Both the ready and edited frames matched stock. The edited screen is visually identical to the one shown there.

| Six edited clients | Stock | Retained default |
|---|---:|---:|
| Clients alone, MiB | 224.125 | 114.066 |
| Mean client, MiB | 37.354 | 19.011 |
| Atlas, MiB | 29.594 | 23.633 |
| Atlas and clients, MiB | 253.719 | 137.699 |
| Workers, MiB | 34.523 | 34.523 |
| Client capabilities | 1,204 | 1,009 |

Adding the workers gives about 172.22 MiB for the measured components of the new desktop. The window manager, display and other system services have their own charges. Before the six edits, [the one-to-six measurements](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/default-growth.txt) gave an incremental UI cost of 18.90 MiB per added client including the change in Atlas. That is the appropriate estimate for opening another comparable tile in the measured range. A client with a longer update history needs a separate allowance.

### Are we at diminishing returns?

For further reductions at startup **within the independent Blink process model**, the answer is yes for this application. The first changes removed repeatable costs measured in several MiB. Once those changes were in place, the experiment with still smaller PA groups saved only 348 KiB and consumed 88 additional capabilities. Replacing the page supplier under V8 left most of the underlying demand in place. Disabling execution features and forcing collections did not bring the full application close to 10 MiB.

The more important result for an application author is the sensitivity to update history. A window can hold the same 100 tasks at two moments and differ by 16.16 MiB in charge in the retained build. That variation is larger than the likely incremental benefit from further tuning the loading of this executable. For a desktop designer, a separate choice about how many mutually trusted panels can share a runtime changes the cost by much more. Either decision deserves a workload and an isolation requirement of its own.

## 13. Reproduce the investigation

The simplest review uses the saved data. Run the following from a checkout of the [lab repository](https://github.com/wesen/2026-12-15--genode-falkon-sel4). The first command needs Python with Pillow and the sibling GENODE-010 report parser. It uses plain assertions, so run Python with optimization disabled. The figure generator also requires Matplotlib. Neither command boots a guest or contacts Tap.

```bash
T=$(echo "$PWD"/ttmp/2026/12/20/GENODE-061--*)
S="$T/scripts"
python3 -B "$S/30-check.py"
python3 -B "$S/32-figures.py"
```

[30-check.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/30-check.py) runs the original report generators and compares the output with the archived tables, decodes the selected PNGs and checks the linkage inventory. The captures serve a different purpose from the tables. Their hashes distinguish a genuine rendered edit from a state change that never produced new pixels. A successful replay establishes internal consistency of the recorded evidence. Repeating the hardware experiment requires the build and guest steps below.

### Preparing a local build

For a new investigation use the prepared Genode checkout at the pinned revision. Leave the main depot, installed applications and other worktrees unchanged. The package sources of this experiment include the following inputs.

- The existing Genode SDK and host tools under `build/utils` and `build/venv`, the cproc and genodelabs depot archives, Chromium web UI inputs and the source supplements from GENODE-016. [08-prepare.sh](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/19/GENODE-060--a-tiling-desktop-and-host-development-for-atlas/scripts/08-prepare.sh) identifies what is linked and what is copied.
- The existing SSH distcc configuration for `uu` from GENODE-010. The standard script requests five concurrent compilation jobs to limit the load of the local C++ tools. The [optional host compilation check](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/22-host-stage.sh) matched a locally compiled V8 build-tool object on the second computer before we used the remote Linux host toolchain. The standard build does not require that additional step.
- The existing `mem62.img` from GENODE-060 as input to the disk experiment. Its digest and the hashes of its resources appear in [image.txt](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/image.txt). The application build uses the Studio checkout and its JavaScript dependencies under `repos/gems/experiments/workspace`. Use a source tree with its pinned dependencies installed.
- QEMU with KVM access, the firmware and tools used by GENODE-010, `debugfs`, GNU binutils and the existing Fleet operator. The guest uses two virtual CPUs and a 12,288 MiB guest memory limit. The configured size of the VM is separate from a child's RAM charge.

The following commands show the layout on this host. Use an unused prefix for a new run. The build creates a disposable `b61-stage` worktree next to the source checkout. Launch the session once and run its three steps in order.

```bash
cd /home/manuel/code/others/sculpt-lab/source
tmux new-session -s build61
```

Inside that session run the following commands. Setting `S` again makes the session independent of variables in the outer shell.

```bash
lab=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
S=$(echo "$lab"/ttmp/2026/12/20/GENODE-061--*/scripts)
bash "$S/31-reproduce.sh" build
bash "$S/31-reproduce.sh" run repeat-
bash "$S/31-reproduce.sh" collect repeat-
```

A build from an unprepared clone needs the prior SDK, depot, disk and toolchain stages. The harness is a repeatable experiment within this lab. It does not download an entire operating system from scratch.

[09-build.sh](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/09-build.sh) reconstructs the link layout from the pinned sources. [14-variant.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/14-variant.py) uses the compile commands from the existing Ninja graph, recompiles the affected translation units and relinks a private executable. [10-libc.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/10-libc.py) builds the separate UI library. [02-run.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/02-run.py) installs the matching code and resources in a temporary copy of the root disk. The same program installs the test application through the existing Fleet operator.

The no-prefix run is reserved for generating the retained lab image. The script refuses to overwrite an existing series directory. For the older 256 KiB experiments the switch `--small-stacks` precedes the action, for example `bash "$S/31-reproduce.sh" --small-stacks collect`. Build that comparison in a fresh build tree when needed. All variants share the same source revision.

### Trying the retained image

Use the following command from the prepared checkout on this machine. The image is intentionally excluded from Git. A new copy of the repository contains the sources and selected evidence, and needs a local build for this step.

```bash
cd /home/manuel/code/others/sculpt-lab/source
tmux new-session -s try61 \
  'python3 -B /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/20/GENODE-061--*/scripts/02-run.py --play gtk A1'
```

The launcher installs Tasks and waits for its initial state. Add a task, mark it complete, clear the check and use Super+F to expand and restore the view. Closing QEMU discards the overlay. The test does not modify the saved parent. [The recorded digest](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/sources/startup/normal.sha256) identifies the exact disk. The automated launch check used `--play none`, sent a real operator request and captured the result through the QEMU monitor.

### Adding a new measurement

1. Identify the API that owns the storage and record whether its counter measures bytes requested, bytes committed, or bytes of backing. Choose the smallest existing observation hook that can distinguish the two hypotheses.
2. Propose one change in the build recipe. Keep the application's input hashes and stage sequence. Use an unused name with [14-variant.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/14-variant.py) and [02-run.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/02-run.py). Record the exact flags in the series manifest.
3. Collect the parent and engine data with [12-samples.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/12-samples.py). Check the application versions, worker response and frame digests with the `visual`, `filled` or `edited` commands in [29-assess.py](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/29-assess.py). A mismatch is a result to investigate. Do not discard it or choose an idle sample to fit the total.
4. Compare the instrumented pair and then build a separate pair without the new counters. If the change affects animation, add a transition that requires an additional frame. If it affects allocation, record the capability count and a longer sequence.
5. Keep the manifest, selected serial observations, tables, plots and screen evidence. Remove superseded images, worktrees and link intermediates once the original inputs and retained launcher have been verified. The [investigation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/reference/01-investigation-diary.md) records the actual attempts and recoveries.

The [live Tap board](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/blink-startup) shows the guest measurements exported by the ticket. Its [board code](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window/scripts/27-board.js) defines the event fields. The recorded aggregates can be inspected locally by adding `--tap startup61` before the command in the report generators. This option writes JSON lines to standard output. For the shared store, send each new group once. A new import of an existing group duplicates it.

### Later

- Measure stack high-water marks during parsing, input and error handling before considering any smaller stack default.
- Test scrolling, animation cadence and spatial filters under sustained load before using this raster policy for general web content.
- Trace object retention across successive collections to distinguish reachable application state from allocator capacity in a long-running document.
- Evaluate a common renderer for panels that can share a protection domain. Keep independent components wherever authority or lifetime must differ.
- Pursue the incremental libc port in GENODE-062 for runtime independence. The current measurements provide no basis for predicting that this alone will produce a 10 MiB Tasks client.

## Companion material

The [published experiment](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/492cb4917ac3e849d941bc86410dfea147518769/ttmp/2026/12/20/GENODE-061--investigate-a-10-mib-budget-per-blink-window) contains the inputs, scripts, diary and captured evidence for this article. The earlier experiments on page backing and allocator ownership are described in [[ARTICLE - GENODE-056 - What happens on the first access to a Blink data page]] and [[ARTICLE - GENODE-059 - Reclaiming memory in a Blink desktop with allocator ownership]].
