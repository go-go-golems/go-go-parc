---
title: "Reclaiming memory in a Blink desktop with allocator ownership"
aliases: ["Memory reclamation in Sculpt", "GENODE-059"]
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, memory, blink, performance]
tickets: [GENODE-059]
---

# Reclaiming memory in a Blink desktop with allocator ownership

The six application windows in the control desktop consumed **285.57 MiB** of Genode RAM and **924 capabilities** at the full checkpoint. Changing one backing unit in Chromium's PartitionAlloc reduced the observed charge to **276.82 MiB** and raised capability use to **1,166**. A new V8 data region delivered a less intuitive result. It supplied fewer backing bytes to the target mappings, yet the charge for the complete set of windows increased.

The two results distinguish three questions about an allocator. How much address space did the client request? How many bytes did the allocator supply for the part the client made accessible? How much RAM did the process actually pay for once all of its allocations, mappings and bookkeeping were included? The last measure determines whether a change is useful for this desktop.

The measurements come from the x86-64 PC base-hw guest with two virtual CPUs under KVM. The desktop consists of Relay, Desktop Notes, Tasks, Notebook, Files and Monitor, with an independent Blink window process for each. The figures exclude the corresponding headless V8 workers and Atlas. The worker binary, table layout and base-hw boot template remain fixed. No activity observer runs in these images.

## Identify the owner before choosing an allocator

In [[ARTICLE - GENODE-057 - Reading page activity and allocating sparse memory on base-hw]], a return address from a wrapped `mmap` call identified a function in PartitionAlloc. It was tempting to intercept anonymous, writable, non-executable mappings at that boundary. That rule would have missed the observed requests.

The Genode port adds `PROT_EXEC` before it calls libc. It does this because the ordinary path has limited support for subsequent page protection changes. Once the extra bit is present, a trace at the libc boundary cannot identify what the caller originally asked for. I added a probe inside `SystemAllocPagesInternal` before the change and recorded the page tag, original access flags, placement hint, descriptor and length.

| Requested length | Calls |
|---|---:|
| 128 KiB | 124 |
| 136 KiB | 4 |
| 256 KiB | 207 |
| 512 KiB | 8 |
| Total | 343 |

Every observed call in this class had `PageTag::kV8` (255), a zero address hint, access flags of zero, an anonymous private mapping and a descriptor of −1. The observation includes Atlas, launches and the second Tasks instance. These are requests over time. The count does not describe 343 simultaneously live allocations. The separate pool reservation takes an earlier branch and bypasses the observation point.

```mermaid
flowchart TD
    JS[V8 isolate in the Blink window] --> G[Gin PageAllocator]
    G -->|JIT later, 64 MiB| C[Existing code window]
    G -->|Eligible data reservation| D[Opt-in non-executable arena]
    G -->|Remaining requests| A[PartitionAlloc page API]
    A --> T[Original tag and access probe]
    T --> L[Genode libc anonymous mapping]
    B[Blink native allocations] --> P[PartitionAlloc core pool]
    P --> M[Managed region map]
    D --> M
    C --> M
    M --> R[RAM dataspaces in the window PD]
```

The useful integration point is `gin::PageAllocator::AllocatePages`. An allocation there still has an alignment and a V8 permission category. More importantly, the same interface receives later transitions through `SetPermissions`, `RecommitPages`, `DecommitPages`, `ReleasePages` and `FreePages`. A wrapper around a single libc call would have had to reconstruct these operations indirectly.

## Two distinct forms of sparse memory

The desktop contains a real first-touch pager. Six uninitialized FFmpeg tables occupy a 1,009-page, 4,132,864-byte interval starting at `0x18000000`. The link script places it outside both loadable segments. A managed region map covers the address range before the renderer starts. The handler would provide a private page if a table were accessed. No sampled application window required a page of table backing in these replays.

The V8 data experiment uses **explicit commitment**. Reserving a range takes an address interval. The runtime subsequently grants access to a subrange. That permission transition is the event that causes the allocator to acquire storage. A client that enables an entire region and uses only a small part of it can still pay for the entire region. This explains why a low hardware access count alone does not predict the saving.

The implementation reuses the page state machine from the existing sparse code window. A template parameter controls the RAM unit, and another determines whether the outer mapping permits execution. The code instance uses 256 KiB units. Its 64 MiB virtual reservation is unchanged. The new data instance uses 64 KiB units and a non-executable outer mapping.

The data arena contains 128 slots of 512 KiB each. The largest request observed in the trace determines the slot size. A slot has a live prefix whose length is the actual allocation. The slot base meets every supported power-of-two alignment from the base page up to the slot size. The 64 MiB arena reuses the existing address-window size and provides more than the 62 simultaneous direct mappings seen in the earlier Relay sample. A fixed slot table avoids separate allocator calls inside the allocation path. The cost is virtual address space for the unused portion of each slot and fixed bookkeeping for the page states.

Eligible requests are unplaced, page-sized multiples with the ordinary V8 no-access permission. The JIT-later case remains separate. When the data allocator cannot accept a reservation, Gin continues through the existing path. For an address that the managed allocator already owns, the owner validates the requested interval against its live prefix. The allocator declines an execute transition on data. The guest test verifies this restriction and checks the tail of a shrunk reservation.

## Returning the last page of a unit

Genode detaches an entire region-map attachment. A single attachment spanning a large allocation would make it difficult to remove one page while leaving another live. The pool and the V8 page windows attach individual pages from larger RAM dataspaces. Each unit can therefore retain a reference to its source dataspace until its last attachment disappears.

```text
decommit(page)
    remove the page attachment
    update the owner's live-page accounting
    if another page in the unit is live
        arrange for zero bytes before this page is reused
    otherwise
        return the RAM dataspace to the PD
        remove the unit from the backing ledger

recommit(page)
    obtain storage if the unit no longer has backing
    clear retained stale bytes if necessary
    install the requested rights and publish the new state
```

The pool clears a partially released page while it remains writable. The V8 implementation marks a detached page dirty and clears it on recommit through a temporary writable attachment. This matters for a code page that must subsequently become executable. A fresh dataspace already receives initialization from core. An advisory discard remains advisory. There is no policy that frees a page merely because it has been idle.

### Verifying the lifecycle in the guest

Before Relay started its isolate in the combined test image, a control allocated two pages within one unit, wrote distinct sentinels and decommitted the first. It checked the surviving byte, recommitted the first page and verified all 4,096 bytes were zero. It then released both pages and acquired fresh storage. A second complete cycle checked for accumulation.

| Unit owner | RAM while a neighbor remained | RAM after final detach | Capability change on final detach |
|---|---:|---:|---:|
| PartitionAlloc in the fine build | 131,072 B | 0 | −1 |
| V8 code | 262,144 B | 0 | −1 |
| V8 data | 65,536 B | 0 | −1 |

The window started the first cycle at 18,325,504 charged bytes and 60 capabilities. Both cycles ended at 18,329,600 bytes and 60 capabilities. An extra page remained after the first cycle. The totals are consistent with reusable setup state, though they do not identify the exact allocation responsible for that page. The result supports return of the data units and stability over the second cycle.

## Comparing window charges

The control pool reserves 512 MiB of virtual address space and keeps its 2 MiB superpage geometry. It supplies RAM in 512 KiB units. The smaller-unit build uses 128 KiB, so a fully occupied superpage would take sixteen backing capabilities instead of four. In the measured desktop most superpages are only partly occupied.

| Build | Sum at first frames | Full | Held | After replacement | Full caps |
|---|---:|---:|---:|---:|---:|
| Control | 274.37 | 285.57 | 236.29 | 285.40 | 924 |
| V8 data | 274.44 | 287.00 | 240.39 | 287.91 | 1,392 |
| 128 KiB pool | 267.23 | 276.82 | 229.24 | 277.09 | 1,166 |
| Both with startup checks | 263.13 | 276.80 | 231.89 | 278.07 | 1,645 |

Memory columns use MiB. First frames add six measurements taken at different times. Full is a Fleet checkpoint with all six views open. Held removes Tasks. Replacement includes a fresh Tasks process in epoch 9 in place of epoch 4. The startup checks affect the combined build. Each comparison is one boot per build, and the precise timing of collection can change the result.

### Why fewer backing bytes can cost more RAM

At the full checkpoint the control had 44.85 MiB of direct anonymous extents. The data experiment retained 0.58 MiB on that route and provided another 41.31 MiB in the managed arena. That reduces the combined quantity by 2.96 MiB. Yet the process charges summed to 287.00 MiB, an increase of 1.43 MiB. The extra 468 capabilities are a separate observation. They cannot be multiplied by a universal byte cost to explain the difference.

The writable load segment grew from 4,747,264 to 4,894,720 bytes after page rounding, an increase of 144 KiB per view. Six copies explain 864 KiB of additional capacity before considering region-map costs. PartitionAlloc backing also increased by 512 KiB. Other differences include metadata for independent page attachments, allocator slack and the precise timing of the samples. The current counters cannot resolve the remaining difference uniquely.

The data route returned 8 MiB over the lifetimes of the six current processes. That is cumulative traffic. A process can return a unit, later acquire a fresh unit and finish at the same charge. Subtracting cumulative returns from the final charge would count a release twice.

### The smaller pool

The smaller units reduced PartitionAlloc backing from 46.50 to 40.125 MiB, while the live backing object count rose from 93 to 321. The whole-process difference of 8.75 MiB includes variation outside that allocator.

| Application | Control MiB | Fine MiB | Control caps | Fine caps |
|---|---:|---:|---:|---:|
| Relay | 59.25 | 56.96 | 192 | 267 |
| Desktop Notes | 33.90 | 32.67 | 121 | 132 |
| Tasks | 46.41 | 45.12 | 144 | 184 |
| Notebook | 47.90 | 46.55 | 151 | 188 |
| Files | 48.77 | 46.69 | 152 | 189 |
| Monitor | 49.34 | 48.81 | 164 | 206 |

The ordinary pool could cover its entire address interval with 1,024 backing capabilities. A 128 KiB policy would need 4,096 backing capabilities at full occupancy, before the other costs of the process. The current view budget is 2,048. The measured applications fit comfortably, but the smaller-unit policy cannot promise coverage of every valid future workload. It remains an explicit lab option.

## Asking the owners to reclaim memory

A separate build uses the smaller pool and retains Gin's original data allocation route. It adds an explicit request on the window entrypoint. The implementation enters the live main-world script state, calls V8's `LowMemoryNotification()`, samples the heap and PD again, then invokes `partition_alloc::MemoryReclaimer::Instance()->ReclaimAll()`. The renderer already has access to its own isolate. This avoids trying to infer object lifetimes from address-space statistics.

In the experiment the request occurs once after four one-second observations. This follows the four-second interval suggested by the local PartitionAlloc reclaimer for its usual periodic work. It supplies a reproducible point for a test of the more aggressive calls. It does not justify a policy of forcing V8 collection every four seconds. The interactive pressure build instead binds the same operation to F6. The normal desktop has neither trigger.

| Window and epoch | Before MiB | After both MiB | Charge returned MiB | V8 ms | PA ms |
|---|---:|---:|---:|---:|---:|
| Relay 2 | 59.16 | 56.43 | 2.73 | 829.294 | 0.325 |
| Desktop Notes 3 | 32.16 | 34.16 | −2.00 | 311.595 | 0.194 |
| Tasks 4 | 46.55 | 44.81 | 1.74 | 893.425 | 0.491 |
| Notebook 6 | 46.88 | 45.38 | 1.49 | 322.658 | 0.223 |
| Files 7 | 47.42 | 46.02 | 1.41 | 919.549 | 0.222 |
| Monitor 8 | 48.11 | 46.62 | 1.49 | 382.553 | 0.156 |
| Tasks 9 | 46.55 | 45.06 | 1.49 | 131.840 | 0.165 |

All seven post-PA charges exactly matched the corresponding post-V8 charges. In this experiment the second call yielded no additional decline in charged bytes. It could still make space available for reuse inside a partially occupied allocation.

The six original launches returned a net 6.86 MiB across their immediate before-and-after measurements. Their V8 requests accumulated 3.659 seconds of elapsed time on the respective window threads. Those times can overlap across processes. They exclude the intervening diagnostic print calls, and they include time spent waiting to be scheduled. A user interacting with a window may experience the full interval as a pause.

Relay illustrates the effect of memory outside the JavaScript object count. Its used JS heap declined from 4.47 to 3.78 MiB. Its direct anonymous mapping extent fell from 12.01 to 9.26 MiB. Desktop Notes exhibited the opposite charge change. The used JS heap decreased from 1.56 to 1.13 MiB while the process charge increased by almost 2 MiB. Its direct anonymous extent and PartitionAlloc backing stayed at 4.75 and 2.125 MiB respectively. This sample establishes that other allocations changed. It cannot attribute the increase to a particular object.

![The allocator comparison, process charges and individual collection pauses](_assets/GENODE-059-owner-reclaim.png)

A later snapshot answers how much of the initial saving remains visible. At Full the pressure build charged 275.05 MiB and used 1,155 capabilities. The fine build without explicit pressure charged 276.82 MiB. At Repeat those values were 277.64 and 277.09 MiB respectively. The immediate 6.86 MiB cannot be treated as a persistent desktop reduction. The 0.55 MiB difference in the other direction after replacement is also too small to establish a causal effect from one pair of runs.

![The pressure experiment after full desktop launch](_assets/GENODE-059-purge59-full.png)

Monitor shows the running desktop from inside the guest. Its 320.8 MiB counter includes fourteen Fleet children, comprising six windows, their six workers, the indexer and the vault. The comparison table above selects the six `blink_window` children. Monitor samples on its own schedule. The screenshot and the SQLite snapshot can therefore differ even after filtering by binary. Neither includes every process in Sculpt or all the host memory used by QEMU.

## Interpreting timing and choosing a configuration

The tests used one guest at a time. The host continued to run other work. QEMU's recorded scheduling delay during the Monitor interval ranged from 0.034 seconds in the classification run to 2.828 seconds in the pressure run. The summed first-frame measurements for the six launches were 12.62 seconds in the control, 17.78 seconds with the fine pool and 29.68 seconds in the pressure build. Different boot conditions, compilation on the host and overlap with other windows' pressure calls complicate this comparison. These recordings do not establish a launch-time improvement.

For the current six-window workload, the 128 KiB pool is the best candidate for a further trial. Its reduction in PA backing is observable, and it requires less additional capability budget than the managed V8 data path. Adding the data arena saved only 20 KiB at Full compared with the fine pool alone, used 479 additional capabilities and had a higher charge at Repeat. I left the broad-coverage 512 KiB configuration as the default. The F6 path is appropriate for inspecting the response to explicit pressure. The measured pauses make automatic full collections unsuitable for the interactive workload tested here.

The lifecycle checks assume that quota is available. A multi-page change that encounters quota exhaustion can have completed some earlier page transitions. This implementation still needs a resource-failure policy before use with less predictable applications. The study also leaves the separate problem of sharing initialized writable ELF data between protection domains open. The sparse transform tables contain no initial bytes and do not require that machinery.

## Reproduction and source guide

The [GENODE-059 ticket files](https://github.com/wesen/sculpt-lab/tree/main/ttmp/2026/12/19/GENODE-059--integrate-sparse-backing-and-reclaim-cold-desktop-memory) include the scripts, patches, six ELF inspections, the control transcript, the aggregate event stream and the guest screenshots. For a check without a build, run `python3 -B scripts/08-verify.py` from the ticket directory. It reconciles group sums to their component rows, checks Tasks epochs and verifies the RAM and capability transitions in both cycles.

With a prepared Sculpt Lab checkout, the following sequence illustrates the build. Set `ticket` to the absolute ticket path and start in the Genode source root. The scripts reuse the GENODE-055 compiler inputs, document archive membership and worker executable, plus the GENODE-056 linker script. Use fresh recording names when repeating a completed trial.

```bash
scripts="$ticket/scripts"
(cd build/blink/out && python3 -B "$scripts/01-pa.py")
(cd build/blink/out && python3 -B "$scripts/01-pa.py" gin)
(cd build/blink/out && python3 -B "$scripts/01-pa.py" pressure)
bash "$scripts/02-build.sh" fineTrial fine
bash "$scripts/03-run.sh" fineTrial
```

The supported build choices are `request`, `control`, `data`, `fine`, `both`, `pressure` and `auto`. The last two select the manual and automatic pressure triggers. I also built the interactive variant and ran a separate keyboard control. After the ordinary idle interval, QEMU delivered F6 to the focused Desktop Notes process. There had been no earlier pressure request. The window logged exactly one collection (129.985 ms) and one PA purge (0.194 ms). The charge again rose from 33,722,368 to 35,815,424 bytes as the used JS heap fell from 1,636,960 to 1,188,472 bytes. The next ordinary key and pointer events both produced the expected screen changes. This check is recorded separately from the seven automatic observations.

- [The pool implementation](https://github.com/wesen/genode-sculpt/blob/47bd578/repos/gems/experiments/blink/pool/pool.cc) defines the unit size, attachment bitmap and last-use checks. [The V8 window](https://github.com/wesen/genode-sculpt/blob/47bd578/repos/gems/experiments/blink/pool/code_range.h) implements permissions and the explicit data reservation route.
- [The guest lifecycle control](https://github.com/wesen/genode-sculpt/blob/47bd578/repos/gems/experiments/blink/pool/reclaim_test.h) exercises retained neighbors, release, replacement and access bounds. [The renderer](https://github.com/wesen/genode-sculpt/blob/47bd578/repos/gems/experiments/blink/renderer/document.cc) owns the V8 context, and [the window](https://github.com/wesen/genode-sculpt/blob/47bd578/repos/gems/experiments/blink/src/app/blink_window/main.cc) schedules and times the requests.
- The private GN builds apply `owner.patch` or `gin.patch` to a ticket-local copy. The installed package depot is unchanged. `06-export.py` joins the recorder and Fleet tables by launch epoch. It retains the age of the last allocator observation at each checkpoint.
- [Returning memory in Tap](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/owner-reclaim) exposes the five comparison builds and four checkpoints, with the individual pressure calls and host timing shown separately.
