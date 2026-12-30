---
title: Profiling and reducing frame time in the Classic compositor
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: 69960cfcd5160fd3598ce6c2dcef922ad332fd51
ticket: F12-CLASSIC-PERF
---

# Profiling and reducing frame time in the Classic compositor

Glimmung is an operating system under development on a Framework Laptop 12. Classic is its desktop environment for engineering tools. Its Scenes tile can display two continuously changing applications together. During an earlier test, composing a picture took about 9 ms even when the arrangement of the applications remained fixed. This study measures which work remained, changes how the CPU makes pixels available to the GPU, and tests how long the GPU needs to execute the drawing commands.

On the laptop, median native composition time fell from **8.896 to 4.817 ms**. The 95th percentile fell from 10.769 to 8.211 ms. The system submitted about 59 pictures per second throughout. The native interval includes CPU work, GPU execution and waiting. Its reduction leaves more of a refresh period for other steps, assuming those steps take the same time. The experiment did not measure input latency or determine when a given pixel reached the panel.

## Workload and measurement boundary

Pattern produces pixels on the CPU. Shaders generates an image on the integrated GPU. Classic shows one large preview and two thumbnails. The enlarged application therefore occupies two positions while supplying just one source image. The local browser keeps a description of each placement, including the destination rectangle, the visible region and how to select source pixels when resizing. This retained layout has a version, called the epoch. Each update can cite that version instead of sending all three placements again. Each producer can still replace its picture independently.

For the primary comparison, Pattern occupied the large preview. We repeated the same approximately four-second test after each change on the internal panel at 60.002 Hz, with the backlight setting held at 47136 and display memory sleep permitted. Each row describes one boot image. A submission means the browser requested display of a completed picture. Several requests can occur between refreshes, so this count cannot establish how many pictures became visible. The direct column counts pictures that took the path drawing directly into an output slot. A slot is one of the buffers reserved for successive versions of the composed image.

| Boot generation | Change from preceding row | Submitted | Direct | Median (ms) | p95 (ms) | Submissions/s | Package (W) |
|---|---|---:|---:|---:|---:|---:|---:|
| [16](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/notes/hw-runs/2026-12-30-classic-perf-hw-base.txt) | Baseline | 239 | 231 | 8.896 | 10.769 | 59.50 | 8.752 |
| [17](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/notes/hw-runs/2026-12-30-classic-perf-hw-after.txt) | Overlap cache maintenance | 240 | 233 | 7.143 | 9.458 | 59.62 | 8.497 |
| [18](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/notes/hw-runs/2026-12-30-classic-perf-hw-final.txt) | Request a higher graphics clock during repeated drawing | 236 | 225 | 4.817 | 8.211 | 58.77 | 7.890 |

The median decreased by 4.0795 ms, or 45.9%. At this refresh rate a period lasts approximately 16.67 ms. There were three fewer submissions in the final run. Package watts measure energy used by the processor package per second, excluding consumers such as the panel. The package energy counter gave lower average power in that interval, but the runs were short and sequential. They cannot establish a sustained battery saving.

The native timer starts in the local browser after the request has been decoded. [Desktop::Frame](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/book/kern/devloop/user/browser/scene.h#L121-L186) checks the retained layout, then asks the executor to render. On success, `Present` records the elapsed time before waiting for the preceding publication. Publication assigns a sequence number (serial) to an output slot and requests that the surface service show it. The browser may have to wait for a reply to the previous request before it can submit another. A deferred composition whose source changed can restart timing on retry. The table describes the interval reported by the executor for a finished picture. It excludes earlier application work and can omit time spent on a superseded attempt.

```text
Classic requests a layout update or reuse
    Browser validates the layout and selects source pictures
        Draw acquires the sources and submits commands
            GPU executes commands
        Draw returns the result
    Browser enters Present                          native timer ends
    Browser waits if the prior publication is pending
    Browser labels the output and requests display
```

## Interpreting nested durations

Consider serial 271 in the [baseline log](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/notes/hw-runs/2026-12-30-classic-perf-hw-base.txt). The browser reported `us=10361` and the graphics detail was `[0,9899,7597,3603,0]`. The first field records upload time and the last counts restored background pixels. Upload time rounded down to zero microseconds and the renderer restored no background pixels. The three middle fields are elapsed intervals contained within one another.

| Portion of this picture | Calculation (µs) | Duration (µs) |
|---|---:|---:|
| Browser work outside the Draw exchange | 10361 − 9899 | 462 |
| Request and reply outside the measured Draw handler | 9899 − 7597 | 2302 |
| Draw handler outside the GPU timestamps | 7597 − 3603 | 3994 |
| GPU execution between timestamps | 3603 | 3603 |

The four rows sum to 10,361 µs. The second and third rows can include scheduling and waiting. Subtracting the GPU duration does not produce a CPU usage measurement. The separately recorded `waitUs=5134` belongs to the subsequent publication step. Adding it to the GPU duration would combine unrelated intervals and omit the rest of the request.

## Finding the CPU cost

[The system profiler](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/book/kern/devloop/host/cycles.py) interrupts an active processor after approximately four million cycles and records its call stack. A two-second capture can include the browser, JavaScript services, native code and kernel execution. Each stack contributes once to the inclusive count of a function if the function appears anywhere in it. Nested functions can therefore share samples. Sleeping processors accumulate few active cycles.

We recorded the usual placement on logical CPU 0, then repeated the capture with four programs temporarily distributed across the laptop's eight logical processors. The second configuration changes scheduling. Compare columns within a row. All six recordings passed the completeness and counter restoration checks.

| Capture | Stacks containing `graphics_flush`, original | Cache change only | Both changes |
|---|---:|---:|---:|
| Normal placement, CPU 0 | 80 / 898 | 5 / 710 | 5 / 637 |
| Distributed, all processors | 151 / 916 | 5 / 847 | 8 / 845 |

The kernel acquires permission to read a source in `surface_hold`. When needed it calls `graphics_flush` to write back and invalidate CPU cache lines. In the normal baseline, 76 of the 80 samples containing `graphics_flush` went through `surface_hold`. The source image already occupied memory accessible to the GPU. The CPU could nevertheless have newer bytes in its cache. For a source without automatic cache coherence between the CPU and GPU, the GPU could read older bytes if the kernel omitted the operation that writes modified lines back. The stacks suggest that making existing pixels visible was expensive. They do not give an exact duration for this operation in serial 271.

## Cache maintenance over an unaligned range

The [kernel change](https://github.com/wesen/2026-12-24--f12-os/commit/27b0206) retains the ownership checks, the decision about which images require maintenance, and the final memory fence. It selects `CLFLUSHOPT` when CPUID leaf 7, subleaf 0, EBX bit 23 advertises support. Independent lines can then be processed with overlapping work. Other processors use `CLFLUSH`. The ordering requirements are described in the Intel 64 and IA-32 Architectures Software Developer’s Manual, order 325462-093US, volume 2, entry for CLFLUSHOPT.

For an example, let a two-byte range begin at offset 63 in a 64-byte cache line. The first byte and the last byte belong to different lines. Advancing 64 bytes from the initial address would miss the second line. The prior code handled the last line separately by flushing the last byte, which could repeat a line already covered. The new implementation touches the initial address, advances to the next line boundary, and proceeds at 64-byte intervals while the address is inside the range. Both instruction choices finish with the fence before the consumer proceeds.

[The host test](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/book/kern/devloop/host/cachelines.c) records touched addresses for both selections at every starting offset from 0 through 63 and every length from 0 through 192 bytes. This covers empty ranges, every alignment and multiple consecutive lines. The profiler then supplies independent evidence that the resulting kernel spent fewer active samples on cache maintenance.

## Measuring GPU frequency sensitivity

To isolate the next cost, we enlarged Shaders and kept that layout throughout a separate set of comparisons. After the cache change, the median time inside Draw outside the GPU timestamps fell from 2.802 to 1.247 ms in the first trial of each pair. GPU time stayed close to 3.56 ms. That observation motivated a reversible [clock experiment](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/notes/hw-runs/2026-12-30-classic-perf-hw-clock.txt) on generation 17.

| Requested graphics frequency | GPU median (µs) | Native median (µs) | Package (W) |
|---|---:|---:|---:|
| 200 MHz | 3561 | 6672.5 | 8.257 |
| 400 MHz | 1879 | 4883 | 7.759 |
| 200 MHz | 3560 | 6927.5 | 8.365 |

The return to 200 MHz restored the original GPU duration to within a microsecond. Doubling the frequency saved about 1.68 ms on this scene. The result justified testing a short-lived request for 400 MHz. A permanent increase would affect other clients even when Classic had no work.

[The Draw service](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/book/kern/devloop/js/services/draw/service.js#L56-L80) requests the clock once repeated direct work arrives within its existing 100 ms minimum idle interval and a completed GPU job takes at least 2 ms. The [project measurement rule](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/AGENTS.md#L43) sets 1 ms as the smallest optimization worth pursuing. Under ideal proportional scaling, doubling the frequency would save less than 1 ms for a shorter job. Subsequent jobs can become cheaper than the threshold while the request remains active. Testing that threshold independently on every frame would cause repeated frequency changes.

The kernel checks which client can change the clock, the rate limits and temperature. The request applies to the graphics engine as a whole. A refused request leaves drawing available and defers another attempt until a later burst. The idle watcher can release the request after the gap reaches 100 ms. Its next check can be later. Closing the engine also releases the request.

## Correctness and remaining costs

On generation 18 both producers advanced in each enlarged-Shaders trial. The requested and observed graphics rates reached 400 MHz during composition and returned to 200 MHz on teardown with the producers still running. The idle desktop remained at serial 1895 for four seconds.

The [pixel comparison](https://github.com/wesen/2026-12-24--f12-os/tree/69960cf/ttmp/2026/12/30/F12-CLASSIC-PERF--reduce-classic-composition-time-with-full-system-profiles/sources/pixels.txt) paired direct output with the reference for matching source revisions across all three slots. In 28 final pairs, 14,260 RGB values differed across all pairs. All were classified as nearest-neighbour ties, where the sample falls equally far from two texels and the two implementations select different neighbours. The [classifier](https://github.com/wesen/2026-12-24--f12-os/blob/69960cf/book/kern/devloop/user/browser/scene_executor.h#L334-L373) maps the destination pixel centre back to the topmost source. At an exact source pixel boundary, it accepts either neighbour along that axis. Both the reference and GPU colours must occur among the resulting candidates. No background differences were recorded. The images were therefore not bit-identical.

The two final Shaders trials had similar native medians of 4.610 and 4.684 ms. Their publication medians were 0.079 and 7.413 ms. The kernel's `surface_bring` path, which copies pixels for display and can wait for the copy engine, appeared in 128 of 637 final normal-placement samples. The sampled stacks alone cannot tell us which copy, if any, delayed a particular publication. A follow-up trace should correlate output serial, slot release, copy completion and the next display request before attributing publication delay to a specific wait.

## Reproducing the analysis

The [ticket](https://github.com/wesen/2026-12-24--f12-os/tree/69960cf/ttmp/2026/12/30/F12-CLASSIC-PERF--reduce-classic-composition-time-with-full-system-profiles) contains the design, investigation diary and recorded [comparison](https://github.com/wesen/2026-12-24--f12-os/tree/69960cf/ttmp/2026/12/30/F12-CLASSIC-PERF--reduce-classic-composition-time-with-full-system-profiles/sources/comparison.txt). From the repository root, the following command recomputes the distributions and inclusive counts from saved recordings without changing the laptop.

```sh
python3 ttmp/2026/12/30/F12-CLASSIC-PERF--*/scripts/04-replay.py before after final
```

[The capture script](https://github.com/wesen/2026-12-24--f12-os/tree/69960cf/ttmp/2026/12/30/F12-CLASSIC-PERF--reduce-classic-composition-time-with-full-system-profiles/scripts/02-run.sh) specifies the test order and the separate processor placements. [The graph script](https://github.com/wesen/2026-12-24--f12-os/tree/69960cf/ttmp/2026/12/30/F12-CLASSIC-PERF--reduce-classic-composition-time-with-full-system-profiles/scripts/08-graphs.sh) regenerates six interactive timelines. In the local reader, compare the all-processor [baseline](http://127.0.0.1:8766/book/kern/devloop/out/classic-perf-multi-before.html) and [final recording](http://127.0.0.1:8766/book/kern/devloop/out/classic-perf-multi-final.html) with the same placement selected. Inspect the caller of `graphics_flush` first, then the remaining stacks under `surface_bring`.
