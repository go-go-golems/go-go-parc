---
title: 'LUMA-016: How Worlds schedules a stereo frame'
aliases:
- LUMA-016
- Worlds frame scheduler
tags:
- project
- webgl
- stereoscopy
- rendering
- performance
status: active
type: project
created: '2026-12-28'
repo: /home/manuel/code/wesen/2026-12-17--luma-linux
---

# How Worlds schedules a stereo frame

In a valley from chapter 28 of *Programs that write worlds*, the right eye issued 163 draw calls. In a second run it issued zero. In both runs the browser called the display loop 60 times per second and the viewer finished 20 stereo pairs per second. Where did the saved time go?

A *draw call* asks the graphics processor to draw a set of primitives such as triangles. A *stereo pair* contains enough information to show a single state of the world to both eyes. In the observed schedule each callback did one of three jobs in order. S advanced the simulation, L rendered the left eye and R completed the right eye and published the pair. In the second run, R simply marked the left picture and its depth data as the source for both eyes and published the result. R still had its own callback.

After the scheduled jobs, a separate display operation projected the stored pictures for the current position of the head. In the second run this same projection also adjusted for the separation between the eyes. These two adjustments solve different problems. Head motion changes the viewpoint over time. Eye separation produces two viewpoints at the same instant. They can be calculated together when displaying a single stored picture.

> [!summary]
> Worlds makes two scheduling decisions. It decides which jobs to execute together and how many pixels to draw. Reducing the cost of a job changes what the program can afford. The schedule changes only after its timing tests pass.
>
> Under a steady 60 callbacks per second, the stereo schedules in the current code can complete 20, 24, 30 or 40 pairs per second. We will derive those rates, run the scheduler directly and compare its output with a live browser trace.

## Read the three rates first

Worlds is a Linux viewer for VITURE Luma Ultra glasses. It can also run in an ordinary browser window using the mouse to control the direction of view. The local landscapes and the imported textbook and game visits share a display loop. A *visit* opens a selected example, floor or night in that loop. The [[PROJECT REPORT - LUMA-015 - What one eye can tell us about the other|preceding investigation]] measured the cost and image error of reconstructing the right view. This chapter examines what happens between successive pictures.

Press **F3** to show the dashboard. **Shift+F3** holds its current readings while the world keeps running. Press Shift+F3 again to resume with a new history. The picture below is a capture from Chrome with the two-eye viewer running at 1920 by 600 on Intel Iris Xe graphics. There was no tracker attached. The viewer was rendering the ordinary independent views of `valley28-4`.

![A dashboard capture of the valley, showing 60 callbacks, 21 steps and 20 published pairs per second](_assets/luma-016-stereo.png)

*Read the first three numbers together. During the reporting interval, the viewer received about 60 callbacks per second, advanced the simulation at a rate of 21 steps per second and finished 20 pairs per second. The bottom row records the recent job order. The age of 33.3 ms is measured from the callback that drew the source.*

The three numbers count different events.

- **Refresh** counts calls to the browser’s `requestAnimationFrame` callback during active measurement. A callback gives JavaScript an opportunity to prepare an image. This counter cannot tell us when the physical display emitted light.
- **Steps** counts advances of the simulation. An animal can change pose, a visitor can collect an object and a lamp can move during a step.
- **Pairs** counts completed stereo states. In a mouse window, **Views** counts completed single-camera states. Each completed state may be displayed several times.

A reporting interval can end after a step and before the corresponding pair finishes. The rates are also rounded. In the capture, the extra step at the end of the sequence explains why the middle number can exceed the third. A sustained divergence would call for a different investigation.

### Why a held picture can still respond to a turn

Imagine standing still and turning your head while an animal walks across the valley. The head can turn during every callback. The animal changes position only when the simulation advances, and its new position becomes visible only when the rendering for that state is complete. Between completions the viewer adjusts the previous picture for the latest head pose. This operation is called *reprojection*.

The stage keeps a published pair in `pairs[0]` and a pending pair in `pairs[1]`. A source picture includes colour, a grid of inverse depths, the camera transform and the projection used to draw it. Inverse depth is the reciprocal of distance along the viewing axis. It lets a nearby point move farther across the image than a distant one under translation. Reprojection cannot supply an animal pose that the simulation has yet to compute.

The diagram separates work that advances the world from work that presents it. The lower path runs on successive callbacks even when the upper path has published nothing new.

```mermaid
flowchart TD
    A["Browser callback"] --> B["Observe head pose and update walking"]
    B --> C["Choose the next job or jobs"]
    C --> D["Step, left or right in sequence"]
    D --> E{"Complete state?"}
    E -->|Yes| F["Publish the pending pair"]
    E -->|No| G["Keep the previous pair"]
    F --> H["Read the published pair"]
    G --> H
    B --> I["Latest head pose"]
    H --> J["Reproject for each display eye"]
    I --> J
    J --> K["Draw the foreground and report timing"]
    style H fill:#d3eee6,color:#17332b
```

There are two ways to get a right image in imported stereo visits. With independent rendering, the right job draws a second scene from the other eye. With `tune=reuse`, it publishes a pair marked `borrowed`. The display then uses the left source with the right destination camera. The display still makes a draw for the right projection. It is charged to presentation. The zero in the opening example belongs to the right *job* alone.

## Execute the loop by hand

Begin in `worlds/luma/world.ts` at `refresh(now)`. The browser supplies a timestamp in milliseconds. The function requests another callback, reads tracking and input, and lets the pilot walk. During normal operation it then chooses jobs, arranges the foreground and presents the latest pair. An abbreviated version follows.

```text
if no completed pair exists
    execute jobs until a pair is ready
    restart the job sequence
else if the refresh period is still unknown
    collect another callback interval
else if Budget.jobs equals 2
    execute Turns.next()
    execute Turns.next()
else
    execute each job returned by Turns.refresh()

arrange menus and labels
show the latest complete pair using the current head pose
when the reporting interval ends, evaluate the timing samples
```

This sketch omits loading and transitions between lands. Those paths can return early. It also omits spare time used by the long landscape to prepare upcoming terrain. These details matter when investigating a slow entrance.

Three features of startup affect the first readings. The viewer finishes an initial pair in one callback so that it has something to display. That callback may include shader compilation. The viewer then collects 25 callback gaps and takes their middle value as the period. The code calls this value `period`. Resizing the window starts the estimate again. Finally, the feedback rules require more than four completed states in a reporting interval before they act. A first report can therefore look very different from later ones.

The period is an estimate of observed browser cadence. If callbacks are already slow throughout calibration, the estimated target can itself be slow. A dashboard showing few missed periods under those conditions gives weak evidence about performance relative to the panel’s nominal refresh rate.

### What each job owns

The ordering is defined by `Turns` in `worlds/luma/turns.ts`. Its method `next()` returns the current job, advances an index modulo the number of eyes plus one and increments a moment counter when the sequence wraps. The counter starts at zero. A two-eye sequence runs step, left, right. A one-eye sequence runs step, left.

| Symbol | Operation in `toil` | Observable effect |
|---|---|---|
| S | `step(now)` | Advance the land and stage, update sound for the visit, prepare the camera and possibly update shadows |
| L | `aim()` and `stage.world(0)` | Hold the source pose and render the first eye. A mouse view is complete here |
| R | `stage.world(1)` | Finish the second-eye work and publish the pair |
| + | Execute the adjacent jobs in order in one callback | Present only after both have run |

Both eyes must describe the same simulated moment. A simulation step inserted between L and R would let a moving object occupy different positions in the two eyes. An R followed by an S is safe because R publishes the completed pair before S changes the world. The next display reads the published textures while the new state is prepared.

The step uses elapsed time since the previous step, capped at 50 ms for imported visits and 100 ms for local worlds. Walking has its own callback delta capped at 100 ms. At a steady 60 callbacks per second, three callbacks take about 50 ms. If those three callbacks instead take 75 ms, an imported stage advances its simulation by at most 50 ms in that step. The difference is lost from that update. A slow step rate can therefore affect simulated time as well as motion smoothness.

## Count completions over a full cycle

The **Jobs** number selects a dispatch rule. It is easy to misread it as a strict count of jobs that will run on every callback. At `Budget.jobs = 1` the loop makes one call to `Turns.refresh()`. That call can return a single job or a right job followed by a step. At `Budget.jobs = 2` the loop takes exactly two jobs from `next()` and bypasses the join decision. The dashboard labels the current `Turns.level` as **Join**. Level zero keeps jobs separate. Level two joins every R to the following S. Level one makes that choice on alternate moments.

Why alternate? The local renderer updates a sun shadow map on even-numbered moments. It measures those steps separately because they can be expensive. At level one the viewer joins only the following step that lacks this scheduled shadow work. `next()` advances the counter when it returns R, so `refresh()` tests the parity of the *next* moment. For example, the first step belongs to moment zero. When R finishes moment zero, the counter advances to one. The next step is odd, so level one runs it in that same callback. When R finishes moment one, the counter advances to two. The next step is even, so it gets its own callback.

The imported stages keep this same ordering. Their `sun()` method in `worlds/luma/visits.js` is empty because their own draw routines schedule shadows. For these visits, the parity inherited from the local viewer is a scheduling convention. It does not tell us that an imported shadow map was drawn.

Here are repeating groups after startup. Read each space as a boundary between callbacks.

| Mode | Jobs | Join | Repeating group | Completions at 60 callbacks/s |
|---|---:|---:|---|---:|
| Stereo | 1 | 0 | `S L R` | 20 |
| Stereo | 1 | 1 | `S L R+S L R` | 24 |
| Stereo | 1 | 2 | `L R+S` | 30 |
| Stereo | 2 | Ignored | `S+L R+S L+R` | 40 |
| Mouse | 1 | Ignored | `S L` | 30 |
| Mouse | 2 | Ignored | `S+L` | 60 |

In the second row, five callbacks finish two pairs. Multiply 60 by 2/5 to get 24. In the fourth row, `refresh` calls `next()` twice directly. Three callbacks execute six jobs and finish two pairs. Multiply 60 by 2/3 to get 40. The choice of two jobs can group a left and a right draw in a single callback. That possibility explains why the cost of both eyes enters the budget calculation.

The figures come from running the actual classes in `scripts/trace.mjs` under the LUMA-016 ticket. The script fixes each policy, passes through the initial parity cycle and counts completions in 60 calls. Sixty is the common multiple of the group lengths 2, 3 and 5 corresponding to one second in this example. No graphics workload runs in this test. If a browser only delivers 45 callbacks per second, the first row predicts about 15 pairs per second.

## Decide when a join is affordable

The viewer calls `tell(now)` after more than a second has passed since the previous report. The timing objects come from `reverie/luma/stopwatch.ts`. Each tracks time on the CPU while JavaScript submits work and, where the browser supports elapsed-time queries, time on the GPU. Results from the GPU may arrive several callbacks later.

For a job, `Stopwatch.read` takes the upper median of its CPU samples and the upper median of the available GPU samples. It returns the larger of the two. It also saves a slower sample for each processor, using the sorted element at index `floor(0.8 × (n − 1))`. The scheduler uses these slower estimates for joining. An absent set of samples contributes zero. When GPU timing is unavailable the dashboard makes that absence explicit.

### A numerical example

Suppose the observed period is 16.67 ms. Consider the following illustrative slower samples, in milliseconds. They are inputs to a calculation, separate from the browser capture.

| Job | CPU | GPU |
|---|---:|---:|
| Right | 3 | 6 |
| Present | 1 | 1 |
| Ordinary step | 5 | 2 |
| Shadow step | 6 | 8 |

A proposed level-one callback contains a right job, an ordinary step and presentation. Its CPU sum is 3 + 5 + 1 = 9 ms. Its GPU sum is 6 + 2 + 1 = 9 ms. `Turns.judge` divides the larger sum by the period. The load estimate is about 0.54. For level two, substitute the shadow step. The CPU sum becomes 10 ms and the GPU sum becomes 15 ms. The estimate is about 0.90.

The program adds costs on each processor separately because CPU submission and GPU execution can overlap. This is an estimate. The slower samples can come from different moments and the estimate omits some other work in the callback. The program therefore checks how many callbacks actually arrived. It computes a *kept fraction* by multiplying the observed callback rate by the estimated period in seconds. Sixty callbacks per second with a period of 1/60 second gives 1. Fifty-four gives 0.90.

Here are the existing policy constants in `Turns.judge`. They describe the implementation at `cc02c01`. The experiment did not fit new thresholds.

- To advance, the proposed level's load must be at most 0.80 and the kept fraction at least 0.96. The initial wait is three consecutive qualifying decisions.
- At a positive level, the viewer retreats one level when current load exceeds 0.95 or the kept fraction falls below 0.92. It clears the run of qualifying decisions and doubles the wait for another promotion, up to 60 decisions.
- Between the promotion and retreat limits the program can stay at its current level. This separation of limits is called hysteresis. It reduces repeated switching near a boundary.

With a kept fraction of 1, our example can advance from level zero to level one. The proposed load of 0.90 prevents a further promotion. A later kept fraction of 0.90 forces a return to zero even when the local timing estimates remain small. The next promotion now needs six qualifying decisions. You can follow these transitions in `worlds/test/input.test.ts`.

## Decide how many pixels to render

The second decision belongs to `Budget` in `reverie/luma/schedule.ts`. That file also defines a class called `Schedule` for another job sequence involving tiles. The Worlds viewer imports `Budget` and `SIZES` from that file. Its ordering comes from `Turns`. The distinction matters when choosing where to change the implementation.

The budget initially selects scale 0.60 from a table running from 0.50 to 1.00. Scale multiplies each linear dimension of the internal picture. Render targets also have a margin for head movement. Holding the margin fixed, increasing scale from 0.60 to 0.65 multiplies the pixel count by approximately (0.65/0.60)² = 1.174. A larger image therefore costs about 17.4% more pixels. Geometry and simulation do not generally follow that law.

The method signature is `Budget.judge(world, show, period, chip = world)`. The caller supplies durations in milliseconds. The first argument describes the entire left job and the fourth isolates its GPU cost. Use `world` for the larger of the left job's CPU and GPU medians, `chip` for its GPU time where available and `show` for the cost of presentation. `Budget.judge` constructs three estimates.

```text
one    = chip + show
both   = 2 × world + show
larger = chip × (nextScale / currentScale)² + show
```

The last estimate becomes infinity at the largest size. With automatic resolution and one job selected, the controller reduces the size by one position if `one` exceeds 80% of the period. Otherwise it waits through four qualifying decisions. It then prefers a larger picture if `larger` is below 65% of the period. Only if that choice fails does it try two jobs when `both` is below 70%. With two jobs selected, `both` above 85% sends the budget back to one job. Pinning a size in the menu prevents size adjustments and retains a separate test for two jobs.

Take a 16.67 ms period, a left cost of 6 ms on the GPU, a CPU time of at most 6 ms and 1 ms for presentation. The predicted cost at 0.65 is about 8.04 ms, below the 10.84 ms growth limit. Four calls to `Budget.judge(6, 1, 1000/60, 6)` in the trace raised scale to 0.65 and left the number of jobs at one.

Now reconsider the opening experiment. Even if the right job costs almost nothing, `both` still uses twice the **left** cost. The budget has no right-eye argument. The join controller does see the right cost, but it needs sustained evidence before it promotes a level. A cheaper right job can free GPU time with no immediate change in either counter. The short browser sample cannot tell us whether the level would have risen later.

### A browser without a GPU timer

Consider a browser that has returned no useful GPU query for the left eye. The caller still needs values for the budget.

| Mode | First argument, `world` | Fourth argument, `chip` |
|---|---|---|
| Mouse | Synthetic duration from `Guess.cost` | Same synthetic duration |
| Stereo | Left CPU median when GPU data is absent | Same left CPU median |

In a mouse window the viewer uses at least 15 ms for its pacing calculation. Without a measured left GPU time, `Guess.cost` in `worlds/luma/turns.ts` turns the observed kept fraction into a synthetic cost for the budget. Below 0.88 it returns a whole period and remembers the unsuccessful size. With good delivery it returns a quarter of a period when growth is allowed and 0.6 of a period when the next size would reach the remembered limit. The first limit lasts 20 decisions and later waits can double to 600.

Stereo has a different fallback. It passes the measured left job cost when the chip time is missing. As a result CPU submission can influence the size decision even when GPU execution is what limits the viewer. The dashboard displays **Timers unavailable** in either case. An estimated budget input would be misleading in the GPU measurement column.

## Why aim ahead when we can correct the picture later?

Assume level zero and one job per callback. Set time zero at L. At time one period, R completes the pair and the viewer shows it. At two periods the next step runs. At three periods the next left job runs. The same published source is still in use at both of those presentations. At four periods another R replaces it.

The previous source was displayed at offsets 1, 2 and 3 periods from L. A camera aimed at offset 2 is never more than one period away from any of those three targets **in time**, under a steady schedule. At level two the offsets are 1 and 2. Their middle is 1.5. `Turns.ahead` returns those values or chooses between them according to the next moment at level one. In one-job mouse mode the offsets are 0 and 1, so the midpoint is 0.5.

In two-job mode the viewer uses one period for stereo and zero for a single view. `aim` converts the selected offset into seconds and calls `Pilot.head` in `reverie/luma/pilot.ts`. The pilot estimates motion from recent samples and bounds the extrapolated position and rotation. `stage.hold` records the result for the eye jobs. At presentation `show` requests the current pose and preserves the published body turn until the new pair is ready. This last detail matters for discrete turns that rotate the body by many degrees in a single input action.

Why do both prediction and correction? Reprojection has only the colour and depth within the stored picture. A sudden turn may require pixels outside it. Aiming near the middle reduces the displacement that the display must correct for smooth motion. It cannot guarantee that the predicted pose will be correct when the wearer stops suddenly.

The dashboard's **Age** field is the median difference between the current callback timestamp and the one at L for the published pair. A value near 33.3 ms at 60 Hz is consistent with the three offsets above. The age does not subtract the prediction horizon. It excludes physical scanout and cannot measure motion-to-photon latency.

## Inspect a live trace without changing the job order

Each renderer calls `lap(name)` at boundaries in the stage code. For example, `lap('scene')` begins the main scene and `lap('glow')` begins filtering. The library's `watch.js` forwards these names to an observer in `watch.clock` when one is installed. A separate `Stopwatch` in the viewer times the complete job.

The implementation in `worlds/luma/dashboard.ts` installs a temporary observer on the active product's `watch.clock` during a timed job and restores the previous observer afterward. The observer uses the names to divide the CPU step into sections and the GPU eye timer into passes. The local and imported stages have their own module instances. Connecting to the local observer alone would miss every imported stage marker.

The existing stopwatch already opens an elapsed-time query around an eye job. WebGL permits only one active query for that target. Starting another around each pass would produce invalid operations. The stopwatch instead ends its current interval at a pass boundary and immediately starts another. The job enters the timing history when all its intervals are available. Repeated sections with the same name are added together within that job. The scheduler receives the total. The dashboard receives the breakdown. When the graphics clock reports a discontinuity, the viewer discards pending readings across all its timers.

The dashboard has several different sampling windows. They answer different questions.

| Reading | Interpretation |
|---|---|
| CPU | Median elapsed submission time for each job in the latest report. Animation includes the live, row and skin sections of the step |
| GPU | Median time per named pass among completed jobs containing it. The two eyes are pooled. Intermittent shadows can be expensive when present |
| Left and right | Median draw calls and triangles over all passes of each eye job. Reuse can have zero right calls and a nonzero presentation cost |
| Visible objects | Distinct render objects submitted in the left main scene. A mesh with many instances counts once |
| Frame interval | Up to 120 recent callback gaps. A gap is orange when its rounded number of periods exceeds one |
| P50, P95, P99 | Nearest-rank percentiles of callback gaps over up to 60 reporting intervals. The sample count appears beside them |
| Scale | Final internal scale in each of the last 60 reports. A pinned value is labelled separately |

The dashboard uses the nearest rank for displayed distributions. The scheduler retains its own sampling rules. Do not sum the GPU medians to recover the cost of a representative eye. The passes can occur at different frequencies. Similarly, animation is already included in the CPU step.

Counting visible objects exposed a concrete instrumentation error. The pasture rendered its opaque objects and then its transparent objects in separate calls. Three.js replaced the scene render list on each call. Sampling only the last list gave a count of one. The corrected observer accumulates the union during the main scene pass. It counted 91 objects in the later browser trial. This is a count of submitted scene objects. It cannot establish which fragments survived depth testing.

### What the browser checks established

The test in `worlds/test/dashboard.mjs` exercised independent stereo and reuse in the valley, a mouse visit with the timer extension deliberately hidden, and the local pasture. It also checked hold, resume, hide and reopen. The two stereo captures both reported one job, join level zero and a 55% scale. In the independent trial, the left job issued 240 calls and the right issued 163. In the reuse trial the corresponding counts were 240 and zero. Both intervals showed 20 completed pairs per second. In the mouse trial the viewer reported 30 views per second with GPU timings unavailable.

The experiment used short observation windows in Chrome with hardware WebGL. It did not measure a physical headset or sustained temperatures. Query boundaries, object counting and drawing the overlay also consume resources. For a final performance comparison, measure with diagnostics disabled as well. The earlier fixed-work experiment synchronized on a pixel read. This live observer never waits for an outstanding GPU query to finish.

## Reproduce the schedule and test a prediction

The dashboard source revision is `cc02c01` in the Luma Linux repository. The accompanying ticket directory `ttmp/2026/12/28/LUMA-016--live-worlds-performance-dashboard` contains `scripts/trace.mjs`, `various/trace.txt` and `various/dashboard.txt`. From the repository root with Node 24, run the following to inspect the schedule without a browser.

```sh
node ttmp/2026/12/28/LUMA-016--*/scripts/trace.mjs
cd worlds
pnpm test
```

To inspect a visit, use the pinned December 25 archive at `~/Downloads/worlds-workspace.zip`. From `worlds` run `pnpm install --frozen-lockfile`, `pnpm collection` and `pnpm reader`. Open the [mouse valley with the dashboard](http://127.0.0.1:8080/walk/visit.html?mouse=1&scene=valley28-4&perf=1). For the stereo viewer, use `./luma.sh --book=valley28-4 --sim` in another terminal and press F3. The current numbers are also available in the browser console as `worlds.dashboard.latest`.

First check the mouse window. At **Jobs 1**, the sequence should alternate `S L`. Divide the callback rate by two to predict **Views**. The mouse trial in this investigation measured 30 views at 60 callbacks per second. Enabling reuse here cannot eliminate a second draw because this mode has only one eye.

Now switch to the simulated stereo viewer for the pair experiment. Try this prediction before looking at the pair rate. Find a stable stereo interval with **Jobs 1**, **Join 0** and a sequence repeating `S L R`. Divide the measured refresh rate by three. The pair rate should be close to the result, allowing for partial cycles at the reporting boundaries. Then repeat with `--tune=reuse`. If the grouping stays the same, the right draw count should fall to zero while the ratio stays close to three callbacks per pair. If the ratio changes, check the job sequence and scale first. The experiment distinguishes a change in work from a change in scheduling. A headset measurement is still needed to establish what the wearer sees.
