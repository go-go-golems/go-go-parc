---
title: "Doom off the page thread and a profiler in the compiler: melts that froze the page 1.17 s, -fprofile on every engine, C names for callgrind and gdb"
aliases:
  - PR #24 compiler-toolkit
  - CTK-028
  - ctk -fprofile
  - ctk runtime profiling
  - Doom on the runner worker
tags: [project, compilers, profiling, performance, browser, webassembly, doom, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/perf
branch: ctk-028/perf-profiling (head 15c24a5; code at c7c2754), against main at 0f36cec
pull_requests: ["#24 (CTK-028; open)"]
tickets: [CTK-028, CTK-026, CTK-027, CTK-019]
code_revisions: [7aa156b, 52506ff, e06f6a3, 57ce7e1, f18520e, c7c2754]
related:
  - "[[PROJECT REPORT - compiler-toolkit - The Compiler Workbench - SQLite and Doom Compiled in the Browser, Every Pass Traced, One 6 MB Page With No Backend - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Three Rungs of the Ladder - chibicc, MicroPython, zstd and xz Against Their Oracles, GC Roots for Stack-Scanning Collectors and zstd at 6.66 Times clang - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive]]"
---

# Doom off the page thread and a profiler in the compiler

The [[PROJECT REPORT - compiler-toolkit - The Compiler Workbench - SQLite and Doom Compiled in the Browser, Every Pass Traced, One 6 MB Page With No Backend - A Technical Deep Dive|PR #21 report]] described the compiler workbench: one HTML file that compiles C with ctk-c inside the browser, shows every optimizer pass, and runs the result, Doom included. The user played Doom in it and wrote: "workbench-full.html -> doom feels a bit slow when played, I would like to see fps and perf numbers. I suspect maybe something in the rendering is wrong? in fact, can ctk add profiling instrumentation?" Later in the same piece of work the user added: "btw it should be useful for native backends as well if possible (I don't know much about instrumentation, maybe it doesn't make sense to have it in the compiler itself for native work)".

This report covers **PR #24 (CTK-028)**, which answers those messages in three parts. The first part is a diagnosis: Doom's frame rate was measured from outside the page before anything was changed. Neither the compiled code nor the rendering was slow. The page froze for 1.17 s at every *screen melt*, the wipe effect Doom plays between game states. The fix runs Doom on a Web Worker, and a performance overlay shows the numbers. The second part is runtime profiling in ctk. It comes in two kinds: counters that the compiler inserts into the program (`-fprofile`), which work on every target, and C-named symbols in native output, which let external profilers such as callgrind and gdb name functions. The third part is the workbench's new Profile view and `workbench-core.html`, a 1.5 MB build of the page without SQLite and Doom.

> [!summary]
> - **The slowness was a blocked thread, not slow code.** In normal play the page drew 35 frames per second, which is Doom's own tic rate, and spent about 1 ms of each 28.6 ms frame on Doom. At each screen melt, doomgeneric runs a loop that busy-waits for the next tic and never returns to the browser; on the page's thread nothing was drawn for 1.17 s. There were 1.43 million `sleep_ms` calls in 10 s of the title loop. On a worker the longest gap between two frames on the canvas fell from at least 1,171 ms to 38–44 ms, and the page thread's time on Doom fell from 85.7 to 1.7 ms per second.
> - **Two kinds of profiling serve different questions.** Counters inserted by the compiler give exact counts of calls, basic blocks and C lines on every target, including the browser and the RV32 emulator, where no sampling profiler runs. They change the program they measure. Sampling and simulating profilers (perf, callgrind) leave the code unchanged but need symbols and only run natively. ctk now provides both: `-fprofile=calls|blocks|time` runs as mid's last pass, after the optimizer; the x86-64 and AArch64 output gives every function a local alias with its C name.
> - **What the counters cost is now measured.** On Doom's DEMO1 timedemo, `calls` cost 2–3%, `blocks` 11–14%, and `time` 63% natively but 20× in the browser, because every clock read there is a call from Wasm into JavaScript. Both engines report the same counts. The hottest C line is `R_DrawColumn`'s inner loop, r_draw.c:139, executed 317,864,166 times: 24.5% of the estimated work.
> - **One accounting error survived into the PR.** The in-page timedemo's split into "Doom" and "wait" columns is wrong. Re-measuring it for this report showed that the first melt runs inside `doom_start`, before the timed loop starts, but its waiting is still subtracted from the loop. The cost ratios are unaffected; section 5.3 has the evidence.

Section 1 gives the results. Section 2 defines the terms the rest depends on. Section 3 is the diagnosis and section 4 the worker. Section 5 covers the overlay and the in-page timedemo, including the accounting error. Section 6 explains the two kinds of profiling. Section 7 describes the pass and the counters' memory layout, and section 8 their cost. Section 9 covers the native symbols, section 10 Doom's hot spots, section 11 the Profile view and `workbench-core.html`, section 12 the tests and the gate, and section 13 what failed. The report ends with open questions, next steps, key points and the inconsistencies found in the sources.

## 1. The results

PR #24 has eight commits of its own on top of PR #21's branch, which was merged into main while this work was in progress (merge 8e28791). The commits are: Doom on the worker with the overlay (7aa156b); `-fprofile` in mid and the engines (52506ff); native symbols (e06f6a3); the Profile view and `workbench-core.html` (57ce7e1); apps/c's documentation (f18520e, c7c2754); and two ticket commits (cd97d83, 15c24a5). Outside the ticket folder the PR changes 34 files, with 1,485 insertions and 149 deletions.

| measure | before | after | record |
|---|--:|--:|---|
| frames drawn per second in play (E1M1) | 35.0 | 35.0 | `play-before-e1m1-10s.txt`, `play-after-e1m1-10s.txt` |
| longest time between two frames put on the canvas, 20 s of title loop | ≥ 1,170.7 ms | 38.4 ms | `play-before-title-20s.txt`, `play-after-title-20s.txt` |
| the same, 10 s of E1M1 | not recorded | 43.8 ms | `play-after-e1m1-10s.txt` |
| page-thread ms per second spent on Doom, title loop | 85.7 | 1.7 | the same files |

| profiling mode | browser (worker timedemo loop) | native x86-64 (ctkc-doom process) | Wasm size |
|---|--:|--:|--:|
| none | 1,299 ms | 5,465 ms | 451,644 B |
| `calls` | 1,331 ms (+2%) | 5,637 ms (+3%) | 463,951 B |
| `blocks` | 1,484 ms (+14%) | 6,090 ms (+11%) | 726,335 B |
| `time` | 26,227 ms (20.2×) | 8,887 ms (+63%) | 843,969 B |

Doom's speed in the browser does not depend on which compiler built it. In CTK-019's standalone page, the DEMO1 timedemo built by ctk-c took 110, 113 and 125 *realtics* (Doom's own timer, in 1/35 s units); clang's wasm32 -O2 build took 111, 114 and 117. Natively, on uu (the repository's timing machine, five rounds, one reserved core), Doom built by ctk-c ran in 1,039 ms, 1.13 times clang -O2's 922 ms; gcc's build took 871 ms. CTK-019 had measured 1,686 ms for ctk-c, so the optimizer work since then shows here too.

Correctness: the gate selected 43 suites and passed them all on uu and bling, with 435,107 checks passed and 9,315 skipped, on tree e85f63cdfbd5 (HEAD c7c2754). Csmith, comparing native output with gcc, agreed on 129 of 129 programs without profiling and 89 of 89 with `-fprofile=blocks`. Section 12 has the details.

All laptop numbers are rough: headless Chromium on a laptop whose load average was 7–12 during several runs, because other agents' tests were running. The timing that counts was taken on uu.

## 2. The concepts, in dependency order

- **Tic.** Doom advances its game state in fixed steps of 1/35 s, called tics. In normal play it renders one frame per tic, so 35 frames per second is the game running at full speed, not a slow game.
- **The page's thread.** A web page runs its JavaScript, its layout and its painting on one thread. While a JavaScript call (or a WebAssembly call made from JavaScript) runs, the browser can neither handle input nor present a new frame on screen.
- **`requestAnimationFrame` (rAF).** The browser calls a page's rAF callback once before each display refresh, about 60 times a second. The workbench used rAF to drive Doom: each callback called `doom_tick`, which ran one tic when one was due.
- **Web Worker and transfer.** A worker is a separate JavaScript thread with its own event loop. It cannot touch the page's canvas; it communicates by `postMessage`. An `ArrayBuffer` passed in the transfer list changes owner instead of being copied, and the sender's copy becomes empty.
- **Screen melt (wipe).** Doom's transition between game states: the old picture melts down column by column over about a second. doomgeneric implements it in `D_Display` as a loop that runs until the effect finishes (section 3).
- **Instrumentation.** Code added to a program so that the program records facts about its own execution, such as counters incremented on function entry. The results are exact, and the added code changes what is measured.
- **Sampling.** An external profiler interrupts the program at intervals (perf) or simulates every instruction (callgrind) and attributes time or instructions to code addresses. The program's code is not changed. The profiler needs a symbol table to turn addresses into function names.
- **Basic block.** A maximal sequence of instructions that is entered only at the top and left only at the bottom. Counting how often each block starts tells exactly how often each piece of straight-line code ran.
- **Name section and symbols.** A Wasm module can carry a custom `name` section that maps function indices to names; browsers' profilers use it. A native object file names code with ELF symbols, and a symbol with a type (`.type`) and size (`.size`) lets a tool attribute an address range to a function.

## 3. Measuring before guessing: why Doom felt slow

The user's hypothesis was the rendering path. It could have been the compiled code, the palette conversion in JavaScript, `putImageData`, or the browser's frame scheduling. The agent measured the built page as the user had run it, without changing the page.

### 3.1 The method

The measurement script (`scripts/01-doom-perf.ts`) launches headless Chromium on `workbench-full.html` and installs an init script before the page loads, with `Page.addScriptToEvaluateOnNewDocument`. The init script replaces `WebAssembly.instantiate`. When a module imports `ctk_dg` (the doomgeneric host interface), the wrapper wraps every exported function and every `ctk_dg` import in a timer, and it wraps `CanvasRenderingContext2D.putImageData` and `requestAnimationFrame` as well:

```js
const wrap = (name, f) => function (...a) {
  const t = performance.now();
  try { return f.apply(this, a); } finally { rec(name, performance.now() - t); }
};
```

`rec` keeps a count, a total, a maximum and a histogram per name. The page's own runner then receives the wrapped instance and runs Doom normally. After one second of warm-up the script takes two snapshots, N seconds apart, and reports the differences. The page is measured from outside, so the numbers describe the page that the user ran.

### 3.2 The numbers

| measure (laptop, headless Chromium) | E1M1, 10 s | title loop, 20 s |
|---|--:|--:|
| rAF callbacks per second | 59.9 | 56.6 |
| frames drawn per second | 35.0 | 35.1 |
| tics per second (35 = real time) | 35.0 | 33.2 |
| `doom_tick` calls per second, mean ms per call | 59.9, 0.554 | 56.6, 1.516 |
| `doom_tick` calls of < 1 / 1–5 / 5–17 / 17–50 / > 50 ms | 380 / 220 / 0 / 0 / 0 | 941 / 190 / 0 / 0 / 1 |
| longest `doom_tick` | 2.1 ms | 1,170.7 ms |
| `draw_frame` ms per call (palette loop, hash, `putImageData`) | 0.283 | 0.215 |
| `putImageData` ms per call | 0.071 | 0.054 |
| `sleep_ms` + `ticks_ms` calls per second | 0 + 340 | 71,429 + 71,731 |

In E1M1 the page was doing very little. `doom_tick` used 33.2 ms of each second. At 35 frames per second that is 0.95 ms per frame, out of a 28.6 ms frame period, and it includes `draw_frame` (0.28 ms), which Doom's Wasm calls from inside `doom_tick`. About 0.67 ms per frame was Doom's own WebAssembly. The rendering path cost about 0.3 ms per frame, of which `putImageData` was 0.07 ms.

The title loop shows the problem. One `doom_tick` call out of 1,132 took 1,170.7 ms, and in that window the page called the host's `sleep_ms` 71,429 times per second. A separate 10 s window of the title loop gives the clearest count: one `doom_tick` of 1,160.9 ms, tics at 31.4 per second, and 142,832 `sleep_ms` calls per second, which is 1.43 million in 10 s.

![Doom in the workbench before and after moving to the runner worker](_assets/ctk-pr24-frame-gap.png)

*Figure 1. Left: the longest time between two frames put on the canvas (log scale). For "before" the bar is the longest `doom_tick`, which is a lower bound on the gap, because no frame can be put while it runs. Right: the time the page's thread spent on Doom. Before, this was all of `doom_tick`; after, only `putImageData`. From `various/play-*.txt`, drawn by `scripts/06-vault-report-pr24-figures.py`.*

### 3.3 The cause in Doom's source

The 1.43 million calls come from `D_Display` in doomgeneric's `d_main.c` (lines 311–328), which runs the melt as follows:

```c
do {
    do {
        nowtime = I_GetTime();
        tics = nowtime - wipestart;
        I_Sleep(1);
    } while (tics <= 0);
    wipestart = nowtime;
    done = wipe_ScreenWipe(wipe_Melt, 0, 0, SCREENWIDTH, SCREENHEIGHT, tics);
    I_UpdateNoBlit();
    M_Drawer();
    I_FinishUpdate();
} while (!done);
```

The loop waits for each tic, advances the melt by one step and presents a frame with `I_FinishUpdate`, until the effect is done. On a native host, `I_Sleep(1)` sleeps and `I_FinishUpdate` puts a frame on screen, so the user sees the melt. In the browser, `sleep_ms` returned at once, which turned the wait into a spin over `I_GetTime`. `I_FinishUpdate` called `draw_frame`, which wrote pixels to the canvas, but the browser presents the canvas only after the JavaScript task returns. The loop did not return for 1.17 s. The user therefore saw the last frame before the melt, a 1.17 s freeze, and then the first frame after it. This happened at every level start, at the transition from the menu into the game, and on every page of the title loop. The sense that the game was slow came from these freezes, not from the rendering.

Two other observations ruled out the remaining suspects. The frame pacing at 35 frames per second on a 60 Hz display presents frames 16.7 and 33.3 ms apart, irregularly; that is Doom's own pacing and is the same natively. And the workbench's Wasm is the CLI's: it differs from the CLI's binary by 312 bytes (451,644 against 451,956), which come from the source paths (`/ctk/…` in the page).

## 4. Doom on a worker

The melt is doomgeneric's code, and CTK-019 keeps Doom's files unchanged. The fix therefore moves the loop instead of changing it. `apps/workbench/src/doom-worker.ts` is Doom's host on the runner worker that the workbench already had; `apps/workbench/src/runners.ts` is the page side.

```mermaid
sequenceDiagram
    participant P as Page thread (runners.ts)
    participant W as Runner worker (doom-worker.ts)
    participant D as Doom (Wasm)
    P->>W: { mode: 'doom', wasm, args, files } (wasm and files transferred)
    W->>D: doom_start()
    D->>W: ctk_dg.init(320, 200)
    W->>P: { doom: 'init', w, h }
    loop each tic, on a timer set to Doom's next tic
        W->>D: doom_tick()
        D->>W: ctk_dg.draw_frame(ptr, w, h)
        W->>W: palette -> RGBA into a free buffer, FNV-1a hash
        W->>P: { frame: buffer, hash, n } (buffer transferred)
    end
    P->>P: at the next rAF: putImageData(ImageData over the buffer)
    P->>W: { buffer } (returned for reuse)
    P->>W: { key } on keyboard input
```

The worker's design follows from what each thread should do:

- **Pacing.** The worker calls `doom_tick` from a `setTimeout` set to Doom's next tic on Doom's own clock: `base + (⌊since / TIC⌋ + 1) · TIC + 0.5` ms, where `base` is the first `ticks_ms` value Doom read. Doom's `TryRunTics` runs as many tics as are due, so the game keeps its speed when a timer fires late.
- **Conversion on the worker.** `draw_frame` converts the 8-bit frame through the palette into an RGBA buffer and computes the frame's FNV-1a hash, which the tests compare. The page thread then does only one `putImageData` of 0.05–0.08 ms per frame.
- **Two buffers in flight.** The page lends RGBA buffers. Each frame goes to the page as a transfer, and the page gives the buffer back after drawing it. With two buffers, at most one frame waits while the other is shown. When no buffer is free, the frame is not converted and counts as dropped. The page shows only the latest frame at each rAF and counts any frame it replaces as dropped.
- **Waiting that is measured.** `sleep_ms` now busy-waits for the requested time (`while (now() < end);`). A worker has nothing to sleep on without `SharedArrayBuffer` and `Atomics.wait`, and a page opened from `file://` cannot have them. During a melt one core is therefore busy, but the wait appears as time in `waitMs` instead of being hidden in 140,000 clock reads per second.

The first version of the worker still froze for 1,166.8 ms during melts. A worker blocked in Doom's loop does not run its event loop, so the page's messages returning buffers wait in its queue until the loop ends. Inside a melt the worker had no free buffer and dropped every frame. The fix detects that case: a `draw_frame` call that arrives more than one tic after the current loop started is inside a blocking run, and it gets a newly allocated buffer:

```ts
blocked = !m.timedemo && t0 - loopStart > 1000 / 35;
const fresh = blocked || (m.timedemo && t0 - lastPost >= 16);
const buf = free.pop() ?? (fresh ? new ArrayBuffer(n * 4) : undefined);
```

The page's thread is not blocked, so it shows those frames as they arrive. The same rule caps a timedemo, which also never returns to the worker's event loop, at about 60 posted frames per second. After the fix the longest gap between two frames on the canvas was 38.4 ms in the title loop and 43.8 ms in E1M1, and the worker's own `maxLoop` still read 1,169 ms. The melt still takes as long as before, but the user now sees it.

A second ordering bug appeared at the end of a timedemo. The worker posted `{exit}` before `{timedemo}`, and the page terminated the worker on the exit, so the result was lost. The result is now posted first.

## 5. The overlay and the in-page timedemo

### 5.1 The overlay

A "perf" button on the Doom canvas toggles a text overlay. The setting is kept in `localStorage`. Every 500 ms the worker posts cumulative totals (`DoomStats`: loops, frames drawn and posted, the gametic, ms inside Doom's loop, of which conversion and of which waiting, the longest single loop). The page takes differences between consecutive reports and prints:

```
fps 34.0  drawn 35.0/s  tics 35.0/s (35)
ms/frame game   0.47  convert   0.15
          put   0.06  wait      0.00  idle  27.88
dropped 1  raf 58/s  longest loop 1170 ms
optimizer on · wasm 709 KiB · profile blocks · trace R_DrawColumn
```

This is the overlay in the screenshot of section 11, taken for this report after 21 s of the title loop with block counters compiled in. `game` is the time inside `doom_tick` minus conversion and waiting. It includes the per-frame hash, about 0.05 ms. `idle` is the rest of the frame period. The last line repeats the compile settings, so that a screenshot of the overlay records what was measured.

### 5.2 The timedemo in the page

With `-timedemo demo1` in the run's arguments, the worker calls `doom_frame` (one tic, whatever the clock) in a loop as fast as it goes and prints frames per second and the split. This gives the page a speed measurement to compare with CTK-019's standalone page and with native builds.

### 5.3 An accounting error in the split, found while writing this report

The design doc's cost table (section 8) uses the timedemo's loop time and notes that it "includes a ~1.1 s melt in real time". The split in `various/page-profile-cost.txt` does not add up. For the build without profiling it reads `7156 frames in 1299 ms … ms/frame: Doom 0.019, convert 0.004, wait 0.157`. That puts Doom's own work for the entire demo at about 136 ms, yet the same demo executes `R_DrawColumn`'s inner loop 317,864,166 times. Even at one iteration per nanosecond, that loop alone takes over 300 ms.

The report agent re-ran the timedemo and timed it from the page (`scripts/07-vault-report-pr24-timedemo-wall.ts`, output in `various/vr24-timedemo-wall.txt`):

| quantity | value |
|---|--:|
| page: first frame, ms after clicking Run | 241 |
| page: exit, ms after clicking Run | 2,721 |
| page: first frame to exit | 2,480 ms |
| Doom's own timer: 87 realtics × 1000/35 | 2,486 ms |
| the worker's timed loop (`timedemoMs`) | 1,343 ms |
| difference: time outside the timed loop | 1,137 ms |
| the split's "wait": 0.158 ms × 7,156 frames | 1,131 ms |

The page's wall clock and Doom's own timer agree to 6 ms. The worker's loop timer misses 1.14 s, which is the length of one melt. The cause is in two places. In `doomgeneric_ctk.c`, `doom_start` calls `doomgeneric_Create`, and doomgeneric's `D_DoomLoop` ends with one call to `doomgeneric_Tick()`. The first tic, and the melt from the title screen into the demo, therefore run inside `doom_start`. In `doom-worker.ts`, `sleep_ms` adds every wait to `S.waitMs`, but the timed loop starts after `doom_start` returns. The split then subtracts from the loop a wait that was never part of it.

The consequences are limited. The loop times (1,299, 1,331, 1,484 and 26,227 ms) do not include the melt, so they measure Doom's work, and the ratios in section 8 stand. What is wrong is the split's "Doom" and "wait" columns and the design doc's parenthesis. Doom's time per frame without profiling is (loop − convert) / frames, about 0.18 ms, not 0.019. The fix belongs in `doom-worker.ts`: count `waitMs` only inside `loop()`, or time `doom_start` as well. It is not in this PR. The same 1.1 s offset explains why earlier records show more realtics than loop milliseconds, in the workbench (129 realtics against 2,568 ms) and on CTK-019's standalone page (110 realtics, 3,143 ms, against 1,974 ms of frames).

## 6. Two kinds of profiling, and which serves what

The user asked whether instrumentation belongs in a compiler at all when the target is native code. The answer depends on what question the profile is meant to answer.

A **sampling profiler** answers the question "where does the time go?" perf interrupts the running program at a fixed rate, for example every millisecond of CPU time. Each time it records the program counter, and optionally the call stack. After N samples, the fraction of samples that fall inside a function estimates the fraction of time spent there. The program is not modified, and the overhead is the interrupts. The results are statistical: a function that runs for 0.1% of the time may receive no samples at all. Sampling also needs a way to map addresses to names, which means a symbol table, plus a line table (DWARF `.debug_line`) to map addresses to source lines. callgrind is a different kind of external tool. It runs the program on a simulated CPU and counts every instruction exactly, about 50 times slower, but still without modifying the program's code.

An **instrumenting profiler** answers the question "how often does each piece of code run?" The compiler inserts code: on each function entry it increments the function's counter, and at the start of each basic block it increments the block's counter. With timing enabled, it reads a clock at entry and at every return. The counts are exact. The time attribution uses the program's own clock, so it works wherever a clock exists. The cost is that the measured program is a different program. A counter is a load, an add and a store. A clock read is a call, so a leaf function, one that called nothing, now makes calls, has to save registers around them, and may no longer be inlined in the same way by later stages.

| | compiler-inserted counters (`-fprofile`) | external profilers on native code |
|---|---|---|
| tools | a mid pass; the host reads the counters | perf, callgrind, gdb |
| where it works | every target: Wasm in a browser and in V8, x86-64 and AArch64 natively, RV32 (emulator, P4), mid's interpreter | native x86-64 and AArch64 |
| what it gives | exact call counts, block counts and C lines; inclusive and self time per function from a clock | statistical time per function and instruction, call graphs, cache and branch events |
| what it needs from the compiler | the pass itself, plus source positions on the optimized IR | names (symbols); for lines, a DWARF line table |
| perturbation | yes: memory traffic per counter, two calls per timed call | none (perf) or a simulator's slowdown (callgrind) |
| best for | counts (which loop runs how often), targets with no sampler, comparing engines on identical counts | where native time goes, instruction by instruction, without changing the code |

Both kinds are useful for native work, and they divide the work between them. Native sampling needs nothing from the compiler except names, and section 9 adds them. The counters have to come from the compiler, because only the compiler knows where the basic blocks of the *optimized* program are and which C lines each block came from. This is the reason the pass runs **after the optimizer**. A counter inserted before the optimizer counts blocks that the optimizer later merges, duplicates or deletes, and the inliner would copy a callee's entry counter into every caller, so "calls of `R_GetColumn`" would include inlined invocations that are no longer calls in the generated code. Inserted after the optimizer, every counter corresponds to a block that the backends will compile. Because the pass is the last step before the backends, every target compiles the same instrumented program. That is what makes the test in section 12 possible: the same counts on the interpreter, V8, the RV32 emulator and native code.

The counters also distort less than one might fear for the questions they answer. A block count is the same whether or not the counter itself slows the block down, so counts are exact even when timing is distorted. Only the `time` mode measures something that the instrumentation itself changes.

```mermaid
flowchart LR
    C[C source] --> FE[ctk-c front end] --> MID[mid IR]
    MID --> OPT[mid optimizer<br/>inline, licm, ...] --> GC[keepGcRoots]
    GC --> PROF["profileMid<br/>(-fprofile, last)"]
    PROF --> WASM[Wasm: browser, V8]
    PROF --> X64[x86-64 / AArch64<br/>+ C-named symbols]
    PROF --> RV[RV32: emulator, P4]
    PROF --> INT[mid interpreter]
    X64 -.->|symbols only| EXT[perf, callgrind, gdb]
    WASM -.->|name section| V8P[Chrome's profiler]
```

## 7. `-fprofile`: the pass and its counters

### 7.1 The modes

`profileMid(ir, module, { mode })` in `packages/mid/src/instrument/profile.ts` is a plain function of a mid module and its Wasm module description. ctk-c calls it from `compileProgram` when `CompileOptions.profile` is set. It runs after `keepGcRoots` (PR #22's pass for stack-scanning collectors), as the last step. Without the option the program is unchanged.

- **`calls`** gives each function one 64-bit counter, incremented on entry. If a function's entry block has predecessors, which happens when tail recursion has been turned into a loop back to the entry, the pass first adds a new entry block, so that loop iterations are not counted as calls.
- **`blocks`** adds one counter per basic block, incremented where the block starts. The counter goes after the block's parameters (`arg` values), because mid's verifier requires parameters to come first. An early version inserted counters before them and failed with "passes 2 arguments to head, which has 0 parameters". The layout also records, for each block, its source lines and how many of the block's values came from each line.
- **`time`** adds inclusive and self time per function. The pass adds an import, `ctk_profile.clock() -> f64`, which returns nanoseconds.

The clock returns an `f64` rather than an `i64` so that a browser's clock can be `performance.now() * 1e6`, with no BigInt allocated on each call. The counters store whole nanoseconds in `i64`, which is exact up to 2^53 ns, about 104 days. Adding an import shifts the index of every defined function by one, because imported functions come first in Wasm's function index space. `addFunctionImport` therefore renumbers every function's `meta.index`, every `call` and `func.addr`, the exports, the element segments, `ref.func` in globals, the start function and the name map, the same way `removeDeadFunctions` already renumbers after deleting functions.

### 7.2 Self time

Inclusive time is the time between entry and return. Self time is inclusive time minus the inclusive time of the calls made from that function. The pass computes it with one shared word in memory, the *children total*:

1. At entry: load the children total into a local (`saved`), store 0, and read the clock into `t0`.
2. At each `ret`: compute `dt = clock() − t0`; add `dt` to the function's inclusive counter; add `dt − children` to its self counter; store `saved + dt` as the children total.

The last store hands the call's whole duration up to the caller's running total, and restores whatever the caller had accumulated before the call. Three rules follow from this scheme. A recursive function's inclusive time counts its nested calls again, which is gprof's convention. In Doom's native profile, `R_RenderBSPNode` therefore has 21,813 ms of inclusive time in an 8,887 ms run. A call left by `longjmp` or `exit` is not timed. Time spent inside an import (a host function) counts as the caller's self time.

### 7.3 Where the counters live

The counters need memory that the program itself never writes. The pass takes the end of memory 0's *initial* size, `base = limits.min × 65,536`, and grows the minimum by the pages the counters need. The C library's first heap segment ends at the old end: wasi-libc's dlmalloc takes `__heap_base..__heap_end`, and ctk-c sets `__heap_end` to the old end of memory. Memory the program obtains later with `memory.grow` lies above the counters. Nothing else writes the region, and Wasm memory starts zeroed, so the counters start at 0.

```
memory 0
0 ............. data, stack, heap ............ base = old min × 64 KiB
                                               |
                                               v
                       +--------+-------------------------------+---------------------+
                       | header | per function: calls           | per block: count    |
                       | 16 B   | [+ incl ns, self ns if time]  | (blocks, time)      |
                       +--------+-------------------------------+---------------------+
                       ^ children total (time)                  base + layout.bytes
                                               then memory.grow pages above
```

Every counter update is three instructions at a constant address. In the Profile view screenshot (section 11), the Wasm output panel shows `R_DrawColumn`'s entry in Doom's block-profiled build: `i32.const 524288` is the base (eight 64 KiB pages), and `i64.load offset=64600` / `i64.const 1` / `i64.add` / `i64.store offset=64600` is one counter.

```ts
const bump = (b: AnyBuilder, off: number, by?: V) => {
  const a = b['i32.const'](base);
  const x = b['i64.load'](a, { offset: off, align: 3 });
  b['i64.store'](a, b['i64.add'](x, by ?? b['i64.const'](1n)), { offset: off, align: 3 });
};
```

Programs that import their memory, instead of defining memory 0, are refused: the pass cannot know which addresses the host leaves unused.

### 7.4 Reading the counters: `readProfile`

The pass returns a `ProfileLayout`: the mode, `base`, `bytes`, and for each function its name, first source position and counter offsets, and for each block its function, name, offset, number of values, and source lines. `readProfile(layout, bytes)` in `instrument/read.ts` turns the region's bytes into a `ctk-profile/1` object. The file has no dependency on the IR and is exported alone as `@go-go-golems/ctk-mid/profile`, so the workbench's page, which contains no compiler, can import it.

Two definitions turn block counts into line numbers:

- A line's **executions** is the largest count among the blocks containing code from that line. A `for` header that appears in a loop block executes as often as the loop iterates, even if the same line also appears in the preheader block.
- A line's **work** is Σ (block count × the block's values from that line). The number of values is mid's instruction count before the backend, so work is a proxy for time. It is not a cycle count.

A concrete case from Doom's timedemo: block `R_DrawColumn:loop7` ran 317,864,166 times and has 15 values, from lines 139, 141, 142 and 144 of `r_draw.c`. Line 139 gets executions = 317,864,166 and the largest share of work, 24.5% of all of Doom's block work. Line 144, from the same block, gets the same executions and 8.0% of the work.

The engines provide the clock and read the region at the end of the run:

- **The interpreter and the RV32 emulator** (`apps/c/src/run/{interp,rv32emu}.ts`) take `profile: layout` and return the profile with the result. An `f64` host result appears to them as its bit pattern in a BigInt, which first failed with `TypeError: Cannot convert 10 to a BigInt` in mid's test.
- **Native code** runs under the WASI host `apps/c/native/wasi-host.c`. Its clock is `CLOCK_MONOTONIC`. `--profile-out FILE ADDR BYTES` writes the region when the program ends by `proc_exit`, by returning from `_start`, or by a trap.
- **The browser**: the workbench's runner workers (`src/profile-host.ts`) use `performance.now()` as the clock and copy the region out of memory for the page.

On the command line, `ctk-c -fprofile=blocks --run --engine native prog.c` prints the hottest functions, blocks and lines and writes `prog.profile.json` (or `-fprofile-out FILE`). Without `--run` it writes the Wasm with the layout beside it, so any host can read the counters.

## 8. What the counters cost, and why `time` costs 20× in a browser

![Cost of -fprofile by mode, browser and native](_assets/ctk-pr24-profile-cost.png)

*Figure 2. Run time of Doom's DEMO1 timedemo with each profiling mode, relative to the uninstrumented build, one laptop run each (log scale). The shaded band around 1× is the spread of the four uninstrumented native runs in `various/native-profile-doom.txt` (5,392–5,710 ms). The native `calls` result lies inside that band, so its +3% is not distinguishable from noise.*

The `calls` and `blocks` costs follow from the counter traffic. `calls` adds one load/add/store per function entry, and Doom's timedemo makes tens of millions of calls: the 25 most-called functions alone account for 60,964,990. The extra memory operations cost 32 ms in the browser. `blocks` adds a counter to every block. The hottest block runs 317.9 million times, and the total extra work cost 185 ms in the browser and about 625 ms natively. That is cheap enough to leave on while playing; the screenshot in section 11 shows Doom at 35 frames per second with block counters compiled in.

`time` adds two clock reads per call, and the cost of a clock read differs by host. Natively it is `clock_gettime(CLOCK_MONOTONIC)`, served by the vDSO in user space, plus the host's import trampoline. In a browser, `ctk_profile.clock` is a JavaScript function, so every read is a call from WebAssembly into JavaScript and back, and it returns a double that the program truncates. A bound follows from the records. The timed browser run took 24,928 ms longer than the uninstrumented one, and the native run 3,422 ms longer. With at least 60,964,990 calls and two reads per call, the cost per read is at most 24,928 ms / (2 × 60,964,990) ≈ 204 ns in the browser and at most ≈ 28 ns natively. These bounds include the bookkeeping loads and stores; the design doc's estimate of about 170 ns per browser read is consistent with them. The time mode in a browser is therefore useful for *where* self time goes, not for *how fast* the program runs. Its shares agree with the native profile's order: `R_MakeSpans`, `R_DrawPlanes`, `R_DrawColumn`, `R_RenderSegLoop`. The Profile view's help text says this. One more limitation applies in the browser: `performance.now()` advances in steps of 5–100 µs depending on cross-origin isolation, so a single short call measures as 0 or one step, and only sums over many calls are meaningful.

Code size grows too. The Wasm grows from 451,644 bytes to 463,951 (`calls`), 726,335 (`blocks`, +61%) and 843,969 (`time`) bytes, because each counter is about 20 bytes of code: two `i32.const` of the base, an `i64.load` and an `i64.store` with offsets, an `i64.const 1` and an `i64.add`.

## 9. C names for callgrind and gdb

Before this PR, ctk-c's x86-64 and AArch64 output named every function `__ctkw_f<index>`. A callgrind profile of ctk-c's zstd in the [[PROJECT REPORT - compiler-toolkit - Three Rungs of the Ladder - chibicc, MicroPython, zstd and xz Against Their Oracles, GC Roots for Stack-Scanning Collectors and zstd at 6.66 Times clang - A Technical Deep Dive|PR #22 report]] had to be renamed by hand from the program's map. The Wasm already carried a `name` section. A V8 CPU profile of the in-page timedemo, recorded through the DevTools protocol while attached to the worker (`scripts/03-cpu-profile.ts`), named all 140 of the Wasm functions it saw, with `R_DrawColumn` at 12% of self time, `R_DrawSpan` at 4% and `R_RenderSegLoop` at 3.8%. The browser needed nothing new; native output did.

`nameSymbols` in `packages/backend/src/x64/module.ts` (used by the AArch64 writer as well) produces, for each defined function, lines before and after its code:

```asm
  .type __ctkw_f412, @function
  .type R_DrawColumn, @function
  .set R_DrawColumn, __ctkw_f412
__ctkw_f412:
  ...
  .size __ctkw_f412, . - __ctkw_f412
  .size R_DrawColumn, . - __ctkw_f412
```

(The index 412 is the example in `nameSymbols`' own comment, not Doom's actual index.) The alias is not declared `.globl`, so it is a **local** symbol (`t` in `nm`). It is visible to tools that read the symbol table, but the linker does not use it to resolve references from other objects. With `nm -S`, `fib` and `h` appear beside `__ctkw_f6` with sizes. callgrind then reports `163,502 (34.25%)  ???:fib'2` (the `'2` marks recursion depth) and `3,000 ( 0.63%)  ???:h`. The `???` is the missing file name, because there is no line table yet. perf could not be tested: `perf_event_paranoid` is 4 on the project's machines, which blocks it. gdb's `bt` uses the same symbols.

The code is unchanged; only symbols are added. The risks are therefore at assembly and link time, not in generated code, and the function guards against the ones it can see:

- **A name that is also an exported C entry point.** With `cExports`, an exported function such as `main` or an SQLite API function also gets a global SysV symbol of that name, which is a different entry with a different calling convention. A local `.set` of the same name in the same file would be a duplicate definition. Such names are put in a `taken` set and get no alias.
- **The runtime's names.** Names starting with `__ctkw` or `ctkw_` are skipped, so a C function cannot shadow `__ctkw_ctx` or `ctkw_module_desc`.
- **Duplicates.** Two C `static` functions in different translation units can share a name in the linked module. The first gets the alias, and later ones keep only their index symbol.
- **Names that are not assembler identifiers** (anything but `[A-Za-z_][A-Za-z0-9_.]*`) are skipped.

One case is not covered, as far as the code shows: the benchmark driver's `initSymbol` (a global `int name(void)` written by the same module writer) is not added to `taken`. A C function with the same name would produce two definitions of that symbol in one assembly file. No program in the gate defines one, but this is a residual risk worth one line of code.

Because the change touches the text of every native program's assembly, it reaches every native suite in the gate, as section 12 explains.

## 10. Doom's hot spots

![Doom's hottest C lines and native self time](_assets/ctk-pr24-hot-spots.png)

*Figure 3. Left: the ten C lines with the largest share of block work in the DEMO1 timedemo, `-fprofile=blocks`, re-measured in the page for this report (`various/vr24-timedemo-blocks.txt`, the same counts as the native run). Blue lines belong to `R_DrawColumn`, orange to `R_DrawSpan`. Right: native self time with `-fprofile=time` (`various/native-profile-doom.txt`). Gray bars are host waits.*

The block counts are the same in the browser and natively, which is what an exact method should give. The hottest line is `r_draw.c:139`, the loop of `R_DrawColumn`, which draws one vertical column of a wall texture pixel by pixel. It executed 317,864,166 times, 24.5% of all block work. The second and fourth lines (`:144` at 8.0%, `:141` at 5.4%) belong to the same loop. `R_DrawSpan`'s loop, which draws horizontal floor and ceiling spans, follows at `:634` (6.4%) and `:628` (3.6%), with 106,932,639 iterations. The most-called functions are `R_MakeSpans` (13,694,107 calls) and `R_DrawColumn` (10,634,192); 352 functions were called at least once.

The native time profile assigns its two largest self times to the host. `I_FinishUpdate` has 3,623 ms of an 8,887 ms run. It copies each frame through SDL's palette conversion and presents it through SDL's dummy video driver, which the browser's timedemo skips because the worker converts and posts at most 60 frames per second. `D_Display` has 1,088 ms of self time. That is about the length of one melt, and time spent inside a host import counts as the caller's self time, so this is most likely the melt's `I_Sleep` waits attributed to the function that loops over them. The renderer follows: `R_DrawColumn` 794 ms, then `R_DrawPlanes`, `R_MakeSpans` and `R_RenderSegLoop` at about 320–332 ms each. This also explains a result in the design doc. On the laptop the native timedemo needs about 190 realtics while the browser needs 110–130. The difference is the presentation of every frame through SDL (`I_FinishUpdate`), not the compiled code. uu's benchmark workload is the headless program, which does not present frames.

For compiler work this profile gives a target. The inner loop of `R_DrawColumn` is 15 mid values per iteration and a quarter of Doom's work. Whatever the backends do to that one loop, the native gap to clang (1.13× on uu) is most likely visible there first.

## 11. The Profile view and `workbench-core.html`

![The workbench with Doom running with block counters, the perf overlay, and the Profile view's functions after a 21 s snapshot](_assets/ctk-pr24-profile-functions.png)

*Figure 4. `workbench-full.html` from `file://`, rebuilt from the PR head for this report (`scripts/05-vault-report-pr24-screenshots.ts`). Doom was compiled with "runtime profiling: calls and basic blocks" (6.1 s, 648 functions, 709 KiB of Wasm) and run in the "run" layout. After 21 s of the title loop, Snapshot read the counters. The Profile view (bottom left) lists 316 functions; `R_DrawColumn` leads with 2,302,747 calls. The overlay shows 35 tics per second. The Wasm output (bottom right) shows the counter code at the start of `R_DrawColumn`.*

Settings has a "runtime profiling" choice: off, calls, blocks, or time, stored as `compile.profile` in the project's `CompileSpec`. A profiled run's counters reach the page in three ways: when the program ends, on Stop, and on Snapshot while it runs. Stop has to read the counters before terminating the worker, so it asks for a snapshot and finishes 300 ms later. The view has three tabs. *functions* shows calls, and self and inclusive ms with a share when timed. *blocks* shows count, values and work. *lines* shows executions and work, with a bar. Clicking a function opens its passes when it is traced, and its code in the Output view otherwise. Clicking a line opens the Source view at that line. In the same session as the screenshot, the lines tab put `r_draw.c:139` first at 15.9% of work. The title loop also draws title pages, so `V_DrawPatch`'s loop (`v_video.c:189`, 3.5%) appears there, which it does not in the timedemo.

`workbench-core.html` is built with `build.ts --core`. It holds the compiler, the C library (1,040 KiB packed) and the six small examples, without SQLite, Doom or the WAD, in 1,502 KiB (1,538,271 bytes when rebuilt for this report). The smoke test opens it from `file://`, checks that only the examples are listed, and compiles and runs hello. CTK-026's task also asked that SQLite and Doom be loadable from files beside the page; that part is not done, and the ticked task says so.

Two smaller fixes are in the same commit. The About table, following a finding of the PR #21 report, now lists the inline page script and the 66 KiB stylesheet as "inline, unpacked". It had applied the base64 3/4 factor to the 87 KiB inline script and shown it as 65 KiB "gzip". The native Doom build also failed in a fresh checkout with "cannot find -lctkwasm"; `realworld/doom/build.ts` now builds the SDL host and the runtime first.

## 12. Tests, Csmith and the gate

**New tests.** mid's `test/profile.test.ts` has five tests: exact counts, the time arithmetic with a fake clock, a function whose entry block is a loop header, renumbering after the import, and refusal without memory 0. apps/c's `test/profile.test.ts` has five more, which run each mode on the interpreter, V8, the RV32 emulator and native code. Each test requires the same program output and *exactly equal* counts on every engine, which is possible only because the pass runs before every backend. The workbench's smoke test compiles `loops` with block counts and checks that the profile reaches the view: `a profiled run's profile: {"fns":15,"lines":290,"top":"/loops.c:27"}, 15 rows in the Profile view`, served and from `file://`.

**Csmith.** CTK-011's random-program campaign (`40-csmith.ts`), comparing ctk-c's native output with gcc's, gained an environment variable, `CTK_CSMITH_PROFILE`. Seeds 28000–28149 without profiling: 150 generated, 21 discarded, 129 agreed, 0 differed. Seeds 28200–28299 with `CTK_CSMITH_PROFILE=blocks`: 100 generated, 11 discarded, 89 agreed, 0 differed. The second run checks that counters inserted into every block of random programs change no output.

**The gate.** `npm run gate -- affected --base origin/main` chooses suites by the workspace dependency graph: a change in a workspace reaches that workspace and everything that depends on it. This PR changes `packages/mid` (the pass, the inliner's source positions) and `packages/backend` (the symbols). Every native program in the repository is compiled by those two packages. The new `.type`, `.set` and `.size` lines appear in every program's assembly, and the inliner change alters the source positions of every inlined value. So the selection took every suite that compiles C or Wasm to native code: 43 of the full gate's 53 suites. They comprise the unit tests of mid, backend, apps/c, apps/wasm, the two workbench workspaces and tools/bench; the spec tests three ways on uu and bling; c-testsuite, the GCC torture tests and libc-test natively; the benchmark suite on both machines; and all twelve real-world programs in both runtime configurations. The ten suites left out do not depend on either package: the unit tests of packages/toolkit, packages/rv32, apps/query, apps/tensor, apps/typed, apps/gb and tools/gate, and the three Game Boy image checks. The run took 43 min 45 s because uu was busy with other agents' gates:

```
gate affected: PASS: 43 jobs on uu, bling, 104 records, 435107 passed, 9315 skipped; 43 min 45 s; tree e85f63cdfbd5 (HEAD c7c2754)
```

The only later commit, 15c24a5, changes ticket files only. The gate README says a pull request is gated on `full`; here the affected selection was the coordinator's choice, on the grounds that it selected everything the change can reach.

## 13. What failed, and how each was found

- **The measurement script did not exit.** `cdp.ts`'s `page.eval` raced each evaluation against a 600 s timer that it never cleared, so node stayed alive for ten minutes after the browser closed. The timer is now cleared, and the scripts end with `process.exit`.
- **`pkill -f 01-doom-perf.ts` returned exit 144,** because the pattern matched the shell that ran pkill. The process was killed by its pid instead.
- **The first worker still froze for 1,166.8 ms during melts,** because buffers returned by the page could not reach a worker blocked in Doom's loop (section 4).
- **The timedemo's result was lost,** because the exit message was posted before it (section 4).
- **The V8 CPU profile's first attach failed** with "Session with given id not found": the worker had already exited. The script now stops profiling at 6,000 frames.
- **mid's verifier rejected the first block counters** ("passes 2 arguments to head, which has 0 parameters"), because they were inserted before block parameters. `firstOf` now skips `arg` values.
- **The clock changed from `i64` to `f64`,** which broke mid's test with `Cannot convert 10 to a BigInt`. The interpreters now treat an `f64` host result as its bits.
- **The inliner dropped source positions,** so inlined loops had no lines in the profile. It now copies the callee's positions onto the copies.
- **zsh did not split `$m` in `for m in "" "--mode calls"`,** so the first native cost run built four uninstrumented programs. That accident produced the four baseline runs used in Figure 2.
- **The documentation said `--run native`;** the flag is `--engine native` (fixed in c7c2754).
- **A smoke check, "Run then compiles the edit", failed once on the loaded laptop.** It passed on the rerun and in the final smoke run.
- **The in-page timedemo's split** subtracts a wait that lies outside the timed loop (section 5.3). It was found while writing this report and is not fixed in the PR.

## Open questions

- Should the gate's `full` tier be run before merging, as the gate README asks, or does an affected run that selects every suite the change can reach stand in for it?
- `sleep_ms` busy-waits on the worker during melts, which keeps one core fully busy. Would `Atomics.wait` on a page served with cross-origin isolation be worth a second code path?
- Where a block's count is ambiguous for a line (a line split over blocks with different counts), *executions* takes the maximum. Edge counts would be exact; are they needed?
- Should `-fprofile` become a CTK-027 toolkit pass (`tk.instrument`) now, so it can be observed, verified and skipped like any other pass?

## Near-term next steps

- Fix the timedemo split in `doom-worker.ts` (count waits only inside `loop()`, or time `doom_start`), and reword design doc §4.4.
- Add `initSymbol` to `nameSymbols`' `taken` set.
- DWARF `.debug_line` from mid's source positions, so that perf annotate, callgrind and gdb show C lines instead of `???`.
- A cycle profile from packages/rv32's P4 cycle model: cycles per function and per block of the RV32 image, without a board.
- Move CTK-019's standalone Doom page (`web/doom.js`) onto the same worker; it still freezes during melts.
- Load SQLite and Doom into `workbench-core.html` from files beside the page.

## Key points

- Measure from outside before changing anything. Wrapping the module's imports and exports in a page init script showed in one run that the game's code used about 1 ms of a 28.6 ms frame, and that a single 1.17 s call was the problem.
- A loop that does not return to the browser makes its own frames invisible, however fast it is. Moving it to a worker does not shorten it; it makes its output visible.
- A worker blocked in a loop cannot receive messages either. Any protocol that needs the other side's reply, here the returned buffers, has to have a fallback for that case.
- Instrumentation and sampling answer different questions. Exact counts need the compiler and work everywhere; sampling time needs only symbols and works natively. ctk now has both.
- Counters belong after the optimizer and before every backend. Then they count the code that runs, and every target reports identical counts.
- In a browser, a clock is a call into JavaScript: at most about 200 ns per read for Doom, which turns time profiling into a 20× slowdown. Natively, the same instrumentation costs 63%.
- Records should be checked against each other. Doom's own realtics, the page's wall clock and the worker's loop timer disagreed by exactly one melt, and that located an accounting error that the totals did not show.

## Inconsistencies in the sources

Numbers that disagree between the PR body, the design doc and the records:

- **"apps/c 205/205"** (PR body): the gate record has `test/apps/c checks-off 217 (1 skipped), checks-on 217 (1 skipped)`. 205 predates the merge of main.
- **"Doom used about 1.2 ms of each 28.6 ms frame: 0.6 ms of Wasm, 0.3 ms converting the palette, 0.07 ms in `putImageData`"** (PR body): the parts add to about 1.0 ms, and the record gives `doom_tick` 33.2 ms/s at 35 frames/s, i.e. 0.95 ms per frame including `draw_frame`. The diary's Step 2 gives 0.67 ms of Wasm and 0.28 ms of `draw_frame`, which matches the record.
- **Native `calls` at "+3%"** (PR body, design doc): the four uninstrumented native runs spread from 5,392 to 5,710 ms, and `calls`' 5,637 ms lies inside that spread. The measurement does not resolve a cost for `calls` natively.
- **"r_draw.c:144 (8.0%)" and "r_draw.c:634 (6.4%)"** (PR body): no committed record contained them (`native-profile-doom.txt` prints only the top three blocks). This report's re-run (`various/vr24-timedemo-blocks.txt`) confirms both values exactly.
- **The browser cost column "includes a ~1.1 s melt"** (design doc §4.4), and the split's "Doom 0.019 ms/frame": the melt runs before the timed loop (section 5.3). The loop times and ratios stand; the per-frame split does not.
- **"1167 ms"** (diary Step 3) against **"≥ 1170 ms"** (PR body): the first is the first worker version's frozen interval (1,166.8 ms), the second the original page's longest `doom_tick` (1,170.7 ms). Both are correct for what they measure.
- **"7117 gametics"** (PR body) against **"7156 frames"** (design doc): Doom ran 7,117 tics and drew 7,156 frames; the extra 39 are melt frames.

## Project files

- Ticket: `ttmp/2026/12/07/CTK-028--doom-in-the-workbench-fps-and-perf-numbers-…/`: `design-doc/01-runtime-profiling-and-doom-s-frame-rate-design.md`; `log/01-diary-perf-and-profiling.md` (Steps 1–8); this report's diary `log/02-diary-vault-report-for-pr-24.md`; `scripts/01-doom-perf.ts`, `02-standalone-timedemo.ts`, `03-cpu-profile.ts`, `04-native-profile.ts`; this report's `scripts/05-vault-report-pr24-screenshots.ts`, `06-vault-report-pr24-figures.py`, `07-vault-report-pr24-timedemo-wall.ts`; raw records in `various/` (`play-*`, `page-*`, `standalone-*`, `native-profile-doom.txt`, `doom-ctk028-1.*`, `csmith-*`, `gate-affected-c7c2754.txt`, `smoke-c7c2754.txt`, and this report's `vr24-*`).
- The pass: `packages/mid/src/instrument/profile.ts` (`profileMid`, `addFunctionImport`), `packages/mid/src/instrument/read.ts` (`readProfile`, `profileText`); the inliner's positions in `packages/mid/src/opt/inline.ts`.
- Engines and CLI: `apps/c/src/run/{profile,interp,rv32emu,wasi-host}.ts`, `apps/c/native/wasi-host.c`, `apps/c/src/cli.ts`, `apps/c/src/index.ts`; documentation in `apps/c/docs/internals.md` ("Runtime profiling").
- Symbols: `packages/backend/src/x64/module.ts` (`nameSymbols`), `packages/backend/src/a64/module.ts`.
- Workbench: `apps/workbench/src/doom-worker.ts`, `runners.ts`, `run-worker.ts`, `profile-host.ts`, `build/build.ts` (`--core`), `build/cdp.ts`; `packages/workbench/src/page/views.ts` (`V.profile`, Settings).
- Tests: `packages/mid/test/profile.test.ts`, `apps/c/test/profile.test.ts`, `apps/workbench/build/smoke.ts`.
- Figures: `_assets/ctk-pr24-{frame-gap,profile-cost,hot-spots}.png` from `scripts/06-vault-report-pr24-figures.py`; `_assets/ctk-pr24-profile-functions.png` from `scripts/05-vault-report-pr24-screenshots.ts`.
