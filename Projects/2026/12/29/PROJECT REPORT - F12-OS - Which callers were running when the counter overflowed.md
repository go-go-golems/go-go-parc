---
title: Which callers were running when the counter overflowed
aliases: [Glimmung all-CPU flamegraphs, F12-FLAME]
tags: [project, f12-os, profiling, kernel, quickjs]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which callers were running when the counter overflowed

Glimmung is an operating system for the Framework Laptop 12. On its Classic desktop, two live thumbnails showed windows changing while a separate program, the drawing service, prepared work for the graphics processor. We wanted to know which code kept the CPU busy while those windows changed.

In two seconds we recorded 925 samples across eight logical processors. Of the 139 in the drawing service, 46 caught the processor directly inside the JavaScript interpreter's main call function. Searching the saved calls for that same function found 134 samples. Here is the difference we will reproduce in an interactive flamegraph, a chart of how often each call path occurred.

```text
139 drawing service samples
├── 134 with JS_CallInternal somewhere on the recorded path
│   ├── 46 stopped in JS_CallInternal itself
│   └── 88 stopped in another function on that path
└──   5 without JS_CallInternal on the recorded path
```

The other five draw samples have no recorded frame for that function. A missing caller is one possible reason.

> [!summary]
> On Glimmung generation 88 the [Classic capture](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-flame-workers.json) includes every online processor, including two with zero samples. A second [busy capture](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-flame-busy.json) adds a scheduler workload and records 4,215 samples with at least one on every processor. The [host reader](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/host/cycles.py) can turn either file into an interactive chart without a connection to the laptop.

## A sample has two useful meanings

In [[PROJECT REPORT - F12-OS - Where the processor was when the counter overflowed]] the kernel recorded where each processor could resume execution after an interrupt. An instruction pointer inside a function credits that function with a **leaf** sample. The name comes from a call tree. Follow the active calls from the first one to the last, and the function that was executing ends that path.

An **inclusive** count asks how many samples have a particular function anywhere on that path. A recursive function can appear several times in one path. We count that sample once. Adding the inclusive counts of an interpreter and all its callees would count the same work repeatedly.

For an example with a traceable address, go back to [generation 86](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-gpu-batch-g86.json), where we first captured callers. The file groups rows by logical CPU. Each row starts with a timestamp in nanoseconds, the interrupted address, a process number, a thread number, the privilege level and the ordinary interrupt enable flag. The stack mode appends caller addresses, script names and flags indicating the two depth limits. The instruction at time 43,732,054,496,076 ns belonged to process 17, the drawing service. Here are the first four addresses from the [decoded row](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-FLAME--where-the-sampled-cycles-came-from/sources/replay.txt).

| Address | Function | How we got it |
|---|---|---|
| `0x60b3d0` | `js_get_this` | Saved instruction pointer |
| `0x5c771d` | `JS_CallInternal` | First saved return address minus one |
| `0x5bd643` | `JS_CallFree` | Second return minus one |
| `0x5bdaae` | `JS_GetPropertyInternal` | Third return minus one |

On x86-64 a call saves the address of the next instruction. With a conventional frame pointer in register RBP, the previous frame pointer is at RBP and that return address is at RBP + 8. The first saved return here was 0x5c771e. Subtracting one places the lookup inside the call instruction even when the next byte belongs to another function. No instruction decoding is necessary. We leave the interrupted instruction pointer unchanged.

```text
Address       Saved word                  Next step
RBP           Older frame pointer         Stop if it fails to advance
RBP + 8       0x5c771e                    Look up 0x5c771d
```

That row contributes one leaf sample to `js_get_this`. It contributes one inclusive sample to `JS_CallInternal`. In generation 88, the difference of 88 between 134 and 46 for the interpreter means 88 draw samples stopped in other functions with the interpreter still on the recorded stack. It does not identify the cost of the interpreter's own instructions.

## The script and the native stack

The drawing service is one of many Glimmung services running in separate copies of QuickJS. They can have identical machine addresses, even when the scripts are doing unrelated work. We need the identity of the service and the functions its interpreter is running.

QuickJS already maintains a list of active frames. A bytecode function stores an integer name called an atom. Its runtime maps that integer to a string. The [engine wrapper](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/js/engine.c) sees the private types as it compiles QuickJS. It takes their field offsets with `offsetof`. Before executing the script, [js.elf](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/user/js/main.c) uses Glimmung's existing call for setting the thread-local FS base to point at that description. That program has no other user of FS. Publishing once avoids copying a name on every JavaScript call.

In the same generation 86 sample, the three most recent bytecode names were `answer`, `handle` and `asked`. In [the service host](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/js/host.js), `asked` runs `handle`, which can select a service call and invoke `answer` to check its arguments and run the handler. This gives us the request context while the machine is inside `js_get_this`. A function name alone cannot distinguish every definition of the same name.

```mermaid
flowchart TD
    A["One interrupted instruction"] --> B["Service and privilege level"]
    A --> C["Machine frames from RBP"]
    A --> D["QuickJS frame list if available"]
    B --> E["One path with one count"]
    C --> E
    D --> E
    E --> F["Chart or folded text"]
```

Read the chart from the bottom. Each rectangle's width gives its sample count relative to the current selection. The program comes first. Blue script names group observations that share logical context. Above them come the native frames. A border between a script group and a machine frame represents a change in grouping. There is no evidence of a direct call across that border.

## Why a bad frame must stop the walk

On this laptop, fixed counter 1 overflows every four million active core cycles. The non-maskable interrupt, or NMI, can arrive while the processor is holding a lock or entering the kernel. A handler waiting for that lock could wait for itself. A page fault would bring other kernel code into the middle of the measurement.

The [walker](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/kernel/callchain.h) accepts a kernel frame only within the current kernel stack allocation, then verifies the return site against kernel text. A user frame is different. A service can put any value in RBP. The walker checks the user range, breaks each read at page boundaries and translates through the interrupted page tables. It reads actual bytes only through the kernel's direct mapping of RAM. It skips pages borrowed from other owners, including device mappings. Borrowed executable pages may still be legitimate destinations. Checking permission bits for a return site requires no code-byte read.

There is a concurrency condition behind that rule. The address translation must still identify the same storage while we read it. In Glimmung [CPU0 controls page reuse](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/kernel/ranges.c). It cannot give the storage to another process until the worker has acknowledged the translation change. The interrupt on that worker has to return first. On CPU0 the interrupted operation simply cannot proceed until the handler returns. A system that recycles memory independently on multiple processors would need its own proof of that lifetime.

A [host fixture](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/book/kern/devloop/host/cyclesframes.c) puts the two words of a frame on different pages, makes the older link point back to the same frame and uses a borrowed executable destination. We expect one valid site, then a stop at the non-advancing link. If the second page is absent, the walker keeps the instruction pointer alone because it never obtained a complete pair of saved words. We also try a forged interpreter descriptor, bad offsets, absent pages, non-executable sites and a cycle of script frames. The checks bound the work and memory accesses. Programs can still manufacture plausible names and addresses in their own memory.

## The cost of seeing farther

Our [first design](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-FLAME--where-the-sampled-cycles-came-from/design-doc/01-following-the-callers-of-a-sampled-instruction.md) allowed sixteen native callers and three script names. The [generation 87 trial](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-gpu-batch-trial.txt) reached the native bound with another link in 568 of 1,153 samples. That changed the allocation decision.

Generation 88 keeps 32 native return sites and six names of 32 bytes each, scanning at most twelve interpreter links to allow for native callbacks. The names carry at most 31 printable bytes. Long names end in a tilde. Wide names get a question mark. Anonymous names remain visible. The counters and flags bring the aligned record to 456 bytes. The kernel reserves 4,096 of these per participating processor on demand and keeps the storage for reuse. Eight processors cost 14.25 MiB beyond the basic profile. The [compiled handler](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-FLAME--where-the-sampled-cycles-came-from/sources/assembly.txt) indexes this memory with a stride of 0x1c8 bytes. Those records never occupy the interrupt stack.

In the [new baseline](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-FLAME--where-the-sampled-cycles-came-from/sources/paired.txt), 599 of 1,249 samples retained more than sixteen native callers. Even now 381 had another link at the limit. In the chart you can generate below, a rectangle labelled `[native limit]` or `[JS limit]` marks a cut at the outer end of the recorded frames. Shorter paths can also be incomplete. Compilers inline functions, tail calls replace frames, and the [leaf probe](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-FLAME--where-the-sampled-cycles-came-from/sources/frame-probe.txt) showed that one compiler omitted a frame even when asked to keep it. Samples in the kernel stop at the kernel boundary. We do not guess which suspended user frames to attach to an interrupt.

The [Classic worker trial](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-flame-workers.txt) took adjacent measurements with the same desktop workload. Each processor timed the recorder body. Sum that time across all processors, then divide by the number of samples.

| Mode | Samples | Total recorder time | Mean per sample |
|---|---:|---:|---:|
| Flat | 890 | 1,410,742 ns | 1,585 ns |
| With stacks | 925 | 2,972,011 ns | 3,213 ns |

The recorded difference was 1.56 ms of summed processor time over approximately two seconds. We kept stacks optional. These are separate runs with different sample counts. This comparison excludes trap entry, return, host readout and the cost of compiling the whole system with frame pointers. It cannot predict a change in frame latency.

## Eight counters, two different workloads

The [Classic trial](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-FLAME--where-the-sampled-cycles-came-from/scripts/01-workers.py) allowed the browser, drawing service, Pattern and Shaders to run on workers. The [second trial](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/scripts/03-all.py) added the scheduler's `threads storm` workload. We captured an interior window of the four-second test.

| Logical CPU | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | Total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Classic | 416 | 0 | 0 | 7 | 146 | 79 | 271 | 6 | 925 |
| With storm | 1,920 | 279 | 267 | 265 | 405 | 396 | 359 | 324 | 4,215 |

CPUs 1 and 2 had counters running for about 2,010 ms in the first trial. They could have executed code without reaching their first overflow. The [busy trial](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-flame-busy.txt) establishes that every logical processor could deliver samples and restore the counter configuration. Its 1,394 samples in the threads program belong to the added workload. Do not use this trace as a measure of the ordinary desktop.

## Try the comparison

From the repository root, with Python 3.10 or newer, replay the frozen labels in the original captures. You can also download the [Classic chart](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/sources/classic.html) and [busy chart](https://github.com/wesen/2026-12-24--f12-os/blob/52741e05fa2ea562998cb2282444c79c3f95a1f6/ttmp/2026/12/29/F12-GPU-BATCH--reuse-gpu-batches-for-live-classic-scenes/sources/busy.html) and open them locally. The first chart should show eight spans and 925 samples. Select **draw** and search for `JS_CallInternal`. Expect 134 matches. In the second chart try **threads** and search for `storm`.

```sh
reader=book/kern/devloop/host/cycles.py
data=notes/hw-runs/2026-12-29
python3 "$reader" flamegraph "$data-flame-workers.json" -o classic.html
python3 "$reader" flamegraph "$data-flame-busy.json" -o busy.html
python3 "$reader" folded "$data-flame-workers.json" > classic.folded
python3 "$reader" diff "$data-gpu-batch-baseline.json" \
  "$data-gpu-batch-reuse.json"
```

The last command compares two [single-CPU runs](https://github.com/wesen/2026-12-24--f12-os/blob/e01cbafd7d2794eacf974d0f61d301466161b74c/notes/hw-runs/2026-12-29-gpu-batch-trial2.txt) of the same thumbnail scene with different drawing strategies. Find the kernel path ending in `surface_sample` and `memcpy`. Its counts went from 67 of 1,249 to 3 of 981. The difference is minus 5.058 percentage points. That describes where the sampled work went. To decide whether drawing actually got faster we still need elapsed times for the same number of completed pictures.
