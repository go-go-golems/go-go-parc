---
title: "Measuring boot latency and page table failures on seL4"
aliases: [GENODE-013, Sculpt Observatory]
tags: [article, genode, sel4, chromium, kvm, profiling, operating-systems]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-010, GENODE-013]
---

# Measuring boot latency and page table failures on seL4

A two-CPU Sculpt virtual machine can spend more than thirty seconds preparing physical memory before it starts Genode’s init component. Later, a file service can fail to install a page table even when the kernel accepts the mapping. Both observations came from the same Chromium desktop. They describe separate intervals and require separate measurements.

This chapter examines the x86-64 PC build of Genode on seL4, running under QEMU with KVM, 8 GiB of guest RAM and two virtual CPUs. It follows the Qt-free Chromium browser and the standalone V8 application Folio through their first reported frames. A frame is a useful boundary for an automated test. It says little about responsiveness to the next keystroke or completion of an Amazon sign-in.

## A time coordinate for several subsystems

Start the clock on the host when launching the guest. Record the arrival of each complete serial line as elapsed microseconds on a monotonic clock. This includes firmware and loader time before the first console message. It also means that a period of silence can include buffering, a descheduled virtual CPU or a descheduled reader. To interpret the interval we need an independent observation of execution.

The recorder samples QEMU thread accounting, including run queue delay, Linux memory management counters, and pressure stall information. It queries KVM’s per-vCPU statistics through QEMU’s monitor protocol. The guest contributes events at semantic boundaries. During early startup the most useful boundaries are the beginning and end of each object conversion pass. During deployment they are resource requests and the result of each failed page table operation.

```text
Genode core and services → serial lines → events, metrics → milestones, gaps
QEMU monitor             → query-stats  → kvm
Linux procfs and cgroups → counters     → host, pressure
                                          ↓
                               SQLite read transactions
                                          ↓
                              Sculpt Observatory on localhost
```

One second between host samples resolves the multi-second pauses under investigation. It cannot resolve individual kernel calls. The guest events retain their own arrival times. A small Python server opens the SQLite files read-only. The React client uses RTK Query for the run list, the selected capture and filtered console events. It can inspect a completed capture using the same queries as a live run.

![[genode-013-overview.png]]

*Figure 1. The overview displays a recorded boot. The first section locates the guest milestones. The counter plots provide the host context for those intervals.*

For a reproducible starting point, ask SQLite which pair of adjacent messages enclosed the largest gap.

```sql
SELECT seconds, silence_s, previous, following
FROM gaps
WHERE silence_s IS NOT NULL
ORDER BY silence_s DESC
LIMIT 1;
```

The result identifies an interval to examine. Timing a particular operation requires markers that actually bracket that operation. The Genode patch in `scripts/core/phases.patch` emits those markers in `initial_untyped_pool.h` and around ROM initialization. Emitting a message per object would introduce millions of extra writes into the measured interval.

## Memory preparation before init

seL4 supplies untyped memory to its initial user-space program. Genode core converts ranges into typed kernel objects. The pass identified by `bits=12` deals with objects of 2¹² bytes. In the two runs below it processed 1,503,800 RAM objects and 524,574 device objects in 7,956 batches. Device objects describe device address space. Adding them to the RAM count would overstate the physical memory used by applications.

The experiment changed the backing of guest memory while keeping the guest image and CPU count fixed. The ordinary QEMU configuration allocated memory on demand. The alternative used QEMU’s `memory-backend-memfd` and connected it to the machine through `memory-backend=ram`. Both runs stopped at init.

| Run | QEMU backing | 4 KiB pass | Launch to init | Host compaction stalls | CPU pressure |
|---|---|---:|---:|---:|---:|
| host03 | memfd | 5.936 s | 8.680 s | 0 | 0.45% |
| host04 | default | 33.450 s | 36.670 s | 8,160 | 1.89% |

The launch difference was 27.990 seconds. The measured pass accounted for 27.514 seconds of that difference. This localizes almost the entire change to a particular phase of core initialization, long before a browser thread could run. The compaction counter covers the host as a whole. Attributing each stall to a QEMU allocation would require tracing the responsible threads.

A second comparison included a busy backup service. In host01 the service used an average of 3.61 CPU equivalents through init. CPU pressure was 39.51% and the default configuration reached init at 50.139 seconds. In host02 the corresponding values were 2.81, 38.75% and 17.569 seconds with memfd. CPU equivalents are the increase in service CPU microseconds divided by elapsed microseconds. Pressure measures time during which runnable work was waiting. The two quantities answer different questions. An absent service counter in host03 and host04 leaves backup consumption unknown. No backup settings were changed.

Preallocating guest RAM also changes when work occurs. In pre01 the first loader message arrived only after about 41 seconds and init appeared at 47.220 seconds. Starting the clock at the loader would have excluded most of that run.

## A mapping has two success conditions

The browser executable and its supporting data are supplied by a cached file service called `depot_rom`. A client requests a ROM session, and the server obtains storage and exposes the contents through a dataspace. Storing the bytes and describing the mappings consume resources. A protection domain has a RAM budget and a capability budget. The amount of free memory on the Linux host does not determine the remaining quota of this service.

On x86-64 a page table with 512 entries for 4 KiB pages covers 2 MiB. The address 0x17c00000 is a multiple of that span. When a new table is required, Genode installs the object in seL4 and records its relation to the virtual address. In `repos/base-sel4/src/core/spec/x86_64/vm_space.cc`, both operations contribute to the return value of the callback passed to `_alloc_and_map`. Its original error message named the kernel operation for either failure.

```text
result = map_page_table(selector, root, address)
if result indicates failure:
    emit stage=sel4 and the kernel result
    return failure

entry = registry.insert_page_table(address, selector, physical_address)
if entry indicates failure:
    emit stage=registry and the allocation reason
return entry
```

This is abbreviated control flow. The patch preserves the allocation result and the caller’s cleanup. The registry in `repos/base-sel4/src/core/include/page_table_registry.h` uses separate slab allocators for frame records and higher-level structures. A new slab for an upper-level record can exhaust the available metadata budget even after the kernel operation succeeds.

In map02 the manager saw requests for 203,118,544 and 126,570,832 bytes. At 29.438 seconds the service reported 350,015,488 bytes in use. At 29.974 seconds the new diagnostic appeared, followed by the old error.

```text
Error: PERF map=map_page_table stage=registry reason=ram virt=0x17c00000 pd=init -> runtime -> depot_rom
Error: _alloc_and_map failed, seL4_*_Page*_Map()
```

The registry diagnostic can execute only after the kernel has returned success. The same stage, reason, address and domain occurred in map01 and quota02. This evidence applies to those attempts. Earlier failures in another domain such as the disk filesystem would need their own stage records.

## Recoverable cache pressure

A different path in `Vm_space::_map_frame` copies a page-frame capability into a selector slot and attempts to record the mapping. When the cache can be flushed, Genode can discard removable mappings and retry. Subsequent accesses may require the entries to be installed again. The console distinguishes selector exhaustion, RAM exhaustion and capability exhaustion. Counts of these warnings measure retries and resource pressure. They do not directly measure the time spent servicing subsequent page faults.

Each failed reproduction above logged 17 RAM-related cache flushes for the service before the upper-level allocation failed. A flush can free frame records without providing enough headroom for the next upper-level allocation. The two observations are consistent with a limited budget. Neither justifies blaming a race between the two virtual CPUs.

## Testing the budget at deployment

The initial configuration in `repos/gems/sculpt/option/sculpt` gives the service 24 MiB and 200 capabilities. Sculpt can increase both. Successful boots reported approximately 388 MiB of service RAM in use. The experiment reserved 416 MiB, enough for that measured working set plus the original 24 MiB and a few MiB for variation. This choice is specific to the desktop payload. Increasing quota reduces the budget available to other children even when the service uses less than its allowance.

Changing the generated option alone produced a misleading first result. The browser reached a frame in quota01 but the service still requested both large allocations. The next attempt failed. In `repos/gems/src/app/sculpt_manager/deploy.h`, `Deploy::reset` rewrote the RAM quota to 24 MiB when restarting the service. The second intervention changed the reset value too. The image checks compared the hashes of all 41 tracked depot files. The modified manager and instrumented core are boot components outside that comparison.

| Attempt | Starting RAM after reset | Initial caps | RAM flushes | Cap flushes | First browser frame |
|---|---:|---:|---:|---:|---:|
| map01 | 24 MiB | 200 | 17 | 1 | Failed |
| map02 | 24 MiB | 200 | 17 | 1 | Failed |
| quota01 | 24 MiB | 200 | 47 | 1 | 63.704 s |
| quota02 | 24 MiB | 200 | 17 | 1 | Failed |
| reserve01 | 416 MiB | 200 | 0 | 18 | 53.998 s |
| reserve02 | 416 MiB | 200 | 0 | 17 | 56.134 s |
| budget01 | 416 MiB | 464 | 0 | 6 | 51.357 s |
| budget02 | 416 MiB | 464 | 0 | 6 | 51.625 s |

Flush counts refer only to depot_rom through the end of each recording. The failed runs stopped making progress before the frame boundary. Increasing RAM exposed a second constraint in the frame registry. Starting at 464 capabilities, the existing managed maximum in the option, reduced capability-related flushes to six in each trial. This is an initial configuration value. The manager also reports domain usage, which includes resources obtained while serving clients. An observed count can exceed the initial setting.

![[genode-013-comparison.png]]

*Figure 2. The comparison view retains failed and init-only trials. The two budget runs used the same image and both reached a browser frame.*

For budget02, init appeared at 8.300 seconds, storage discovery at 14.602, the browser startup marker at 41.795 and the first browser content frame at 51.625. The interval from storage discovery to the browser marker alone was 27.193 seconds. That span includes concurrent startup work. Its endpoints do not assign its cost to the storage driver. The two successful trials establish reproducibility on this host over a short interval. A distribution of startup latency under load requires more runs.

## Accounting for the 4 KiB messages

An RDS allocation records the creation of a RAM dataspace in the instrumented factory. Its fields identify the component, sequence, action and rounded allocation size. A one-page dataspace can contain allocator metadata or application data. The message has no call stack. Interpreting it as one JavaScript allocation or one page fault would require information that this probe does not collect.

In trace01, 8,200 of 9,413 events were allocation or release messages. Browser allocations of 4,096 bytes numbered 598, with 43 releases. Their net balance was (598 − 43) × 4,096 = 2,273,280 bytes, or 2.17 MiB. One 536,870,912-byte dataspace accounted for much more of the balance. Dataspace accounting cannot determine which bytes hold reachable JavaScript objects. It also cannot establish which guest pages are resident in the host.

```sql
SELECT component, bytes, allocs, frees, net_bytes
FROM allocations
WHERE component = 'browser'
ORDER BY net_bytes DESC;
```

Verbose output has a cost. The serial path passes characters through seL4 debug output. A quieter build reduces the number of calls, but the quiet01 and trace02 first-frame times were 133.942 and 133.703 seconds respectively. These runs provide no evidence of a large win from suppressing the messages alone. The earlier core initialization interval remains visible with the trace disabled.

## Reproducing the measurements

The experiment lives in the [research repository](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/7a5f173/ttmp/2026/12/18/GENODE-013--whole-system-profiling-for-sculpt-on-sel4-and-qemu) under `ttmp/2026/12/18/GENODE-013--whole-system-profiling-for-sculpt-on-sel4-and-qemu`. GENODE-010 contains the launcher and recorder. The playbook describes the required build tree, depot manifest and QEMU options. The following files define the evidence.

| File within GENODE-013 | Question it answers |
|---|---|
| `scripts/core/mapping.patch` | Which step returned failure? |
| `scripts/core/pack-reserve.sh` and `reset.patch` | Which budget persists across deployment? |
| `sources/mapping-evidence.txt` | Which requests, failures and frames were observed? |
| `sources/boot-comparison.csv` | How long did each phase take and which counters changed? |
| `scripts/evidence.sh` | How are those two extracts regenerated from local captures? |

The CSV limits host pressure and compaction statistics to samples through init. The dashboard displays averages over the available recording, so a longer capture can show different values. Empty fields indicate missing measurements or an unreached milestone. A zero count of registry diagnostics on an uninstrumented image cannot rule out registry failures.

## Remaining questions

The largest remaining interval begins after init. A useful next measurement would tag each request for a ROM file at the client, the cache and the filesystem, then associate each reply with the original request. This would separate service time from time spent waiting for other components. A second useful probe would measure the number of mappings discarded by each flush and the time to restore them. Counting flushes gives no information about the number of useful mappings lost.

Kernel scheduling traces would help quantify time spent blocked in IPC. The present instrumentation observes the Genode side of the seL4 API and KVM’s view of virtual CPUs. Neither supplies instruction samples inside the guest kernel. The first-frame measurement also ends before sustained browsing. Testing interaction latency requires correlating an input event with the frame that reflects it.
