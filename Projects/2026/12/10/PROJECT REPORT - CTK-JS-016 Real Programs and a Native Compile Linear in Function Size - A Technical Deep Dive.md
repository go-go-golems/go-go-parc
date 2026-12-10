---
title: "Real programs and a native compile linear in function size: eleven programs beside the kernels, toolkit queries in constant time, and a register allocator without quadratic bookkeeping"
date: 2026-12-10
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-016
branch: ctk-js-016/real-programs
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/60
tickets: [CTK-JS-016]
tags: [compiler-toolkit, ctk-js, javascript, benchmarks, compile-time, register-allocation, dominators, ssa, project-report]
status: open
---

# Real programs and a native compile linear in function size

apps/js compiles JavaScript ahead of time. node prints a program's V8 bytecode; apps/js translates it through its own
IRs into mid, the toolkit's SSA IR, and the backends make a WebAssembly module or a native shared object. Its
benchmark set (CTK-JS-008, [[PROJECT REPORT - compiler-toolkit - ctk-js A Benchmark Set Against node - Twelve Kernels at V8's Tiers, Run Time Less Each Build's Startup, and a Workspace of Their Own - A Technical Deep Dive]])
held sixteen *kernels*: small loops, each exercising one feature. The previous report in this line,
[[PROJECT REPORT - compiler-toolkit - ctk-js Profiles and Guarded Code - Training-Run Profiles Checked Against V8, Guards That Resume in a Cold Generic Copy, and Built-ins a Program Cannot Reach Left Out - A Technical Deep Dive]],
measured profiles and guards on those kernels. Kernels say little about the programs people run, and they hid a
second problem: the native compile of a real program took minutes, and its time grew faster than the program.

CTK-JS-016 does two things. It adds **eleven real programs** to tools/bench-js, with compile times recorded per
stage. And it makes the **native compile time linear in function size**. The toolkit's per-value and per-block
queries now answer in constant time, and mid's passes and the register allocator no longer rescan whole functions.
A synthetic function of 160 528 values took 473 s to compile and now takes 13 s.

> [!summary]
> - **Progress, on uu (one timing CPU), before → after:**
>   - synthetic k = 1024: 473.3 s → 13.2 s;
>   - crypto: 162.4 s → 27.5 s;
>   - acorn-parse: 95.9 s → 32.4 s;
>   - React's server renderer (react-ssr): 75.1 s → 31.7 s.
>
>   All with inline caches on. For every pass of mid, the slope of log(ms) against log(values) fell from about 2 to
>   about 1.
> - **Real programs:** eleven of them in tools/bench-js, with a geometric mean of their own, a compile-time table and
>   collections per run. react-ssr first needed `Number.prototype.toFixed` in compiled code.
> - **Toolkit 0.3.0:**
>   - three lists change order: `uses`, `preds`, `children`;
>   - `cfgRevision` moves on fewer changes;
>   - `Value.next` is added.
>
>   In return, no query costs the size of the function.
> - **Run time unchanged, gates green:**
>   - on idle bling, every program is within ±2 % before → after;
>   - the final checkpoint, r3552, passed: 4408 items passed and 127 were known failures;
>   - CI is green on PR #60.
>
>   Large AArch64 functions needed branch relaxation.
> - **Still open:** React's register allocation takes 12 s. Across functions it grows with slope 1.48, because bigger
>   functions spill more and need more rounds.

## 1. Vocabulary

- **Kernel** and **program.** A kernel is a short loop written to measure one thing (fib, nbody, a string builder).
  A program is code written for its own sake and run as is: the Octane benchmarks, or an npm package driven by a
  small script. tools/bench-js now has one list of *workloads*, each tagged `kind: 'kernel' | 'program'`.
- **The native compile** of a JavaScript program has these stages:
  - `compileWhole`: apps/js's translation to mid, the runtime included;
  - `optimizeMid`: mid's optimizer;
  - `compileMid`: the backend. It legalizes, selects x86-64 or AArch64 instructions, **allocates registers** and
    emits assembly;
  - `cc`: assembling and linking, which this ticket does not change.
- **Slope.** Each pass is timed on each function. The slope is the least-squares fit of log(ms) against log(values),
  over the functions of at least 1000 values. A slope of 1 is linear; 2 is quadratic. The synthetic function
  `big(o)` of k statements, a sum of property loads with a store every fourth, gives one function per k. Its slope
  is taken over k = 64 … 1024.
- **Inline caches (ICs).** apps/js compiles a property access as an inline cache: a fast path for the shapes seen so
  far, and a slow path that calls the runtime. The slow paths make functions larger and add calls, which matters for
  register allocation below.

## 2. The real programs

| program | where it comes from | timed size |
|---|---|---|
| richards, deltablue, navier-stokes, splay, crypto | Octane at 570ad1c, downloaded, sha256-checked | N 1000, 1000, 30, 150, 40 |
| acorn-parse | acorn 8.17.0 parsing its own `dist/acorn.js` | N 8 |
| react-ssr | react-dom/server 19.2.7 rendering a generated tree | R 200, N 200 |
| semver-many, picomatch-many, cookie-many | the ladder's semver 6.3.1, picomatch 4.0.4, cookie 1.1.1, driven over generated inputs | K 200 N 5, K 2000 N 80, K 2000 N 200 |

The Octane files are not in the repository. `tools/bench-js/programs/octane.ts` downloads them from the archived
repository at a fixed commit and checks each sha256. The gate runs the same script as a `g.fetch` named `js-octane`,
on whichever host runs a job. A driver program is bundled by esbuild with its packages from apps/js's ladder, with
its constants (a seed, a size) as a banner. An Octane program is concatenated from:

- a prelude;
- a shim for Octane's `BenchmarkSuite`;
- the downloaded file;
- a check that prints a result;
- a runner loop.

Every program prints a line that depends on all its work (react-ssr: `5179 2944188655`, a length and a hash of the
rendered HTML). Every build must print the same line as node 22.23.5.

The report keeps the two kinds apart. Each ratio table has a geometric mean over kernels and one over programs, never
one over both. Sixteen kernels would outweigh eleven programs, and the two means answer different questions. Two
more tables come from the build step:

- compile time per stage, and the size of each compiled build;
- for each program, the number of garbage collections per run.

The second comes from a new global `gc_count` that the runtime's `CollectGarbage` increments. The module exports it,
and the Wasm runner prints it after the run. splay, for example, collects 12 times per run at check size.

### 2.1 react-ssr, and a missing `toFixed`

React's renderer failed in compiled code. On the Wasm engine the failure read:

```text
uncaught Error: function logRecoverableError has no IR …
```

React had caught an error and gone to its recovery path, which node never runs. The bisection had three steps:

1. Patch the bundle so that node also rethrows from `logRecoverableError`. This showed the error React had caught:
   `TypeError: undefined is not a function`.
2. Compile a probe program that calls each built-in the renderer uses. Only `toFixed` threw.
3. Conclude that `Number.prototype.toFixed` was not defined in compiled code.

It is now in the runtime. `Float64ToFixed` (conversions.rtq) writes the double's significand into the exact decimal
that the runtime already keeps for `parseFloat`. It shifts that decimal by the exponent, keeps `dp + f` digits and
rounds half up on the next digit. One bug was found on the way, by the corpus case `tofixed.js`:
`(1e-7).toFixed(0)` printed `1`, not `0`. When fewer than zero digits are kept (`dp + f < 0`), nothing may round up.
After the fix, react-ssr prints node's line on every build.

## 3. Where the compile time went

The design (design-doc/01 §5) profiled React's renderer and the synthetic function before any change. Ten causes were
read in the code. They share one shape: **a question asked per value, per block or per edge, whose answer was
computed by walking the function.** Each walk is cheap; asking it once per value makes the pass quadratic.

| where | the question | how it was answered |
|---|---|---|
| toolkit `Block.preds` | which blocks jump here? | filter every block's successors |
| toolkit `dominates(a, b)` | does a dominate b? | walk b's immediate dominators up to the root |
| toolkit `loops().depthOf(b)` | how deep is b's loop nest? | filter every loop |
| toolkit `removeUse` | drop one use from an operand's list | `indexOf` + `splice` in a list of U uses |
| toolkit `_insert(before)` | where is `before` in its block? | `indexOf` from the start |
| regalloc `decrementDegree` | which moves may now coalesce? | every move of every neighbour, physical registers included |
| regalloc worklists | the next node to simplify | the first live entry of a JS `Set` with many deleted ones |
| regalloc `selectSpill` | the cheapest node to spill | score every node in the worklist |
| gcroots `liveAcross` | the values live across each call | rescan every block until nothing changes |
| legalize-mid | erase the dead address chains | sweep all chains until nothing changes |

The before measurement on uu, at k = 1024 with ICs on, shows the cost:

- `opt:simplify`: 248.8 s;
- `opt:gvn`: 154.8 s;
- `allocate`: 29.5 s.

Their slopes were 2.35, 2.34 and 1.82.

## 4. The toolkit: no query costs the size of the function (0.3.0)

### 4.1 Use lists with O(1) removal

Each value keeps `uses`, the values that read it; a user that reads it twice appears twice. Before, removing a use
was an `indexOf` and a `splice`. legalize-mid erases the address computation of every heap access. All of those
computations read the same base value, so erasing them one by one cost O(U²) in that value's U uses.

Now each argument slot of a user records where its entry sits in the operand's list (`_useAt[i]`), and each entry
records which slot of its user it is (`_useSlot[k]`). Removal moves the last entry into the hole:

```text
removeUse(user, slot):
  v = user.args[slot]; k = user._useAt[slot]; last = v.uses.length - 1
  v.uses[k] = v.uses[last]; v._useSlot[k] = v._useSlot[last]
  v.uses[k]._useAt[v._useSlot[k]] = k          # the moved entry learns its new place
  v.uses.pop(); v._useSlot.pop()
```

The price is order. `uses` is no longer in creation order, and that is the first break of 0.3.0. No pass in the
repository depended on it. A pass that wants "the first use" now says first by what, for example by position in
the block.

### 4.2 Predecessors kept as edges change

The first version cached a map of every block's predecessors per control-flow revision. Profiling the synthetic
function showed this was not enough. mid's simplify changes the control flow between two questions: a branch on a
constant becomes a jump, and a branch on `eqz` is rebuilt with its arms swapped. Every change invalidated the map, so
the map was rebuilt per change. `_predsOf`, called from simplify's `arms`, was 0.94 s of self time at k = 256.

The design doc was revised before the code. Each block now keeps a map from predecessor to the number of its edges
that reach the block. The map is updated in the four places where edges are made or unmade:

- a terminator is created in a block;
- a terminator is erased or replaced;
- a terminator is moved to another block;
- `setEdge` gives an edge another target.

`preds` returns the map's keys, so they come in the order the edges were made: the second break, since this was
block order before. The same work narrowed `cfgRevision`. It used to move on any change of a terminator. Now it
moves only when the control flow changes, not when a terminator's operand or edge argument does, so dominators and
loops stay valid across such edits.

### 4.3 Dominators and loops

`dominators` used Cooper, Harvey and Kennedy's iteration. Its `meet` walks up the tree from each predecessor, which
is quadratic for a block with many predecessors far apart. A shared exit reached from every inline cache's slow path
is such a block. At k = 512, `meet` was 2.68 s of self time.

It is now Lengauer and Tarjan's algorithm with path compression, written iteratively for deep trees. Immediate
dominators are unique, so the tree is the same as before. The tree also gets pre- and postorder numbers, which make
`dominates` two comparisons:

```text
dominates(a, b) = a == b  or  (pre[a] <= pre[b] and post[b] <= post[a])
```

The third break: `children(n)` now lists children in reverse postorder.

`loops` builds the nest from the headers. Two natural loops with different headers are either disjoint or nested, so
sorting the loops by body size and walking them from largest to smallest gives each loop's parent: the innermost
loop already recorded for its header. Depth is the parent's depth plus one, and `of`/`depthOf` read the innermost loop
recorded per block. Each structure is tested against its plain definition on random graphs:

- the immediate dominator against the dataflow solution `Dom(n) = {n} ∪ ⋂ Dom(p)`, over the predecessors p;
- loop depth against containment of bodies.

### 4.4 Positions in a block

After the changes above, the crypto profile showed two remaining costs:

- `_insert` at 1.9 s of self time: inserting a value before another searched the block's array from its start;
- 0.8 s in the allocator's `spillNode`: it copied a block's values to find the value after a spilled one.

The decision, also recorded in the design first, was neither a position index nor a linked list. Each block
remembers where its last search ended, and the next search goes outward from there. A pass that walks a block and
edits as it goes (legalize-mid's replacements, the allocator's stores and reloads) finds each place in a few steps.
A random access costs what `indexOf` cost. `Value.next`, the one new public member, gives the value after one
without copying the block, so `fn.builder(v.next)` inserts right after `v`.

## 5. mid

Once predecessors and dominators were cheap, simplify and gvn needed no changes; their slopes on the synthetic function
went to 1.02 and 1.13. Two passes did change:

- **legalize-mid** erased dead address chains by sweeping all chains until nothing changed. It now uses a worklist
  that starts from the unused chains and adds an operand when its last use goes.
- **gcroots**, apps/js's pass that reloads GC roots after each call that may collect:
  - liveness across calls recomputed every block until nothing changed. It is now a worklist that requeues a
    block's predecessors when the block's live-in set grows;
  - the SSA repair found positions with an `indexOf` per query. It now reads them from a per-block map, built once.

  crypto's `compileWhole`, where gcroots runs, went from 94.3 s to 4.6 s.

## 6. The register allocator

The allocator is iterated register coalescing (George and Appel). Its *nodes* are physical registers (precoloured)
and sets of values that must share a register. A move between two nodes may be coalesced if the result stays
colourable, and a node with fewer than K neighbours can be removed (simplified) and coloured later. Appel's book
gives the bookkeeping that makes each step cheap; the implementation had left several pieces out. They were put
back, with one more found in the build:

| | change | why it was costly |
|---|---|---|
| R1 | when node m drops below K, re-enable only the moves of m and its non-precoloured neighbours | a physical register is an end of every argument and result copy; its move list was walked at every drop (React: 256.6 M of 269.9 M scanned entries) |
| R3 | worklists as insertion-ordered sets with O(1) amortized `first` | a JS `Set` keeps deleted slots until rehash; taking the first live entry walked them |
| R4 | `getAlias` with path compression | chains of coalesced nodes |
| R5 | spill choice from a heap keyed (score, insertion stamp), lazily re-scored | each pick scored the whole spill worklist |
| R6 | spilling a block parameter visits its block's predecessors only | every block's terminator, per spilled parameter |
| R7 | loop depths once per allocation; liveness order by an index map | rebuilt per round; `indexOf`/`includes` over blocks |
| R8 | a function-index map in the x64 and a64 module emitters | `fns.find` per function |
| R9 | adjacency without a set of pairs | see below |

R3 and R5 keep the previous order exactly, and so the same decisions. In R3 the queue entries carry the stamp of
their insertion, and an entry whose stamp no longer matches (deleted, or added again) is skipped. In R5 the heap's tie
order is that stamp. A score can drop only when two nodes are combined, and the combined node then gets a fresh heap
entry. Any other stale entry has a score that is too low; when popped, it is re-scored and pushed back. R1 can enable
fewer moves than before, so coalescing may take another order. The code may change; its behaviour must not.

**R9** came from a debug log of each round (since removed), which showed that the graphs were sparse.
`renderElement`, the slowest function to allocate, had 18 636 nodes and 169 678 edges in its first round. Yet a round
took 250–1400 ms. The interference graph kept a `Set` of pairs `u·2^21 + v`. Those keys are too large for small
integers, so every lookup made a heap number. `build` asks for a pair at every instruction, for every live value,
against every register a call clobbers, so a function full of inline-cache calls made millions of them, and the GC
time with them.

Two ordinary nodes are now adjacent when one is in the other's adjacency list, a `Set` of small integers kept already.
A node and a physical register are adjacent when a byte array of nodes × registers says so. On the laptop, React's
allocation went from 15.6 s to 12.5 s with this change alone.

## 7. The measurements

### 7.1 Compile time, before → after

Both runs were `tools/bench-js/uu.sh … compile-time`, a gated `timing` request on one of uu's timing CPUs. Before is
343a064, after the P1 commits, with the programs in place but before any compile-time change. After is 000def1. The
columns are seconds; the total is compileWhole + optimizeMid + compileMid.

| program | ICs | compileWhole | optimizeMid | compileMid | of which allocate | total |
|---|---|---:|---:|---:|---:|---:|
| synthetic k = 1024 | on | 5.8 → 3.3 | 412.4 → 2.6 | 55.0 → 7.3 | 30.4 → 3.1 | **473.3 → 13.2** |
| synthetic k = 1024 | off | 3.6 → 2.7 | 85.1 → 1.8 | 21.8 → 4.0 | 6.2 → 1.2 | **110.5 → 8.5** |
| crypto | on | 94.3 → 4.6 | 5.7 → 3.1 | 62.3 → 19.8 | 45.2 → 12.8 | **162.4 → 27.5** |
| acorn-parse | on | 23.8 → 6.3 | 17.2 → 6.4 | 54.9 → 19.8 | 43.2 → 11.3 | **95.9 → 32.4** |
| react-ssr | on | 10.0 → 4.9 | 13.1 → 5.2 | 52.0 → 21.6 | 40.5 → 13.2 | **75.1 → 31.7** |
| React (ladder rung) | on | 9.7 → 4.6 | 13.0 → 3.7 | 48.1 → 18.6 | 37.3 → 12.3 | **70.8 → 26.9** |
| React (ladder rung) | off | 5.0 → 2.7 | 3.9 → 3.2 | 14.5 → 8.1 | 7.3 → 3.6 | **23.4 → 14.0** |
| picomatch-many | on | 4.5 → 3.1 | 10.2 → 2.8 | 41.6 → 11.8 | 32.8 → 6.0 | **56.3 → 17.7** |
| semver-many | on | 6.6 → 2.9 | 4.6 → 2.4 | 30.5 → 10.4 | 23.1 → 5.4 | **41.8 → 15.6** |
| richards | on | 2.7 → 2.7 | 3.7 → 3.0 | 5.5 → 6.4 | 2.4 → 2.8 | 11.9 → 12.1 |

The kernel-sized programs (richards, deltablue, navier-stokes, splay, cookie-many) compiled in 5–12 s before and
still do. Their functions are small, so the quadratic terms were never large.

Slopes, before → after:

| pass | synthetic, ICs on | React, ICs on | React, ICs off |
|---|---|---|---|
| opt:simplify | 2.35 → 1.02 | 1.31 → 1.00 | 0.75 → 0.77 |
| opt:gvn | 2.34 → 1.13 | 1.45 → 0.96 | 1.11 → 0.81 |
| opt:licm | 2.17 → 1.45 | 0.97 → 0.93 | 0.89 → 0.65 |
| legalize-mid | 1.04 → 1.14 | 1.94 → 1.43 | 2.32 → 1.60 |
| allocate | 1.82 → 1.18 | 1.78 → 1.48 | 1.52 → 1.26 |
| emit | 1.99 → 1.15 | 1.12 → 1.13 | 1.01 → 0.94 |

The synthetic function's slopes are taken over one function at five sizes. React's are taken across its 43 to 121
functions of at least 1000 values, and these functions differ in more than size. React's allocation slope of 1.48 is
not bookkeeping. The bigger functions spill more and take more rounds: `renderElement` takes 4 rounds and spills 2690
nodes in the first. Each round is now linear in the graph.

### 7.2 A stall in the training run

The first timed runs of the whole set never reached the timing. On uu and on bling they spent more than an hour in
one step: recording navier-stokes' training profile, at N 2, in the ign interpreter. Without the recorder, the
interpreter runs N 1 in 5.5 s. A V8 profile (`node --prof`) of a 75 s training run put 98.7 % of the ticks under
`ProfileRecorder.mapPath`, called from `receiver`. The recorder describes each receiver's shape by listing its own keys
with `Reflect.ownKeys` and testing each against the index regexp `^(0|[1-9]\d*)$`. navier-stokes' grids are arrays of
16 900 numbers, and each element access lists all of their keys again.

The recorder (apps/js/src/profile.ts) now keeps the shape of an object with more than 256 own keys for as long as
its length stays the same. It recomputes the shape at the 2nd, 4th, 8th … sighting, so a later change (a hole made by
`delete`) shows up at the next power of two. That is precise enough for a profile, because compiled code guards what
it speculates. The training run now takes 30.8 s. The before measurements were rerun on 343a064 with this fix applied
alone, so that before and after differ only in the compiler.

### 7.3 Branches out of range on AArch64

The first checkpoint found a third problem that only real programs could show. On bling, the AArch64 assembler
refused the profiled build of semver-many with `conditional branch out of range`. AArch64's conditional branches reach
only so far:

- `b.cond`, `cbz` and `cbnz`: ±1 MiB;
- `tbz` and `tbnz`: ±32 KiB.

The emitter wrote them to any label of the function, and one of semver-many's functions has about 220 000
instructions. A new pass, `src/a64/relax.ts`, runs on each function's emitted lines. It estimates each line's byte
position: 4 bytes per instruction, and data and alignment by their directives. A conditional branch whose label may
be out of reach, with a margin of 1/8, becomes the inverted branch over an unconditional `b`, which reaches ±128 MiB:

```text
b.eq L      →      b.ne .Lsym_rlx7
                   b L
                 .Lsym_rlx7:
```

Each relaxation adds an instruction, so the pass repeats until nothing changes. Functions under 28 KiB are untouched.

### 7.4 Run time

This ticket was not meant to change run time. The compiler emits the same code as before, except where the allocator
now coalesces moves in another order (R1). Two timed runs per host check that claim, with 5 rounds each. The "before"
tree is 343a064 with only the recorder fix of §7.2 applied, and on bling also the relaxation of §7.3, without which
it cannot build semver-many.

**uu (x86-64), 5 rounds:**

- before: `timing/js016-before` r3481 (j3482), tree 343a064 plus the recorder fix (034594d);
- after: `timing/js016-after` r3485 (j3486), tree d1af2e5.

Both PASS. They ran at the same time on uu's two timing CPUs while other cores were busy: the timing CPUs' L3 groups are reserved, but the rest of the machine was not idle. Full tables: `sources/timing/js016-{before,after}.md`.

Run time relative to node (geometric mean, lower is faster), before → after:

| | ours | ours-pgo | ours-wasm | ours-pgo-wasm |
|---|---:|---:|---:|---:|
| kernels | 2.117 → 2.105 | 1.747 → 1.760 | 2.520 → 2.501 | 2.025 → 2.019 |
| programs | 13.129 → 12.715 | 6.572 → 6.597 | 15.824 → 15.922 | 8.792 → 8.920 |

Programs' run time in ms, before → after (`sources/timing/uu-before-after.md`):

| program | ours | ours-pgo |
|---|---:|---:|
| richards | 1573 → 1621 | 1136 → 1134 |
| deltablue | 3351 → 3357 | 2261 → 2445 |
| navier-stokes | 1579 → 1577 | 552 → 557 |
| splay | 955 → 923 | 873 → 919 |
| crypto | 1507 → 1517 | 578 → 555 |
| acorn-parse | 7587 → 7023 | 1859 → 1849 |
| react-ssr | 8438 → 7602 | 2845 → 2763 |
| semver-many | 17526 → 16281 | 9773 → 9418 |
| picomatch-many | 25659 → 22842 | 9904 → 9494 |
| cookie-many | 2436 → 2543 | 2267 → 2381 |

Run time is unchanged in the means, as expected: the compiler makes the same code except where the allocator coalesces in another order (R1). The per-program differences on uu are noise from the machine's load. The large programs looked faster without profiles (react-ssr ×0.90, picomatch ×0.89), and four profiled builds looked 5–8 % slower (deltablue, nbody, splay, cookie-many). Neither shift appears on bling, which was idle (next table), so neither is a property of the code.

**Collections per run** (Wasm build, after):

| program | collections per run |
|---|---:|
| richards | 0 |
| deltablue | 72 |
| navier-stokes | 343 (73 profiled) |
| splay | 12 |
| crypto | 0 |
| acorn-parse | 68 |
| react-ssr | 482 |
| semver-many | 6067 |
| picomatch-many | 3574 |
| cookie-many | 989 |

The baseline before any of this work, 343a064's parent main at e8172b7 (kernels only), is `timing/js016-before-main` r3403, in `sources/timing/js016-before-main.md`.

**bling (AArch64, GB10), 5 rounds, `~/ctk-arm64`, idle (load about 1.2 at start and end):**

- before: 034594d plus the AArch64 relaxation (904748e);
- after: d1af2e5 plus fa885e3.

Full tables: `sources/timing/bling/`.

| | ours | ours-pgo | ours-wasm | ours-pgo-wasm |
|---|---:|---:|---:|---:|
| kernels (× node) | 1.829 → 1.839 | 1.486 → 1.477 | 2.879 → 2.877 | 2.231 → 2.235 |
| programs (× node) | 13.024 → 13.005 | 6.236 → 6.207 | 19.142 → 19.086 | 10.444 → 10.393 |

Every program's run time is within ±2 % (`sources/timing/bling/bling-before-after.md`): for example, react-ssr ours 5136 → 5126 ms, semver-many ours-pgo 5392 → 5393 ms.

uu and bling disagree on individual programs, and that disagreement is the finding. On uu the two timed jobs ran at
the same time on its two reserved timing CPUs. The checkpoint and another agent's tests were also running on the
remaining cores. Under that load the per-program numbers moved by up to 10 % in both directions. bling was idle, and
there every program stayed within 2 %. A per-program difference on a loaded uu is not evidence: compare it with a
quiet host before explaining it.


## 8. Gates

The user's course correction during the build was: "minimize test burden in both subagents. things will be tested in
full at integration timie, and tests really should be focused on the work at hand". The build therefore ran focused
tests:

- the toolkit's tests, 61 in each checks mode;
- mid's 76 tests, and the backend's 15 (with the branch-relaxation tests);
- tools/bench-js's tests and gc.test;
- tools/gate, after re-recording its plans for the new suite;
- `bench.ts check` on richards, splay, crypto, react-ssr, fib and nbody: 56 of 56 cells print node's output.

The final verdict is one narrowed checkpoint on the final tree.

`npm run gate -- checkpoint --base origin/main --suites …`, narrowed to the 46 suites the plan says the change reaches. That includes the four real-world C suites (doom, lua, sqlite, zstd), because the change touches mid, the backends and the toolkit. The verdict is **r3552: PASS after 76.0 min**, with 4535 required items: 4408 passed and 127 known failures, all in suites that allow them (c-testsuite 1, torture 126). Native engines only. The arm64 jobs ran too, because `--arch` does not narrow a verdict event.

| suite | result |
|---|---|
| test/apps/js | pass, x64 and arm64 |
| bench-js-programs | pass, x64 and arm64: 8 engines × 11 |
| bench-js | pass, x64 and arm64: 8 engines × 17 |
| bench | pass, x64 and arm64: 13 configurations |
| spec/native, spec/native-checked | pass, x64 and arm64: v1 18830, v2 52811, eh 205 |
| ladder/js, stress/js-gc | pass, x64 and arm64 |
| corpus/c-testsuite, corpus/torture, libc-test | pass, x64 (219 + 1 known, 1518 + 126 known, 120) |
| realworld doom, lua, sqlite, zstd | pass, x64 |

Earlier requests, for the record:

- r3487 failed: semver-many's profiled AArch64 build did not assemble, which the branch relaxation fixed.
- r3503 was superseded by r3552 after CI found the corpus-coverage counts out of date. It had no failures when it was stopped.

GitHub Actions on 8884438: `test` pass (1h10m), `gb-firmware` pass.

## 9. What is open

- **Cold inline-cache paths out of line** (design Q4, a separate ticket). React's biggest functions are big because
  of the slow paths. That size and those calls are what still drive allocation to 12 s.
- **A size threshold for the allocator** (design Q5). Linear scan above a size was not taken. It would trade code
  quality for compile time, and the follow-up above may remove the need.
- **Remaining slopes above 1.2:** legalize-mid across React's functions (1.43–1.60), and licm and unswitch on the
  synthetic function (1.45 and 1.42, at 231 ms and 98 ms). Neither has been profiled.

## 10. Where to look

- Ticket: `ttmp/2026/12/10/CTK-JS-016--apps-js-real-program-benchmarks-and-native-compile-time-linear-in-function-size/`:
  - design-doc/01, with T1 revised and T5 decided during the build;
  - log/02-build-diary.md;
  - sources/compile-time (before, after, `before-after.md`);
  - sources/timing.
- Toolkit: `packages/toolkit/src/ir.ts` (use slots, predecessor maps, `_indexOf`, `next`),
  `packages/toolkit/src/std/graph.ts` (Lengauer–Tarjan, loop nest), `packages/toolkit/test/linear.test.ts`.
- Allocator: `packages/backend/src/common/regalloc.ts` (`Fifo`, `SpillHeap`, `adjacentTo`, `briggs`, `george`).
- Benchmarks: `tools/bench-js/js.ts`, `programs.ts`, `programs/`, `compile-time.ts`, `render.ts`;
  `.gate.d/45-bench-js-programs.ts`.
