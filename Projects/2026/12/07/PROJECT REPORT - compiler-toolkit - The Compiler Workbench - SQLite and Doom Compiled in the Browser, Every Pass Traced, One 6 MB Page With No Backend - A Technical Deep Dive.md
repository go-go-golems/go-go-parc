---
title: "The compiler workbench: SQLite and Doom compiled in the browser, every pass traced, one 6 MB page with no backend"
aliases:
  - PR #21 compiler-toolkit
  - CTK-026
  - ctk compiler workbench
  - packages/workbench and apps/workbench
tags: [project, compilers, browser, webassembly, typescript, tooling]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-026/workbench (head 99e6a05; code at a606b5a), against main at e822d43
pull_requests: ["#21 (CTK-026; open)"]
tickets: [CTK-026, CTK-027]
code_revisions: [da8c581, 579bcaa, a606b5a, 6944fce]
related:
  - "[[PROJECT REPORT - compiler-toolkit - The Backends in One Package, the Game Boy Compiler as an App - 38 Commits Imported, 4,074 Modules and 1,728 Regions Unchanged - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - IR Workbench - Compilation Strategies as Checked Data - Searching Pass Orderings, Specializing on Outer Facts, and the Workbench in the Browser - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - IR Workbench - Consolidation Phase 5 - One Spelling per Concept, the Public Barrel, One Runner, Evidence Only and Obligations as Checks - A Technical Deep Dive]]"
---

# The compiler workbench

Until this PR, every compiler in the compiler-toolkit monorepo was a command-line program. To see what `ctk-c` (the C compiler) did to a function, one ran it under node with environment variables that skip passes or restrict them to a range of functions, and read text dumps. The [[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive|PR #17 report]] showed that ctk-c compiles SQLite and Doom against a real C library; the [[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive|PR #18 report]] measured its optimizer and backends. None of that could be watched while it happened.

This report covers **PR #21 (CTK-026)**. It adds a *compiler workbench*: one HTML file that compiles C with ctk-c inside the browser, shows every stage and every optimizer pass, and runs the result. There is no server. The compiler, the C library, the sources of SQLite and Doom, and the user interface are all inside the file, compressed, and the page works when opened from disk. The interface is a TypeScript port of the user's earlier IR Workbench (IRWB), with its program model removed and its preset picker turned into projects. The user asked for it in six messages, the first of which was: "what would it take to make a self contained webpage, with sqlite and doom maybe (as source), with the compiler, that one can use to compile either _for real_ and inspect the intermediate passes and all that."

> [!summary]
> - **Compiling real programs in a browser tab is practical, and was measured before anything was built.** Inside a Chromium Worker, ctk-c compiles Doom (66,541 lines, 82 units) in 4.9 s and SQLite (285,908 lines) in 8.6 s (8.4 s of it inside the worker), with renderer peaks of 740–921 MiB and V8's default stack. That ruled out the fallback the design had prepared (precompiled modules with per-unit recompiles).
> - **"No backend" is four browser features used together.** Data lives in inert `<script type="application/octet-stream">` elements as base64 of gzip, unpacked with `DecompressionStream`; the compiler runs in a Worker made from a `Blob` URL; a Content-Security-Policy of `default-src 'none'` admits only the page's own scripts by hash; and `file://` works because Blob workers need no fetch. The result is `workbench.html`, 6,015 KiB, of which SQLite's sources are 65.8 % and all compiler code 5.0 %.
> - **The shell knows nothing of C.** A front end plugs in through `CompilerAdapter` (compile, output, lineage, file) and page-side `Runner`s. ctk-c's adapter is 338 lines. This is the repository's stated goal, a toolkit for many kinds of compiler, applied to tooling: Typed, Q1, Tix or the Wasm front end get the same page by writing one adapter.
> - **Tracing observes and is tested to change nothing.** Small `observe` hooks in ctk-c, mid's optimizer and the backends report each stage; a test compiles all six examples with every function traced and requires the Wasm bytes, the x86-64 and AArch64 assembly and the RV32 image to equal untraced output. The lineage view also exposed a gap: the toolkit's provenance credits mid's passes to no pass at all ("created by build", "user"), which CTK-027 is designed to fix.

Section 1 gives the results. Section 2 defines the terms the rest depends on. Section 3 is the feasibility measurement. Section 4 explains how a single file works without a server. Section 5 covers the adapter interface, section 6 pass tracing and the output-identity test, section 7 lineage and the provenance gap. Section 8 lists what came from IRWB, section 9 the projects model, section 10 the runners, section 11 the page's size. Sections 12 and 13 cover the tests and the failures. The report ends with open questions, next steps, key points and the inconsistencies found in the sources.

## 1. The results

PR #21 has five CTK-026 commits: the design and phase 1's measurement (da8c581), the hooks (579bcaa), the two workspaces (a606b5a), the docs (6944fce) and a task (99e6a05). It also carries coordinator documents (CTK-020's and CTK-027's designs, earlier report agents' diaries). It changes 86 files, 9,705 insertions and 23 deletions. The workbench itself is 4,878 lines of TypeScript in `packages/workbench` and `apps/workbench` (sources and build scripts), 894 lines of CSS and 423 lines of tests.

The acceptance test is a smoke test in headless Chromium, run once against a local server and once from `file://` (laptop, rough timings, from diary Step 3):

| what | served | from `file://` |
|---|--:|--:|
| hello: compile | 897 ms, 31 functions | same |
| hello: run | "hello from ctk-c, 2 arguments" | same |
| freestanding: exports | `add(2, 3) = 5` | same |
| SQLite: compile | 8,352 ms, 1,702 functions | 9,122 ms |
| SQLite: SQL console | `42\|xyz` for `SELECT sum(a), group_concat(b, '')` | same |
| Doom: compile | 4,030 ms, 648 functions | 5,989 ms |
| Doom: run | 20 frames, frame hash 3867676485 | same hash |
| console | no exceptions, errors or CSP violations | same |
| renderer peak RSS (whole session) | 1,581 MiB | 1,136 MiB |

The two sessions produce the same Doom frame hash, so the game runs the same whether the WAD came from beside the served page or from inside `workbench-full.html`. The peak memory is for one page that compiled hello, SQLite and Doom and then ran Doom; diary Step 3 flags that a phone would not manage it.

For this report the page was rebuilt from the PR head and driven again (`scripts/05-vault-report-pr21-screenshots.ts`, from `file://`). The build printed the same sizes to the KiB as the PR body. Loops compiled in 889 ms, the recursion example in 564 ms, Doom in 6,955 ms, and Doom then ran 215 frames with a clean console and a renderer peak of 725 MiB. Doom's compile time on this laptop has now been recorded at 4.0, 4.9, 5.1, 6.0 and 7.0 s in different runs, so the timings in this report are ranges, not benchmarks; none were taken on uu, the repository's timing machine.

The gate on a606b5a passed: `gate affected: PASS: 45 jobs on uu, bling, 101 records, 434248 passed, 9316 skipped; 12 min 22 s`. Because the root lockfile changed and the hooks touch `packages/mid`, `packages/backend` and `apps/c`, "affected" selected the same 40 suites on uu and 5 on bling as `gate full --dry-run`, so the coordinator counted it as the PR's full gate.

## 2. The concepts, in dependency order

- **ctk-c** is the repository's C compiler (`apps/c`). It preprocesses, parses and analyzes each translation unit, links the C library's members it needs, *lowers* the program to mid, optimizes, and emits code.
- **mid** is the SSA intermediate representation that ctk-c and the WebAssembly compiler share (`packages/mid`), introduced in [[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive|One IR Under C]]. Its optimizer, `optimizeMid`, runs a fixed sequence of passes per function: `inline`, `simplify`, `tre` (tail recursion to loops), `gvn`, `licm`, `idiom`, `promote`, `unswitch`, `sr` (strength reduction).
- **The backends** (`packages/backend`) turn mid into WebAssembly (through a structurizer), x86-64 or AArch64 assembly, or an RV32 image for the PicoCalc's ESP32-P4.
- **The toolkit** (`packages/toolkit`) is the library every IR in the repository is built on. Every IR value prints itself (`%8 = i32.rem_u %11, %12`), carries a source position, and records a *history*: each mutation is attributed to the *actor* that was running, a pass, rule or lowering entered with `withBy(name, …)`. `v.trace()` follows a value back through the IRs it came from to a source line. This record is the toolkit's *provenance*.
- **A stage** is one named step of a compile (`parse`, `link`, `lower`, `gvn`, `select`, …). **A trace** records, for every stage, its total time and run count and, for chosen functions, the function's IR after every stage that changed it.
- **A Web Worker** is a separate JavaScript thread in the browser. The page talks to it only by messages. A compile in a Worker does not freeze the page and can be cancelled by terminating the Worker.
- **A Blob URL** (`blob:…`) names bytes the page itself made in memory. A Worker can be started from one, so its code need not be fetched from anywhere.
- **The Content-Security-Policy (CSP)** is a header, or a `<meta>` element, that tells the browser which scripts, workers, styles and connections the page may use. Everything not listed is refused.
- **An origin** is the scheme, host and port a page was loaded from. Storage (IndexedDB, localStorage) and fetch permissions are per origin. Chromium gives `file://` pages an opaque origin that cannot fetch `file:` URLs.

## 3. Is a browser compile feasible? Phase 1

The design depended on one number that nobody had measured: how long ctk-c takes to compile SQLite inside a browser, and how much memory it needs. If SQLite had taken minutes or several gigabytes, the plan was to ship precompiled modules and recompile only the units a user edited. So phase 1 was a measurement, made with the real pieces rather than a mock: the hooks, ctk-c's adapter, the C library packed for the browser, the worker bundle, and a single-file page opened from `file://` in Playwright's chrome-headless-shell (Chromium 158), with default V8 flags.

![Phase 1: compile time in a browser Worker by stage group, Doom and SQLite](_assets/ctk-pr21-feasibility.png)

| project | lines | compile (in the worker) | Wasm output | renderer peak RSS |
|---|--:|--:|--:|--:|
| hello | 9 (+ 159 library files) | 0.9–1.1 s | 0.13 s, 31 KB | |
| Doom (82 units) | 66,541 | 4.9 s (4.9 s) | 0.85 s, 451,644 B | 740 MiB |
| Doom, then x86-64 | 66,541 | 4.9 s (4.9 s) | x86-64: 2.4 s, 119,473 lines | 873 MiB |
| SQLite (amalgamation, console, VFS) | 285,908 | 8.6 s (8.4 s) | 2.5 s, 902,980 B | 921 MiB |

The stage groups (figure) say where the time goes. For Doom it is spread evenly: the front end 1.6 s over 82 files, linking the C library's members 1.2 s, lowering 0.4 s, the optimizer 1.7 s. SQLite has a quarter of a million lines in essentially one unit, and its optimizer time dominates at 4.7 s of 8.3 s; `sqlite3VdbeExec` alone is a function of over 8,000 lines of mid. The group times sum to within 9 ms (Doom) and 104 ms (SQLite) of the time inside the worker; the remainder is time outside any stage.

Two results were not expected. First, ctk-c's recursive descent over SQLite fits in the browser Worker's default stack, while node runs ctk-c with `--stack-size=4000`. Second, the browser was faster than node for the same adapter: node took 6.2 s for Doom and about 10.8 s for SQLite. Diary Step 2 attributes this to what runs: node strips the types from the TypeScript sources and runs them, while the page runs esbuild's minified bundle. That explanation was not tested separately.

The verdict in the design is "practical": no fallback is needed. The page shows progress per unit and per stage, and the header's Cancel terminates the Worker and starts a fresh one.

## 4. One file, no backend

The user's second message set the constraint: "make it self contained in a user's browser without the need for a backend." A single HTML file has to carry about 18 MB of code and sources, start a compiler on another thread, and still be safe to open from disk. Four mechanisms do this.

### 4.1 Data as inert script elements

A `<script>` element whose `type` is not JavaScript is never executed; its text is just text the page can read. The builder (`packages/workbench/src/build/index.ts`) gzips each piece of data at level 9, base64-encodes it, and writes it as `<script type="application/octet-stream" id="blob-<name>">`. In the browser, `blob.ts` reverses it with the platform's own decompressor, so no inflate library is shipped:

```ts
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
```

Each blob is unpacked the first time it is needed: the project index at start, SQLite's files only when a SQLite project opens, the native backends only when an x86-64, AArch64 or RV32 output is asked for. Node 18 and later have the same globals, so the unit tests run this code unchanged.

### 4.2 Workers from Blob URLs

The compiler worker's code is itself a blob. The page unpacks it, wraps it in a `Blob` of type `text/javascript`, and starts `new Worker(URL.createObjectURL(blob))`. It then sends `init` with the packed C library and the packed native chunk; the worker unpacks the library at once. The program-running worker (the WASI host) is started the same way for each run.

The native backends are a separate chunk because most users never open x86-64 output, but they raise a problem specific to IR libraries. A chunk bundled on its own would carry its own copy of the toolkit and of mid, and a mid value made by the worker's copy is not an instance of the chunk's copy's classes: the IR registry would be split in two. The build solves this with an esbuild plugin that replaces both packages, inside the native chunk only, with the worker's copies:

```ts
b.onLoad({ filter: /.*/, namespace: 'ctk-shared' }, a => ({
  contents: `module.exports = globalThis.__ctkShared[${JSON.stringify(SHARED[a.path])}];`,
  loader: 'js',
}));
```

The worker sets `globalThis.__ctkShared = { toolkit, mid }` before anything else, and on first use loads the chunk with `importScripts` of a Blob URL. Diary Step 2 lists this as the trickiest part of the build.

### 4.3 The policy

The page's CSP, generated with the hashes of its inline scripts:

```
default-src 'none'; script-src 'sha256-…' 'wasm-unsafe-eval' blob:; worker-src blob:;
style-src 'unsafe-inline'; img-src data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'
```

Each clause has one reason. Only the page's own inline script runs, identified by its SHA-256. `'wasm-unsafe-eval'` lets the page compile WebAssembly, which is what it produces. `blob:` in `script-src` and `worker-src` admits the workers and the native chunk, which the page makes from its own data. `connect-src 'self'` permits one kind of request: a hosted page may fetch `freedoom1.wad` from beside itself. Nothing else is permitted: no CDN, no analytics, no other host. IRWB's console had a JavaScript REPL built on `new Function`, which needs `'unsafe-eval'`; the port dropped the REPL, and with it the need for that permission. The smoke test enables the DevTools Log domain, because Chromium reports CSP violations there rather than as exceptions, and fails on any.

### 4.4 Served and from disk

From `file://` the page cannot fetch anything, but Blob workers need no fetch, so everything except the WAD works. Doom's WAD (Freedoom, BSD-3-Clause) is not in `workbench.html`; a user drops or picks the file, a hosted page fetches it from its own origin, or `workbench-full.html` (19,630 KiB) carries it as one more blob. Once loaded, it is kept in IndexedDB. Chromium gives all `file://` pages one opaque origin whose storage persists, so user projects survive reloads from disk too.

### 4.5 The C library without a file system

ctk-c's C library (`apps/c/libc/library.ts`) is wasi-libc compiled on demand: it reads member sources from disk, preprocesses each with its own macros and include search, and caches the front ends. A browser has no disk. `build/libc-pack.ts` runs that machinery at build time and writes everything it touches as data: 879 members, 1,203 files (2,765,336 bytes of text; every header a program may include, besides the files the members read), the archive's index, and each member's macros and include path, under virtual roots (`/wasi-libc`, `/ctk-c/libc/overlay`, `/ctk-c/sysroot/include`, `/ctk-c/include`). The page's `browserLibc` (`src/libc.ts`, 78 lines) implements apps/c's `Library` interface over that file map.

The pack checks itself while it is built: every member is preprocessed twice, once over the disk and once over the virtual files, and the two must read the same files in the same order. A packing mistake therefore fails the build instead of producing a library that compiles differently in the browser. A unit test also compiles and runs a hosted program with the browser library and with node's, and requires the same output.

## 5. The adapter interface: the toolkit's goal applied to tooling

The repository's README states its goal: "a toolkit that supports many kinds of compiler, not only the traditional arrangement of language front ends and machine-code backends, and that makes it easy to iterate: to try a new optimization, a different intermediate representation, or a new architecture for a whole compiler, and to measure what it changes." A workbench that only understood C would serve one compiler. The user's fourth message restated the goal during the discussion, and the design answered it with a boundary: `packages/workbench` is a shell that knows nothing of C, and a front end plugs in through `packages/workbench/src/adapter.ts`.

The interface has two halves because a compile runs in a Worker while running a program needs the page (a canvas, the keyboard):

```ts
interface CompilerAdapter {            // in the worker
  name: string;
  targets: TargetInfo[];               // ctk-c: wasm (runs), x64, a64, rv32 (to read)
  compile(files: Record<string, string>, spec: CompileSpec, progress): Promise<CompileSummary>;
  output(target: string, progress): Promise<OutputResult>;   // made on demand, once per compile
  lineage(ir: string, fn: string, ref: string): Promise<LineageResult>;
  file(path: string): Promise<string | null>;               // a file the compile read
}
interface Runner { kind: string; … }   // in the page: wasi, exports, sqlite, doom
```

What crosses the boundary is plain data. A `CompileSummary` holds diagnostics with positions, every function with its size, the files read, counts, and a `CompileTrace`. An `IRSnapshot` is one function's IR as lines, each with the value it defines (`%12`), its source position (`file:line:col`) and its block, plus the blocks with their successors. The shell renders, diffs and draws control-flow graphs from snapshots without knowing which IR they came from; a snapshot names its IR (`mid`, `x64`, `wasm-rv32`) only as a label.

The worker side is generic as well. `serveAdapter` answers `{ id, method, args }` calls with `{ id, ok, value | error }` replies and `{ id, progress }` notes, runs calls one at a time (a compile and the output after it share one program), and transfers any `Uint8Array` results instead of copying them. `WorkerClient` and `adapterClient` are the page's side.

ctk-c's adapter, `apps/workbench/src/ctk.ts`, is 338 lines: the tracer, the IR printer, a Wasm text listing, diagnostics from `CError`, and the four methods. Its printer is short because the toolkit already prints every IR through its operations' formats:

```ts
export function printFunction(fn: Fn<any>, ir: string): IRSnapshot {
  const lines: IRLine[] = [{ text: `fn ${fn.name}(${fn.params.map(p => p.ref).join(', ')}) {` }];
  const blocks: IRSnapshot['blocks'] = [];
  fn.blocks.forEach((b, k) => {
    blocks.push({ name: b.name, line: lines.length, succs: b.succs.map(s => s.name) });
    lines.push({ text: `  ${b.name}:`, block: k });
    for (const v of b.values()) {
      const line: IRLine = { text: `    ${String(v)}`, ref: v.ref, block: k };
      if (v.loc) line.loc = v.loc.where;
      lines.push(line);
    }
  });
  lines.push({ text: '}' });
  return { fn: fn.name, ir, lines, blocks };
}
```

The same function prints mid, the RV32 legalization's `wasm-rv32` IR and the backends' machine IRs, because all are toolkit IRs. A front end whose IRs are toolkit IRs (the design names Typed, Q1, Tix and the Wasm front end) would reuse it as is; its adapter would add its own front-end stages and its own runners. No second adapter exists yet, so the claim that the interface fits other front ends is a design claim, not a tested one.

## 6. Pass tracing

### 6.1 Hooks that observe

To trace passes, something must report when each one finishes. CTK-026 added an `observe` callback at each place that runs stages (commit 579bcaa, 151 insertions over 8 files):

| where | hook | events |
|---|---|---|
| mid, `optimizeMid` | `OptOptions.observe(pass, fn)` | after each pass on each function |
| apps/c, `compileProgram` | `CompileOptions.observe(stage, { file, ir, fn })` | `preprocess`, `parse`, `analyze` per file; `libc`; `link`; `lower`; the optimizer's events; `dead` |
| backend, `compileMid` (x86-64, AArch64) | `observe(stage, module)` | `legalize`, `hoist`, `vectorize`, `unroll`, `retdup`, `checks`, `select` |
| backend, `compileRv32Mid` | `observe(stage, module)` | `ir-passes`, `legalize`, `select` |
| backend, Wasm `emitModule` | `EmitOptions.observe(stage, fn)` | `legalize`, `prepare`, `reducible`, `split-edges` |

The optimizer needed the largest change. Its pipeline was a sequence of conditionals (`if (!skip.has('licm') && licmFunction(f, opts) && !skip.has('gvn')) gvnFunction(f, opts)`), so the hook was added by rewriting it with two helpers that run a pass, report it and return whether it changed anything:

```ts
const pass = (name: string, run: () => number | boolean): boolean => {
  if (skip.has(name)) return false;
  const changed = !!run();
  seen(name, f);
  return changed;
};
gvn();
if (pass('licm', () => licmFunction(f, opts))) gvn();
if (pass('idiom', () => idiomFunction(f, opts))) simplify(f);
```

A pass that changes nothing is reported too, because whether it changed anything is the observer's to see. Diary Step 2 flagged the rewrite for review: it must run the same passes in the same order. The gate's `packages/mid` (55/55), `apps/c` and corpora suites, and the identity test below, are the evidence that it does.

### 6.2 The tracer

The adapter's `Tracer` receives the events. It times the gap since the previous event, adds it to the stage's total and run count, and, if the event concerns a traced function, prints the function and keeps the snapshot only when its text differs from the previous step's. The clock restarts after the printing, so a stage's time does not include the tracer's own work. When an event covers a whole module, a traced function missing from it is recorded as *removed*: inlined everywhere, then deleted as dead.

A project names the functions it traces (`trace: ['sum_squares', 'scale', 'dot', 'main']` for the loops example, `['sqlite3VdbeExec', 'run']` for SQLite, `['R_DrawColumn']` for Doom); `['*']` traces every function up to 400. The steps of `sum_squares` in loops.c, from this report's run:

| step | group/stage | result |
|--:|---|---|
| 0 | lower/lower | first IR, 23 lines |
| 1 | mid/inline | changed, 28 lines (`square` inlined) |
| 2 | mid/simplify | changed, 23 lines |
| 3 | mid/gvn | changed, 22 lines |
| 4 | mid/licm | changed, 26 lines |
| 5–8 | mid/idiom, promote, unswitch, sr | no change |
| 9 | mid/simplify | changed, 22 lines |
| 10 | mid/dead | removed (inlined into `main`) |

![The IR view: sum_squares at mid/inline as a diff against the lowered IR, with Passes, the CFG and the x86-64 output](_assets/ctk-pr21-ir-diff.png)

The IR view shows a step's IR, or its diff against the previous step that changed the function. The diff is Myers' O((N+M)·D) algorithm on lines, after stripping the common prefix and suffix (`packages/workbench/src/diff.ts`). Lines can be compared as text across passes because the toolkit keeps a value's number when a pass leaves the value in place, so an unchanged instruction prints identically. In the figure, inlining replaced `%14 = call square(%13)` and its use with a jump into the inlined body (+7 −2). The view is a virtual list: the diff of `sqlite3VdbeExec`, 8,369 lines, at mid/simplify against the previous change (+68 −203) draws in 46 ms.

### 6.3 Tracing must not change the output

An observer that printed IR could, by mistake, change it: a printer that normalizes a block, or a hook placed where it reorders work. The contract is that tracing changes nothing, and `apps/workbench/test/trace.test.ts` enforces it on every example:

```ts
const sum = await a.compile(ex.files, { ...ex.spec.compile, trace: ['*'] }, () => {});
const wasm = await a.output('wasm', () => {});
assert.deepEqual(wasm.binary, wasmBinary(plain()));
for (const target of ['x64', 'a64'] as const) {
  const p = plain();
  const o = await a.output(target, () => {});
  assert.equal(o.text, compileMid(p.module, p.ir, { target }).asm, `${target} assembly`);
}
const rv = await a.output('rv32', () => {});
assert.deepEqual(rv.binary, compileRv32Mid(p.module, p.ir).image, 'the RV32 image');
```

`plain()` compiles the same files with ctk-c directly and no hooks. The repository's gates otherwise require correct output and never identical output, so that the shared optimizer stays free to change; the [[PROJECT REPORT - compiler-toolkit - The Backends in One Package, the Game Boy Compiler as an App - 38 Commits Imported, 4,074 Modules and 1,728 Regions Unchanged - A Technical Deep Dive|PR #19 report]] discusses the rule. Here identity is the right check because it compares two runs of the same compiler at the same commit, with and without observation. Any difference would be a bug in the hooks, never an improvement. The same file tests that the optimizer reports every pass in `OPT_PASSES` and that each line of the final IR carries its value and its C position.

## 7. Lineage, and what the provenance does not yet know

Clicking a value in the IR view asks the worker for its lineage. The adapter finds the value in the kept IR and returns three things the toolkit provides: its history (`v.history()`), its chain back to the source (`v.trace().rows`), and its uses and arguments.

![The lineage of gcd's remainder: the optimized mid IR after tre, the value traced to fib.c line 7, its history, and the loop in the Wasm output](_assets/ctk-pr21-lineage.png)

The figure shows the recursion example. `gcd(b, a % b)` is a tail call; `tre` turned it into a loop (step 3 of `gcd`'s 13 steps), and the Wasm output on the right has a `loop` with `i32.rem_u` inside. The remainder `%8 = i32.rem_u %11, %12` traces back to `/fib.c:7:69`, the `%` in the source line. That part of the provenance works: ctk-c's lowering records a source position on every value, and `v.trace()` follows it.

The history is the gap. It reads `created by build`, and the mid row's "how" is empty. No pass is named, although `tre` and two `simplify` runs changed this function. The toolkit attributes each mutation to the actor on its stack, and actors are pushed by `withBy(name, …)` when a toolkit pass, rule set or lowering runs. mid's optimizer passes and ctk-c's lowering are plain functions that never enter `withBy`. CTK-027's design measured this at CTK-026's tree on a small loop inlined into `main` at `-O2`: the histories of `main`'s values say `created by user` 16 times, `user` 5 times and `created by build` twice, and never `inline`, `gvn`, `licm` or the lowering.

CTK-027, designed in this PR's docs, addresses both problems at once. It proposes one scoped hook in the toolkit, `tk.instrument({ before, after }, f)`, called where the toolkit already pushes the actor, so that any compiler on the toolkit gets tracing, `-time-passes`, verify-after-each-pass and bisection without threading options. For the hook to see ctk-c, mid's passes and the lowering must run as toolkit passes. Once they do, the actor stack names them, and the lineage view shows which pass made a value. The per-package `observe` options of section 6, and the older `OptOptions.skip` and `OptOptions.functions`, would then be deleted. The design keeps the contract of section 6.3: an instrument may observe, time, verify or skip, never rewrite the IR, and a test requires identical output with every built-in instrument on.

## 8. What came from IR Workbench

IRWB (`/home/manuel/code/wesen/2026-11-24--compiler-workbench`) is the user's earlier research repository, described in twenty-four vault reports from [[PROJECT REPORT - IR Workbench - Compilation Strategies as Checked Data - Searching Pass Orderings, Specializing on Outer Facts, and the Workbench in the Browser - A Technical Deep Dive|Compilation Strategies as Checked Data]] (whose section 8 describes its browser workbench) to [[PROJECT REPORT - IR Workbench - Consolidation Phase 5 - One Spelling per Concept, the Public Barrel, One Runner, Evidence Only and Obligations as Checks - A Technical Deep Dive|Consolidation Phase 5]]. Its site is plain JavaScript and CSS in `site-src/` (7,541 lines) over a TypeScript program model in `src/workbench/` (4,739 lines). The user's instruction was to "port it over as typescript, cut off any legacy and fully target ctk, remove the agent, adapt the presets concept to be about projects." Only the shell was reusable, since the program model is IRWB's own IR framework throughout. The line counts below were checked against IRWB's tree for this report:

| IRWB | lines | in CTK-026 |
|---|--:|---|
| `dock.js` | 680 | **ported** to `page/dock.ts` (643): the split tree of tiles of tabs, drag a tab onto a strip, tile or edge, gutters, maximize, narrow mode, layout presets. The view list now comes from the registered views. |
| `ui.js`, `md.js` | 51, 188 | **ported** to `page/ui.ts`, `page/md.ts`: escaping, storage, toasts; the Markdown renderer and highlighter with C keywords. |
| `main.js` | 489 | **adapted** to `page/app.ts` (524): header, project picker, theme, hash routing, events to views. Step/Run/Undo/Check, revisions and the book dropped. |
| `views.js` | 1,533 | **adapted** to `page/views.ts` (764): Projects, Files, Editor, Source, IR, CFG (its layered layout), Lineage, Console rewritten for the trace model; Passes, Settings, Output, Run, About new. Facts, Pipeline, Checks, Scripts, Book, Reference dropped. |
| `engine-worker.js` | 146 | **adapted**: its request/reply protocol became `worker.ts`. |
| `kiln.css`, `app.css`, `port.css` | 940 | **ported** to `workbench.css` (894), rules of dropped views removed. |
| `build-site.mjs` | 199 | **adapted** to `build/index.ts` and `apps/workbench/build/build.ts`. |
| `compiler.js` | 484 | **dropped** (IRWB's passes and strategies). |
| `agent.js`, `agent.css` | 581 | **dropped** ("remove the agent"). |
| `dsl.js`, `candela.js` | 2,213 | **dropped** (UI scripts, the Candela renderer). |
| `src/workbench/*.ts` | 4,739 | **dropped**: revisions, checks and evidence, strategies, the typed language's programs. Only the overlay idea of `projects.ts` survives (section 9). |

Of 12,280 lines, 4,259 (the files marked ported or adapted) had a successor, and 8,021 were dropped. The parts that survived are the ones that are about *showing* a compiler (docking, views, rendering, a worker protocol, a single-file build), and the parts that went are the ones about IRWB's own way of *defining* one.

## 9. Projects

IRWB's presets were a picker of example programs in the header. CTK-026 turns them into *projects*: files plus everything needed to compile, run and read them.

```ts
interface ProjectSpec {
  id; title; about; group; licence;
  compile: { sources; include; defines; target; optimize; trace: string[]; options };
  run: { kind; args; stdin; files; external };   // external: files the user supplies (Doom's WAD)
  layout: string;                                 // the dock layout it opens in
  focus: { file?; fn? };                          // where to start reading
}
```

`compile.options` belongs to the front end (ctk-c reads `hosted`, `wrapv`, `wrapvPointer`, `stackSize`), so the shell need not know them. The page ships nine built-in projects:

| project | files | traces | runs as | layout |
|---|--:|---|---|---|
| hello, loops, fib, sort, mandel | 1 each | named functions | WASI terminal | workbench |
| freestanding (no C library) | 1 | `*` | exported functions | workbench |
| SQLite: SQL console | 10 | `sqlite3VdbeExec`, `run` | SQL console | run |
| SQLite: speedtest1 | 10 (shared) | `sqlite3VdbeExec` | WASI terminal | run |
| Doom | 196 | `R_DrawColumn` | canvas | run |

A user's edits never modify a built-in project. They are kept in IndexedDB as a `ProjectRecord` over a base: the spec fields set, and the files written (text) or deleted (`null`). Opening a project loads the base files and applies the record. *Reset* deletes the record and the original returns; *duplicate* copies the record under a new id; a new project has no base. IRWB kept its overlays in localStorage, which caps at a few megabytes; an edited `sqlite3.c` alone is 9.6 MB and does not fit there, so the store is IndexedDB behind a small key-value interface (`memoryKV` in the tests).

## 10. Running what was compiled

The Wasm output runs in the page through four runners, chosen by `run.kind`:

- **`wasi`:** the module runs in its own Worker with apps/c's WASI host (`src/run/wasi-host.ts`, which has no node dependency). stdout and stderr stream to the terminal; argv and stdin come from the run configuration; Stop terminates the Worker.
- **`exports`:** a freestanding module's exported functions are called with the arguments the project lists (`add 2 3`, `popcount 255`).
- **`sqlite`:** a page may not block waiting for input, and SQLite's own `shell.c` blocks on stdin. `projects/sqlite/sqlite_repl.c` (95 lines) exports `repl_open`, `repl_buffer` and `repl_exec`, the runner Worker stays alive between lines, and the terminal sends a statement when a line ends in `;` or is a dot command.
- **`doom`:** on the page's own thread, as the existing web host in `apps/c/realworld/doom` does: `doom_start`, then `doom_tick` from `requestAnimationFrame`; the `ctk_dg` imports draw into a canvas (the palette as ABGR) and read the keyboard. `window.doom` exposes a frame count and a frame hash for tests.

![Doom compiled in the page and running from workbench-full.html, with R_DrawColumn's x86-64 machine IR after selection and the x86-64 listing](_assets/ctk-pr21-doom.png)

The figure was taken from `workbench-full.html` opened from disk, after Doom compiled in the page (6.96 s in this run) and ran its demo for 215 frames. The right half shows `R_DrawColumn` after the x86-64 backend's instruction selection and its place in the 119,473-line listing; the console lists the compiles and outputs with their times.

## 11. What the page is made of

![The parts of workbench.html, measured from the built file](_assets/ctk-pr21-page-size.png)

The figure was measured from the rebuilt page by decoding and gunzipping each blob (`scripts/06-vault-report-pr21-figures.py`); the parts add up exactly to the file's 6,159,281 bytes.

| part | raw | in the page | share |
|---|--:|--:|--:|
| SQLite sources (10 files) | 11,818 KiB | 3,956 KiB | 65.8 % |
| C library (879 members, 1,203 files, index) | 3,536 KiB | 1,040 KiB | 17.3 % |
| Doom sources (196 files) | 1,803 KiB | 558 KiB | 9.3 % |
| compiler worker (ctk-c, toolkit, mid, Wasm backend) | 406 KiB | 177 KiB | 2.9 % |
| native backends (lazy) | 282 KiB | 120 KiB | 2.0 % |
| page script (inline, not packed) | 87 KiB | 87 KiB | 1.4 % |
| stylesheet (inline) | 66 KiB | 66 KiB | 1.1 % |
| runner worker | 15 KiB | 7 KiB | 0.1 % |
| project index | 12 KiB | 5 KiB | 0.1 % |
| markup, CSP, tags | | 1 KiB | 0.0 % |
| **workbench.html** | | **6,015 KiB** | |

Three observations follow from the table. The compiler is small: everything that compiles and runs (worker, native chunk, runner) is 304 KiB in the page, 5.0 %; the sources of the two showcase programs are three quarters of the file. Second, base64 costs a third over the gzip bytes, about 1.46 MiB of this file; the design accepts it because base64 inside an inert element is the simplest form a `file://` page can read without a fetch. Third, without SQLite and Doom the page would be 6,015 − 3,956 − 558 = 1,501 KiB, which is the "about 1.5 MB" `workbench-core.html` that the user asked for as a follow-up (the examples built in; SQLite and Doom fetched from beside the page or dropped onto it, as the WAD is). `workbench-full.html` adds the WAD, 28,120 KiB raw and 13,615 KiB in the page, for 19,630 KiB.

The sources are never in git. The build takes them from the pinned third-party cache (`$CTK_THIRD_PARTY`, fetched and sha256-checked by apps/c's real-world harness). The About view lists the licences: doomgeneric is GPL-2.0 and its source ships in the page with its licence file; Freedoom is BSD-3-Clause and is not in `workbench.html`; SQLite is public domain; wasi-libc is MIT and Apache-2.0 with the LLVM exception; the repository's own files are MIT.

## 12. Tests and the gate

- **packages/workbench, 8 tests:** the project store and overlay (open, write, reset, duplicate, list), the line diff, the blob round trip, the worker protocol over a `MessageChannel`, and the CSP of `singleHtml` (no `unsafe-inline` or `unsafe-eval` in `script-src`).
- **apps/workbench, 16 tests:** tracing changes nothing, on all six examples and four targets (section 6.3); the optimizer reports every pass; lineage reaches `gcd`'s C line; a compile error comes back with its position; the browser library compiles and runs a hosted program as node's does; the packaged build round-trips. Both workspaces pass in both checks modes (the toolkit's runtime checks off and on).
- **The gate:** both workspaces are gate suites (`test/packages/workbench`, `test/apps/workbench`, native engines only). apps/workbench's suite builds the C library pack and the page, and took 5 min 37 s on uu while sharing the host with the corpora, against 97 s on the laptop; its expected minutes in `tools/gate/suites.ts` were raised from 2 to 6 so the scheduler starts it early.
- **The smoke test** (`npm run smoke -w apps/workbench`) needs Chromium and is not in the gate. It drives Chromium over the DevTools protocol with node's built-in `WebSocket` (`build/cdp.ts`, 200 lines), so the repository gained no browser-automation dependency. The only new dependency is esbuild 0.28.2, pinned exactly; the npm configuration's `min-release-age=7` applied.

## 13. What failed, and how each was found

| failure | how it showed | fix |
|---|---|---|
| the manifests' `root` is `""`, not the source tree | `ENOENT … _third_party/sqlite-3.54.1/sqlite3.c` | the tree is `include[0]` (Doom), `0/sqlite-amalgamation-3540100` (SQLite) |
| freestanding.c compiled to 0 functions | without the library only `main` and `export_name` functions are roots | the example exports its functions |
| Chromium would not start | `FATAL:…zygote_host_impl_linux.cc:144] No usable sandbox!` (unprivileged user namespaces off) | `--no-sandbox`; the scripts open only pages the build made |
| peak memory found no renderer | zygote children rewrite their cmdline with spaces and hang off non-main threads | walk `/proc/<pid>/task/*/children`, split on `\0` and spaces |
| the smoke test hung after printing its results | `timeout 120` exited 124: Chromium's zygote and renderers inherited the stderr pipe and outlived the SIGKILL | spawn `detached`, kill the process group, destroy the pipe |
| the CSP test failed on a correct page | the regex matched `style-src 'unsafe-inline'; … script` | `/script-src[^;]*'unsafe-(inline\|eval)'/` |
| tools/gate's suite check | `AssertionError … test/packages/workbench` | the test's workspace list gained the two workspaces |

One more observation was recorded and not explained: a first background run of the feasibility script sat for 180 s without output, while the same command in the foreground finished in seconds. This report's screenshot script, which uses the same DevTools client, also kept node alive after closing the browser; it now ends with `process.exit(0)`. The client may still leave a handle open.

## Open questions

- **Does the adapter interface fit a second front end?** No second adapter exists. The Wasm front end is the cheapest test: its output targets are the same backends, and only its front-end stages and its input (bytes, not text files) differ.
- **What should the lineage show for the backends?** `lineage` keeps mid's IR, and the x86-64 and RV32 IRs after selection, but the task list says lineage through the backends' machine IR is still to do.
- **How much memory does one page need?** A full session peaked at 1.6 GB. Whether a SQLite compile should release its program before Doom's starts, or whether the page should run one compile Worker per project, is not decided.
- **Is base64 worth replacing?** It costs about 1.46 MiB here. A served page could fetch binary siblings; a `file://` page cannot, which is why the design kept one form for both.

## Near-term next steps

- **CTK-027:** `tk.instrument`, mid's optimizer and ctk-c's lowering as toolkit passes, provenance that names the pass, then the workbench's tracing moved onto `tk.instruments.trace` and the `observe` options deleted.
- **`workbench-core.html`:** about 1.5 MB with the examples inside, SQLite and Doom fetched or dropped when opened.
- **A precompiled output per built-in project**, so Doom can run before it is compiled, and **per-unit recompiles** for edits.
- **Lineage for the backends' IRs** (x86-64, AArch64, RV32 machine IR).

## Key points

- Measure feasibility with the real pieces before designing around a fallback. Here a one-day measurement showed that SQLite compiles in a browser Worker in under 10 s and a gigabyte, and the fallback was never built.
- A single HTML file can carry a compiler and its inputs: data as base64 of gzip in inert script elements, unpacked by `DecompressionStream`; code started as Blob Workers; a CSP of `default-src 'none'` with scripts by hash. The same file then works served and from disk.
- A lazily loaded chunk of an IR library must share the main bundle's copy of that library, or values cross a boundary between two class registries; the build substitutes the worker's copy into the chunk.
- An adapter interface whose data is plain snapshots (lines with value, position and block; blocks with successors) lets a shell render, diff and graph any toolkit IR without knowing it.
- Observation hooks need a test that output is identical with and without them. Unlike the gates, which require correct output so that the optimizer can change, this compares one compiler with itself, and any difference is a bug.
- Provenance is only as good as the actors it records. Showing it in a lineage view made visible that mid's passes are credited to nobody, which is now CTK-027's work.

## Inconsistencies in the sources

- **"Lineage (an output value back through the passes to its C source)".** The PR body's description of the Lineage view promises more than the page delivers today. The chain goes from the optimized IR to the C line, but no pass is named on the way: the history of a mid value reads `created by build` or `user` (section 7, and CTK-027's measurement).
- **The size table's heading.** The PR body's "Sizes in the page (base64 of gzip)" table lists the page script at 87 KiB, which is not packed, and omits the inline stylesheet (66 KiB); the listed parts sum to 5,945 KiB of 6,015. The page's own About table has the opposite problem: `build.ts` reports each blob's in-page size as three quarters of its base64 length, and applies that to the page script too, so About shows the unpacked 87 KiB script as 65 KiB "in the page (gzip)".
- **What the identity test compares.** Design §9 says "Wasm bytes and x86-64 assembly"; the test, the hooks commit and the PR body say Wasm, x86-64, AArch64 and the RV32 image. The test is the authority.
- **Which functions a small program traces.** Design §4 says a small program traces everything (`['*']`); the built-in examples name their functions (`loops`: `sum_squares`, `scale`, `dot`, `main`), and only `freestanding` traces `*`. The identity test overrides every example to `*`.
- **Doom's file count.** Design §6 says "doomgeneric, 82 files"; 82 is the number of translation units, and the project ships 196 files (sources and headers).
- **Test counts for apps/c and tools/gate.** The hooks commit says `apps/c 200/200`; the gate run lists `test/apps/c: 199/199`. Diary Step 3 says tools/gate 32/32, the gate's list says 31. Neither affects the PR's result; the differences are not explained in the records.

## Project files

- Ticket `ttmp/2026/12/07/CTK-026--packages-workbench-and-apps-workbench-…/`: `design/01-design-the-ctk-compiler-workbench.md`, `log/01-diary-workbench.md` (Steps 1–4), `various/feasibility-1.log`, `scripts/01-04` (the probes and the feasibility measurement), this report's `log/02-diary-vault-report-for-pr-21.md` and `scripts/05-vault-report-pr21-screenshots.ts`, `scripts/06-vault-report-pr21-figures.py`.
- CTK-027: `ttmp/2026/12/07/CTK-027--pass-instrumentation-in-the-toolkit-…/design-doc/01-pass-instrumentation-design.md`.
- The shell: `packages/workbench/src/{adapter,worker,project,blob,diff}.ts`, `src/build/index.ts`, `src/page/{dock,app,views,md,ui,vlist,terminal,idb}.ts`, `src/page/workbench.css`.
- ctk-c's page: `apps/workbench/src/{ctk,libc,vfs,native,worker,page,runners,run-worker,about}.ts`, `apps/workbench/build/{build,bundle,libc-pack,projects,serve,smoke,cdp}.ts`, `apps/workbench/projects/`.
- The hooks: commit 579bcaa (`packages/mid/src/opt/pipeline.ts`, `apps/c/src/index.ts`, `packages/backend/src/{compile.ts,rv32/compile.ts,wasm/pipeline.ts}`).
- Tests: `packages/workbench/test/*.test.ts`, `apps/workbench/test/{trace,libc,build}.test.ts`; gate record `tools/gate/out/runs/workbench-20261207-171337-2148.json` in the worktree `compiler-toolkit-wt/workbench`.
- Try it: `npm run build -w apps/workbench -- --full`, then open `apps/workbench/dist/workbench-full.html`, or `node --conditions=ctk-source apps/workbench/build/serve.ts` (http://127.0.0.1:8026/).
- Figures: `_assets/ctk-pr21-{feasibility,page-size}.png` from `scripts/06-vault-report-pr21-figures.py`; `_assets/ctk-pr21-{ir-diff,lineage,doom}.png` from `scripts/05-vault-report-pr21-screenshots.ts`, both on `ctk-docs/coordinator`.
