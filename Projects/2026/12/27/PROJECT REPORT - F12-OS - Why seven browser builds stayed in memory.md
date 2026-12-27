---
title: "F12-OS - Why seven browser builds stayed in memory"
aliases: [Glimmung executable image reclamation, F12 memory management and fragmentation, Why seven browser builds stayed in memory]
tags: [project, glimmung, operating-systems, memory-management, virtual-memory, microkernels]
type: project
status: active
created: 2026-12-27
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why seven browser builds stayed in memory

On 27 December, the Tasks window on the Framework Laptop 12 reported 1.3 GiB of memory in use by programs. Most of the services occupied a few MiB each. The largest individual row was the browser, at about 55 MiB. Even adding every row left more than a GiB unexplained.

One way to investigate would be to open the browser's heap profiler. Before doing that, ask what would happen if the browser exited. Would its executable file still be in RAM? On Glimmung we can answer that question without stopping the desktop. Six earlier versions of the same program were still in memory. None had a running process.

This chapter follows the seventh version, `browserdial`, from the microSD card into the processor's page tables. Then we will decide which bytes could be reclaimed, which must stay accessible, and which have any reason to occupy consecutive locations in physical memory.

> [!summary] What the measurements support
> The running program rows and the loaded executable files accounted for every page in the Programs total. Three unused browser builds had matching entries on the card. Releasing their RAM copies would return about **386 MiB**. Three more had no matching card entry. A separate experiment found only **19.6 MiB** of complete pages in the new browser that also occurred anywhere in one older build.
>
> The first implementation I would make is a read-only account of what can be released, followed by eviction of selected, reloadable files. I would measure the largest available physical allocation before changing how the loader obtains memory.

**Current status.** The observations come from cycle 53, generation 11 of Glimmung on the F12. The code references use F12-OS revision `f726e69`. The comparison of two executable files ran on the development machine. The proposed collector and allocator changes below are design work. The inventory was read-only. Section 6 also uses a later card installation in generation 12 to illustrate the difference between storage and RAM.

## 1. Reconstruct the number in Tasks

A *physical frame* is a unit of RAM that the kernel can allocate. The ordinary frame size on this machine is 4,096 bytes. A *virtual page* is a range of addresses that a program can use. A page table records which frame supplies the bytes of a virtual page. A frame can appear at several virtual addresses, including addresses in different programs.

That distinction affects accounting. If three programs can read the same frame, adding up everything each program can address would count its storage three times. To account for physical RAM we need to know which allocation originally paid for that frame.

The F12 kernel gives two useful answers in `bench.load()`. The field `pages.programs` counts frames charged to the program allocation pool. The array `programs` reports individual processes. For each process, `kernel/load.c` adds the pages charged to the process and the memory retained for its service. The service behind Tasks combines rows for display. We will use the original process records to avoid rounding and grouping.

A third call, `bench.images()`, supplies the missing inventory. In this kernel an *image* is the complete executable file held in RAM under a name. The kernel accounts for it when the file arrives, even if its first process has yet to start.

| Observation | Value | Calculation in KiB |
|---|---:|---:|
| Frames in the allocator's original pool | 4,106,834 | 16,427,336 |
| Free frames | 3,734,673 | 14,938,692 |
| Frames charged to programs | 351,425 | 1,405,700 |
| Sum of process rows | Sum of `p.kib` | 304,392 |
| Loaded executable files | 12 images | 1,101,308 |

The last two rows account for the third. The amount allocated outside the program pool is a separate calculation.

```text
program pool     304,392 + 1,101,308 = 1,405,700 KiB
other allocated  16,427,336 − 14,938,692 − 1,405,700 = 82,944 KiB
```

Here is the read-only check for a Glimmung bench session. The byte length of **each** file is rounded up before addition. The unused part of its last frame cannot be assigned to the next file.

```js
const b = bench.load();
const rows = b.programs.reduce((sum, p) => sum + p.kib, 0);
const files = bench.images().reduce(
  (sum, i) => sum + 4 * Math.ceil(i.size / 4096), 0);
const total = 4 * b.pages.programs;
JSON.stringify({total, rows, files, rest: total - rows - files});
```

The zero remainder is an observation at one instant. The calls read their data in succession. A load, exit or replacement between them can change the result. A persistent discrepancy would justify examining the recorded owners and the scope of their counters.

This also settles a question about graphics. The missing 1,101,308 KiB was accounted for by executable files. The measurement gives no total for graphics memory. For example, a surface can own frames and lend mappings to the browser and a drawing service. Counting the surface once for each mapping would overstate its physical cost. The experiment that prompted this question is described in [[PROJECT REPORT - F12-OS - How Paper Clock draws between browser paints]].

## 2. How a file survives the program that ran it

The original problem was transport. A program larger than 100 MiB had to reach a kernel whose ordinary messages could carry only 4 MiB. In F12-V8, guide 01, section 7, the designers chose a named allocation large enough for the whole file. A sender fills that allocation in increasing file order. The kernel keeps the number of bytes received and updates a CRC-32 checksum as the bytes arrive. The image becomes available to the loader once the length and expected checksum agree.

The initial design served a second purpose. Developing a kernel on the laptop involves starting a new kernel while the current one still has access to RAM. Requiring another transfer of the browser for each such handover would add time to every kernel experiment.

Follow the service that displays the local desktop. Its stored first line in generation 11 was

```text
#!browserdial 1500 code
```

The service is called `browser`. Its executable is called `browserdial`. The number sets a limit in MiB. The word `code` allows the runtime to generate machine code. Starting this service does not immediately allocate 1,500 MiB.

```text
microSD image area                 host development upload
        │                                   │
        │ images.read                       │ host/image.py
        └──────────────┬────────────────────┘
                       ▼
             image_new and image_fill
                       │  complete file in RAM
                       ▼
           image_named("browserdial")
                       │
              service launch record
                       │
                 proc_launch
                       │
                    elf_load
                   /        \
        borrowed frames    private frames
                   \        /
              process page tables
```

The registry and the program have distinct lifetimes. In `kernel/proc.c` the process records the address of its executable in `p->file`. In `kernel/images.c`, `users` checks the live address spaces against the file address. It also checks whether the bench has selected this allocation as the next kernel. An image with either kind of user cannot be released through the normal image operation.

When the last user exits, the image remains registered. A zero user count means that the kernel can consider releasing it. It says nothing about whether somebody will need to start it again.

### A cold start and a kernel handover have different results

On a cold start, the `images` service reads the card's image directory. An entry marked `start` is loaded proactively. An entry marked `asked` can stay on the card until a caller requests it. The initial scan also prioritizes an image already needed by a waiting service. The normal explicit request is `await services.images.bring(name)`.

During a handover, `images_leave` records complete images, except the one being used to start the next kernel. A record in `kernel/kept.c` identifies a physical base, page count and byte length. The incoming kernel reserves the recorded frames and `images_init` reconstructs the registry. Images that came only from a development upload can therefore survive several handovers without ever having been saved to the card.

Three operations that sound similar have very different effects.

| Existing operation | RAM after the operation | Card after the operation |
|---|---|---|
| `services.images.keep(name, {when: "asked"})` on an already matching image | Remains resident | Future loading policy changes |
| `bench.image(name, 0, 0)` for an unused resident image | Releases its frames | Unchanged |
| `services.images.drop(name)` | Unchanged | Removes the directory entry |

The third operation would remove the source we need to reload a program. For a memory collector, that is exactly the wrong operation.

## 3. Which bytes are code and which are heap?

The executable format used here is ELF. A loadable *segment* specifies bytes in the file, a range of virtual addresses and access permissions. The in-memory range can be longer than the stored bytes. The loader fills the additional space with zeros.

The two loadable segments of `browserdial` can be inspected with `readelf -lW`. The following columns are sufficient to predict the loader's allocation.

| Permissions | File bytes in hexadecimal | Memory bytes in hexadecimal | Result |
|---|---:|---:|---|
| Read and execute | `0x7d22efe` | `0x7d22efe` | 125.14 MiB eligible for direct mapping |
| Read and write | `0x39c5fc` | `0xa3b6f0` | 3.61 MiB of initial data in a 10.23 MiB private region |

The complete file occupies 135,011,080 bytes. Its first segment includes instructions and read-only contents. For example, the browser build embeds Unicode and Blink resources. Calling the entire file “code” obscures what would have to remain available to the running program.

In `kernel/elf.c`, `page_of_file` tests that the file will stay in place, the segment is read-only, its memory and file sizes match, and the addresses and offsets permit a page mapping. For a qualifying page, `segment` installs the physical address of the existing file page and marks the entry `PTE_BORROWED`. The teardown code in `kernel/proc.c` skips such frames. Otherwise one process exiting could free the instructions used by another.

For writable data, each instance needs storage whose contents it can change independently. The current loader allocates zeroed frames and copies in the initialized part. The expected number of frames is

```text
ceil(0xa3b6f0 / 4096) = 2,620
```

A later sample, after a drawing experiment, returned the following for the running browser.

```text
Process row          67,828 KiB
bench.written(224)   own 2620    ownWritten 151
                     heap 0      heapWritten 0
```

The process row had grown to 66.24 MiB. The 2,620 private pages match the segment calculation. Of those, 151 had their processor dirty bit set, indicating a write. That makes the untouched portion interesting for a future copy-on-write experiment. It does not establish how many pages can actually be shared. The loader would have to distinguish initialized data, a partial page and zero-filled storage, and the program can write more pages later.

The zero beside `heap` is particularly instructive. The diagnostic `written_json` walks up to the end of the region extended by Glimmung's `grow` operation. The browser's implementations of `mmap` and `brk` in `user/linux/linux.c` obtain separate address ranges. The process account also includes costs such as stacks and page tables. Subtracting the writable segment from the process row cannot tell us the size of V8's managed heap.

There are consequently three useful questions to put to a memory inspector. How much RAM would a process exit return? How much more would unloading its last executable return? How many bytes of live JavaScript objects does the language runtime see? Each question needs a different measurement.

## 4. Which of the seven files could we release?

Take an inventory before choosing a reclamation algorithm. We need the name of each resident image, its size and checksum, its readiness and user count, and a matching record on the card. At this revision the two inventories spell the byte count differently. `bench.images()` returns `size` and `services.images.list()` returns `bytes`.

The following is a read-only comparison. It reproduces the classification made during the generation 11 follow-up. A new session can have a different set of builds.

```js
const card = await services.images.list();
const images = bench.images().filter(m => m.name.startsWith("browser"));
JSON.stringify(images.map(m => {
  const saved = card.find(i => i.name === m.name &&
    i.bytes === m.size && i.crc === m.crc);
  return [m.name, m.used, m.ready, Math.ceil(m.size / 4096),
          m.crc, saved?.when ?? "no match"];
}));
```

All seven resident files were complete. The last column gives the policy of the matching directory entry. It does not establish that the card would successfully return all the bytes today.

| Image | Users | Frames | CRC-32 | Matching entry |
|---|---:|---:|---:|---|
| `browser` | 0 | 32,885 | 3400501964 | start |
| `browserjit` | 0 | 32,957 | 4293972448 | no match |
| `browsercanvas` | 0 | 32,957 | 698260817 | start |
| `browserroom` | 0 | 32,961 | 41499474 | no match |
| `browseraudio` | 0 | 32,961 | 3034893951 | no match |
| `browserpoll` | 0 | 32,961 | 259774191 | start |
| `browserdial` | 1 | 32,962 | 4015592281 | start |

The seven allocations cost 230,644 frames, or 900.95 MiB. A frame is 1/256 of a MiB, so we can partition the cost very directly.

```text
 98,803 / 256 = 385.95 MiB   no users, matching card entries
 98,879 / 256 = 386.25 MiB   no users, no matching card entries
 32,962 / 256 = 128.76 MiB   running browser
```

This distinction has practical consequences. Discarding every image with no users would recover 772.20 MiB. It would also lose the laptop's only known local copy of three builds. A safer first experiment selects `browser`, `browsercanvas` and `browserpoll`, checks that their card records are usable and asks which of them the system still needs for startup, restart or rollback. The 385.95 MiB is a candidate total before these checks. The experiment has yet to release that memory.

### The race between inspecting and releasing

Suppose an inventory says that `browserpoll` is unused. Another developer replaces it with an experimental build of the same name. The current release operation takes a name. If the replacement has no users, a release based on the old inventory could discard the new build, even though the card only contains the previous version.

The design in **F12-IMAGE-GC** assigns each installation a kernel identity that stays constant for the lifetime of that installation. The service must present the observed identity to release it. Check identity and active references together at the point where the kernel removes the entry. Running a second inventory before making an ordinary name-based release still leaves an interval in which replacement could occur.

```text
images service                              kernel
read resident and card records
exclude required or unverified files
stabilize the selected backing record
request release(name, instance)  ─────────→ compare current instance
                                             check users and outstanding pins
                                             remove the same allocation
record actual frames returned     ←──────── report the result
release backing reservation
```

The service understands the card and the operational cost of a later reload. The kernel has the most current information about active mappings and the selected next kernel. This division keeps the decision about which images are useful outside the physical allocator. Allow a process launch to take a reference before borrowing a page. A simultaneous release must see that reference. If release has already completed, the launch must obtain the image anew.

The other half of this change is the launch path. A service that names a missing executable can ask `images` to bring the selected version into RAM. Several requests for the same version should share one transfer. A failed read must reach the waiting launches. Keep the programs needed for this operation resident. The tested `start` entries also need an explicit policy decision. Reclaiming one copy during this session alone will still leave the next cold boot configured to load it.

## 5. Does sharing across builds recover as much?

Two launches of one read-only executable already share many frames. Different files present a different question. A compiler change can shift every subsequent instruction even if the application changes very little. Equal file lengths alone cannot tell us how much identical content lies on page boundaries.

We compared the saved `browserjit` and `browserdial` binaries on the development machine. Their whole-file CRCs match the two entries in the inventory. For every complete page of the new file we asked two questions. Are the same bytes at the same page index in the old file? If that fails, do they occur at any page index in the old file?

The code uses CRC-32 to find candidates, then compares every byte before counting a match. The same-index comparison has priority. The open file permits a second look at an old page without retaining the old executable in the Python heap. Run from `book/kern/devloop` with these two build products available. A checkout alone does not include `out/`.

```python
from pathlib import Path
from zlib import crc32

def pages(name):
    with Path(name).open("rb") as f:
        while block := f.read(4096):
            yield block

old = "out/noise-gen6.elf"
new = "out/paper53/browserdial"
index = {}
a = b = same = found = zeros = full = 0
for i, page in enumerate(pages(old)):
    a = crc32(page, a)
    if len(page) == 4096:
        index.setdefault(crc32(page), []).append(i)

with open(old, "rb") as f:
    for i, page in enumerate(pages(new)):
        b = crc32(page, b)
        if len(page) != 4096:
            continue
        full += 1
        choices = index.get(crc32(page), ())
        for j in sorted(choices, key=lambda n: n != i):
            f.seek(j * 4096)
            if f.read(4096) == page:
                same += (i == j)
                found += 1
                zeros += (page == bytes(4096))
                break
print(a, b, full, same, found, zeros)
```

```text
4293972448 4015592281 32961 19 5021 1
```

Only 19 of 32,961 complete pages in the new binary matched at the same offset. Searching every aligned offset of the old file found 5,021 matches, including those 19 and one page of zeros. The last partial page contributes to the file checksum and is excluded from the matching experiment.

Those 5,021 full pages amount to 19.61 MiB, or 15.23% of the new file's complete pages. This measures how many new-file positions could reuse an existing old-file frame while both files stay resident. It allows the same old frame to supply several new positions. It does not count distinct shared frames, nonaligned matching sequences, bytes that the loader actually executes, or the overlap across all seven builds.

Sharing those bytes would require a reference for every dependent page, full-byte equality checks on insertion, immutable storage and accounting when either image disappears. Releasing an unused recoverable build can save about 129 MiB in a single operation. For this particular pair, implementing cross-build sharing first has a smaller demonstrated benefit. That decision can change if a later workload keeps many similar builds active at once.

## 6. Why a large allocation can fail with free RAM

Look at `kernel/mm.c`. A bitmap records whether each physical frame is occupied. A request for one frame can use any suitable clear bit. `pmm_alloc_contig(n)` searches for n consecutive free bits. The search starts at frame 256, beyond the first MiB. The function marks the chosen run allocated and zeros its contents. `pages_new` returns the corresponding kernel address in the direct mapping of physical memory.

This property affects ordinary executables. In `kernel/images.c`, `image_new` calls `procs_pages_new`, which checks the program budget and calls `pages_new`. The generation 11 `browserdial` therefore needed 32,962 consecutive frames. The processor's instruction fetch does not impose that requirement. It arises from this allocation method.

Take an illustrative allocator with two runs of 20,000 free frames separated by a single occupied frame. It has 40,000 free frames, enough for all the data, but its largest run has only 20,000. The request fails. Releasing 100 other frames at the end of either run still fails. Releasing the one frame between them would permit the request. The location of the free frames matters as much as their total.

The actual observation of 3,734,673 free frames cannot tell us how long the largest run was or whether any allocation failed for this reason. The allocation of the running browser had succeeded. This is why the first design, **F12-MEMORY-MAP**, begins with measurement.

### An allocation that did fail on the card

During the subsequent Noise Tuner installation, the image service reported `the area for images has no room for this one`. The executable already ran in RAM. The failed operation was a request to store it across power loss. This gives us an actual example of external fragmentation in a different allocator.

The card has 262,144 blocks of 4,096 bytes in its image area. The function `hole` in `js/services/images/service.js` groups 256 blocks into a one-MiB piece. It reserves piece zero for the directory and requires consecutive pieces for each file. In directory generation 59 the free ranges were as follows. End indices are exclusive.

| First free piece | End | Available |
|---:|---:|---:|
| 351 | 390 | 39 MiB |
| 919 | 1,024 | 105 MiB |

The file had 135,015,176 bytes. Rounding up required 129 pieces. The two runs provided 144 in total, yet the largest was 24 pieces too short. The obsolete `browsercanvas` occupied pieces 532 through 660 inclusive. Removing its card entry provided exactly 129 consecutive pieces. The service wrote `browsertune`, read back the bytes and committed the updated directory. The old copy in RAM remained available.

The distinction between the two allocators changes the repair. Releasing the old RAM allocation alone would have done nothing to the card directory. In the other direction, the successful card operation returned no physical frames to the kernel. The placement and byte counts are recorded in `notes/hw-runs/2026-12-27-cycle53-gen13-tuner.txt`.

### What the graphical memory map should explain

Read the horizontal position in a memory map as a physical frame number. A cell that compresses many frames must retain the fraction occupied and indicate mixed ownership. A click can refine the range until the viewer can inspect a specific allocation. At a selected time the reader should be able to answer these questions.

- Which ranges are usable by this allocator, reserved by firmware, unavailable or already allocated?
- Of the occupied frames, which belong to executable images, private program memory, translation tables, device buffers and other kernel allocations? Which still lack an attribution?
- How many independent mappings point to an allocation that has already been counted once?
- What was the last large allocation request, and was it rejected by the budget, a shortage of total frames or the lack of a suitable run?

A useful calculation scans free runs once. For an alignment of a frames and free interval [start, end), the first usable frame is `ceil(start / a) × a`. The largest possible aligned allocation in the interval has length `max(0, end − first)`. Record the maximum, total free frames and a distribution of run lengths. The ordinary browser allocation needs no additional alignment beyond a page. A 2 MiB large-page request needs 512 frames starting on a multiple of 512. The same run can serve one kind of request and fail the other.

A history of allocations and releases makes these numbers interpretable over time. Retain the request size, alignment, owner, outcome and frame range with an ordered event number. Detect gaps when reading a bounded history. Reconstruct from a fresh snapshot after a gap. The map itself costs memory and can perturb the system. Include its overhead in the measurements, and keep bulk scans outside the critical path of ordinary allocation.

## 7. Preserve file offsets and remove the physical constraint

**F12-PAGED-IMAGES** changes where an executable can live. Start by keeping all its bytes in RAM. An index gives the physical frame of each file page. For example, let file pages 0, 1 and 2 occupy frames 850, 2160 and 851 respectively. An access at file offset 4,103 selects index 1 and byte 7 in frame 2160. The next file page occupies frame 851. Adding one to frame 2160 would address the wrong memory.

There are two immediate ways to expose this representation to the existing loader. One could change every consumer to read explicit spans, splitting reads at page boundaries. The file header reader, checksum loop, segment copier, exporter and any code that compares file pointers would then all have to agree about the new representation. Alternatively, reserve a consecutive range of **kernel virtual addresses** for the image. Populate that range with the scattered frames in file order. Keep the linear indexing expressions used by the eager ELF loader.

```text
file page index              0            1            2
kernel virtual address       V          V+4096       V+8192
physical frame              850          2160          851
                              ▲            ▲            ▲
user code mapping             └──────── same frames ────┘
```

The kernel has much of the machinery already. `pte_of` in `kernel/mm.c` finds a page table entry and can allocate intermediate tables. `phys_of` resolves an address outside the direct mapping by walking the kernel tables. `page_of_file` in `kernel/elf.c` already uses that resolution. A read-only user mapping can therefore still borrow the appropriate frame. Establish the kernel interval in the shared kernel portion of every relevant address space and invalidate old translations before reusing it.

The design separates the image's identity from the virtual interval used for reading it. A service launch holds a reference to an immutable installation until its mappings have disappeared. Release walks the frame index. The existing `pages_free` computes physical addresses by subtracting the direct-map offset and stepping through consecutive frames. Supplying a new kernel virtual interval to that function would free unrelated pages.

This change also costs memory. A flat vector with one 64-bit frame address for each of 32,962 pages costs 263,696 bytes. That rounds up to 65 frames. A new aligned set of leaf page tables with 512 entries per table can cost another 65 frames, plus any missing upper levels. These estimates describe one possible representation. Measure actual metadata allocations and any reused tables. Avoid making the vector itself require another large contiguous allocation.

### Restarting the kernel exposes a second physical-address assumption

The old kernel's page tables cease to define the new kernel's mappings. Saving V in a handover record is insufficient. The current `kernel/kept.c` record has one physical base and one length. It can describe neither the sequence above nor the lifetime of the index itself.

A changed format has to store a bounded physical description of the backing frames. The receiving kernel must validate the list, its length, ranges and distinctness, reserve the index and data frames before general allocation, and then reconstruct the virtual interval. The existing `kept_init` ordering matters. If a page table is allocated over a frame that was supposed to be retained, decoding the list afterward cannot repair the contents. The format version also has to distinguish this representation from the old one. Retain a recoverable copy of development-only images when testing handover.

Keep the allocation for the staged **next kernel** contiguous. Its starting code and handover assumptions are separate from the user ELF loader. Changing both would make an unsuccessful boot harder to diagnose.

## 8. Load a page when the program actually uses it

The preceding change makes every file page independently addressable. **F12-VM** asks what happens if a slot has no physical frame yet. Glimmung already handles one kind of absent page. A program can grow its address space and receive a zeroed page when it first touches that address. `kernel/trap.c` sends the processor's page fault to `proc_touch` in `kernel/proc.c`. A successful repair retries the interrupted instruction.

A page of an executable requires a new source of data. Consider a read at `0x08123010`, sixteen bytes into the browser's writable segment. The segment begins at file offset `0x07d23000`. Dividing `0x07d23010` by 4,096 selects file page 32,035, byte 16. A card-backed read has to use the installation chosen at launch, even if the name now refers to a different version.

1. The kernel looks up the segment and checks the requested access. It finds the cache slot for this particular image instance and file index.
2. If the slot has no contents, the first request starts a read and the thread waits. A second request for the same bytes joins the pending read. CPU 0 can run the programs that perform the transfer.
3. The images service resolves the reserved card extent. A checked completion supplies the requested bytes. The kernel validates the length, request identity and page checksum before allowing a mapping.
4. Each waking thread checks its mapping again. A second thread in the same process might already have installed a private page. If the original read still needs a mapping, the process can read the verified source through a read-only translation.

This design makes storage lifetime visible during execution. A complete image in RAM can survive the removal of the card. A partially loaded program may still need a block that has never been read. Updating the card must preserve every generation that live processes depend on. The image allocator has to account for those reservations even after its own service restarts.

A whole-file checksum also arrives too late for an instruction executed before the rest of the file is read. The VM guide proposes an indexed table of CRC-32 values under the existing accidental-corruption assumption. For `browserdial` the table would occupy 131,848 bytes, requiring 33 card blocks. Check the table before accepting its entries and the requested page before mapping it. This scheme does not authenticate software supplied on an untrusted card.

### A private write in the browser

The first store to a shared initialized data page raises a protection fault. The segment permits a private write, but the actual translation currently permits only reading. The kernel copies the data into a new frame and grants the process write permission there. A different process continues reading the original bytes. This is *copy-on-write*.

The processor can remember translations in its translation lookaside buffer, or TLB. If another processor is running a thread of the same process, it may continue reading the old frame after the page table entry changes. The initial design brings those threads back through `spread_fetch`, changes the entry, invalidates the local address and calls `spread_forget` to invalidate other translations and update the generation for later switches. Measure this cost alongside the time to copy the bytes.

The measured writable segment divides into 924 full initialized pages, a partial page with 1,532 initial bytes and 2,564 zeros, and 1,695 pages with no file contents at all. Those 1,695 pages need no card reads. The replay in `F12-VM/scripts/01-elf-pages.py` checks these counts against the saved `readelf` rows.

Here is a useful counterexample to the claim that copy-on-write always saves memory. Suppose two readers have touched all 924 initialized pages. Keep the shared source and let each reader modify 462 pages. The total becomes 924 + 462 + 462 = 1,848 frames. That already equals the cost of two private copies if the source could be released. When both readers modify everything, retaining the source costs an extra 924 frames over those private copies. Today's eager image also retains that source. To interpret any claimed saving we must specify the starting arrangement and which clean frames can be discarded.

### Where a microkernel must allow waiting

A fault raised during an ordinary user instruction has a saved instruction address at which execution can resume. A fault while the kernel copies a message can occur much later in a transaction. In `kernel/ucall.c`, calls use a shared buffer named `room`. If a copy waited for a card transfer halfway through filling it, the card service itself could make another call and overwrite that buffer.

The proposed repair prepares the user memory before acquiring shared state. Copy the fixed request fields into private storage, check lengths, obtain and pin the required pages, then recheck mutable identities before performing the operation. For a receive, verify that the selected message is still the one being returned. A message should be consumed only once.

The same dependency applies at startup. Keep the kernel, messaging, interpreter, images service, card service and required USB and timing paths resident, with reserved memory for a complete transfer and its failure handling. Otherwise an operation that is supposed to obtain a page could itself wait on that page. Launch a pageable browser only after proving that this path can complete under memory pressure.

## 9. When would physical compaction pay for itself?

Compaction relocates live allocations so that several smaller free intervals become a larger usable one. The physical address changes even when the program continues using the same virtual address. This introduces obligations that the preceding designs can avoid.

First identify **every** reference to the old physical frame. A user mapping, a kernel direct-map pointer, a second process borrowing a file page and a device performing direct memory access can all outlive the initiating call. Changing the user's page table alone leaves the other references in force. A pinned device page must stay where it is until the transfer ends and the device's translation is retired. Treat an unknown owner as ineligible for movement.

A bounded experiment for **F12-COMPACTION** should begin with a recorded failure. Verify that the allocation genuinely requires physical contiguity, total usable free capacity is sufficient, the aligned-run test fails and a candidate extent can be made free by moving known movable allocations. Reproduce the decision against the saved map without moving anything. Count frames to be copied, destinations available outside the target interval and blockers that cannot move.

If the allocation can use a scattered list, device address translation or a virtual interval instead, compare that cost first. For an essential contiguous request, a reservation made at initialization can be simpler when its size and lifetime are known in advance. Reservation consumes capacity while idle. Migration consumes time when the system is under pressure and requires a recovery path if an owner changes during the operation.

We have a measured case for retaining fewer executable files and a specific path that currently requests a very long run. We have no measured case here of a necessary physical allocation that failed for lack of a long enough run. **Full physical compaction should wait for that evidence.**

## 10. A sequence of decisions for Glimmung

The five design guides are filed under `ttmp/2026/12/27/` in the F12-OS repository. Each ticket has its own `design-doc/01-…`. They answer different questions and require different demonstrations.

| Ticket | First demonstration | What would change the decision? |
|---|---|---|
| F12-MEMORY-MAP | Reconcile a live physical map with the allocator and locate a browser image and its largest suitable free run | A discrepancy between recorded ownership and the physical bitmap requires fixing the instrumentation first |
| F12-IMAGE-GC | Release a matched, unused build, measure returned frames and launch it again from the card | If the new launch needs an unavailable service or startup becomes unreliable, keep that dependency resident |
| F12-PAGED-IMAGES | Start one eager image from scattered frames, share its read-only pages and pass a kernel handover | A missed owner or a retained-page mismatch prevents adoption even if launch succeeds |
| F12-VM | Fault in a page once for two readers, isolate a write and run the browser with a measured working set | If launch touches almost every page or interactive delays grow, keep that application eager |
| F12-COMPACTION | Reproduce a genuinely contiguous allocation failure and evaluate moves on the recorded map | Without the failure and a feasible set of moves, leave physical placements unchanged |

For an application-level trial, open the same Paper workspace, draw in Ink, play a prepared Noise movement, switch desktops and start the external browser. Record resident image and private frames before launch, after the first useful picture, after interaction and after exit. Track card reads, fault waits, input response and new missed audio frames over the same interval. A warm restart and a cold start answer different questions. Compare them separately.

### Further reading and reproducibility

The hardware observations and executable layout are in `notes/hw-runs/2026-12-27-cycle53-gen11-browser-surface.txt`. The seven-entry comparison in section 4 was a separate read-only query in the same generation. The comparison in section 5 used saved binaries on the development machine. The definitions of the measured counters appear in `docs/performance-measurement.md`. The CPU and audio measurements in the proposed application test should use that guide's interval rules.

The local textbook reader offers four ways to study the remaining design decisions.

- **F12, sections 5.2–5.5 and 9.3–9.5.** Follow a virtual address through the hardware page tables, then read the sections on user memory and ELF loading. These explain why a kernel copy can fault and how the loader maps file bytes into a process address space. The source files are `book/src/ch5.html` and `book/src/ch9.html`.
- **Programmable OS, chapter 7, sections 7.3, 7.5 and 7.8.** Compute the largest usable interval and compare it with aggregate free memory. Then inspect the copy-on-write example. The book uses a forked process, while the proposed browser design starts with an immutable file page. Read `books/programmable-os/original/book/chapters/07-memory.md`.
- **Microkernels, chapter 7, sections 7.5–7.7.** Trace which objects were derived from a grant and how the kernel takes them back. This is directly relevant to accounting for outstanding borrowers before releasing an allocation. Glimmung's current image registry does not implement the book's general capability tree. Read `books/microkernels/original/chapters/07-kernel-memory.md`.
- **Advanced VMs, chapter 7, sections 7.1, 7.5 and 7.8.** Study how a language runtime discovers reachable objects and how moving them affects references and pause time. The runtime can know which words hold references to managed objects. A physical frame allocator cannot infer those references from its occupancy bitmap. Read `books/advanced-vms/original/chapters/07.md`.

The original discrepancy now has a concrete answer. The program pool paid for 1,101,308 KiB of executable files independently of the 304,392 KiB attributed to running process rows. The next measurement worth making is a checked release and reload of one recoverable build. It can establish the actual number of frames returned, the time needed to get the program back and whether Glimmung can preserve the desktop while those operations take place.
