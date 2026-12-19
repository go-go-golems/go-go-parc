---
title: "Where the 724 MiB went in a six-application Sculpt desktop"
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, memory, v8, blink]
tickets: [GENODE-052]
---

# Where the 724 MiB went in a six-application Sculpt desktop

Desktop Notes displayed a short document. The graphical component used 55.75 MiB, and the JavaScript service behind it used 31.88 MiB. The service that maintained the search index had no window at all. It used 31.75 MiB. Why did it cost almost as much to start the indexer as it did to run the service behind a full application?

This is the result of our first pass at memory accounting on Sculpt. We removed a large, unnecessary commitment of executable memory. We then measured the next set of costs from three directions. The operating system told us which components had been charged. The executable files told us what the loader had to copy. The allocation traces told us which calls requested new memory. The difficult part of the investigation was establishing when those three observations referred to the same bytes.

> [!summary]
> The full desktop charged 723.80 MiB to fourteen Fleet children. Six views accounted for 469.01 MiB. Eight workers accounted for 254.79 MiB. Sparse code backing had already saved 376.45 MiB. We found a further 66.2 MiB of copied exception metadata in the release binaries. Moving it into a shared segment was still an experiment to run when this report was written.

![The ordinary release desktop, with separate UI and worker components in Monitor.](_assets/genode-052-release52.png)

*Figure 1. The uninstrumented release reached 724.53 MiB. The figures below use sparse52 so that we can follow the intermediate measurements in the same boot.*

## 1. Choose the population before computing an average

The system runs Genode on its base-hw kernel inside an x86-64 QEMU guest with KVM acceleration and two virtual CPUs. Sculpt supplies the operating environment. Atlas supplies the desktop shell. Fleet launches and monitors the application components. The UI uses our source-built Chromium Blink and V8 port. The workers use the standalone V8 build. There is no Qt widget hierarchy in this experiment.

A user opening Relay sees one window. Fleet sees two independently restartable children. The worker executes application code. A separate instance of the Blink executable constructs the document, runs its JavaScript and paints pixels. Each child has a protection domain, the operating system object that provides its address space and accounts for its resources. A capability is a reference authorizing operations on an object. Each child also has a capability budget.

```mermaid
flowchart TD
    S[Sculpt runtime] --> A[Atlas shell]
    S --> R[Executable ROM service]
    S --> F[Fleet]
    F --> W[Six graphical applications]
    F --> H[Two headless services]
    W --> V[Six Blink views]
    W --> J[Six V8 workers]
    H --> I[Indexer]
    H --> K[Credential vault]
    R -. executable content .-> V
    R -. executable content .-> J
```

*Figure 2. The two groups between Fleet and the processes describe the workload. They do not add processes to the count. Atlas and the ROM service live outside the measured Fleet population.*

At the full checkpoint we joined one Fleet report to its children and used each child's reported RAM consumption. One mebibyte is 1,048,576 bytes. The values below are rounded after computing the sums.

| Application | View MiB | Worker MiB | Combined MiB |
| --- | ---: | ---: | ---: |
| Relay | 99.75 | 31.88 | 131.64 |
| Monitor | 81.64 | 31.88 | 113.53 |
| Notebook | 77.50 | 31.88 | 109.38 |
| Tasks | 77.24 | 31.88 | 109.13 |
| Files | 77.12 | 31.88 | 109.00 |
| Desktop Notes | 55.75 | 31.88 | 87.64 |
| Indexer | — | 31.75 | 31.75 |
| Vault | — | 31.75 | 31.75 |
| **Fleet** | **469.01** | **254.79** | **723.80** |

Dividing the Fleet total by fourteen gives 51.70 MiB per child. Dividing the graphical total by six gives 78.17 MiB per view. Pair each view with its worker and the average visible application costs 110.05 MiB. Each division answers a different question. The last quantity is useful when asking what an additional application might cost. An incremental measurement would still have to account for work triggered in existing processes.

## 2. A controlled removal tests the interpretation

The replay opened six applications and then removed Tasks while leaving the others running. It held that state before launching a fresh instance. A launch epoch distinguishes successive instances with the same name. Without this distinction, a query could combine allocations from the first Tasks view with a report about the second.

| Checkpoint | Children | RAM MiB | Capabilities |
| --- | ---: | ---: | ---: |
| Monitor first available | 14 | 718.504 | 1,541 |
| Full | 14 | 723.801 | 1,559 |
| Tasks stopped | 12 | 615.055 | 1,332 |
| Held | 12 | 613.383 | 1,335 |
| Tasks relaunched | 14 | 721.605 | 1,566 |
| Repeat | 14 | 723.156 | 1,572 |

At full, the Tasks pair accounted for 109.125 MiB. Stopping it immediately reduced Fleet by 108.746 MiB. The difference is about 388 KiB. The other children continued to allocate and free memory between samples. By the end of the hold, the total reduction had reached 110.418 MiB. A subtraction across checkpoints alone would have attributed that change to Tasks as well.

The same experiment explains the apparently large Monitor reading. A bar of 463.715 MiB counted all graphical clients at the Monitor checkpoint. Monitor's own view used 76.35 MiB then. The full checkpoint came later. Using the later value for Monitor while explaining the earlier bar would introduce an error even with the correct set of processes.

## 3. The cost of a virtual address range

V8 requires a contiguous interval for generated instructions. Reserving addresses gives the engine a region in which it can place machine code. Accessing a page in that region additionally requires memory behind the address and appropriate permissions. In Genode a dataspace represents memory that can be attached to a region map. The region map determines which addresses provide access to that memory.

Fleet uses the cproc libc package. In `depot/cproc/src/libc/2026-10-27-a/src/lib/libc/file_operations.cc`, the `mmap_use_managed_ds` branch takes effect under Fleet's `mmap` configuration. Each successful anonymous mapping receives a RAM dataspace attached to a managed region map. A matching whole-range `munmap` detaches and frees it. Reserving inaccessible address space this way still incurs backing cost. V8 can reserve a managed region directly and attach smaller dataspaces only where it needs usable pages. Six views each requested 64 MiB, a total of 384 MiB.

In the modified Gin page allocator the recognized V8 executable reservation receives a managed region map. The outer map retains the address interval. The inner map receives backing only when V8 enables pages. Each backing unit spans 256 KiB. The page permissions still change at 4 KiB granularity. In the observed layout one unit contains two writable header pages, sixty pages for instructions and two inaccessible guard positions.

```text
6 views × 64 MiB reserved                         384 MiB
10 units × 256 KiB supplied                       2,560 KiB
10 units × 62 accessible pages × 4 KiB           2,480 KiB
10 units ×  2 guard positions × 4 KiB                80 KiB
```

Ten units suffice for the observed desktop at that point. They are distributed unevenly across the six processes. A separate workload that repeatedly generated JavaScript code reached different peaks. It checked that new code could execute as the intervals changed. This build requested writable and executable permissions together for code bodies. Treat that as an outstanding implementation property when evaluating the prototype.

| Recording | Views MiB | Workers MiB | Fleet MiB |
| --- | ---: | ---: | ---: |
| Eager control | 845.457 | 254.789 | 1,100.246 |
| Sparse backing | 469.012 | 254.789 | 723.801 |
| Ordinary release | 469.715 | 254.816 | 724.531 |
| Code-generation workload | 651.805 | 254.789 | 906.594 |

The first two rows give the comparison. The difference in measured Fleet charges is 376.445 MiB. Subtracting 2.5 from 384 predicts a larger 381.5 MiB change if every other charge stays constant. Region-map bookkeeping and other runtime work can change too. The 5.055 MiB discrepancy remains a difference between two measurements. We have no event accounting that assigns all of it to a particular subsystem.

## 4. What a frame in the allocation graph means

Consider the instruction that calls an allocator. A stack walk at that point can recover return addresses for its callers. The diagnostic executable records offsets relative to the image and associates them with the successful request's byte count, launch epoch and allocation path. The recorder writes the events into SQLite. A separate program verifies the retained executable against the packaged one and uses the matching line tables to turn those offsets into function names and source locations.

The first version fit eighteen addresses in a log event. It lost outer callers on 373 of 415 requests. The second version allowed seven packets of eighteen addresses and checked packet offsets and the final depth. It captured 411 requests in the first six launches. One hit the new limit. Every request had at least one source location, while only 7,343 of 21,605 displayed frames had line information. These are two distinct measures of coverage. The compiler can also inline several functions at one recorded address.

![The HTML parser filter selects 20 native pool requests for Relay.](_assets/genode-052-deep52-parser.png)

*Figure 3. Read upward from the allocation category. Searching for html_document_parser.cc retains the entire call chain. The selection includes 10 MiB of new native pool backing.*

The highlighted path passes through HTML parsing, tree construction and string storage before PartitionAlloc asks for another chunk. The buffer contains space for many allocations. The operation that first required a new chunk gets the whole chunk in this graph. Later strings, layout objects and temporary buffers can use the same capacity. A claim that the document contains 10 MiB of live text would require a different measurement.

The diagnostic code also records the private raster construction and V8 code commitments. These use Genode RAM directly. A wrapper around libc alone misses them. Conversely, tracing every call to a heap allocator and then adding every pool expansion would count memory at two levels. The graph separates the paths and accumulates bytes at each ancestor for navigation.

## 5. Does each window have its own copy of every font?

The second trace, deep52, provides a useful counterexample to interpreting allocation volume as retained memory. Across six windows, successful file mapping requests totalled 102.594 MiB. Anonymous libc mappings accounted for 41.828 MiB. The observed native requests supplied 46.5 MiB for the ordinary pool, 16.663 MiB for paint buffers and 2.5 MiB for executable memory. These numbers describe startup requests through the first frame of each client. The earlier full checkpoint describes later consumption in a separate run.

| File mapping caller | Request volume, MiB | What the call establishes |
| --- | ---: | --- |
| ICU data | 61.336 | The internationalization library opened its data file in each process |
| FreeType | 32.297 | Font discovery accessed files |
| Skia | 7.578 | The graphics library obtained file intervals |
| Resource packs | 1.383 | The renderer opened packaged resources |

ICU illustrates the importance of checking the implementation below the library API. Chromium opens the data file read-only using the mapped-file abstraction. Its POSIX implementation selects a shared mapping. The shared branch in Genode's `Libc::Fs::mmap` obtains a dataspace from the virtual filesystem and attaches the requested interval. The private branch allocates a buffer and reads into it.

Suppose six clients each map a file of 10,719,232 bytes. We will observe 61.336 MiB in the request graph whether the server supplies one underlying dataspace six times or six separately allocated copies. If one object serves them all, the payload requires only about 10.22 MiB of backing. Page tables, attached mappings and decoded content have their own costs. To distinguish these cases, the server has to label each object during its lifetime and associate every client reference with that label. The same numeric capability value in different protection domains cannot establish identity.

The pixel calculation has fewer unknowns. Relay's surface is 1,440 by 900. The five smaller surfaces measure 800 by 768. At four bytes per pixel the combined private buffers occupy 17,472,000 bytes, or 16.663 MiB. Even eliminating every one of those private copies would leave most of the graphical charge in place. A separate display-side allocation can coexist with the private raster.

## 6. A large allocation made before the application starts

A loader can allocate memory without ever calling the program's own allocator. The executable format explains where this happens. An ELF file groups data into sections for the compiler and linker. Its program headers describe the larger segments the loader must map. The Genode loader can attach the read-only portion of an executable directly from a ROM dataspace. To establish writable process state it requests private RAM, copies the initialized bytes and clears the remaining portion of the segment.

In the earlier cache49 experiment, one executable object served Atlas and six Blink clients. That confirmed an important type of sharing at the ROM server. A process can still have private copies of data that originated in that very same executable. In the ordinary release a Blink writable load segment spans 19,260,772 bytes. Multiplying by six gives roughly 110.21 MiB of segment extent before rounding and loader bookkeeping. It is useful to inspect what the linker put there.

### Why the unwinder needs a table

A function can save registers, change the stack pointer and reserve space for local variables. The location of the caller's return address can depend on how far execution progressed through the function. To unwind a stack, the runtime needs rules for reconstructing the previous frame at a particular instruction address. The compiler encodes those rules in frame description entries. Common information entries store rules that multiple descriptions can share.

I used GNU readelf 2.42 to decode the actual release images. A frame description covers a code interval. Counting these entries does not count live calls or exactly count C++ source functions.

| Executable | Machine code MiB | Common entries | Frame descriptions | Unwind section MiB |
| --- | ---: | ---: | ---: | ---: |
| blink_window | 106.98 | 3 | 281,307 | 9.95 |
| js_service | 11.21 | 2 | 20,718 | 0.80 |

Dividing the Blink section size of 10,431,644 bytes by 281,307 gives about 37 bytes per interval, including the small shared overhead. The section is large because this binary contains native code for a substantial rendering engine. Loading a smaller HTML file does not change the set of compiled functions in that binary.

The prepared Ninja commands for a Gin object, a Blink parser compilation unit and a V8 compilation unit all include `-fno-exceptions`, `-fno-omit-frame-pointer` and `-funwind-tables`. Generating tables and allowing C++ exceptions in a translation unit are distinct compiler decisions. The [GCC code-generation manual](https://gcc.gnu.org/onlinedocs/gcc/Code-Gen-Options.html) describes the static data generated by the unwind option. Genode's own runtime registers the section in `repos/base/src/lib/cxx/exception.cc`. Removing it could break unwinding across native code. The first question is whether copies can be shared.

### Where the copies arise

The linker script places the small header used to find unwind information in a read-only segment. It then aligns the output, emits the writable parent capability field and assigns the main unwind data to the writable segment. The loader acts on this enclosing segment even though the individual unwind section lacks the writable flag.

```text
Executable ROM object
    read-only segment
        machine code, constants, .eh_frame_hdr
    writable segment
        .root_cap       per-process capability parameters
        .eh_frame       unwind rules
        .gcc_except_table
        .data.rel.ro    data affected by relocation
        mutable state and zero-initialized storage
```

Relocation records identify destinations that a loader may have to modify when resolving references. Our release scan found zero dynamic relocation targets inside the two exception sections. Their combined extent across six views and eight workers is 66.215 MiB. The nearby `.data.rel.ro` section represents another 18.816 MiB and does contain thousands of targets per Blink image. The distinction matters because moving bytes into an immutable segment requires a justification for each section.

A narrow experiment would move the two exception sections across the writable boundary while preserving the parent capability location and registration symbols. It would inspect the resulting program headers, check throw and catch paths across libraries and rerun the desktop. The 66.2 MiB figure is an estimate of duplicated extent before that experiment. It is absent from the savings credited to sparse backing.

## 7. A repeated charge of almost 32 MiB

The eight workers divide into two groups differing by only 140 KiB. The six application workers each reported 33,431,552 bytes. The indexer and vault each reported 33,288,192 bytes. The worker executable has a writable segment of 1,238,596 bytes. Even after rounding, the worker's own writable program segment explains only a small fraction of the observed charge. The worker target also uses the standalone, jitless V8 configuration. The earlier Blink code-range result gives us no reason to assume a 64 MiB executable interval here.

A useful measurement at this point is a sequence of observations in one protection domain. Start with the first accessible entry in the runtime. Record each transition through platform initialization, isolate creation, context construction and user code evaluation. At every stage pair the operating-system charge with the engine's heap statistics. An isolate owns V8 execution state. A context supplies the JavaScript global environment within that isolate. They are separate allocations with different lifetimes.

```text
previous = read_child_charge()
for phase in initialization_order:
    run(phase)
    current = read_child_charge()
    record(phase, current, current - previous)
    previous = current
```

The entry observation includes loader activity. To separate this cost, measure before isolate creation and compare with a minimal process. The packaged libc uses jemalloc. Its free lists and retained extents can allow subsequent malloc calls to reuse backing. Test ordinary free and whole-range munmap separately. Comparing allocated, active, mapped and retained bytes with PD usage identifies which changes actually reach the child account.

## 8. Reproducing the first pass

The source checkout used for the experiment was `/home/manuel/code/others/sculpt-lab/source`. The research checkout was `/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4`. Its GENODE-052 ticket stores the design, measurement scripts, public exports and implementation diary. The following commands use the [public laboratory repository at b3170bb](https://github.com/wesen/sculpt-lab/tree/b3170bb). The first two operate on published evidence and require no VM.

```bash
ticket=$(echo ttmp/2026/12/19/GENODE-052--*)
python3 -B "$ticket/scripts/13-verify.py"
python3 -B "$ticket/scripts/17-export-stacks.py" deep52
```

To repeat the binary inspection, work in the prepared Genode source checkout and set `ticket` to the absolute ticket path. Use the ordinary staged executables. A build with probes may contain different section sizes.

```bash
python3 -B "$ticket/scripts/21-writable-elf.py"
for app in blink_window js_service; do
    image="depot/lab/bin/x86_64/$app/local/$app"
    readelf -lW "$image"
    readelf --debug-dump=frames "$image" |
        awk '$4=="CIE" {c++} $4=="FDE" {f++} END {print c,f}'
done
```

The [sparse-memory experiment](https://github.com/wesen/sculpt-lab/blob/b3170bb/guides/52-results.md) documents the control and stress boots. The [allocation-stack guide](https://github.com/wesen/sculpt-lab/blob/b3170bb/guides/52-stacks.md) contains the source graph and offline viewer procedure. The lab's [executable memory](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/sparse-code) and [call-site](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/allocation-stacks) boards present the corresponding data.

For the loader, inspect [the dynamic linker script](https://github.com/wesen/genode-sculpt/blob/5b671e3/repos/base/src/ld/genode_dyn.ld) beside [the loader's segment handling](https://github.com/wesen/genode-sculpt/blob/5b671e3/repos/base/src/lib/ldso/include/file.h). For allocation lifetimes, compare [the libc mapping entry point](https://github.com/wesen/genode-sculpt/blob/5b671e3/repos/libports/src/lib/libc/file_operations.cc) with [the underlying range allocator](https://github.com/wesen/genode-sculpt/blob/5b671e3/repos/libports/src/lib/libc/libc_mem_alloc.cc).

## 9. What would constitute an explanation?

A useful account of the desktop should be able to answer two questions about every large component of its memory use. Which process or service paid for the backing? What operation keeps it alive? The first question identifies where to measure a saving. The second tells us what would have to change for that saving to occur.

Three numerical results from this pass have different meanings. The 376.45 MiB reduction came from a measured change to the allocator. The 66.2 MiB exception metadata estimate came from inspecting the release file layout. The 102.59 MiB of file requests came from observing calls. Treating all three as savings and subtracting them from the current desktop total would count one optimization twice, assume success for a second and ignore sharing in the third.

The next measurement should start with a worker before it executes application code. The indexer and vault give us two independent observations of the same baseline. An explanation that accounts for both of them and predicts the change after adding a graphical application will be more useful than a lower total whose cause remains unknown.

The [second investigation](ARTICLE%20-%20GENODE-053%20-%20Reducing%20the%20memory%20cost%20of%20a%20six-window%20Sculpt%20desktop.md) measures the pre-isolate startup cost, moves the exception tables and tests selective and direct presentation in separate builds.
