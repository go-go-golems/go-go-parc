---
title: "F12-OS - Which GPU engine was busy?"
aliases: ["Glimmung GPU activity"]
tags: [project, glimmung, graphics, performance]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which GPU engine was busy?

In the first measurement after the Framework Laptop 12 started kernel
generation 26, 8.924 seconds passed with zero commands submitted to
the three graphics engines. The screen could still show a picture.
The display hardware can read the same image repeatedly from memory.
Drawing the next image requires separate work.

Glimmung is an experimental operating system on this laptop. Its
desktop includes Noise, a synthesizer whose Room view animates the
instruments. The [[PROJECT REPORT - F12-OS - Where the next Room frame waits|Room timing study]]
measured the delay between successive frames. A slow frame can spend
time in JavaScript, waiting for a drawing service or executing graphics
commands. How much time has the graphics processor actually spent
executing those commands?

## Reading the GPU app

Choose GPU from the Paper app bar or open its block in Blocks. On
the Classic desktop open the gpu service. After two readings, each
row reports an interval and a state at the end of it.

- **Render** executes drawing and compute commands.
- **Copy** moves or fills memory, including images.
- **Decode** handles video decoding on the first decoder supported by
  this driver.

An engine accepts lists of commands. The submission count tells us
how many lists entered its queue during the interval. The completed
time tells us the summed duration of lists the kernel observed
finishing. The final state tells us whether an engine still had an
outstanding list at the instant of the reading. An idle engine may
have completed many lists since the last reading.

## The two clocks

A CPU can measure the time between submitting a request and noticing
its completion. This duration includes delay before work begins and
delay until the CPU checks the result. Suppose a request finished
after four milliseconds and the CPU checked at six. Charging all six
milliseconds as GPU work would count two milliseconds of observation
delay.

The driver already records two timestamps in memory for each list.
Commands near the beginning and end of the list write the GPU's clock
to these locations. The clock advances at 12 ticks per 625 nanoseconds
on this machine. A list spanning 192,000 ticks spans 10 milliseconds.
This rate describes a timer. It stays distinct from the requested
operating frequency of the graphics hardware.

In `book/kern/devloop/kernel/graphics.c`, the function `give` assigns
a sequence number to each submitted list. The engine writes it to
a completion location. The function `settled` checks for that number
and ensures the context has stopped running. Only then does `worked`
charge elapsed device time to the engine.

```text
beats = timestamp_at_end - timestamp_at_start
elapsed_ns = beats × 625 / 12
observed_ns = time_completion_seen - time_given
engine.worked += min(elapsed_ns, observed_ns)
```

The CPU interval bounds the device interval. Both measurements can
include waits inside the command list. The result measures elapsed
command time. It cannot tell how many arithmetic units worked in
parallel or how many instructions they completed.

## Which interval owns a long list?

A completed list is charged once. Consider a list that starts 1.2
seconds before the first reading and finishes 1.8 seconds after it.
A second reading two seconds after the first includes three seconds
of completed work. The computed fraction is 150%. The app displays
`>100%` and fills the bar. The time and interval remain visible so
a reader can reconstruct the result. A subsequent quiet window can
have zero completed work.

The kernel's clock controller has another requirement. It can respond
to a long-running list before it finishes. Its `so_far` adds time since
submission to completed work. That estimate can decrease when the
device supplies a shorter final duration. Subtracting two such readings
could produce a negative result. The app uses only completed totals
and reports outstanding work separately.

## How much can a single percentage express?

The host test assigns 800 ms to rendering and 200 ms to copying in a
two-second interval. If the copy commands all ran during rendering,
at least one engine was active for 800 ms. If they ran entirely outside
rendering, at least one engine was active for 1,000 ms. Both executions
produce the same totals.

| Reading | Work | Share |
|---|---:|---:|
| Render | 800 ms | 40% |
| Copy | 200 ms | 10% |
| Decode | 0 ms | 0% |

The block names the busiest engine and shows its individual share.
For this example it reads **40% Render busy**. Calculating the time
during which any engine was active would require knowing which
intervals overlapped.

## The cost of asking

The kernel publishes one extra integer per engine. It divides
cumulative nanoseconds by 1,000 and calls the result `workedUs`. The
difference between two truncated endpoints has less than one
microsecond of rounding error. The service subtracts two snapshots,
converts microseconds to milliseconds and divides by the measured
elapsed time. A first reading establishes a baseline. Readings within
one second share it, so different panel rows cannot consume each
other's intervals. After more than a minute the next reading
establishes a new baseline.

The desktop uses its existing status updates. The service adds no
periodic task and acquires no engine. Reading the page still takes CPU
time, and drawing the page can itself require graphics work. The power
service already samples watts on its own interval. The GPU app shows
that value separately and labels any requested clock in MHz.

## Noise on the laptop

The test opened the Room view of Noise, sampled the counters, enabled
GPU drawing, and sampled again while the image changed. It then turned
off GPU drawing and waited for a quiet interval. For each reading the
test captured raw engine counters immediately before and after the
service call. The surrounding snapshots agreed in the drawing sample.

| Window | Duration in ms | Render lists sent | Render time in ms | Render share | Graphics W |
|---|---:|---:|---:|---:|---:|
| Quiet | 2,113.744 | 0 | 0 | 0% | 0 |
| Transition | 2,133.926 | 52 | 187.032 | 8.76% | 0.05 |
| Drawing | 2,122.758 | 56 | 214.619 | 10.11% | 0.77 |
| Stopping | 2,176.687 | 2 | 3.678 | 0.17% | 0.34 |
| Rest | 2,113.948 | 0 | 0 | 0% | 0 |

The raw render totals increased from 187,032 to 401,651 microseconds.
Their difference was 214,619 microseconds. Divide by 1,000 to obtain
214.619 milliseconds. Dividing by 2,122.758 milliseconds gives
0.1011 to four decimal places. At both endpoints the instantaneous
running flag was false. A monitor reading that flag alone would have
missed the work. Copy and Decode recorded zero in all five windows.

The power readings require separate interpretation. The latest
graphics sample had reached 0.77 watts during drawing and still read
0.34 watts as rendering stopped. Its sampling window is independent
of the engine readings. Dividing a power reading by a count of lists
from a different interval would not yield energy per list. The clock
policy supplied no frequency request in these samples. The operating
frequency remains unknown.

The rate is specific to this drawing workload. A low average can
coexist with a delay on one frame, and the number of submitted lists
need not equal the number of pictures displayed. Before optimizing
another shader, measure the gaps between submissions. Match each gap
to when the application produced the next command list and when the
driver received it. A long gap before submission limits what a faster
GPU program can improve.

## Checking the evidence

The repository records the generation 26 experiment under
`notes/hw-runs/2026-12-28-gen26-views.txt`. The window names used above
match the log. The report uses the measured interval for each row.
Rounded values in the table are for display.

An initial test of Classic stayed on “Reading GPU activity…”. The
test created a hidden frame. Hidden service pages skip refreshes.
A visible 380 by 560 pixel frame showed all three engines and a
2.01-second reading in `notes/hw-runs/2026-12-28-gen26-classic.txt`.
Paper's application button and block both opened the same view.

Ticket F12-GPU-LOAD contains the replay, browser and device scripts.
The kernel counter and sampling logic are in commit `2232eba`. The
shared display and its browser test are in `01400f6`. To inspect the
measurements directly, run the following expression in the local
service console. Run it again after two seconds.

```js
await services.gpu.read()
```

Compare the returned `over` with each engine's `ms` and `busy`.
A zero value of `over` means the service has established a baseline.
Only a later reading can establish an interval.
