---
title: "What a V8 worker pays for its allocator"
created: 2026-12-19
type: article
repo: /home/manuel/code/others/sculpt-lab/source
status: active
tags: [article, genode, sculpt, memory, v8, performance]
tickets: [GENODE-054]
---

# What a V8 worker pays for its allocator

The Vault service on our Sculpt desktop answered a request while using 15,609,856 bytes of RAM. We changed the allocator in its C library and repeated the request. The service answered it using 5,890,048 bytes. The difference was 9,719,808 bytes. When we subtracted the two measurements for Tasks, we obtained the same number, down to the last byte. So did every other worker.

A common cost across eight services suggests a useful experiment. Start measuring before V8 creates an isolate. Follow the process through its first context, the compilation of its bootstrap code and the arrival of the application. At what step do the two implementations begin to differ?

> [!summary]
> The difference already exceeded 10 MiB at component entry. Some of it disappeared as the worker started allocating useful data. At the full desktop checkpoint, changing the allocator saved 74.16 MiB across eight workers. In four timing trials, the two slab workers reached readiness later. Their steady-state response times overlapped those of the original workers.

![Six applications running with the alternative allocator in the workers. The graphical processes still use jemalloc.](_assets/genode-054-desktop.png)

## 1. Define the process being measured

A Fleet application can have two independently scheduled components. One executes the service logic in a standalone V8 isolate. An isolate contains the engine state associated with a JavaScript runtime, including its managed heap. The other component hosts a Blink document, runs the JavaScript associated with the interface and presents pixels to the desktop. Each component has a Genode protection domain. Among other responsibilities, the domain accounts for memory and capabilities charged to the component.

The desktop in this experiment runs Relay, Desktop Notes, Tasks, Notebook, Files and Monitor. Each has a worker and a graphical component. Two additional workers provide credential storage and background indexing. Together they give us eight worker accounts and six window accounts.

The Fleet manager runs separately. It selects a package for each launch, generates an init configuration and routes requests for named services. One of these services is ROM. A ROM session lets a component obtain a read-only data object by name. Executables, shared libraries, scripts and configuration files can all be supplied this way.

These details determine the meaning of the word *memory*. We measure each child's used RAM from its protection-domain report. This includes memory the loader and runtime allocated on the child's behalf. It excludes the cost of a file held by a different component and shared with the child. It also differs from the amount of RAM the host operating system currently attributes to QEMU.

In the [previous experiment](ARTICLE%20-%20GENODE-053%20-%20Reducing%20the%20memory%20cost%20of%20a%20six-window%20Sculpt%20desktop.md) a minimal base component consumed 413,696 bytes at entry. A control linked with libc, libm and the standard C++ library used 12,697,600 bytes. The control had no JavaScript engine. A worker with V8 linked in used 13,099,008 bytes at the same stage. Those observations suggested that much of the apparent cost of running JavaScript belonged to the native runtime. The library control changed several dependencies together. It could identify a promising place to investigate, but could not tell us what replacing one subsystem would save.

## 2. Follow three kinds of allocation

Consider a worker that receives a JSON message, constructs a JavaScript object and produces a binary response. There may be several allocators involved even if the whole operation is expressed in a few lines of JavaScript.

An ordinary object occupies space within a V8-managed heap. V8 allocates many objects from a previously acquired region. For a common small-object allocation it can advance a position within that region. The engine may collect dead objects or acquire more pages when it runs out of suitable space. The operating system need not observe each object allocation.

The native code that implements the service also needs storage. A C++ string created while receiving a message may need to grow. The runtime may construct transient arrays or bookkeeping structures. Requests that reach the C allocation functions use whichever implementation the deployed libc supplies.

A third category is binary data. An ArrayBuffer can own a backing store outside the ordinary V8 heap. In the standalone build examined here, the embedder creates the default ArrayBuffer allocator. With the V8 sandbox disabled, this implementation can call the base allocation functions for zeroed, uninitialized and resized storage. A worker that repeatedly constructs large binary buffers may exercise the general-purpose allocator substantially more than a worker whose live data consists primarily of ordinary objects.

```mermaid
flowchart TD
    A[Worker receives a request] --> B[Objects in the JS heap]
    A --> C[Native strings and runtime data]
    A --> D[External ArrayBuffer storage]
    B --> E[V8 heap allocation]
    E -->|When more pages are required| F[V8 page allocator]
    F --> G[Genode port of anonymous mmap]
    C --> H[C allocation functions]
    D -->|Default allocator in this build| H
    H --> I{Worker libc variant}
    I --> J[jemalloc]
    I --> K[Genode slab allocator and backing heap]
    J --> G
    G --> L[Genode RAM dataspaces and mappings]
    K --> L
```

The diagram omits transfers that simply reuse an existing allocation. A line ending at the operating system indicates a path by which additional capacity can be acquired. It does not imply one operating-system call per request.

For the worker image, follow `Engine::Engine` in `repos/gems/experiments/js_services/src/app/js_service/main.cc`. The embedder requests single-threaded execution, initializes a platform, registers the mapped ICU data and creates an isolate. In the built engine tree, `v8/src/base/page-allocator.cc` delegates page allocation to the platform. The Genode branch in `v8/src/base/platform/platform-posix.cc` uses the configured mapping alignment. This is important because an aligned allocation implemented by unmapping arbitrary pieces of a larger range would have different requirements from the whole-mapping interface of the deployed libc.

A larger JavaScript heap can make V8's collector and page management more important while leaving the number of calls to malloc nearly unchanged. Conversely, code with little live JavaScript state can place heavy demands on native allocation. The ratio depends on which of these paths the program exercises.

## 3. Account for the cost before changing the implementation

A dynamic library can have shared executable instructions and private writable data. The loader obtains a writable mapping for the latter. A large zero-initialized variable can increase the amount of private RAM even when the library file contains few bytes describing that variable.

The packaged x86-64 libc exposed a symbol named `je_extents_rtree`. Its size was 0x200050, or 2,097,232 bytes. It was in the zero-initialized part of the writable segment. This radix tree is part of jemalloc's metadata for looking up the extents associated with addresses. The process incurs the writable segment cost even if the application uses only a small fraction of the entries.

We also had two counters from an earlier diagnostic run. For the Vault worker, jemalloc reported 7,766,016 mapped bytes and 622,592 retained bytes. Their sum was exactly 8,388,608 bytes. The trace from Genode core included two requests for 2 MiB and one for 4 MiB. The numerical agreement is useful evidence. The two records did not have a common allocation identifier, so we cannot assign each individual grant to a particular jemalloc call from that evidence alone.

These facts suggest two ways to reduce the initial charge. A different implementation could have a smaller static metadata requirement. It could also obtain capacity in smaller increments. We can inspect the first effect directly from the executable layout. A paired startup trace measures their combined effect.

The following table describes the two worker libraries rebuilt from the same cproc source package. The writable column rounds the memory size of the writable load segment up to the guest's 4 KiB page size.

| Worker library | File length in bytes | Writable load in bytes | Binding of malloc |
| --- | ---: | ---: | --- |
| Rebuilt jemalloc | 2,586,232 | 2,613,248 | Strong |
| Genode slabs | 2,055,968 | 385,024 | Weak |

The file became about half a MiB smaller. The private writable segment fell by 2,228,224 bytes. A comparison based on file length alone would miss most of that reduction. The radix tree is already included in the writable segment. Adding its size again would double-count the same storage.

## 4. Change the library seen by one class of components

The cproc package contains a general allocator in `src/lib/libc/malloc.cc`. Its definitions of malloc, calloc, free, realloc and the aligned allocation functions are weak. When the package links the stronger definitions from libc-jemalloc, the resulting library uses jemalloc. Removing that provider lets the existing implementation supply the functions.

The smaller implementation maintains size classes in powers of two from 32 through 2,048 bytes. The allocator accounts for metadata and alignment before selecting a class. A class contains fixed-size slots. To provision additional slots, the code computes space for sixteen objects and rounds the block size up to a page boundary. Larger requests go to the backing allocator. A mutex protects allocation and release.

For example, suppose the request including its metadata and alignment needs 144 bytes. The next suitable class is 256 bytes. Sixteen such slots occupy a 4 KiB block before accounting for the slab implementation's own bookkeeping. This policy can keep the initial allocation small. A workload dominated by requests just above a class boundary can waste space inside the chosen slots. A workload that frequently allocates and frees on several threads may also expose contention on the shared lock.

Simply removing the jemalloc library from the build left four undefined symbols. This libc knows how to preserve allocator state for operations that reset or clone a process. Its kernel implementation still referred to the boundaries of jemalloc's data and zero-initialized regions. The experimental package removes those specific state operations. The service fixture runs one worker per component and does not fork. The experiment provides no validation of clone or reset behavior for arbitrary POSIX applications.

We kept the normal libc available to the manager and the windows. The modified image supplied another ROM called `worker_libc.lib.so`. For a worker, the manager generated a specific route before the ordinary catch-all ROM route. The loader continued to request the conventional library name.

```text
worker requests libc.lib.so
    specific route matches
    parent supplies worker_libc.lib.so

window requests libc.lib.so
    ordinary ROM route matches
    parent supplies libc.lib.so
```

Both trials used the same route. The control route delivered a freshly rebuilt jemalloc library. The experimental route delivered the slab library. Both used the buffered renderer, the same standalone V8 binary, the same package set and the same application scripts. This reduces the number of changes that could explain the observed difference. It does introduce another library object in the provider. The system-wide net saving therefore requires a separate accounting of the provider's resources.

## 5. Locate the difference in the startup sequence

The diagnostic service reads the domain account at each stage of initialization. Once an isolate exists it also asks V8 for its heap statistics. The earlier instrumented run, share53, and the slab diagnostic, stage54, contain the same bootstrap markers. The following observations follow a single Vault worker. All entries are bytes.

| Last completed step | Original PD | Slab PD | Used V8 heap in both |
| --- | ---: | ---: | ---: |
| Component entry | 13,099,008 | 2,387,968 | No isolate |
| Platform creation | 13,107,200 | 2,404,352 | No isolate |
| ICU registration | 13,115,392 | 2,412,544 | No isolate |
| V8 runtime setup | 13,115,392 | 2,478,080 | No isolate |
| Isolate creation | 14,991,360 | 5,279,744 | 235,920 |
| First context | 15,265,792 | 5,545,984 | 392,904 |
| Bootstrap evaluation | 15,532,032 | 5,812,224 | 418,240 |

The domain charge differed by 10,711,040 bytes at entry. After evaluation, the difference was 9,719,808 bytes. The reduction decreased because the two implementations acquired capacity at different times. Between runtime setup and isolate creation, the slab process acquired 2,801,664 additional bytes. The original process acquired 1,875,968. The net charge for a specific step therefore depends on what earlier steps left available for reuse.

The value 418,240 requires particular care. The C++ embedder has compiled and evaluated the common service script when it records the program marker. In the packaged JavaScript, the worker subsequently requests its boot descriptor, waits for the manager to supply the package and constructs the application with the package's service function. The prepared worker can then arm its callbacks and start handling requests. A source listing in the worker bundle makes the order explicit.

```javascript
const r = await control({op: 'boot'})
// The manager has now supplied the application package.
active = await prepare(r.pkg, true)
active.system.arm()
```

The equal heap measurements establish that the common JavaScript bootstrap occupied the same amount of V8 heap at that instant. They do not establish the size of an open notebook or the cost of an active conversation in Relay. Nor does a worker's heap statistic include the V8 isolate in its window. Measuring the application requires sampling both processes after they have reached their respective application states.

There is a further distinction between *used* and *reachable*. V8's used heap reading can include objects awaiting garbage collection. A request for a full collection would change the state we are trying to observe. A measurement taken under normal execution and one taken after forced collection answer different questions. This experiment uses the ordinary execution path.

## 6. Compare the running applications

The non-diagnostic comparison removes the locale test and startup probes. The replay boots the desktop, attaches the local model fixture, starts the applications and exercises keyboard and pointer input. It captures the full desktop, removes Tasks, waits, then starts another instance of Tasks. These runs are called ctrl54 and slab54.

| Worker | Control MiB | Slabs MiB | Control caps | Slab caps |
| --- | ---: | ---: | ---: | ---: |
| Vault | 14.89 | 5.62 | 68 | 66 |
| Indexer | 14.89 | 5.62 | 69 | 67 |
| Relay | 15.02 | 5.75 | 78 | 76 |
| Desktop Notes | 15.02 | 5.75 | 78 | 76 |
| Tasks | 15.02 | 5.75 | 78 | 76 |
| Files | 15.02 | 5.75 | 78 | 76 |
| Notebook | 15.02 | 5.75 | 78 | 76 |
| Monitor | 15.02 | 5.75 | 77 | 75 |

Each worker used two fewer capabilities. A capability is a reference through which a component can exercise authority over an object. Counts are useful because the system limits both memory and the number of such references. A policy that saves RAM by splitting each request into many small objects can run out of capabilities instead.

The worker totals were 125,739,008 and 47,980,544 bytes. Subtract before rounding to obtain 77,758,464 bytes, or 74.16 MiB. This is approximately 61.84 percent of the original worker charge.

The wider desktop measurements show why the boundary of an experiment matters.

| Population | Control MiB | Slabs MiB | Difference MiB |
| --- | ---: | ---: | ---: |
| Eight workers | 119.91 | 45.76 | 74.16 |
| Six windows | 312.90 | 306.68 | 6.22 |
| All fourteen children | 432.82 | 352.44 | 80.38 |
| All children after Tasks returned | 431.53 | 351.18 | 80.35 |

The six windows still use their existing allocator. Timers, transient objects, rendering and the time of observation can change their charges. The extra 6.22 MiB difference among windows cannot be assigned to the worker library on these measurements. A useful estimate for the tested worker change is the matched worker difference of 74.16 MiB. The figures in the table were computed independently from byte values.

![The allocator comparison and the earlier core and rendering measurements in the Fleet footprint board.](_assets/genode-054-footprint.png)

## 7. Separate startup from request latency

The original desktop replay overlapped compilation on the host. The first launch times therefore combined the effects of the guest configuration and competing CPU activity. For the timing experiment we used four additional boots of the two-vCPU x86-64 base-hw guest under KVM. The first pair ran jemalloc before slabs. The second pair reversed the order. This arrangement reduces sensitivity to a steady change in host load over the experiment.

We used two clocks for two questions. The recorder observes the interval between the manager's start and ready events. This includes component creation, executable loading, runtime initialization, application setup and scheduling. It can also include variations in when the recorder receives log lines. The manager measures an individual request from the creation of a worker job to receipt of the corresponding result. That interval excludes the time taken by the host to submit the command and receive the manager's final answer.

The test uses Vault's status method. It constructs a short response describing the state of the local fixture. We discard the bridge attachment and the first status request. The driver then issues one hundred requests sequentially, checking each result against the first one. At most one request is outstanding. The p95 value in each row is the 95th smallest measured duration among those hundred calls.

| Boot | Allocator | Start to ready, ms | Median request, µs | p95, µs | Maximum, µs |
| --- | --- | ---: | ---: | ---: | ---: |
| A | jemalloc | 177.0 | 439.0 | 641 | 730 |
| B | Slabs | 272.4 | 389.5 | 554 | 738 |
| C | Slabs | 216.7 | 443.0 | 686 | 905 |
| D | jemalloc | 173.9 | 420.5 | 602 | 844 |

In the first pair the slab worker took 95.4 ms longer to reach readiness. In the second pair it took 42.9 ms longer. Both differences have the same sign. We have only two independent starts per implementation, so the magnitude remains uncertain. A narrower experiment would timestamp library initialization, isolate construction and the worker's boot exchange separately.

The median request took 49.5 µs less with slabs in the first pair and 22.5 µs more in the second pair. The p95 ordering reversed too. Across the two hundred calls for each implementation the pooled medians were 426.5 and 416.0 µs. The 400 requests share four process histories. Treating each request as an independent boot would substantially overstate the evidence.

For this short warm request we detected no consistent penalty. A workload that concurrently resizes binary buffers, creates substantial native state or continuously allocates objects across threads could exhibit different behavior. A production decision would also need evidence about fragmentation and memory recovery over a long session.

## 8. Reproduce the comparison and interpret its limits

The public experiment includes the worker build, a patch, disk preparation scripts, per-worker data and the individual timings. An initial check requires only the repository and Python. The following example reads the exported pairs and reconstructs the worker result without access to a guest.

```python
from pathlib import Path
import json

ticket = next(Path("ttmp/2026/12/19").glob("GENODE-054--*"))
rows = [json.loads(line)["data"] for line in
        (ticket / "sources/pair54.ndjson").read_text().splitlines()]
assert len({r["app"] for r in rows}) == len(rows) == 8
assert all(r["old_used"] == r["new_used"] for r in rows)
savings = [r["control"] - r["slab"] for r in rows]
print(set(savings), sum(savings) / 2**20)
```

The expected output is `{9719808} 74.15625`. The equality check concerns the common bootstrap stage. Reproducing the guest runs requires the prepared source tree, the cproc archives, the existing buffered image and the local fixture bridge. The image script verifies the replacement files by reading them back from a private copy of the disk.

For these single-threaded standalone services the smaller allocator is a reasonable development default. The conclusion is specific to the service role. Extending it to Blink requires an independent trial, because a renderer also maintains DOM objects, style and layout data, native allocator pools, fonts and graphics surfaces. Several of these costs bypass the general allocator altogether. The first measurement to add is a sample from the renderer's actual V8 isolate after the first presentation. The next is a paired worker and window sample taken while the same application is visible.

## Sources and implementation references

The results come from the lab's compiled libraries, captured guest reports and timed requests. All file references below refer to the builds described above.

- [Worker package and ROM routing](https://github.com/wesen/sculpt-lab/tree/efe65a2/ttmp/2026/12/19/GENODE-054--isolating-the-worker-allocator-baseline/scripts) contains the two library builds, the allocator-specific kernel patch and the disk modification procedure.
- [Worker pairs and raw RPC measurements](https://github.com/wesen/sculpt-lab/tree/efe65a2/ttmp/2026/12/19/GENODE-054--isolating-the-worker-allocator-baseline/sources) contains the eight paired observations, individual run exports, screenshots and `status.csv`.
- [Replay driver](https://github.com/wesen/sculpt-lab/blob/efe65a2/ttmp/2026/12/19/GENODE-049--profiling-fleet-applications-with-the-sqlite-observability-console/scripts/01-replay.py) defines the fixture sequence and status-call loop.
- [Standalone embedder](https://github.com/wesen/genode-sculpt/blob/2e8ed73/repos/gems/experiments/js_services/src/app/js_service/main.cc) defines the component entry point, ICU registration, isolate creation and startup observations.
- [Fleet worker and manager](https://github.com/wesen/genode-sculpt/tree/2e8ed73/repos/gems/experiments/workspace/studio/fleet) implement package preparation, route generation and RPC timing.
- The prepared tree contains the cproc allocator under `depot/cproc/src/libc/2026-10-27-a/src/lib/libc/malloc.cc`. The matching engine files are `src/api/api.cc`, `src/objects/backing-store.cc`, `src/base/page-allocator.cc` and `src/base/platform/platform-posix.cc` under `build/native-v8/chromium/v8`.
- [Fleet footprint in Tap](https://apps.slop.f.scapegoat.dev/sculpt-mem/#/b/fleet-footprint) presents the worker comparisons alongside the loader, grant and presentation measurements.
