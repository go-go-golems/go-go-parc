---
title: Measuring composition against the display clock
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf
ticket: F12-COMPOSITOR-NATIVE
---

# Measuring composition against the display clock

Classic is Glimmung’s tiled desktop. Paper is its illustrated desktop. Both use the same local Browser service. In the first test Classic took a median 18.78 ms to acknowledge an application update on the earlier Browser and 26.94 ms on the revised one. Changing the experiment reduced that difference from 8.16 ms to 0.02 ms. Both measurements are valid for their respective schedules. Understanding the discrepancy matters when deciding whether to remove the old composition code.

## Experimental question

Glimmung displays a local HTML desktop through Browser. A second program, Page, renders external documents under separate permissions. On the Framework Laptop 12 the display clock reported 16,695,000 ns per refresh. A new application picture may finish shortly before the next display opportunity or just after it. An experiment starting updates at an uncontrolled point in this period includes that variation in the result.

We wanted to know whether tracking and sampling an independent application image introduced repeated late updates. The [implementation plan](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/tasks.md) requires correct image identity, pixel values and retirement before deleting superseded paths. These timing checks supplement the [color and identity test](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/notes/hw-runs/2027-01-01-cycle56-track-app.txt). They cannot establish all three properties by themselves.

## Workload and measurement points

The [driver](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/09-trace.py) alternates two Browser binaries in the order groups, track, groups, track. The first binary already composes groups on the GPU. The second adds application raster reuse and the lifecycle correction. The kernel and Draw service stay in place. Both desktop environments display the same synthetic 72 by 48 application at the same coordinates and project it twice into a 216 by 96 output. This measures a specific workload in each environment. It does not compare whole desktop designs.

After an initial scene submission the program changes the application color every six display periods, approximately ten times per second. Six changes exercise the three output slots twice. The first submission is logged separately. Two installations of each binary produce twelve timed observations per environment. The compact records have zero-based column indices.

| Column | Quantity | Interpretation |
|---|---|---|
| 2 | Child revision | A new source was imported |
| 3 | Browser service milliseconds | CPU time during the interval, including background work |
| 4 | GPU microseconds | Engine duration reported by Draw |
| 5 | Scene microseconds | Browser request start through rendering |
| 6 | Acknowledgement microseconds | Observed time from mutation request through matching active label |
| 7 | Refresh count | Display frame difference across the request |
| 8 | Output slot | Physical destination selected for the submission |
| 9 | Previous show wait | Time blocked collecting the preceding publication reply |
| 10, 11 | Transfer bytes | Browser staging and upload accounting |
| 12 | Scheduled age | Time from intended release until observed acknowledgement |

The host asks the on-device program to run the loop. The loop requests an edit, waits for a desktop revision, submits the scene and polls for its display label. A desktop revision can include unrelated work. We also checked that the imported child revision changed on every iteration. Polling includes service costs. An acknowledged label does not measure light emitted by the panel.

## Controlling phase

In the [first trace](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/notes/hw-runs/2027-01-01-cycle56-track-trace.txt), the first release was scheduled six periods after reading `screen.beat().now`. Later releases advanced from the previous scheduled release. Adding six whole periods preserves the initial offset for a run. Restarting Browser can change that offset. Consequently, repeating a measurement at regular intervals can preserve a systematic timing bias.

The [second trace](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/notes/hw-runs/2027-01-01-cycle56-phase-trace.txt) used `screen.beat().began`, the start of the observed display period, as its origin. Each release was scheduled for that origin plus an integer multiple of six periods. Actual wakeup and RPC times can still vary.

| Workload | Free phase median | Aligned median | Aligned range | Engine median |
|---|---:|---:|---:|---:|
| Classic, groups | 18.78 ms | 15.87 ms | 15.42–32.94 ms | 88 µs |
| Classic, track | 26.94 ms | 15.89 ms | 15.38–32.94 ms | 88.5 µs |
| Paper, groups | 25.98 ms | 15.88 ms | 15.44–16.35 ms | 88 µs |
| Paper, track | 24.46 ms | 15.86 ms | 15.46–16.33 ms | 88 µs |

All 24 aligned Paper updates crossed exactly one display interval. In Classic, 9 of 12 earlier updates and 10 of 12 revised updates crossed one interval. The remainder crossed two. All timed rows from the successful matched runs are included. The failed runs used to diagnose Browser exits are recorded separately. No scheduled age exceeded the six-period update budget, and all Browser transfer counters were zero. The [aligned summary](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/phase.txt) also shows Classic CPU totals rising from 64 to 75 ms and Paper rising from 40 to 43 ms. The [free-phase comparison](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/matched.txt) went the other way. These short traces do not support a claim of lower CPU cost or a universal refresh-rate guarantee.

## External Page and recovery

[Page](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/10-page.py) used an independent managed window. The harness replaced the initial document contents with a fixed body and alternated its background. An earlier attempt ran before navigation settled, so the corrected test verifies the document text first. The [Page trace](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/notes/hw-runs/2027-01-01-cycle56-track-page.txt) measures a revision change on the same allocation, a different endpoint from an active desktop label. Its median publication time changed from 5.08 to 5.77 ms. The older card image lacks the newer traffic counters. Its missing values cannot establish zero transfers.

Early repeated tests also found a Browser crash after a successful single change. The [service log](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/sources/trace-crash.txt) shows automatic restoration of the previous version. The corrected image completed both sets of repetitions. The short sample cannot rule out rarer failures.

## Removal decision

The measurements support retaining the direct implementation for these workloads. The earlier and revised images both used direct composition, so the comparison measures the cost of the child change. It does not benchmark the obsolete software renderer. Removal also depends on the existing opacity, mask, overlap, hit and resource-lifetime checks. Reproduce the tables with [11-stats.py](https://github.com/wesen/2026-12-24--f12-os/blob/a3e6d667ce2b6d4dde2932a5d21e6fd650c6bedf/ttmp/2027/01/01/F12-COMPOSITOR-NATIVE--native-gpu-composition-and-independent-application-images/scripts/11-stats.py), first on the free-phase and Page logs together, then separately on the aligned log. A sustained animation would require a much shorter submission interval and its own deadline analysis.
