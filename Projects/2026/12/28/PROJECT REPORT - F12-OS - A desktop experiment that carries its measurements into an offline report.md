---
title: "F12-OS - A desktop experiment that carries its measurements into an offline report"
aliases: [F12-POWER-LAB]
tags: [project, glimmung, energy, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A desktop experiment that carries its measurements into an offline report

Open Power Lab on the Framework Laptop 12 and request 100 milliseconds of packed arithmetic on logical processors 1 and 4. Select energy preferences 0, 128 and 255. The first run in our generation 66 test completed 630,754,000 rounds and consumed 1.706909 joules. Should we select the setting with the smallest energy number?

That decision requires a definition of a job. Here both workers stop according to a clock. A slower setting can complete less work and therefore consume less energy in the same interval. We need both completed work and energy before we can judge efficiency. This is the reason Power Lab carries the measured records into its exported HTML document.

## Follow a request from the screen

Glimmung runs a local desktop in a browser. Its Paper view can host a full page inside a frame. The page can keep its own controls and selection while the operator switches to another application. In `book/kern/devloop/js/services/desk/ui/paper-apps.js` we keep a frame per opened application and hide inactive frames. Switching from Power Lab to Noise and back therefore preserves the experiment. On a workstation the same page opens directly at `/services/desk/ui/powerlab.html` on the laptop's web server.

The page uses the ordinary `use("processors")` service interface. A service is a program that exposes named operations to the desktop. In this case the operation takes one data object.

```js
const processors = await use("processors")
const row = await processors.measure({
  body:"packed", ids:[1,4], epp:0, max:0, ms:100
})
```

These OS logical IDs identify one hardware thread of a large core (1) and one small core (4) on this F12. IDs 0 and 1 would share a physical core. EPP means energy performance preference. Zero favors performance, 255 favors energy saving and 128 is our default. The maximum is a performance ceiling in hardware units. Zero lets each processor use its own highest performance level. The request permits the processor to choose a speed. We must measure the speed it actually delivered.

The processors service checks the workload name, worker count and duration and checks that the automatic heat policies are inactive. A request with a duration of zero selects 100 million iterations per worker. Timed cells run up to 500 ms, the point where the existing native workload introduces a one-millisecond sleep to give other programs a turn. An active heat policy could change the preference during measurement. The experiment builder checks the processor indices and the two integer settings in the range 0 to 255. Duplicate processor numbers would collapse two independent lanes onto the same logical processor and are rejected.

```
form values -> one processors.measure call per preference
            -> experiment, scenario and workload builders
            -> native threads and package energy counter readings (RAPL)
            -> one result row
            -> table, selectable points and active frequency display
```

The form does not send a program supplied by the operator. The service invokes the same JavaScript builder used in [[F12-EXPERIMENT-DSL]]. That preserves the validation, placement and cleanup behavior investigated in [[F12-HWP-LAB]]. A second implementation inside the browser would need to reproduce the kernel's argument encoding and know which measurements are taken before cleanup.

## Read a result with its units

The fixed-duration test uses a packed add instruction. One iteration updates four 32-bit elements. The table divides completed rounds by outer time. All rates below count complete packed iterations, never individual element additions. The worker clock measures its own loop. The outer time includes launching the threads, waiting for completion and reading the counters.

| EPP | Total rounds | Outer ms | Package J | Package W | Million rounds per second |
|---:|---:|---:|---:|---:|---:|
| 0 | 630754000 | 102.253 | 1.706909 | 16.693 | 6168.6 |
| 128 | 528602000 | 102.845 | 1.08301 | 10.530 | 5139.8 |
| 255 | 306911000 | 105.131 | 0.68158 | 6.483 | 2919.3 |

For the first row, divide 1.706909 joules by 0.102253 seconds to get 16.693 watts. Dividing by the requested 0.100 seconds would assign setup energy to a shorter interval. Divide the energy again, this time by 630.754 million iterations. The cost, where smaller is better, is 0.002706 joules per million rounds. The same calculation gives approximately 0.002049 at preference 128 and 0.002221 at 255.

In this sweep the lowest package power belonged to 255, the lowest energy per completed unit to 128 and the highest throughput to 0. Each preference has one observation, and the package counter includes the browser, kernel and other services. These three rows demonstrate how to compare quantities. They cannot establish an operating policy.

## Separate display work from the trial

A sweep freezes its inputs and awaits one service response at a time. The chart updates only after the runner has finished that cell and restored its settings. The operator can stop before the next request. A service error leaves previous rows available for export. This approach does not require a second mechanism to cancel a running thread and restore a partially applied processor setting.

The horizontal axis shows package watts. The vertical selector changes the quantity under examination. Throughput, normalized energy, worst start delay, longest release and active MHz answer different questions. Delay measures the time between scheduled and actual start. The longest release measures elapsed time from start to finish. Active MHz measures the clock rate during non-idle time. Filtering by workload, CPU group and preference narrows the comparison. Picking a row highlights its point and shows the active frequency of each processor. A processor may run fast for a small part of the interval. A high active frequency alone cannot establish high utilization.

## Deliver the same evidence without a connection

The first build displayed the form and ignored every click. Its scripts and styles were inline. The desktop's content security policy allowed scripts and styles loaded from its origin. We recorded the refusal in the browser console and separated `powerlab.html`, `powerlab.js` and `powerlab.css`. The policy stayed in place.

For export, the live page reads those three files from the same origin. It embeds the styles and renderer and serializes the row array into an inert JSON element. A less-than sign in serialized data becomes a Unicode escape so text cannot terminate the element. The offline startup path detects the data and removes the form and export controls. Selection and filtering run locally.

The transfer code comes from Noise, the desktop synthesizer. In `save.js` the panel sends successive parts to the file service and checks the acknowledged offset and completion flag. A workstation uses its browser download mechanism. Both paths accept a file name and a Blob, the browser's representation of a sequence of bytes.

## Check the result yourself

The F12-POWER-LAB ticket preserves the panel test, workstation test and policy probe under `scripts`. The panel completed two fixed integer trials on CPU4, saved the resulting document under `home:` and switched to Noise and back. The workstation saved both formats for the packed experiment. The check disabled networking, reopened the HTML, compared the energy values with the live rows, selected the third run and filtered down to one result. The ticket contains `sources/live.html` and `sources/live.json` from that exercise.

Try changing the vertical axis from throughput to joules per million rounds. Locate the setting with the smallest value. Then decide whether it can meet a required rate of five billion packed rounds per second. This last condition changes an efficiency comparison into a constrained selection problem. Establishing whether that choice survives repeated trials is the subject of [[F12-HWP-STUDY]].
