---
title: "F12-OS - Following one drawing request across processors"
aliases: [F12-TRACE]
tags: [project, glimmung, kernel, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Following one drawing request across processors

At 689,610 nanoseconds into a measurement on a Framework Laptop 12, the desktop browser sent question 98499. At 14,106,996 nanoseconds the kernel recorded the corresponding reply. In between, the graphics service received a status report for a list of work. Can we attribute the 13.417386 ms between submission and reply to graphics execution?

We can start answering this question with a short trace from generation 50 of Glimmung. In the Noise application, the Sleep sound preset drives animation in the Room. The machine plays audio and draws pictures at the same time. The browser leader and its helpers could run on two additional large logical processors. The drawing service, called draw, handled requests on processor zero.

## A trace has several kinds of identity

A trace preserves individual observations in time order. Counting how often the kernel handles a fault or how long it spends in user mode cannot recover that order. Earlier work in F12-CPU-OWNER gave us a summary of time spent on processor zero and a set of request timestamps. When a browser thread moved to processor 2, its faults and local calls could occur outside that summary.

We kept the request hooks and added a sequence of records for each logical processor. Each record carries time, an event type and two integer arguments. Their meaning depends on the type.

| Observation | First argument | Second argument |
|---|---|---|
| Thread begins or resumes execution | Thread ID | Program leader ID |
| User page fault | Thread ID | Error bits |
| Worker sends a wake | Sender ID | Leader ID |
| Message accepted | Question | Service |
| Graphics list accepted | Engine | List number |
| Desktop reports a copy | Question | Display frame |
| Software reply | Question | Surface |

Of 1,741 user fault entries, 1,514 came from thread 171 on CPU2 and 227 from thread 173 on CPU3. Run records identify 171 as the program leader for both. These counts alone do not measure time lost to faults.

The thread identifier follows a thread when it moves. The question number follows work when the receiving thread differs from the sender. A surface identifies a display target reused over many requests. Grouping by surface alone would combine the three submissions recorded here.

A GPU list number belongs to an engine. A software question can cause several further service calls. None of our current fields carries the original question into every one of those calls. The trace can identify a possible relationship from time order, but cannot prove it without that shared identifier.

## Reconstruct one request

Read the raw file `notes/hw-runs/2026-12-28-trace-second.txt` or the converted `sources/room.json` in F12-TRACE. The host exporter divides elapsed nanoseconds by 1000 for the microsecond timestamps used in its JSON. Here the table uses milliseconds.

| Elapsed ms | Observation | Matching key |
|---:|---|---|
| 0.689610 | Browser drawing submission | 98499 |
| 2.752760 | Graphics list accepted | Engine 2, list 2254 |
| 6.687314 | Graphics status reported | Engine 2, list 2254 |
| 6.792659 | Draw service answers the drawing stage | 98499 |
| 9.088687 | Display copy recorded | 98499 |
| 14.106996 | Kernel prepares the browser reply for surface 770 | 98499 |

Start with the four rows carrying 98499. The interval through the drawing answer is 6.103049 ms. The next interval through the copy is 2.296028 ms. The final interval is 5.018309 ms. Adding these three intervals recovers the full request duration. Adding the graphics interval again would count overlapping time twice.

The two engine observations span 3.934554 ms. In `book/kern/devloop/kernel/names.c`, `g_run` observes a successful submission after the kernel accepts the list. The status hook in `g_done` observes when the service reaches reporting. Checking the status can itself be delayed, and the service has a timeout. This pair measures the host's observation interval. Direct hardware timestamps would be needed to delimit the execution itself.

## Where the last five milliseconds can go

The display code in `kernel/surface.c` separates selection, copying and release. When the desk selects a picture it can enter the TOLD state. The copy notification in `surface_told` records a display frame number. The event is called flip in the export for consistency with the existing `owners_flip` hook. It is a software marker. It does not show when panel scanout reached a pixel.

```text
surface_told     record copy and update target frame
surface_turn     inspect current display frame
                 if target is still ahead, leave this turn pending
                 otherwise mark the turn done
surface_show     observe done and record the reply
```

For question 98530 the copy was recorded at 25.231064 ms and the reply at 29.951203 ms. This leaves 4.720139 ms. Two similar durations suggest a useful experiment. Record the first instant the display frame reaches the target, then record the first service poll after that instant. That would separate a required presentation wait from time the service could have replied sooner. Changing scheduler policy before making that distinction could spend more processor time while leaving the deadline unchanged.

## How to stop collection

A single shared array would require all processors to claim entries in one place. Instead each processor writes a private array. In `kernel/owners.c`, `timeline_write` disables ordinary interrupts locally, marks the processor busy and checks the active session again. It appends one record or increments the omitted count. It then clears the flag and restores the previous interrupt state. A producer never waits for another processor.

Why check the session twice? Imagine that a thread observes capture 1 enabled, is interrupted, and resumes after CPU0 has stopped capture 1 and started capture 2. If the thread appended now, the second capture would contain an observation begun in the first. Comparing the saved session to the current session while marked busy excludes that write. CPU0 closes admission before inspecting the busy flags. Sequentially consistent operations order those checks. CPU0 polls each busy flag until it reads zero. A writer that passed the second check clears that flag only after updating its record and count. CPU0 can now expose those records to the collector.

The first hardware test uncovered a separate lifetime problem. Generation 49 recorded 1,935 events on CPU0, 94 on CPU2 and 1,533 on CPU3. The collector disabled sharing before reading the pages. That reduced the online count to one. A subsequent header read produced only session 2, count 1935 and zero losses. The arrays still held the other events. The reader used the online count as its loop bound, so it exposed only slot zero.

Generation 50 enumerates all 16 storage slots when resetting, stopping and reading. Offline slots with no work have zero counts. Each array holds 4096 records of 24 bytes. The arrays cost 1.5 MiB in total before metadata and alignment. A busy processor cannot use the empty space of another processor. That is the cost of the simple private write path.

## Check what reached the reader

The short capture requested a 45 ms sleep between start and stop. Timer and scheduling delays can extend that window. The last event occurred 45.902572 ms after start. The kernel recorded 2,970 events on CPU0, 2,070 on CPU2 and 446 on CPU3. Their sum is 5,486 and every omission counter was zero. The host added duration records for two complete questions, giving 5,488 events. Perfetto's trace processor imported exactly 5,488 rows in its slice table.

The longer stress test deliberately exceeded capacity. With capture off, on, and off again, the browser took 19.447, 22.827 and 17.811 ms per visible reply. No audio frames were missed during those intervals. The middle trial was slower than both controls. Once the arrays fill, each subsequent event still takes the admission path and increments a loss counter. That interval cannot support continuous timing analysis. Use short recordings and keep the loss counters with the data.

## Repeat the analysis

In the project root, use a Python environment with perfetto and protobuf installed. The ticket stores the collector, exporter, import checks and recorded input. These commands operate on the saved trace without touching the laptop.

```sh
ticket=$(echo ttmp/2026/12/28/F12-TRACE--*)
log=notes/hw-runs/2026-12-28-trace-second.txt
python3 "$ticket/scripts/02-export.py" "$log" > out/room.json
python3 "$ticket/scripts/03-check.py" out/room.json
```

Open the JSON in [Perfetto](https://ui.perfetto.dev/). Process 1 contains CPU events with track numbers one greater than processor indices. Process 2 contains completed request intervals keyed by question. The exporter retains relative nanosecond precision in the raw input and reports lost counts in the output metadata. Its checks reject incomplete pages, duplicated offsets and session mismatches.

Find question 98555. The submission appears at 31.683040 ms. There is no completed duration for it. Check that the short window has zero reported losses. That leaves the boundary of observation as a possible explanation. A submission without a matching reply during this window alone cannot establish a failed drawing operation.
