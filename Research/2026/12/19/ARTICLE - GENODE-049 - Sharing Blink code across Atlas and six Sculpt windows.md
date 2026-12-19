---
title: "Sharing Blink code across Atlas and six Sculpt windows"
created: 2026-12-19
type: article
status: active
tags: [article, genode, sculpt, v8, blink, relay]
tickets: [GENODE-049]
---

# Sharing Blink code across Atlas and six Sculpt windows

Opening a second HTML window raises two different memory questions. How many bytes did its process allocate? How many additional bytes did the whole machine have to keep resident? A program that maps an executable already in memory can allocate a substantial private heap without needing another copy of its instructions. The distinction determines where a change to the program can save memory.

I investigated these questions in Sculpt Lab, an experimental Genode desktop. The desktop shell, Atlas, uses Chromium's Blink engine to render HTML. Six applications each run a separate Blink process for their view. Eight workers run JavaScript in standalone V8 processes. The workers include a credential vault and an indexer that do not have windows. The shell and applications run on Genode's base-hw kernel in a two-processor KVM guest.

The decisive observation came from a small change to the guest's executable cache. All six application windows already obtained the same memory object. Atlas obtained a different one. Both executables linked the same Blink archive. Combining those two link targets eliminated **135,210,864 bytes** of executable file content from the active cache. Each process still has an independent address space. Each application still needs private memory for its state, and a slow operation in Desktop Notes remains visible after the change.

![Relay behind Desktop Notes, Tasks, Files, Notebook and the Monitor window](_assets/genode-049-desktop.png)

*Figure 1. The running guest. Monitor lists 14 children of Fleet. It includes six pairs of workers and views and two workers without views. Atlas, the native Sketch client, the manager, Records and the executable cache belong to the outer system and are absent from this list.*

## 1. Where the browser engine runs

The term “browser process” can refer to several different programs in this project. This experiment concerns the Blink document host used for packaged applications. It links rendering code built from Chromium sources and executes local HTML, CSS and JavaScript. There is no Qt layer in these windows. The earlier full Chromium browser for visiting arbitrary websites is a separate program. Results about this document host do not establish how the full browser allocates memory.

Relay and Desktop Notes are ports of Slop Computer applications. Relay has a graphical chat interface, a worker that manages application state and a connection to a model service. Desktop Notes has an editor, an actor that implements note operations and a persistent store. Their roles are useful for measurement because they exercise different operations using much of the same engine code. In these experiments Relay used synthetic responses from a fixture. No model service contributed inference latency.

A Fleet package is an application description. The manager reads the description and generates a configuration for Genode's init component. Init starts the processes and connects their services. A capability grants a particular process the right to use a particular service object. The connections between components determine which operations an application can perform.

```mermaid
flowchart TB
  M[Manager] -->|configuration| I[Fleet init]
  I -->|state report| M
  I --> R[Relay worker]
  I --> RU[Relay view]
  I --> N[Notes worker]
  I --> NU[Notes view]
  RU -->|Report call| R
  NU -->|Report call| N
  R -->|private records| DB[Records and SQLite]
  N -->|private records| DB
  RU -->|Gui| WM[Window manager]
  NU -->|Gui| WM
  A[Atlas shell] -->|layout and decorations| WM
```

Figure 2 shows a subset of the graph. A view has a Gui connection and an application-specific call route. It cannot use another application's worker simply by choosing that application's name in a message. Atlas has a different set of routes. Its HTML can control the placement of native views without receiving a copy of each application's framebuffer.

The binary names in the generated graph describe executable files. The child names describe instances. For example, the worker `desktop_notes` runs `js_service` and its view `desktop_notes_ui` runs `blink_window`. The manager also supplies a running instance number, or epoch. An instance ceases to exist when the manager retires it. Starting the same package a second time creates another epoch even when the installed package version stays constant.

This distinction becomes important in an experiment that stops Tasks and starts it again. A table keyed only by application name can put the first instance's launch time next to the second one's resource use. The SQLite extension retains both epochs and attaches current memory to the matching version of the active child.

## 2. Read an executable in three different ways

Consider the original file `blink_window`. The depot contains 135,300,976 bytes for this executable. Here are three quantities that a memory investigation can obtain from it.

1. The **file size** measures the storage containing the executable and data required to load it.
2. The **segment sizes** describe the virtual memory mappings the loader creates for a process.
3. The **incremental resident memory** measures how much additional physical memory is resident after another process begins using those mappings and running application code.

The quantities differ even for a process that has yet to execute its first JavaScript statement. An ELF file can describe a writable segment whose in-memory size exceeds the number of bytes stored in the file. The loader must initialize the extra region. Conversely a large executable segment can be mapped into multiple processes using one backing object.

I examined the headers with the following command in the prepared Genode checkout.

```bash
readelf -lW depot/lab/bin/x86_64/blink_window/local/blink_window
```

The first loadable segment of the original client has the read and execute flags and a memory size of `0x73f3bcc`. The second has the read and write flags and a memory size of `0x1238ae4`. The V8 worker has a smaller pair. The changed binary adds the native Atlas implementation to the application executable.

| Link product | Executable segment, bytes | Writable segment, bytes | File, bytes |
|---|---:|---:|---:|
| Original document host | 121,584,588 | 19,106,532 | 135,300,976 |
| Standalone V8 worker | 13,358,096 | 1,238,596 | 14,571,376 |
| Combined document host | 121,651,588 | 19,121,188 | 135,378,800 |

These are program header sizes before page rounding. They do not include dynamic allocations, GUI surfaces, thread stacks or mappings supplied by other components. A disk image also includes libraries, raw resources and free space. Neither the image's logical size nor the file size is a measure of the renderer heap.

### 2.1 How Genode supplies the bytes

Genode calls a region of memory that a component can map a *dataspace*. A ROM session supplies a capability for readable content. The server `cached_fs_rom` opens the file when a requested path is absent from its cache. It allocates a RAM dataspace, transfers the file contents and seals the object. A session for the same path can refer to that existing object. The server holds references while clients use it and can evict unused objects when it needs resources.

The dynamic loader implements two relevant operations in `repos/base/src/lib/ldso/include/file.h`. It can attach a read-only segment from the ROM dataspace with an offset. For a writable segment it allocates private RAM and initializes it from the file. The following pseudocode omits the loader's page alignment, address selection and relocation details.

```text
image = request_rom(resolved_binary_path)
for segment in image.loadable_segments:
    if segment.writable:
        block = allocate_ram(segment.memory_size)
        initialize_from_image(block, image, segment)
        attach_private(block, segment.address)
    else:
        attach_rom(image, segment.offset,
                   segment.address, segment.memory_size)
```

A read-only executable mapping can therefore refer to the same bytes in multiple processes. Two instances can also hold different values of a writable static variable at the same virtual address. Each process has its own page tables and memory mappings. The two properties are compatible.

### 2.2 A measurement at the allocation site

Reading the loader establishes what sharing is possible. Determining which deployed sessions receive the same object requires an observation at the server. Comparing virtual addresses in the clients is insufficient. The same address can refer to different memory in different address spaces. A client's local capability number is also meaningful only in the context of that client's capability space.

I modified a private diagnostic build of `Cached_fs_rom::Cached_rom`. Each newly allocated cache entry received an increasing sequence number. When `dataspace()` returned a sealed object it recorded that number, the path, file size and current reference count. The identifier is meaningful inside one server instance during one run. The normal build omits this logging.

```text
ROMUSE object=5 bytes=135378800 refs=1
    path=/lab/bin/x86_64/blink_window/local/blink_window
ROMUSE object=5 bytes=135378800 refs=2
    path=/lab/bin/x86_64/blink_window/local/blink_window
```

The two entries above are wrapped for publication. The first occurred before the shell reported readiness. The next followed Relay's launch. Four other applications and Monitor subsequently acquired the same object. A separate observation of the file transfer distinguishes a cache hit from a second fill. Repeated calls to retrieve a dataspace can generate multiple log lines for one session. Counting the lines as allocated objects would therefore overestimate memory.

## 3. The redundant link and the change that removed it

In the first diagnostic boot, `desk49`, the server named `init -> runtime -> depot_rom` returned three relevant objects. In the second successful diagnostic boot, `cache49`, it returned two. The table reports the largest reference count observed for each object, including references outside the Fleet graph.

| Boot | File | Object | Bytes | Peak references |
|---|---|---:|---:|---:|
| Original | desktop_shell | 5 | 135,288,688 | 1 |
| Original | blink_window | 41 | 135,300,976 | 6 |
| Original | js_service | 3 | 14,571,376 | 9 |
| Combined | blink_window | 5 | 135,378,800 | 7 |
| Combined | js_service | 3 | 14,571,376 | 9 |

The occurrence of object 5 in both boots is incidental. The evidence within the second boot is the stable identity of the object as its references rise. Nine service references are consistent with the eight Fleet workers and the manager outside Fleet. The most direct evidence about the number of children comes from the init report.

Before the change the Atlas build and application build both contained `libdocument.a`. A static archive contributes native code to each linked executable. Genode's cache looks up a file by its path. It has no reason to infer that parts of two linked files have the same origin. A common archive at link time does not give those files a common runtime identity.

I moved the Atlas implementation to `blink/src/app/blink_window/atlas.cc` and retained a single `Libc::Component::construct`. The shell package selects the Atlas branch with `atlas: yes` in its configuration. Fleet clients still read their own document and application role. Each process enters the component constructor independently.

```text
Atlas package (atlas: yes) -----+
                                |   same executable path
Relay package ------------------+--> blink_window ROM
                                |
Desktop Notes package ----------+
         |               |               |
      own heap        own heap        own heap
```

The authority for layout remains in the window manager's routes for the shell. The new executable contains the code for both branches, so code presence cannot serve as the authorization check. A window with ordinary Gui rights still lacks the shell's layout connections. This is a property of the deployment graph and was reviewed separately from the screenshots of successful rendering.

Two alternative designs require more changes. Extracting a shared Blink library would involve its exported interface and relocation model. Here both executables already used the same static document API and differed principally in the component entry code. Running all documents in one process would change the lifetime and fault isolation of the applications. The common executable preserves the process graph and uses the loader's existing sharing mechanism.

The consolidation also selects the window host's existing sparse PartitionAlloc backing policy for Atlas. The old shell compiled with the whole-superpage setting. This is a potential contributor to the resident memory difference. The change in the executable file total can be calculated independently of that allocator policy.

```text
135,288,688 + 135,300,976 = 270,589,664 bytes before
                           135,378,800 bytes after
                           135,210,864 bytes removed
```

The result is 128.95 MiB of file content. The executable used by standalone V8 remains a separate file. The experiment establishes sharing among its users, and sharing among all seven Blink users. It does not make V8 embedded in Blink refer to the standalone worker's V8 code. Neither the object trace nor the RAM counters quantify that cross-binary overlap.

## 4. Recording the desktop as it changes

The project's existing recorder launches QEMU, timestamps serial lines, reads Linux process counters and collects per-vCPU KVM statistics over QMP, the QEMU Machine Protocol. Its SQLite database contains an ordered sequence of events and separate time series for the host, workload pressure and virtualization. The earlier console extracted memory from a manager that reported two fixed applications. The Fleet version needed to distinguish any number of workers, windows and restarts.

I kept the original database. The serial decoder now accepts an observer that receives the inserted event identifier, the elapsed microseconds and the normalized line. The Fleet observer adds typed rows for manager events, window frames and executable object observations. Raw events remain available for investigation. The additional tables only exist when the recorder selects Fleet mode.

```mermaid
flowchart LR
  G[Guest serial] --> E[events and metrics]
  E --> F[fleet_events]
  E --> C[fleet_rom]
  Q[QMP] --> K[kvm and block_reads]
  P[Linux counters] --> H[host and pressure]
  S[Studio inspect] --> I[fleet_samples and fleet_children]
  U[Input and captures] --> O[fleet_actions]
  F --> L[fleet_launch]
  I --> V[fleet_latest]
  L --> D[Observatory]
  V --> D
  O --> D
  C --> D
  K --> D
  H --> D
```

Figure 3 shows the principal data paths. The serial observer records a management event when it sees a recognized message from the manager's exact component path. A start or restart establishes the current epoch. A retirement ends it. A ready message carries its own epoch. Frame telemetry lacks that field, so the observer looks up the currently active instance for the UI name. The replay waits for Tasks to disappear from the state report before relaunching it. If development workloads replace views without waiting, an old view's delayed frame could be ambiguous. Adding the epoch to the view's own presentation records would remove that inference.

The data model keeps each event relative to the recording origin. The following query returns one row per instance. A headless service has an empty frame column. An unfinished start retains an empty worker column.

```sql
SELECT app, epoch,
       round(start_us / 1e6, 3) AS launch_s,
       round(worker_us / 1000.0, 1) AS worker_ms,
       round(frame_us / 1000.0, 1) AS frame_ms,
       round(app_us / 1000.0, 1) AS app_ms
FROM fleet_launch
ORDER BY start_us;
```

For example, in `cache49`, Relay started 20.398 seconds into the recording. Its worker became ready 642 ms later. The first presentation took 1,013 ms from start, and the application's own ready signal took 1,187 ms. The user-visible wait depends on what the user wants to do. A first paint can still contain a loading state. The ready marker tells us that a particular initialization path completed. A successful interaction provides stronger evidence for that particular operation.

### 4.1 Snapshot consistency

The manager's `inspect` reply contains a single report covering the children of the inner init. The recorder requests this report once at each sampled transition, extracts only the child identifiers and numeric resource fields, and inserts the complete sample in one transaction. It records both the beginning and the end of the request. The state that produced the report may precede that interval because init publishes changes asynchronously.

The current view selects the most recent sample as a whole. Independently selecting the last value of each child would retain stopped instances. In the test, the sample taken after stopping Tasks contains neither `tasks` nor `tasks_ui`. The next sample contains the replacement processes with a new epoch. The console can still display the retired row without attaching the replacement's memory to it.

The resource report distinguishes assigned budget, quota, usage and availability. The table uses the field named `used`. The parser expands suffixes such as `K` and `M` in powers of 1024. Capability use is the number of occupied entries, a different resource from bytes. A window can exhaust its capability budget while still having enough RAM.

![A Fleet launch table, the two Tasks epochs, observed input intervals, code objects and host activity](_assets/genode-049-dashboard.png)

*Figure 4. Observatory displaying the completed diagnostic recording. The top row shows time since recorder start. The application table shows elapsed time from each manager start. Workers and views have separate RAM columns. The arrows lead to serial events at the selected time. The component section below the plots uses the latest report.*

### 4.2 Recording without confusing clock domains

The recorder subtracts one host monotonic origin from serial reception times, host samples and input observations. The guest has its own counters for sections of the paint routine and the cache fill. A duration in guest ticks can be divided by the total ticks of the same operation. Subtracting those ticks from the host timestamp of a received line has no defined meaning here.

The distinction matters when a producer is busy. A serial line can arrive after the underlying work has completed. A quiet period in the log can also be an intentional wait. The experiment holds the guest idle for ten seconds after selected transitions. This spans about ten host sampling periods and forty periods of a 250 ms application timer. In Figure 4 some of the longest gaps correspond to those waits. Looking for a slow service solely by sorting the gaps would misclassify the workload itself.

The capture process also needs observation. One attempt, `trace49`, lost its sampler and then its serial writer when SQLite reported a locked database during a concurrent image build. SQLite's consistency check subsequently passed. That result says little about how long a particular writer held a transaction. I aligned the writers' synchronous settings, used the existing operator deadline as the busy timeout and separated image packing from the measured replays. The revised sequence completed. The failed run is excluded, and the underlying cause of the earlier contention remains uncertain.

## 5. A controlled comparison with separate processes

I used two diagnostic boots to establish the identity of the cache objects. The original diagnostic boot included an interactive pause to calibrate input coordinates. I used four separate boots of the uninstrumented releases for the comparison below. Each started with a fresh writable disk overlay, two virtual CPUs, 12,288 MiB of guest RAM with a demand-backed memfd, a 1920 × 1080 virtual display and the same fixture provider. The deployment uses the lab's source-built Blink document engine and standalone V8. This change relinked the prepared engine archive and rebuilt the package. It did not recompile the entire Chromium tree.

The sequence first installs packages and starts the vault. The operator bridge then provides a synthetic model. Relay opens, followed by Desktop Notes. The driver enters a character and submits the note. Tasks and Files start next. Files requires Notebook, and Notebook requires Indexer. Finally Monitor starts, the driver records the full desktop, then stops and starts Tasks. This ordering supplies a comparison between the first application to require Blink and later clients that use an existing mapping.

| Run | Link layout | Atlas first frame, s | Relay first frame, s | Relay ready, s | Notes first frame, s |
|---|---|---:|---:|---:|---:|
| before49 | Separate | 8.103 | 1.514 | 1.671 | 0.850 |
| shared49 | Combined | 7.377 | 0.903 | 1.047 | 0.773 |
| again49 | Separate | 9.708 | 1.380 | 1.581 | 0.770 |
| repeat49 | Combined | 6.422 | 0.909 | 1.082 | 0.754 |

Atlas time begins at the recorder origin immediately before launching QEMU. It includes firmware and boot. The observation ends with Atlas reporting its first frame, which can occur while the Sculpt management overlay still covers the desktop. The replay dismisses that overlay with F12. The application columns instead begin at the manager's launch message. They exclude the intentional idle periods and package installation.

Relay's mean time to first presentation fell from 1.447 to 0.906 seconds. Its mean application-ready time fell from 1.626 to 1.065 seconds. The diagnostic trace explains a mechanism for both changes. In the original layout Relay triggers a new large file transfer. In the combined layout Atlas has already populated that cache entry. Notes follows Relay in both versions and has no such transfer to eliminate.

Two repetitions per layout cannot establish a latency distribution. One original boot took 2.851 seconds just to reach Genode init, compared with 1.834 to 1.927 seconds in the other three. That variation occurred before the application code ran. The Atlas timing difference therefore includes unrelated boot variability. The exact file identity, the disk counters and the smaller change for subsequent applications make a stronger case for the executable change than the boot numbers alone.

### 5.1 Measuring three different kinds of memory

For the next table I sampled the QEMU process while all six Fleet views and eight workers were present. Each RSS value is the mean of the host samples during that idle interval. The Fleet column comes from the immediately following complete child report. The drive column is the largest cumulative guest drive read counter in the recording. It measures bytes requested through QEMU's block layer. Linux may serve some requests from its page cache.

| Run | Guest drive reads, bytes | QEMU RSS, MiB | Fleet used, MiB | Used caps | Busy cores |
|---|---:|---:|---:|---:|---:|
| before49 | 365,257,728 | 2,096.19 | 1,102.88 | 1,558 | 0.163 |
| shared49 | 229,901,312 | 1,962.75 | 1,102.16 | 1,554 | 0.198 |
| again49 | 365,253,632 | 2,093.15 | 1,102.63 | 1,556 | 0.181 |
| repeat49 | 229,905,408 | 1,954.38 | 1,092.23 | 1,541 | 0.181 |

Drive reads fell by 129.09 and 129.08 MiB in the two comparisons. These amounts are close to the 128.95 MiB reduction derived from the file sizes. Guest filesystem layout and metadata also affect block reads. The QEMU process was smaller by 133.44 and 138.77 MiB, a mean difference of 136.11 MiB. RSS includes the virtual machine and host-side QEMU allocations. It cannot be decomposed into specific guest pages using this counter alone.

Fleet's own charged memory changed much less. The first difference is 0.72 MiB, and the second is 10.40 MiB. The cache server belongs to the outer deployment and its backing is absent from the inner init's list of children. Reducing that server's memory therefore need not reduce the RAM usage of a particular application. This is the practical reason to preserve all three columns.

The following breakdown uses the diagnostic run in Figure 1. The values are concurrent observations from the `full` report, taken before stopping Tasks. The two workers without views have an empty view column.

| Application | Worker MiB | View MiB | Combined capabilities |
|---|---:|---:|---:|
| Relay | 31.88 | 153.18 | 269 |
| Desktop Notes | 31.88 | 119.62 | 201 |
| Tasks | 31.88 | 140.60 | 228 |
| Files | 31.88 | 140.48 | 228 |
| Notebook | 31.88 | 145.86 | 234 |
| Monitor | 31.88 | 150.00 | 251 |
| Indexer | 31.75 | — | 71 |
| Vault | 31.75 | — | 70 |

The large individual view charges remain. A separate worker typically used about 32 MiB. The Notes view used about 120 MiB, and Relay's view used about 153 MiB. These figures are reported resource consumption within a protection domain. A virtual reservation, a committed heap page, a native graphics buffer and a V8 object retained after garbage collection answer different questions. None of the figures purports to be a JavaScript heap census.

### 5.2 CPU at idle

QEMU runs guest instructions and also spends time emulating devices, processing I/O and servicing the machine. The existing sampler reads Linux process counters. It subtracts guest time from the recorded user counter before storing it. For two consecutive measurements the average number of busy logical cores is

```text
(delta user_s + delta system_s + delta guest_s)
    / elapsed wall seconds
```

A result of 0.18 means about 180 milliseconds of CPU time per elapsed second. It excludes the separate Node fixture, the Python recorder and the dashboard browser. All four runs report zero additional host swap-out pages during the sampled interval. The backup-service counter was unavailable. A missing reading does not establish that the service was idle. The recorded whole-host CPU pressure fraction ranged from 0.562 to 0.972 percent.

There is no consistent steady-state CPU improvement. The desktop still schedules periodic work. The native HTML clients call the paint path on their timer because a document timer can change page content without a worker response. The paint routine can find no changed rows after doing substantial work. The presentation messages sample the first twelve calls. Those messages cannot establish a full-run repaint rate.

## 6. Input measured at the virtual display

A process can be ready and still take a long time to show the result of an operation. The replay uses two actions in Desktop Notes that have distinct visual results. First it focuses the empty editor and sends the key `x`. Then it clicks **Add note**. The first action removes placeholder text. The second replaces the empty-list message with a note card and eventually changes the Atlas badge.

![The note containing x and the updated Quick note count in Atlas](_assets/genode-049-notes.png)

*Figure 5. The application after the pointer action. The test used a fresh disk and a synthetic character. The card and badge are independently visible. The timed region observes the list change, so the badge update is outside the measured endpoint.*

The controller uses the QEMU monitor to take two matching screenshots before each action. It observes a rectangle that excludes the caret and mouse pointer. It records the host time immediately before injection. It then retrieves successive framebuffers, comparing only that rectangle. The lower bound is the start of the last capture still showing the old region. The upper bound is the end of the first capture that shows the change. This gives an observation interval for a persistent visual transition. It includes the monitor path and image transfer.

| Run | Key to placeholder change, ms | Submit to list change, ms |
|---|---:|---:|
| before49 | 114–137 | 496–519 |
| shared49 | 64–86 | 416–442 |
| again49 | 34–56 | 501–534 |
| repeat49 | 23–53 | 516–551 |

The lower bound for the second combined submission exceeded half a second. Removing an executable transfer at startup cannot explain or repair that steady-state pause. A click can involve input dispatch, page code, a worker request, a database operation, response delivery and another paint. The next useful measurement carries an operation identifier through those stages. The existing timer period is a candidate for inspection. The duration alone cannot identify how many timer cycles a particular operation waited.

## 7. What remains in executable delivery

The combined executable must still be fetched once. The cache probe also records time spent waiting for file transfer acknowledgements, copying received data, maintaining cache coherence and sealing the object. The diagnostic run `cache49` recorded 5,146,385,177 acknowledgement ticks out of 5,247,821,429 total fill ticks. This is 98.1 percent of the fill interval. The measured copy accounts for roughly 1.9 percent. Allocation before the fill and application initialization after it have their own intervals.

An acknowledgement interval begins when the cache submits a packet and ends when the handler processes the response. It includes queuing, actual filesystem work, possible block I/O and scheduling. A large value cannot distinguish those cases. It also cannot be equated with physical disk time on the host. The original performance investigation, GENODE-017, still needs a packet identity at the filesystem server and its response boundary. The deployment measured here is the current Fleet desktop. It leaves the older full-browser workload and the seL4 control experiments open.

## 8. Reproducing and reviewing the result

The [public experiment at revision 7825429](https://github.com/wesen/sculpt-lab/tree/7825429) contains the source overlay, guide and reviewed measurements. The overlay reproduced the pinned Genode tree with the repository's apply check. The following three parts can be examined independently.

- [Blink entry point and Atlas implementation](https://github.com/wesen/sculpt-lab/tree/7825429/genode/repos/gems/experiments/blink/src/app/blink_window) show how the same program constructs different application objects. The [shell stage script](https://github.com/wesen/sculpt-lab/blob/7825429/genode/repos/gems/experiments/desktop_shell/stage) selects the package role and preserves the shell's routes.
- The [Fleet recorder](https://github.com/wesen/sculpt-lab/blob/7825429/ttmp/2026/12/17/GENODE-010--integrated-browsing-and-service-recovery/scripts/10-serial/fleet_db.py) defines the instance and child views. The [Observatory console](https://github.com/wesen/sculpt-lab/tree/7825429/ttmp/2026/12/18/GENODE-013--whole-system-profiling-for-sculpt-on-sel4-and-qemu/scripts/console) implements the read API and interactive display. The [ROM probe](https://github.com/wesen/sculpt-lab/blob/7825429/ttmp/2026/12/18/GENODE-017--desktop-startup-and-interactive-performance/scripts/02-trace.sh) generates the diagnostic server in an isolated build directory.
- The [replay scripts](https://github.com/wesen/sculpt-lab/tree/7825429/ttmp/2026/12/19/GENODE-049--profiling-fleet-applications-with-the-sqlite-observability-console/scripts) and [seven CSV extracts](https://github.com/wesen/sculpt-lab/tree/7825429/ttmp/2026/12/19/GENODE-049--profiling-fleet-applications-with-the-sqlite-observability-console/sources) retain the measured input brackets, application epochs, component snapshots, host samples by phase, cache references, fill counters and image digests. The original databases, local disks and raw logs stay on the experiment machine.

For a reader with just the published data, start with `backing.csv`. Group rows by run, server and object. Check the file path and the largest reference count in each group. Then compare `runs.csv` with the `idle_monitor` rows in `idle.csv`. To reconstruct the per-child table, select the `full` sample from `children.csv` before adding any worker and view values. Adding rows from multiple snapshots would count the same allocations several times.

For an engineer with a prepared Genode checkout and release inputs, the replay begins in the Genode root. Set `tickets` to the research repository's `ttmp/2026/12` directory. The existing build needs the Genode cross toolchain, staged application packages, a built Blink archive, the Studio tools and a Node installation capable of running the fixture bridge. Use a fresh run name. The example assumes an existing combined image and writes a new overlay.

```bash
perf=$(echo "$tickets"/19/GENODE-049--*)
console=$(echo "$tickets"/18/GENODE-013--*/scripts/console)
python3 -B "$perf/scripts/02-test.py"
tmux new-session -d -s fleet-replay -c "$PWD" -- \
    python3 -Bu "$perf/scripts/01-replay.py" review49 \
    "$perf/sources/local/shared.img"
```

Build the console with `pnpm run build` in its directory and run `python3 -B server.py --port 8749` there under tmux. It reads the recorder's files while the guest runs. The graphical panel polls for state. Memory observations occur at controlled transitions, so the timestamp of the latest report matters. Open the application row to compare the start event with the logs. The browser test exercised the new table, event navigation, narrow-screen layout and a recording made before Fleet existed.

The most consequential result is the location of the saved memory. The change removed one large executable from the server that supplies programs to the desktop. It preserved the independent processes that implement applications. The next measurements should distinguish the private allocations inside those processes and the scheduling delays between an input, a durable operation and its visible result.
