---
title: "A benchmark set against node: twelve kernels at V8's tiers, run time less each build's startup, and a workspace of their own"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-008/bench
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/51
  - https://github.com/go-go-golems/compiler-toolkit/pull/52
  - https://github.com/go-go-golems/compiler-toolkit/pull/53
tickets: [CTK-JS-008]
tags: [compiler-toolkit, ctk-js, javascript, benchmarks, v8, sparkplug, turbofan, webassembly, gated, gate-planner, project-report]
status: merged
---

# A benchmark set against node

apps/js compiles JavaScript, starting from the bytecode that node 22.23.5's V8 prints for a program, into WebAssembly and native code. Until this pull request nobody had measured how fast that code is. CTK-JS-008 adds a benchmark set: twelve JavaScript kernels, each printing a checksum, run on six builds (node with all of V8's tiers, node limited to its baseline compiler Sparkplug, node limited to its interpreter, our native code, our WebAssembly on node's engine, and apps/js's own interpreter), with node's output as the correctness check for every build. The set lives in a workspace of its own, `tools/bench-js`, because the first version, placed inside the C benchmarks' `tools/bench`, made every apps/js change run the C benchmarks' gate check and every change to the C compilers reach the JavaScript kernels.

The pull request is [#51](https://github.com/go-go-golems/compiler-toolkit/pull/51), "CTK-JS-008: a benchmark set against node — JS kernels timed against V8's tiers (tools/bench-js)", branch `ctk-js-008/bench`, merged to `main` on 2026-12-09 at 19:04Z as 3b61305. Its range is `3b61305^1..4aca612`: 15 commits, of which 3 merge `main`. The net change is 70 files, +13,915 −104, but 29 of those files and 12,594 of those lines are the ticket's recorded results (`ttmp/…/sources/`: the JSON, Markdown and CSV of four timed runs). The code is 41 files, +1,321 −104. Two small pull requests followed the same evening and are part of this story: [#52](https://github.com/go-go-golems/compiler-toolkit/pull/52) (03ad7db) fixed the gate server crash that killed #51's last `pr` run and narrowed what an added workspace reaches; [#53](https://github.com/go-go-golems/compiler-toolkit/pull/53) (032d0b0) wrote down the rule under which #51's final verdict was a narrowed checkpoint instead of `pr`.

This report explains what is compared and why Sparkplug is the reference, how the kernels and builds are shaped, how every build's output is checked against node's, what is timed (the run time of a program is its build's measure less that build's own empty program), the first numbers on uu (x86-64) and bling (AArch64) with their caveats, the node crash that changed the WebAssembly runner, why the benchmarks moved to their own workspace and what the gate planner shows for it, the two review findings, the gate verdict, the server crash and its fix, the planner rule for added workspaces, and the AGENTS.md rule. No new timed runs were made for this report; every timing comes from the ticket's recorded results.

**Headline facts:**

| | |
|---|---|
| kernels | `apps/js/bench/`: fib, loop, gcd, collatz, primes, mandel, series, strbuild, numstr, closures, trycatch, strsearch, and `startup` (the empty program); each n repetitions of a fixed unit, three sizes (timed n, the interpreter's n, the check's n) |
| builds | `node` (Ignition, Sparkplug, TurboFan), `node-sparkplug` (`--max-opt=1`), `node-jitless`, `ours` (native), `ours-wasm` (our Wasm on node's engine), `ign` (apps/js's interpreter); no Maglev build: node 22.23.5 is built without Maglev |
| correctness | every cell's output equals node's output at that size in every round; `bench.ts check`: 13 workloads × 6 builds = 78 cells; the gate suite `bench-js` expects 13 per build on x64 and arm64 |
| what is timed | one process per sample; a build's **run time** is its in-process measure (native: its wall time) less the same of its own `js/startup`; the interpreter's run time is scaled up by n / ign n |
| first numbers | geometric mean of run time relative to `node --max-opt=1`: ours native 1.24 (uu) and 1.40 (bling), ours Wasm 1.73 and 1.93, `--jitless` 1.57 and 1.73, full node 0.26 and 0.31, ign 114 and 128; recorded before the collector (PR #49) was merged |
| workspace | `tools/bench-js` (`@go-go-golems/ctk-bench-js`, private) depends on tools/bench and apps/js; tools/bench depends on neither again and exports `results`, `stats` and a new `runner` |
| review | two Codex P2 findings, both fixed in 4aca612 with tests: a missing node was cached as missing; the interpreter went unscaled without a `node` cell |
| gates | `test` r2448, r2685; `checkpoint` r2637, r2760; `pr` r2784 PASS on 5cc5441; on the final tree 4aca612 a checkpoint narrowed with `--suites`, r2929: 513 required items, all passed (section 11) |
| #52 | gated survives a client that closes its socket while an answer is written (readline re-emits its input's errors); roots.ts rule 4: an added workspace that the lock file registers alone reaches only itself |
| #53 | AGENTS.md: a PR that reaches no shared compiler code gets a narrowed checkpoint on both architectures as its final verdict, not `pr` |

> [!summary]
> - **Sparkplug is the fair reference.** apps/js's whole-program compiler speculates nothing and calls a runtime builtin for every generic operation. V8's baseline tier does the same kind of work without feedback-driven optimization, so `node --max-opt=1` is the build the ratios are taken against; full node (TurboFan) is the second reference.
> - **Every build is checked, not only ours.** A capture runs each kernel under node 22.23.5 at each size and records its output. Every cell, the node builds included, must print exactly that output in every round, or the cell fails and gets no time.
> - **Startup is subtracted per build.** Each build's process start, and for node the cost of the first `console.log` (which differs between V8 flag sets), is measured by running the empty program on that build. Natively the wall time is the measure; elsewhere the runner's own clock inside the process is.
> - **The gate's reach follows declared dependencies.** With the JavaScript kernels inside tools/bench, tools/bench depended on apps/js, so an apps/js change planned the C benchmarks' check. In their own workspace an apps/js change reaches only `bench-js`, and a tools/bench change reaches `bench-js` because bench-js uses tools/bench's runner pieces.
> - **Two gate fixes came out of the evening.** A client that disconnected during an answer crashed the gate server; a workspace added to the root `package.json` was treated as a change to every npm-run suite. Both are fixed in #52; #53 records when a pull request's final verdict may be a narrowed checkpoint.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Milestone 1 - V8's Bytecode as an SSA IR, Integer Functions Compiled Through mid, and a Runtime Language With Its First Compiler - A Technical Deep Dive]] introduced the capture, ign, mid and rtq; [[PROJECT REPORT - compiler-toolkit - ctk-js Baseline on Numbers - Generic Ops That Call rtq Builtins, Two Versions per Function, and int32 Bailouts That Stay Compiled - A Technical Deep Dive]] (PR #40) explains why every generic operation is a builtin call; [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46) built the whole-program compiler these kernels exercise; [[PROJECT REPORT - compiler-toolkit - The WASI Runners Move to apps-wasm - What a Host and an Engine Runner Are, and Why apps-js Stopped Reaching Through apps-c - A Technical Deep Dive]] (PR #47) moved the native runner bench-js imports; [[PROJECT REPORT - compiler-toolkit - ctk-js A Precise Copying Collector - Roots Reloaded After Every Call That May Collect, Visitors From the Class Declarations, and a Collection at Every Allocation - A Technical Deep Dive]] (PR #49) is the collector that was merged into this branch after the timed runs; [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]] describes the planner whose reach rules sections 9 and 13 use.

## 1. The vocabulary

- **V8's tiers** (in node 22.23.5, V8 12.4.254.21). **Ignition** is V8's bytecode interpreter; apps/js compiles Ignition's bytecode, as node prints it with `--print-bytecode`. **Sparkplug** is V8's baseline compiler: it translates bytecode to machine code one instruction at a time, calling V8's builtins for generic operations, without using type feedback to specialize. **Maglev** is a mid-tier optimizing compiler, absent from this node build. **TurboFan** is the optimizing compiler: it speculates on the types it has observed, keeps integers and doubles unboxed, and deoptimizes when a speculation fails. `--max-opt=N` caps the highest tier (0 Ignition, 1 Sparkplug, 2 Maglev, 3 TurboFan); `--jitless` disables all code generation, WebAssembly included.
- A **capture** runs a program under node 22.23.5 with `--print-bytecode` and records the bytecode listing and what the program printed (`capture` in `apps/js/src/capture.ts`). `captureNode()` finds that node: `$CTK_JS_NODE`, the third-party directory's, or `~/.cache/ctk-js`'s; never the machine's own node.
- A **whole program** (CTK-JS-003) is every function of a program, apps/js's runtime and its heap image compiled into one mid module started through WASI; its only import is `fd_write`. **ign** is apps/js's interpreter of the captured bytecode, written in TypeScript and run inside node.
- A **workload** is a kernel (`js/fib`); a **build** is a way of running it; a **cell** is one workload on one build; a **round** runs every selected cell once. A **sample** is one process: spawned, waited for, its wall time measured from outside.
- `run_ns` is the time a runner measures **inside** its process for the program alone, printed on standard error; it is kept per round in the cell's `detail.run_ns`. The **run time** of a cell (section 6) is derived from it.
- **n**, **ign n** and **check n** are a kernel's three sizes: the timed one, the interpreter's (about a thousandth of n), and a few units for the correctness check.
- In the gate: a **suite** is a named check (`bench-js`, `test/apps/js`), run per architecture; an **event** (`test`, `checkpoint`, `pr`) selects suites by **reach**. A suite is **reached** when one of its declared inputs changed; **own** when the change edits one of its own workspaces; the **rest** are the suites not reached. A selected suite is **required** (it must pass) or **recommended** (it runs as far as a time budget allows). A **fingerprint** is a hash of a suite's declared inputs on a tree; two trees with equal fingerprints share proven results.
- **uu** is the x86-64 gate and timing machine (AMD Ryzen 9 3950X; timed runs on reserved CPU 15 through `tools/uu/timed.sh`); **bling** is the AArch64 machine (NVIDIA GB10; timing pinned to CPU 7, a Cortex-X925).

## 2. What is compared, and why Sparkplug is the reference

The user asked: "can we measure performance between node and our compiled version ?" The coordinator proposed a plan, and the user accepted it ("ok"): JavaScript kernels each printing a checksum, node's output as the correctness check, builds at each of V8's tiers plus ours natively and in Wasm, ign as the floor, one timed run on uu and one on bling, and kernels limited to what compiles whole today. Timing was approved for this ticket only; the feature tickets CTK-JS-001 to 007 still take no timings.

The plan named `node --max-opt=1` "the fair comparison, since ours speculates nothing and calls builtins". The reasoning is about what each compiler is allowed to know. apps/js's whole-program compiler (PR #46) lowers every generic JavaScript operation (`+`, `<`, a property load) to a call of an rtq builtin through a uniform calling convention, with no type feedback. TurboFan, by contrast, compiles code after observing it, specializes on the observed types, and keeps the specialized values in registers. Comparing ours with TurboFan measures the absence of speculation as much as the quality of the compiler; comparing with Sparkplug measures two compilers doing the same kind of work. Both references are reported.

The plan also named `node --max-opt=2` (up to Maglev). The design agent checked V8's flags on node 22.23.5 before writing the design (design-doc/01 §3):

- `--v8-options` lists `--max-opt` ("0 == ignition/interpreter, 1 == sparkplug/baseline, 2 == maglev, 3 == turbofan") and `--maglev` with a default of off.
- `node -p process.config.variables.v8_enable_maglev` prints `0`: the binary is built without Maglev, on x86-64 and, as bling's run later recorded (`node22 v22.23.5, v8_enable_maglev=0`), on AArch64 too.
- A hot loop traced with `--trace-opt` shows `target TURBOFAN` under the default flags and under `--maglev`, and no optimization at all under `--max-opt=2` or `--max-opt=2 --maglev`.

So `--max-opt=2` is the same configuration as `--max-opt=1` on this node, and the build was left out. If a later node pin has Maglev, it is one line in `js.ts`.

## 3. The kernels

A kernel is a file in `apps/js/bench/` that defines `run(n)` and ends with `console.log(run(N))`. The benchmark writes the program it captures as `const N = <n>;` followed by the file, so each size is its own program, captured and compiled separately. This is forced by what a whole program is: it imports only `fd_write`, so it has no command line, environment or clock, and a capture runs the program, so the program and its input are one. fib is the smallest:

```js
// fib: recursion and calls: one fib(20..23) per unit, summed in int32. The bench prepends `const N = <n>;`.
function fib(n) {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}
function run(n) {
  let s = 0;
  for (let i = 0; i < n; i++) s = (s + fib(20 + (i & 3))) | 0;
  return s;
}
console.log(run(N));
```

Every kernel does n repetitions of a fixed unit of work, and the unit varies with the repetition's index (`20 + (i & 3)`) so that no compiler can hoist it out of the loop. The consequence that matters later is linearity: a kernel's time is proportional to n, so the interpreter can run at a much smaller n and its time can be scaled back up (section 6). The twelve, with their sizes from `tools/bench-js/js.ts`:

| kernel | what it exercises | unit | n | ign n | check n | allocates in ours |
|---|---|---|---:|---:|---:|---|
| fib | recursion, calls through the function table | one fib(20..23) | 2,000 | 8 | 2 | no |
| loop | int32 arithmetic: xorshift32, masks | one step | 100,000,000 | 200,000 | 1,000 | no |
| gcd | `%`, a while loop, a call per pair | one gcd below 10^6 | 3,000,000 | 20,000 | 100 | little |
| collatz | branches, `>>`, 3x+1 in Smi range | one trajectory | 1,000,000 | 3,000 | 50 | no |
| primes | trial division, nested loops | one odd number tested | 2,000,000 | 2,000 | 50 | no |
| mandel | double arithmetic | one row of 256 points | 900 | 16 | 2 | HeapNumbers |
| series | double division and sums | one term of three series | 5,000,000 | 100,000 | 100 | HeapNumbers |
| strbuild | `+=` one character at a time, `charCodeAt` | one 200-character string | 30,000 | 200 | 5 | strings |
| numstr | number→string, `parseInt`, `Number` | two numbers formatted, parsed | 2,000,000 | 10,000 | 50 | strings |
| closures | closures making and calling closures | two closures made and called | 3,000,000 | 30,000 | 50 | closures, contexts |
| trycatch | try/catch/finally, `throw` of a number, an Error every 1024 | one guarded call | 3,000,000 | 30,000 | 50 | little |
| strsearch | `slice`, `indexOf`, `includes`, `startsWith`, `lastIndexOf` | one 4-character search | 100,000 | 5,000 | 20 | little |
| startup | `console.log(N)` with N = 0 | none | 0 | 0 | 0 | no |

The timed n aims at 0.3 to 2 seconds of full node, except for the kernels that allocate. When the runs were made there was no collector (PR #49 came later): the heap was an arena that grew by `memory.grow` up to 1 GiB and was never reclaimed, and every double that is not a small integer was a fresh 16-byte HeapNumber. The design measured ours' maximum RSS on the laptop (mandel 659 MB for 1,000 rows, series 110 MB per million terms, closures 181 MB per million units) and sized the allocating kernels so that ours stays under about 600 MB. Their n is therefore bounded by ours' arena, not by node's time, and full node runs them in 8 to 90 ms. This bound matters for reading the results in section 8.

What is left out is decided by what compiles whole today. The design agent ran CTK-JS-003's coverage script on the starting tree (`19 programs compile whole; functions compiled 195, refused 45`, refused by `new_array 24, array_literal 4, to_object 4, argv 4, …`). Arrays and objects with shapes (a sieve, n-body, Richards, DeltaBlue, JSON) wait for CTK-JS-004; `Math` waits for CTK-JS-006; `Number.prototype.toFixed` does not exist yet, which the design agent found when a draft `series` printing with `toFixed` printed `uncaught TypeError: undefined is not a function` natively and in Wasm while node printed the sums. Two kernels changed during drafting: that `series` now prints its sums by number-to-string conversion, and `collatz` was limited to starts below 100,000 after a first version over starts up to 10^6 never finished on node, because trajectories passed 2^31 and `x >> 1` on such a double wraps to a negative number.

## 4. The six builds

Every node build is node v22.23.5, the node whose bytecode apps/js compiles, located by `captureNode()` and installed by `installNode22` (pinned by sha256) when missing. Each build is a command for one process; `jsCommand` in `js.ts` produces it:

| build | the command | what runs |
|---|---|---|
| `node` | `node node-run.cjs P.js` | Ignition → Sparkplug → TurboFan |
| `node-sparkplug` | `node --max-opt=1 node-run.cjs P.js` | Ignition → Sparkplug |
| `node-jitless` | `node --jitless node-run.cjs P.js` | Ignition only |
| `ours` | `ctkc-wasi P.so program` | the whole program compiled by our native backend, run by apps/wasm's WASI host |
| `ours-wasm` | `node wasm-run.mjs P.wasm` | the whole program as Wasm (mid's optimizer, then the Wasm emitter) on node's Wasm engine: Liftoff, then TurboFan |
| `ign` | `node --conditions=ctk-source --stack-size=4000 ign-run.ts P.listing P.js` | apps/js's interpreter, at ign n |

**The node builds run the bytecode we compile.** `node file.js` would wrap the file in node's CommonJS module wrapper, with `require`, `module` and the rest as parameters; the capture's driver instead compiles the source as the body of a function without parameters and calls it with an undefined receiver, so that top-level declarations are locals of that function. `node-run.cjs` runs the program the same way, so that the bytecode node executes is the bytecode ours compiles:

```js
const t0 = process.hrtime.bigint();
try {
  vm.compileFunction(source, [], { filename: file }).call(undefined);
} catch (e) {
  process.stdout.write(`uncaught ${String(e)}\n`);
}
process.stderr.write(`run_ns ${process.hrtime.bigint() - t0}\n`);
```

The design agent flagged this as the point most worth a second reader: it is what makes the comparison exact, but it is not `node file.js`.

**The build step.** `buildJs` writes each kernel at each size its selected builds need, captures it (`<kernel>-<n>.listing` and `<kernel>-<n>.stdout`), and when `ours` or `ours-wasm` is selected translates the listing and compiles the program whole. A program with any function not translated or refused by `compileWhole` is an error, not a partial benchmark. The Wasm module is `emitModule` after `optimizeMid` on a copy of the IR; the shared object comes from `compileNative`. Builds are always made anew, since the compiler may have changed since the last run. The check run for this report shows the step (laptop, `bench.ts check --work …`):

```text
build: js/fib n=2: captured in 241 ms, compiled whole in 4849 ms (3 functions)
build: js/loop n=1000: captured in 283 ms, compiled whole in 3545 ms (2 functions)
...
build: js/closures n=50: captured in 249 ms, compiled whole in 3636 ms (8 functions)
build: js/trycatch n=50: captured in 384 ms, compiled whole in 3366 ms (4 functions)
build: js/startup n=0: captured in 230 ms, compiled whole in 2938 ms (1 functions)
```

## 5. Correctness: every cell against node's output

A benchmark that times a wrong answer measures nothing, so the check comes before the clock. The capture at each size records node's own output (`<kernel>-<n>.stdout`), and `runAll` in `bench.ts` compares every sample's standard output with it. A cell is judged after its rounds:

```ts
/** a cell from its rounds: ok when every round printed node's output */
function judge(w: Work): Cell {
  const out = w.outputs[0] ?? null;
  const consistent = w.outputs.every(x => x === out);
  const ok = !w.error && out !== null && consistent && out === w.expected;
  ...
}
```

Three conditions are combined: no round failed (a non-zero exit or a signal is an error with the first lines of standard error), every round printed the same thing, and that thing is node's output. The node builds are checked like ours. A cell that fails keeps its samples but is marked `!` in the tables and excluded from the run-time ratios.

`bench.ts check` runs every build once at the check sizes. Its items are `<build>/<kernel>` (`ours-wasm/fib`), so the gate can select single items and record one line per cell. The gate suite `bench-js` (`.gate.d/35-suites-bench.ts`) runs it on x64 and arm64 and expects 13 items per build, fetching the pinned node 22.23.5. The run made for this report, on the laptop at 4aca612, printed for fib, trycatch and the startup program:

```text
js/fib        node                41.7 ms (run 6.5 ms)  17711
js/fib        node-sparkplug      48.7 ms (run 13.0 ms)  17711
js/fib        node-jitless        64.6 ms (run 19.4 ms)  17711
js/fib        ours                11.8 ms  17711
js/fib        ours-wasm           50.7 ms (run 6.3 ms)  17711
js/fib        ign                882.0 ms (run 362.0 ms)  17711
js/trycatch   node                40.9 ms (run 4.9 ms)  461
...
js/startup    ours                 7.2 ms  0
js/startup    ign                508.0 ms (run 2.4 ms)  0
check: 78 of 78 cells print node's output (13 workloads × 6 builds)
```

Each line is a cell's wall time, the runner's in-process time in parentheses (none for `ours`, whose program has no clock), and the checksum. The whole check took 1 minute 4 seconds of wall time on the laptop, most of it compiling 13 programs whole. These laptop times are a check, not a measurement.

## 6. What is timed

Each sample is one process, and its wall time from spawn to exit is the cell's sample, as for tools/bench's program workloads. That number includes the process's startup, and startup is a property of the host rather than of the compiler: node's bootstrap costs about 30 ms on uu, the WebAssembly runner's about 34 ms, ours natively about 3 ms (process start, `dlopen` of the shared object, the image's data segments), the interpreter's about 0.57 s (importing the toolkit and translating the listing). For the allocating kernels, whose node times are 8 to 90 ms, startup would be most of node's number.

Each runner except the native one therefore also measures the program alone inside its process and prints `run_ns` on standard error: the node builds from before `vm.compileFunction` to the function's return, `ours-wasm` from before compiling the module through `_start`'s return, `ign` the interpreter's `runMain`. A build's **run time** of a kernel is then that measure's median (natively, the median wall time) less the same measure of the build's own `js/startup`. The design first subtracted the startup only natively; it was refined while building because the empty program's in-process time differs between node's flag sets. The first `console.log` costs more under `--max-opt=1` and `--jitless` than under the default flags; the design's note says node's code cache for its internal modules appears not to be used under other V8 flags, with "it seems" attached. The recorded runs show the difference on both machines:

| `js/startup`, median ms | node | node-sparkplug | node-jitless | ours | ours-wasm | ign |
|---|---:|---:|---:|---:|---:|---:|
| uu, wall | 29.68 | 35.55 | 35.16 | 2.98 | 33.59 | 572.98 |
| uu, inside the process | 3.65 | 8.91 | 8.75 | none | 2.88 | 1.97 |
| bling, wall | 17.10 | 19.44 | 19.07 | 2.01 | 18.59 | 382.89 |
| bling, inside the process | 2.01 | 4.64 | 4.53 | none | 1.66 | 1.12 |

Subtracting one shared startup would have charged Sparkplug about 5 ms (uu) that belongs to node's console, not to the kernel; on mandel's 220 ms that is about 2.4 %.

`jsRunTime` in `tools/bench-js/render.ts` computes the run time, including the interpreter's scaling:

```ts
export function jsRunTime(r: Results, c: Cell): { ns: number; scaled: boolean } | null {
  if (c.workload === 'js/startup') return null;
  const own = (x: Cell): number | null => {
    const runs = x.detail?.['run_ns'];
    return Array.isArray(runs) && runs.length ? median(runs) : x.median;
  };
  const s = r.cells.find(x => x.workload === 'js/startup' && x.build === c.build && x.engine === c.engine && x.ok);
  const t = own(c);
  const t0 = s ? own(s) : null;
  if (t === null || t0 === null) return null;
  const ns = Math.max(0, t - t0);
  const full = r.cells.filter(x => x.workload === c.workload && x.engine === c.engine && x.build !== 'ign' && x.n !== null).map(x => x.n!);
  const ref = full.length ? Math.max(...full) : (JS_KERNELS.find(k => `js/${k.name}` === c.workload)?.n ?? c.n);
  const scaled = ref !== null && c.n !== null && c.n > 0 && ref !== c.n;
  return { ns: scaled ? (ns * ref!) / c.n! : ns, scaled };
}
```

Three rows of uu's recorded CSV (`sources/ctk-js-008-uu-2.js.csv`) trace the arithmetic:

| cell | n | wall median | inside median | build's startup (inside, or wall natively) | run time |
|---|---:|---:|---:|---:|---:|
| mandel, node-sparkplug | 900 | 255.804 | 229.390 | 8.906 | 229.390 − 8.906 = **220.484** |
| mandel, ours | 900 | 736.005 | none | 2.980 | 736.005 − 2.980 = **733.025** |
| fib, ign | 8 | 2269.855 | 1687.930 | 1.967 | (1687.930 − 1.967) × 2000 / 8 = **421,490.9** |

The interpreter's row shows why scaling is valid only for these kernels: 1.686 s for 8 units becomes 421 s for 2,000 because each unit is the same amount of work. strsearch has a one-time setup (a 4,000-character text) that the scaling multiplies too; the design notes this as a small constant. Scaled cells are marked `*` in the tables.

The report has three JavaScript tables under tools/bench's common header: the wall-time medians (what a user waits for), the run-time medians, and the ratios of run times to `node-sparkplug` and to `node` with their geometric means. Wall time stays the cell's sample so that tools/bench's results format, `combine` and the noisy flag (`~`, rounds spread over more than 10 % of the median) work unchanged.

## 7. The incident: node:wasi crashing on one CPU

The first timed runs (uu r2471 at 290e45e, and bling's `ctk-js-008-bling-1`) both exited 1 with the same six failed cells:

```text
**6 cell(s) failed**: js/gcd ours-wasm host (exit SIGSEGV); js/mandel …; js/series …; js/strbuild …;
js/numstr …; js/closures ours-wasm host (exit SIGSEGV)
```

They are the six kernels whose memory grows, all on `ours-wasm`, and the failure was intermittent (on bling, series' Wasm cell passed rounds 1 and 2 and crashed in round 3). The agent reproduced it on bling's build cores, untimed, with mandel at n = 900 under `node wasm-run.mjs`, which at the time used node's own WASI implementation (`node:wasi`):

| configuration | crashed |
|---|---|
| four cores (`taskset -c 0-3`), across the default, `--liftoff-only`, `--no-liftoff`, `--no-wasm-tier-up`, `--single-threaded`, node 26 | 0 of 72 |
| one core, default flags | 6 of 16 |
| one core, `--single-threaded` | 0 of 16 |
| one core, `--single-threaded-gc` | 0 of 16 |
| one core, `--liftoff-only` | 6 of 16 |
| one core, `--no-liftoff` | 13 of 16 |
| one core, `--no-wasm-tier-up` | 3 of 16 |
| one core, a runner whose `fd_write` is JavaScript instead of `node:wasi` | 0 of 16 |

The crash needs all three of one CPU, a growing memory and `node:wasi`. The agent's reading, stated in the diary as "my reading of the evidence, not proven at the source", is a race between node's C++ WASI implementation and V8's concurrent garbage collector after `memory.grow`. Timed runs pin each process to one CPU, so the benchmark would hit it every time. The fix (d52fd32) avoids `node:wasi` rather than changing V8's flags, which would have changed what is measured: a whole program imports only `fd_write`, so `wasm-run.mjs` implements it in JavaScript, reading the memory afresh at each call because `memory.grow` replaces the buffer:

```js
function fd_write(fd, iovs, count, nwritten) {
  if (fd !== 1 && fd !== 2) return 8; // EBADF
  const view = new DataView(memory.buffer);
  let total = 0;
  for (let i = 0; i < count; i++) {
    const at = view.getUint32(iovs + 8 * i, true);
    const length = view.getUint32(iovs + 8 * i + 4, true);
    writeSync(fd, new Uint8Array(memory.buffer, at, length));
    total += length;
  }
  view.setUint32(nwritten, total, true);
  return 0;
}
```

It is called a few times per run, so its cost does not show. The first runs' results are kept in `sources/run1-wasi-crash/`; their other cells are valid, and uu's two runs agree within about 1 % on every cell both have (fib ours 1131 / 1132 ms, node-sparkplug 1411 / 1407 ms).

## 8. The first numbers

The second runs, both at commit d52fd32 with 5 rounds, produced every cell correct on both machines:

- **uu**, gated timing request r2516 (job j2517): `tools/uu/timed.sh` on CPU 15, clock 3790 to 3796 MHz, the other CPUs of its L3 group at most 0.6 % busy, 516 s.
- **bling**: the ticket's `scripts/01-bling-bench-detached.sh` (CTK-012's protocol: the timing lock, load below 1.5 before starting, `taskset -c 7` on a Cortex-X925 at 3.9 GHz, governor performance), load 0.66 before and 1.60 after. bling's report header says "not a timed run (no tools/uu/timed.sh)" because that line looks only for uu's script; the protocol it did follow is in its state file.

Run time relative to `node --max-opt=1` (lower is faster), as recorded in diary step 4:

| kernel | node uu | node bling | jitless uu | jitless bling | **ours uu** | **ours bling** | ours-wasm uu | ours-wasm bling | ign uu | ign bling |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| fib | 0.24 | 0.43 | 2.95 | 2.75 | **0.80** | **1.04** | 0.66 | 1.28 | 300 | 305 |
| loop | 0.15 | 0.24 | 1.56 | 2.02 | **0.85** | **1.60** | 1.61 | 1.69 | 162 | 201 |
| gcd | 0.70 | 0.73 | 1.50 | 1.18 | **0.71** | **0.70** | 0.84 | 0.80 | 118 | 94 |
| collatz | 0.16 | 0.16 | 1.84 | 1.99 | **0.96** | **1.07** | 0.80 | 1.02 | 203 | 220 |
| primes | 0.47 | 0.39 | 2.34 | 2.48 | **0.95** | **1.14** | 0.55 | 0.56 | 304 | 336 |
| mandel | 0.08 | 0.13 | 1.48 | 1.84 | **3.32** | **4.35** | 10.66 | 10.50 | 129 | 167 |
| series | 0.09 | 0.08 | 1.60 | 1.86 | **2.84** | **3.81** | 9.80 | 11.32 | 117 | 155 |
| strbuild | 0.14 | 0.23 | 1.29 | 1.68 | **1.71** | **2.45** | 4.01 | 5.59 | 92 | 154 |
| numstr | 0.29 | 0.33 | 1.28 | 1.62 | **1.35** | **1.79** | 1.25 | 1.86 | 69 | 101 |
| closures | 0.12 | 0.15 | 1.89 | 2.36 | **1.68** | **1.67** | 5.31 | 5.28 | 233 | 257 |
| trycatch | 1.63 | 1.72 | 0.99 | 0.97 | **0.16** | **0.18** | 0.19 | 0.22 | 52 | 66 |
| strsearch | 0.97 | 0.99 | 1.01 | 1.01 | **5.19** | **1.82** | 3.42 | 1.84 | 12 | 6 |
| **geometric mean** | **0.262** | **0.313** | **1.567** | **1.726** | **1.241** | **1.399** | **1.727** | **1.928** | **114.1** | **127.5** |

Relative to full node the geometric means are ours 4.744 (uu) and 4.474 (bling), ours-wasm 6.602 and 6.167, Sparkplug 3.822 and 3.198. Selected run times on uu, in ms: fib node 338, Sparkplug 1407, ours 1132, ours-wasm 934; mandel node 17.5, Sparkplug 220, ours 733, ours-wasm 2350; trycatch node 1767, Sparkplug 1081, ours 172, ours-wasm 202. The full tables, wall times included, are in diary step 4 and `sources/ctk-js-008-{uu,bling}-2.md`; every cell's median, minimum and maximum are in `sources/ctk-js-008-js.csv` (156 rows, both machines).

What the diary draws from them, with the claims marked as the agent marked them:

- **Integer and call code is at Sparkplug's speed.** On fib, loop, gcd, collatz and primes ours native is 0.70 to 0.96× Sparkplug on uu, and 0.70 to 1.60× on bling, where loop is the outlier at 1.60×. This is the comparison the plan called fair; V8's builtins still have inline small-integer fast paths and feedback behind them.
- **Allocation is where ours loses most.** mandel 3.3×, series 2.8×, strbuild 1.7×, closures 1.7× Sparkplug on uu, and 12 to 42× full node. Every double result that is not a small integer is a new HeapNumber, with no unboxing or escape analysis, and the heap was an arena in which every new page is a page fault (mandel's 900 rows touch about 600 MB). TurboFan runs mandel in 17.5 ms with no allocation in the loop.
- **Exceptions are where ours wins.** trycatch: ours 172 ms, Sparkplug 1081, full node 1767 on uu. In ours a throw returns the exception sentinel to the caller, which branches to its handler (PR #46); in V8 a throw goes through the runtime and unwinds by handler tables, and the RangeError built every 1024th unit captures a stack trace. Full node being slower than Sparkplug here (1.63×) was not investigated.
- **String search is V8's builtins against simple loops.** strsearch 5.2× Sparkplug on uu (1.8× on bling): `indexOf`, `includes` and `lastIndexOf` are loops in rtq against V8's optimized search; node's three tiers are equal (285 ms) because the time is all in V8's builtins.
- **V8 compiling our Wasm beats our native backend** on fib (934 against 1132 ms), collatz (1249 against 1482) and primes (1186 against 2048) on uu, the same mid module in both cases. The diary calls this a code-quality gap of our backend on call-heavy and `%`-heavy code, worth a look with the backend's tools. On the allocating kernels our Wasm is 2.5 to 3.5× slower than our native code; the diary's explanation (V8's handling of a memory that grows 1 MiB at a time) is labelled "a guess I have not checked".

The caveats belong with the numbers. They were recorded at d52fd32, before the collector (PR #49) was on `main`; the allocating kernels' times include the arena's page faults, and design §10 says their n should grow once the collector lands. Every build ran pinned to one CPU, so node's background threads (TurboFan's concurrent compilation, the concurrent GC) shared a core with the main thread, which costs full node something it would not pay on an idle multicore machine; ours and `--jitless` have little or no background work. bling's run followed its own protocol rather than `timed.sh`. The benchmark dashboard was not updated: the session's artifact tools answered `not found` for its slug, and the CSV for it is in `sources/`.

## 9. A workspace of its own

### 9.1 What went wrong inside tools/bench

The first version (876b65c) added a `js` workload kind to tools/bench: `--workloads js`, the JavaScript cells in each round after the C kernels and programs, and a gate suite named `bench/js`. Two things followed from the gate's rules, and the diary's step 5 records both when the first checkpoint (r2557) failed 12 tests in `test/tools/gate`.

First, the name. A take pattern in `.gate.d/90-events.ts` matches "a name, a prefix up to a slash, or a glob", and the `test` event's row takes `bench` for compiler changes. So `bench` at `test` also took `bench/js`, and tools/gate's recorded plans of past pull requests (every plan with `bench` now also had `bench/js`) no longer matched. phase 4c's bound in `plan.test.ts`, which holds `test` to at most a quarter of what `pr` picks, failed as well (inline-a64's `test` picked 11 demands against `pr`'s 42). The suite was renamed `bench-js` and moved to `checkpoint`; at `test`, apps/js's own tests already compile whole programs on every engine.

Second, the dependency. `bench.ts` imported `js.ts`, which imports apps/js, so tools/bench's `package.json` gained `@go-go-golems/ctk-js` and `@go-go-golems/ctk-mid`. The gate's reach follows declared dependencies, so every apps/js change now reached tools/bench's suites, including the C kernels' `bench` check (1.6 minutes on each architecture), which has nothing to do with JavaScript. In the other direction, every change to the C side's compilers reached the JavaScript kernels through tools/bench as a whole. The coordinator relayed the user's decision: "yes, move JS wokloads into their own workspace", with the instructions "Replace directly: no shims, no re-exports left behind" and "tools/bench must no longer depend on apps/js".

### 9.2 The split

```mermaid
flowchart LR
  subgraph before["before (daeaff1)"]
    B1["tools/bench<br/>bench.ts, js.ts, results.ts"] --> J1[apps/js]
    B1 --> C1["apps/c, apps/wasm,<br/>backend, rv32"]
    S1["suite bench<br/>(C kernels)"] -.-> B1
    S2["suite bench-js"] -.-> B1
  end
  subgraph after["after (4aada91)"]
    B2["tools/bench<br/>bench.ts, results.ts,<br/>stats.ts, runner.ts"] --> C2["apps/c, apps/wasm,<br/>backend, rv32"]
    BJ["tools/bench-js<br/>bench.ts, js.ts, render.ts"] --> B2
    BJ --> J2["apps/js, mid,<br/>backend, apps/wasm"]
    S3["suite bench"] -.-> B2
    S4["suite bench-js"] -.-> BJ
  end
  style BJ fill:#bbf7d0
```

`tools/bench-js` (`@go-go-golems/ctk-bench-js`, private) holds `js.ts` and the three runners (moved with `git mv`), `render.ts` (the JavaScript tables and CSV, with `jsRunTime`), its own `bench.ts` with the same command shape as tools/bench's (`build`, `run`, `check`, `report`, `list`), `uu.sh`, a README and its tests. Its dependencies are `ctk-backend`, `ctk-bench`, `ctk-js`, `ctk-mid` and `ctk-wasm`. tools/bench's `bench.ts`, `results.ts`, `package.json`, README and tests were checked out from `main` (without any JavaScript) and then changed only to export what bench-js shares, so that nothing is copied:

- **`runner.ts`**, new, taken out of tools/bench's `bench.ts`: the timing context of `tools/uu/timed.sh` (`startRound` reads the timed CPU's clock and the other reserved CPUs' jiffies from `/proc/stat`, and returns a function that ends the round with its interference), `timing()`, `commit()`, `log`, `resultsFile` and `writeResults`.
- **`results.ts`**: `renderMarkdown` split into `renderHeader` and `renderTables`, so a runner can put its own tables under the common header; `markdownTable` and `fmtValue` exported.
- **`combine(all, { perRound })`**: combining several results files concatenated samples but kept the first file's `detail`; it now joins the per-round detail keys the caller names (`PER_ROUND = ['run_ns']` in bench-js), so tools/bench does not need to know what a JavaScript cell carries.

```ts
const joined = (opts.perRound ?? []).flatMap(k => {
  const xs = [prev, c].map(x => x.detail?.[k]).filter((x): x is number[] => Array.isArray(x));
  return xs.length ? [[k, xs.flat()] as const] : [];
});
```

The move was checked against the earlier results: `bench.ts report tools/bench/out/results/ctk-js-008-uu-2.json --js-csv …` from the new workspace produced the same geometric means (0.262, 1.567, 1.241, 1.727, 114.074) and a JS CSV identical (sorted diff) to the recorded one, and `check` printed `78 of 78 cells print node's output`.

The design recorded the alternative it rejected (§11): a plugin interface in tools/bench (`--plugin PATH`, workload kinds registered at run time) would have kept one command line, but tools/bench would then load code it does not declare, and the gate's reach is by declared dependencies.

### 9.3 Timed runs through the one timing family

gated has exactly one timing family; `plan.ts` refuses a configuration with more ("a timed run needs one timing family"). So `bench/timed` in `.gate.d/50-campaigns.ts` runs either runner, chosen by an optional first word, and declares both workspaces:

```bash
label=$1 commit=$2 work=$3/bench; shift 3
runner=tools/bench/bench.ts
if [ "${1:-}" = bench-js ]; then runner=tools/bench-js/bench.ts; shift; fi
...
$n $runner build --work "$work" "$@"
CTK_COMMIT=$commit CTK_GATED_TIMING=1 bash tools/uu/timed.sh "$res" $n $runner run --no-build --work "$work" --label "$label" --out "$res.json" "$@"
```

`tools/bench-js/uu.sh LABEL [options…]` calls `tools/bench/uu.sh LABEL bench-js …`. This path had not been exercised through gated when the PR merged: the diary says its script was checked with `bash -n` and the dispatch by reading. The recorded timed runs were made with the earlier `tools/bench/uu.sh … --workloads js`.

### 9.4 What the planner shows

The coordinator asked for the reach to be shown in the diary. Run on `main` for this report, `npm run -s gate -- plan checkpoint --changed FILE` gives (the plan header, `why:` lines and fingerprint column omitted):

```text
=== checkpoint --changed tools/bench-js/js.ts
  changed: tools/bench-js
    required    test/tools/bench-js                     x64        1 item       18 s on 2
    required    bench-js                                x64        1 item    1.0 min on 2
    required    bench-js                                arm64      1 item    1.0 min on 2
=== checkpoint --changed apps/js/src/whole.ts
  changed: apps/js
    required    test/apps/js                            x64        1 item    4.0 min on 4
    required    test/apps/js                            arm64      1 item    4.0 min on 4
    required    test/tools/bench-js                     x64        1 item       18 s on 2
    required    ladder/js                               x64        1 item       18 s on 1
    required    ladder/js                               arm64      1 item       18 s on 1
    required    bench-js                                x64        1 item    1.0 min on 2
    required    bench-js                                arm64      1 item    1.0 min on 2
    required    stress/js-gc                            x64        1 item    4.5 min on 2
    required    stress/js-gc                            arm64      1 item    4.5 min on 2
=== checkpoint --changed tools/bench/results.ts
  changed: tools/bench
    required    test/tools/bench                        x64        1 item       18 s on 2
    required    test/tools/bench-js                     x64        1 item       18 s on 2
    required    bench                                   x64        1 item    1.6 min on 2
    required    bench                                   arm64      1 item    1.6 min on 2
    required    bench-js                                x64        1 item    1.0 min on 2
    required    bench-js                                arm64      1 item    1.0 min on 2
```

An apps/js change reaches `bench-js` and not `bench`. A tools/bench change reaches both, which is correct: bench-js runs on tools/bench's results format and runner pieces, so a change there can break it. (`stress/js-gc` is PR #49's suite, merged into this branch at d6b1476.)

### 9.5 One test rule changed

After the move, tools/gate's tests failed again (pass 246, fail 12): the recorded plans of PRs #21 to #27 lacked `tc:tools/bench-js` at `test` and `bench-js t:tools/bench-js` at `checkpoint`, and phase 4c's bound failed for inline-a64 (11 picks against `pr`'s 43). The expected plans were updated by a script that refused any change other than those added tokens. The bound was changed, and the PR body flagged it for review: `test`'s picks are now counted without type-checks.

```ts
// a type-check is one 12-second job per workspace the change reaches, which pr does not run (its tests type-check
// first): counted, the bound would tighten with every workspace added downstream (tools/bench-js, CTK-JS-008)
assert.ok(planFor('test', change).picks.filter(x => !x.family.name.startsWith('typecheck/')).length <= pr / 4, `${name}: test`);
```

The reasoning: a workspace added downstream of the compilers adds a type-check to every `test` that reaches it, while `pr` does not count type-checks separately (each workspace's tests type-check first). With type-checks counted, each new downstream workspace would tighten the bound until an unrelated change failed it.

## 10. The review findings

Codex reviewed the pull request at 5cc5441 and raised two P2 findings. Both were real, and both were fixed in 4aca612 with a test.

### 10.1 A missing node was remembered

On `tools/bench-js/js.ts` line 92: "On a fresh machine running a different Node version with no pinned Node installation, `captureNode()` caches `null` before `installNode22()` installs the runtime. Although this function returns the installed path, `buildJs()` discards it, and its subsequent `capture()` call uses the cached `null` and throws a `VersionError`." The advertised automatic installation made the first `build` or `run` fail after a successful download. The fix is in apps/js, where the cache lives:

```diff
-let found: string | null | undefined;
+let found: string | undefined;
 ...
-  return (found = null);
+  return null;
```

A node that was found is remembered; a missing one is not, so the node installed later in the same process is found by the next call. The test (in tools/bench-js) runs a child process with no `$CTK_JS_NODE` and an empty `$HOME` and `$CTK_THIRD_PARTY`, calls `captureNode()`, then sets `$CTK_JS_NODE` and calls it again. Before the fix it printed `[null, null]`; after, `[null, <node 22.23.5>]`. It is skipped when the test process is node 22.23.5 itself, since discovery then returns `process.execPath`.

### 10.2 The interpreter went unscaled without a `node` cell

On `tools/bench-js/render.ts` line 37: "When a run selects `--builds node-sparkplug,ign`, the `node` cell is absent, so this fallback uses each cell's own `n` and leaves the interpreter timing unscaled. … For fib, this understates the interpreter's normalized time by 250× (`2000 / 8`)." The reference size had been taken from the `node` build's cell only; without one, `ref` fell back to the interpreter's own n, and `scaled` was false. The fix takes the largest n of the workload's other builds on the same engine, and the kernel table's n when the run had only the interpreter (the code is in section 6). The test covers `node-sparkplug` + `ign` and `ign` alone; before the fix the first gave `{ ns: 498e6, scaled: false }` against the expected `{ ns: 49800e6, scaled: true }`.

To see what the bug would have reported, uu's recorded run was cut to the two builds the finding names and given to `jsRunTime` before the fix (`render.ts` at 4aca612^) and after it, for this report:

```text
js/fib ign n 8 | before: {"ms":1686,"scaled":false} | after: {"ms":421491,"scaled":true} | node-sparkplug: {"ms":1407,"scaled":false}
js/mandel ign n 16 | before: {"ms":507,"scaled":false} | after: {"ms":28495,"scaled":true} | node-sparkplug: {"ms":220,"scaled":false}
```

Before the fix, the interpreter would have appeared 1.2× Sparkplug on fib instead of 300×, and 2.3× on mandel instead of 129×. The full runs were not affected, because they included the `node` build.

## 11. The gate verdict

All gate runs were native only. The sequence, from the diary and the PR comments:

| run | event | tree | result |
|---|---|---|---|
| r2448 | `test --base baa5b07` | before the move | PASS, 524 items: `bench/js` 13 per build on both architectures |
| r2557 | `checkpoint` | after merging main | 12 failures in `test/tools/gate` (section 9.1); cancelled |
| r2637 | `checkpoint --base 71681a1` | daeaff1 | PASS, 525 items (159 run, 366 already proven) |
| r2685 | `test --base b50fa0a` | after the move | PASS, 369 items |
| r2760 | `checkpoint --base b50fa0a` | after the move | PASS, 526 items (169 run, 357 already proven) |
| r2784 | `pr` | 5cc5441, tree c76cabc3a577 | PASS: 6,162 items, 4,322 run, 500 already proven, 1,340 deferred by the budget; all 528 required items passed |
| r2827 | `pr` | d6b1476 (PR #49 merged in) | superseded by r2883 |
| r2883 | `pr` | 4aca612, tree 343cb5d2de11 | interrupted by the server crash (section 12) |
| r2929 | `checkpoint --suites …` | 4aca612, tree 343cb5d2de11 | PASS: 513 required items, all passed |

r2784 passed, but the branch then merged `main` (PR #49, the collector) and took the review fixes, so its verdict no longer covered the final tree. The `pr` on the final tree, r2883, was submitted at 18:33:15Z; minutes later the gate server crashed (section 12) and was redeployed at 18:39:07Z, restoring 161 requests and 2,741 jobs from its saved state. The coordinator then judged the final tree with a checkpoint narrowed by `--suites` to what the change reaches, r2929, submitted at 18:58:06Z. Its verdict, as `gate status` and `gate ledger` show it for this report:

```text
PASS after 0.0 s  checkpoint ctk-js-008/bench on 343cb5d2de11c89e (r2929)
  0 items run, 513 already proven; about 15.4 min of job time not spent
ledger: 513 required items: 513 passed, 0 known failures (suites that allow them); 0 recommended or diagnostic
```

Every item had already been proven on that tree, by the items r2883 had finished before and after the crash. The PR comment lists what the 513 items cover, on x86-64 and AArch64: apps/js 321 tests with checks off and 320 with checks on; tools/bench 4, tools/bench-js 5, tools/gate 253; the package ladder 7 of 7; `bench` (the C kernels' checksums) 13 per build; `bench-js` 13 per build on all six builds.

The comment gives the reason for narrowing: the PR touches no `packages/`, apps/c or apps/wasm code, but it edits the root `package.json` and `package-lock.json` to add a workspace, "and the gate counts those as inputs of every suite, so a full `pr` would also rebuild every real-world C program". Section 13.3 shows what the investigation that evening found about that sentence.

Two details could not be fully reconciled for this report. `gate status r2883` today reports `PASS after 30.0 min` (2,059 items run, 806 already proven, 1,269 left for the budget, two allowed known-failure suites), while the PR comment, written at 18:58Z, says it "died when the gate server crashed". The server log records that r2883 was cancelled by its own worktree at 19:03:24Z, about 30 minutes after it was submitted; whether its recorded verdict was formed before that cancel cannot be read from the status output.

## 12. PR #52, first commit: a client that disconnects mid-answer

### 12.1 The crash

`~/ctk-uu/gated/server.log` on uu, between r2883's submission at 18:33:15Z and the redeployment at 18:39:07Z:

```text
node:events:487
      throw er; // Unhandled 'error' event
      ^

Error: write EPIPE
    at afterWriteDispatched (node:internal/stream_base_commons:159:15)
    ...
    at Writable.write (node:internal/streams/writable:508:10)
    at say (file:///home/manuel/ctk-uu/gated/app/tools/gate/src/server.ts:176:37)
    at Interface.<anonymous> (file:///home/manuel/ctk-uu/gated/app/tools/gate/src/server.ts:205:37)
    at Interface.emit (node:events:509:28)
Emitted 'error' event on Interface instance at:
    at Socket.onerror (node:internal/readline/interface:259:10)
    at Socket.emit (node:events:521:24)
    at emitErrorNT (node:internal/streams/destroy:170:8)
    at emitErrorCloseNT (node:internal/streams/destroy:129:3)
    at process.processTicksAndRejections (node:internal/process/task_queues:90:21) {
  errno: -32,
  code: 'EPIPE',
  syscall: 'write'
}

Node.js v24.18.0
```

The server reads each client's requests with `readline` over the client's socket and answers with `say`, which writes one JSON line to the socket. A client (the PR body names an interrupted `gate wait`) closed its socket while the server was writing an answer, so the write failed with EPIPE. The server's process ended, every request in flight died with it, and the dashboard went down until the redeployment.

### 12.2 Why the existing guard did not help

The socket already had an error listener: `socket.on('error', () => {}); // a client that vanished`. The error that ended the process was not the socket's own. The stack's second part says where it came from: `Emitted 'error' event on Interface instance at: Socket.onerror (node:internal/readline/interface:259:10)`. A readline `Interface` listens to its input stream's `error` events and emits each again as its own `error` event. The `Interface` had no `error` listener, and node treats an `error` event without a listener as an uncaught exception.

A ten-line script shows the behaviour without any of the gate's code: a `PassThrough` stream with an error listener, a readline interface over it, and the stream destroyed with an error.

```js
const input = new PassThrough();
input.on('error', e => console.log('input listener:', e.message));
const rl = createInterface({ input });
if (process.argv[2] === 'listen') rl.on('error', e => console.log('interface listener:', e.message));
input.destroy(new Error('write EPIPE (simulated)'));
setTimeout(() => console.log('process still alive'), 50);
```

On node v24.18.0 (the server's node) and v22.23.5 alike (v24.18.0 shown, stack frames elided):

```text
== without an interface listener
input listener: write EPIPE (simulated)
node:events:487
      throw er; // Unhandled 'error' event
      ^

Error: write EPIPE (simulated)
    at file:///…/readline-error.mjs:9:15
    ...
exit status 1
== with one
input listener: write EPIPE (simulated)
interface listener: write EPIPE (simulated)
process still alive
```

The stream's own listener runs, and then the same error is thrown from the interface.

### 12.3 The fix and its test

Three readline interfaces in tools/gate read from a stream that can fail: the server's client sockets, the executors' stdout (`childExecutor`), and the client's own socket (`connect` in `client.ts`). Each now has an error listener, with a comment saying why:

```ts
// readline re-emits its input's errors on the interface: without a listener there, a client that closes while an
// answer is being written (EPIPE) ends the server, as it did on 2026-12-09
createInterface({ input: socket }).on('error', () => {}).on('line', line => {
```

The listener does nothing because nothing more is needed: a vanished client is already handled by the socket's `close` event, which removes it from the server's set.

The test in `test/server.test.ts` runs a server in a child process, so that a crash ends the child and not the test runner. In the child, five times, a raw socket sends a thousand `hosts` requests in one write and is destroyed without reading the answers; then an ordinary client must still get an answer from the same server:

```ts
for (let round = 0; round < 5; round++) {
  const s = raw(sock);
  await new Promise(ok => s.once('connect', ok));
  s.write('{"op":"hosts","re":1}\\n'.repeat(1000));
  s.destroy();
  await new Promise(ok => setTimeout(ok, 50));
}
const c = await connect(sock);
const hosts = await c.hosts();
```

For this report the test was run against a copy of tools/gate from before the fix (`git archive 72834fd^`, with the new test file) and against `main` (abridged; the `before:` and `main:` labels are added):

```text
before: ✖ a client that disconnects while the server answers does not take the server down (the EPIPE crash of 2026-12-09)
          AssertionError [ERR_ASSERTION]: the server's process ended with 1: node:events:487
                throw er; // Unhandled 'error' event
          Error: write EPIPE
main:   ✔ a client that disconnects while the server answers does not take the server down (the EPIPE crash of 2026-12-09) (453.336278ms)
```

A thousand requests per connection make it likely that answers are still being written when the socket is destroyed; five rounds make the failure reproducible rather than occasional. tools/gate passed 259 of 259 with this commit. Because this is the server's own code, `pr` refuses to judge it while the server runs other gate code; the fix went live when the server was redeployed from `main` at 19:10:27Z with gate code 30cde5095fe9.

## 13. PR #52, second commit: an added workspace reaches only itself

### 13.1 The root files and rule 4

A change to a file outside the workspaces reaches every suite by default. Three root files are read precisely instead, because most of their changes only register a workspace (`tools/gate/roots.ts`):

1. `package.json`, compared as parsed JSON: only `scripts` changed, or workspaces added, reaches the added workspaces; any other difference reaches everything.
2. `package-lock.json`: only workspaces' own entries, their links (`node_modules/<name>` → the workspace) and the root entry's growing workspace list changed reaches those workspaces; any other entry (a real package's version, integrity or path) reaches everything.
3. A `.gitignore`: the untracked files whose ignore status changed.
4. The **workspace list** npm reads: a pseudo-input (`npm:workspaces`) of every suite run through npm, which is every `test/*` and `typecheck/*` suite and the apps/gb suites invoked as `npm run …`. npm reads every workspace's `package.json` to find the workspaces, so a workspace added, removed or renamed changes what those suites run.

Before this commit, rule 4 counted the list as changed whenever the root `package.json` added a workspace. The guard exists for a real case: a new workspace whose package name equals a package other workspaces load from the registry would shadow it, and every npm suite would then load different code. But rule 2 already catches that case, because such a link replaces the real package's lock entry, which reaches everything. So the rule now leaves the list unchanged for the other suites when `package-lock.json` registers each added workspace alone, by rule 2:

```ts
export function workspaceListReach(changed: { dir: string; base: string | null; head: string | null }[], root: Reach | undefined, lock?: Reach): Reach {
  const added = root && 'dirs' in root ? root.dirs : [];
  if (added.length && (!lock || 'all' in lock || added.some(d => !lock.dirs.includes(d))))
    return { all: `package.json: workspaces added (${added.join(', ')}), and package-lock.json does not register each of them alone` };
  for (const c of changed) {
    const b = parse(c.base);
    const h = parse(c.head);
    if (c.base === null && h && added.includes(c.dir)) continue; // an added workspace's own package.json
    ...
```

The added workspace's own suites are still reached through rule 1. A workspace added without a lock file change, or with one that rule 2 says reaches everything, still reaches everything. The new test in `test/roots.test.ts` covers the precise lock file, a missing lock change, a lock change that reaches everything, a second added workspace the lock does not register, a workspace added by a glob entry only, and a lock whose link shadows `esbuild`.

### 13.2 The effect on PR #51's change

For this report, `rootReach` from a copy of `roots.ts` before the commit and from `main` was given PR #51's change (`4c4e716` → `3b61305`):

```text
before PR #52 (roots.ts at 72834fd^)
  package.json: {"dirs":["tools/bench-js"]}
  package-lock.json: {"dirs":["tools/bench-js"]}
  npm:workspaces: {"all":"package.json: workspaces added (tools/bench-js)"}
  .gitignore: {"dirs":[]}
after PR #52 (roots.ts on main)
  package.json: {"dirs":["tools/bench-js"]}
  package-lock.json: {"dirs":["tools/bench-js"]}
  npm:workspaces: {"dirs":[]}
  .gitignore: {"dirs":[]}
```

The PR comment states the effect on the plans: for #51's tree, `gb/image-check` leaves `pr`'s required suites, and `test` and `checkpoint` do not change. The second half has a reason visible in the plan: PR #51 also edited `.gate.d/10-suites-packages.ts`, which declares every `test/*` suite, and `plan checkpoint --changed .gate.d/10-suites-packages.ts` alone selects every package test (`test/packages/toolkit`, `test/apps/c`, `test/apps/wasm`, … `test/tools/gate`). Those suites were reached through the configuration file whatever rule 4 said; only `gb/image-check`, an npm suite that file does not declare, was reached through rule 4 alone. tools/gate passed 260 of 260.

### 13.3 Where the real-world suites came from

The narrowing in section 11 rested on the sentence that the root files are "inputs of every suite, so a full `pr` would also rebuild every real-world C program". The investigation behind the second commit found the selection worked differently. `npm run -s gate -- plan pr --base 4c4e716 --changed <PR #51's files>`, run on `main` for this report, lists the real-world programs under the `rest` take, not as reached (abridged, fingerprint column omitted):

```text
  request 1: pr worktree: 63 demands, 63 items, about 249 core-minutes; expected about 15 min on idle hosts (configured times); recommended work within 30.0 min
    why: every suite the change reaches
    required    test/packages/toolkit                   x64        1 item       18 s on 2
    ...
    required    bench-js                                arm64      1 item    1.0 min on 2
    why: the others, as far as the budget goes (their inputs did not change)
    recommended realworld/chibicc engine=native         x64        1 item    1.0 min on 2
    ...
    recommended realworld/zstd engine=native            x64        1 item    7.0 min on 2
    recommended realworld-rt/chibicc engine=native      x64        1 item    1.0 min on 2
    ...
    recommended gb/image-check                          x64        1 item    1.7 min on 1
```

`pr`'s row in `.gate.d/90-events.ts` has two takes: every reached suite, required; and every other suite, recommended, "as far as the budget goes", with `budgetMin: 30`. The real-world C suites were never required for #51; they ran because `pr` spends up to 30 minutes on recommended work. Why they had to run rather than being found already proven is a matter of fingerprints, which section 1 defined: `inputs.ts` puts the root `package.json` and `package-lock.json` (`ROOTS`) into every suite's declared inputs, so a change to them gives every suite a new fingerprint and no earlier proof applies. Selection reads the root files precisely (roots.ts); fingerprints do not. That last step is this report's reading of `inputs.ts`, not something the PRs state.

## 14. PR #53: when a narrowed checkpoint is the final verdict

#53 adds one bullet to AGENTS.md's gate section, under the coordinator's `pr`:

> **a pull request that reaches no shared compiler code** (no `packages/`, no lowering an app shares; for example apps/js work, tools, a new workspace): its final verdict is a narrowed checkpoint instead of `pr`. `pr` also runs every suite the change does not reach, as recommended work for up to 30 minutes (the real-world C programs among them), which such a change does not need. Run `npm run gate -- plan checkpoint --base origin/main`, then `npm run gate -- checkpoint --base origin/main --suites <every suite the plan says the change reaches>`, on x86-64 and AArch64; the verdict on the PR says it was narrowed and why. When the change reaches `packages/mid`, the backends or another app's lowering, the real-world suites are among the reached ones: keep them. "we don't need the realworld tests for js relevant work, except if we modify the mid IR or lowering" (the user, 2026-12-09);

The rule does not weaken what is required. Everything the plan says the change reaches is still run and required, on both architectures; what is dropped is the recommended `rest`. The exception is defined by reach, not by intent: a change to `packages/mid` or a backend reaches the real-world suites through declared dependencies, so they appear in the plan's reached list and stay. #51's r2929 was the first verdict judged this way. #53 changes only documentation, so no gate run was made for it.

## 15. What is left

- **Grow the allocating kernels.** With the collector on `main` (PR #49), design §10's second open question applies: the allocating kernels' n should grow to full node's 0.3 to 2 seconds, and the arena's page-fault cost becomes collection cost. The recorded numbers predate this.
- **More kernels as the compiler grows.** CTK-JS-004 (arrays, objects with shapes): a sieve, n-body, Richards, DeltaBlue, JSON round trips. CTK-JS-006 (`Math`, the Number formatters, regular expressions): spectral norm, `toFixed`, a regexp kernel.
- **The first timed run through `tools/bench-js/uu.sh`** will be the first use of the timing family's `bench-js` dispatch.
- **Wasm tiers** (design §10, first open question): `ours-wasm` with `--liftoff-only` or `--no-liftoff` would show how much of its time is V8's tiering.
- **Two findings to investigate:** V8's Wasm compiler beating our native backend on fib, collatz and primes from the same mid module; full node slower than Sparkplug on trycatch.
- **The dashboard artifact** has not received the JavaScript CSV.

## 16. Observations for a reviewer

Reading the code and the ticket for this report turned up these points. None affects the correctness of what merged.

- `tools/bench-js/README.md` and the comment on `JS_KERNELS` in `js.ts` still say the allocating kernels are bounded by "no collector before CTK-JS-005"; the collector is merged.
- The PR description says "`test/tools/bench-js` expects 3"; after the review fixes `.gate.d/10-suites-packages.ts` expects 5.
- The ticket's `tasks.md` keeps "after PR #47 is on main: merge main, switch js.ts's import to @go-go-golems/ctk-wasm/run/native" unchecked although the next line, checked, records it done; `changelog.md` stops before the review fixes.
- Diary step 7 says the checkpoint "is wide because the root package.json and package-lock changed". For PR #51's change the package tests were also reached through `.gate.d/10-suites-packages.ts` (section 13.2), and after #52 the root files reach only tools/bench-js.
- `bench.ts` writes `config.baseline: 'node'` and a `FILE.csv` of tools/bench's rows with ratios to `node` computed on wall times, beside the JS CSV whose ratios use run times. A reader of the plain CSV gets startup-inclusive ratios.
- The bling report's header line "not a timed run" is produced by tools/bench's `renderHeader`, which recognizes only uu's `timed.sh`; bling's protocol is recorded only in the state file.

## 17. Key points

- A comparison with V8 is fair only when the tiers compared do the same kind of work; Sparkplug, which compiles bytecode without speculating, is the reference for a compiler that calls a builtin for every generic operation, and TurboFan is the bound.
- A benchmark that checks only its own build can time a wrong answer; here every build, node's included, must print node's captured output in every round.
- Subtracting startup per build matters because startup differs per build, even between flag sets of the same node binary.
- An interpreter can run at a thousandth of the size only because every kernel is n repetitions of one unit; the scaling's reference must be the workload's full size, not whichever build happens to be selected.
- The gate selects by declared dependencies, so where code lives decides what a change tests; moving the JavaScript kernels out of tools/bench removed the C benchmarks from every apps/js change.
- An `error` listener on a stream does not cover a readline interface over that stream; the interface re-emits the stream's errors and needs its own listener.
- Registering a workspace in the lock file alone is enough evidence that no other suite's npm changed; a name that shadows a real package changes a real lock entry, which already reaches everything.
- A narrowed checkpoint keeps every required item of what the change reaches; what `pr` adds for such a change is recommended work, which is where the real-world C programs came from.

## Sources

- Pull requests: `gh pr view 51|52|53 --repo go-go-golems/compiler-toolkit` (titles, descriptions, merge commits 3b61305, 03ad7db, 032d0b0, the gate comments on r2784 and r2929, the comment on #52's second commit); `gh api repos/go-go-golems/compiler-toolkit/pulls/51/comments` (the two Codex findings and the replies). #52 and #53 have no review threads.
- Repository: `git log 3b61305^1..4aca612` (15 commits), `git diff --stat 3b61305^1 3b61305` (70 files, +13,915 −104; without `ttmp/` 41 files, +1,321 −104); commits 72834fd and 00bdc9f (#52), b1013f3 (#53).
- Ticket `ttmp/2026/12/09/CTK-JS-008--apps-js-a-benchmark-set-against-node-js-kernels-timed-against-v8-s-tiers/`: `index.md`, `design-doc/01-a-benchmark-set-against-node-js-kernels-v8-s-tiers-and-what-is-timed.md` (§1–§11), `log/01-diary.md` steps 1–8 (the source of every attributed measurement, failure and gate result), `sources/ctk-js-008-{uu,bling}-2.{md,json,js.csv,state.txt}`, `sources/ctk-js-008-js.csv`, `sources/run1-wasi-crash/`, `tasks.md`, `changelog.md`.
- Code: `tools/bench-js/{bench.ts,js.ts,render.ts,uu.sh,README.md,package.json}`, `tools/bench-js/js/{node-run.cjs,wasm-run.mjs,ign-run.ts}`, `tools/bench-js/test/bench-js.test.ts`; `tools/bench/{runner.ts,results.ts,package.json,uu.sh}`; `apps/js/bench/*.js`; `apps/js/src/capture.ts`; `.gate.d/{10-suites-packages,35-suites-bench,50-campaigns,90-events}.ts`; `tools/gate/{roots.ts,select.ts,inputs.ts}`, `tools/gate/src/{server.ts,client.ts}`, `tools/gate/test/{roots,server,plan}.test.ts`; `AGENTS.md`.
- Outputs run for this report, read-only (scratch in `/tmp/claude-1000/s/183685462892/scratchpad/report51/`): `bench.ts --help`, `list`, `check --list-items` and `check --work …` (78 of 78) in the js-008 worktree at 4aca612; `node --test test/bench-js.test.ts` there (5 of 5, laptop node v24.18.0 with node 22.23.5 found for captures); the startup medians from the recorded JSON; `jsRunTime` before and after the review fix on uu's recorded results (`oldrender/compare.ts`); `npm run -s gate -- plan checkpoint|pr --base 4c4e716 --changed …` and `plan checkpoint --changed FILE` on `main`; `rootReach` before and after #52 on PR #51's change (`rule4.ts`); the readline re-emission script (`readline-error.mjs`) on node v24.18.0 and v22.23.5; #52's server test against `main` and against a copy of tools/gate at 72834fd^; `npm run gate -- status r2929 r2883 r2784`, `ledger r2929`, `explain r2929`; `~/ctk-uu/gated/server.log` on uu (the crash, the restoration, r2929's submission, r2883's cancellation, the 19:10Z redeployment).
