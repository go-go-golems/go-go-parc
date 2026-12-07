---
title: "Backend and optimizer: aligned loops, cmp and cmov, a whole-program alias rule, scalar promotion, kernels at 1.120 and Doom at 1.30 times gcc"
aliases:
  - CTK-015 phase 4b
  - PR #18 compiler-toolkit
  - The mid optimizer, phase 4b
  - Doom's renderer against gcc on RV32
tags: [project, compilers, optimizer, alias-analysis, x86-64, risc-v, esp32-p4, doom, llvm, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-015/p4b-backend (code at 28efdc4; head cb3e97d after merging main 46b996a), against main 0e7a9fa
pull_requests: ["#18 (CTK-015 phase 4b; open)"]
tickets: [CTK-015]
code_revisions: [8a3213f, 6ce63cb, a1fc5c0, 9ce9f18, 9727981, 27ea738, afdb82f, 0334780, 3ce3622, 4dcc361, e892f19, f7f1635, 3b54c20, 72b826c, 28efdc4, 107d54f, cb3e97d]
related:
  - "[[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Where the Time Goes - Three Gaps With LLVM at 1.52, 1.13 and 0.918, 73 Live Values Against Clang's 4, and One Shared SSA IR to Win Them Back - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
---

# Backend and optimizer

Two reports ago, [[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive|One IR Under C]] (PR #16) moved ctk-c, the toolkit's C compiler, onto the shared SSA IR `mid` and gave it an optimizer. It ended with a list for "phase 4b, the backends": loop alignment (sieve had run 1.43 times slower at one address than at another), cmov conditions, spills, shrink-wrapping for fib's leaf path, quicksort's back-edge copy. The [[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive|next report]] (PR #17) brought Doom to ctk-c and measured its game code on the PicoCalc's ESP32-P4 at 15.02 ms a frame against gcc's 9.56, and named the next step: compare the renderer's RV32 code with gcc's.

This report covers **PR #18**, CTK-015 phase 4b, which does both. The x86-64 backend gained loop alignment, compares fused into every select and branch, and shrink-wrapping. The shared optimizer on mid gained six rules and passes, five of them found by reading Doom's code (a whole-program alias rule for static objects whose address never escapes, call read and write sets, speculative loop-invariant code motion, loop unswitching, scalar promotion) and one, the recognition of fill loops as `memory.fill`, by reading the sieve kernel's. The RV32 backend stopped recomputing the upper half of static addresses. Doom's renderer was compared with `riscv32-esp-elf-gcc -O2` function by function, and clang 18's pass pipeline on the same code was captured with trace-repl to see which LLVM passes remove what ctk-c still pays.

> [!summary]
> - **Performance.** On uu's reserved CPU, ctk-c's 13 kernels went from **1.160 to 1.120** times clang -O2 (base and PR in one run), clang's own Wasm through our backend from 1.130 to **1.114**, and ctk-c's 21 real-world programs from **1.526** (phase 4a's run) to **1.423**. On the PicoCalc, Doom's game code went from **15.02 to 12.47 ms** a frame against gcc's **9.57**: 1.57 times gcc to **1.30**.
> - **The largest single wins** were a fill loop turned into `memset` (sieve 1.51 → 1.26), cmp+cmov (binary_trees through our backend 1.01 → 0.67 in the per-commit run), loop alignment (jacobi2d 1.45 → 1.37), the narrower select rule (huffbench 1.49 → 1.24), and, on the board, the whole-program alias rule with promotion and the RV32 address reuse.
> - **What the comparisons with gcc and LLVM showed.** gcc reloads `dc_source` and `dc_colormap` on every pixel of `R_DrawColumn`, because in C a `byte` store may alias them; ctk-c, which sees the whole program, keeps them in registers. The gap that remains is the sandbox (a bounds check and a base add per access) and the cost of reaching static data. LLVM does not promote `R_RenderSegLoop`'s globals either, but its back end hoists 33 `lui`s out of the loop and rematerializes 14 under register pressure.
> - **Correctness.** The full gate on the PR head (merged with main) passed: 38 jobs, 434,189 passed, 9,316 skipped, 7 min 09 s. Csmith on the final phase 4b tree: 344 programs agreed with gcc, 0 differed. One change was reverted after timing: folding a shared shift into each `lea` made jacobi2d 1.61 against 1.38.

Section 1 gives the results. Section 2 introduces the concepts the rest depends on. Section 3 describes how each change was measured on its own. Sections 4 to 7 cover the x86-64 backend and the two optimizer changes measured with it, sections 8 to 11 the optimizer items found in Doom's code and the RV32 work, section 12 the LLVM trace, section 13 the reverted experiment, section 14 validation and the merge, and section 15 the failures. The report ends with open questions, next steps, key points and the inconsistencies found in the sources.

## 1. The results

### 1.1 The kernels

The kernels are 13 small C programs (`fib`, `sieve`, `matmul`, `nbody`, `mandelbrot`, `fannkuch`, `sha256`, `chacha20`, `crc32`, `quicksort`, `xorshift64`, `jacobi2d`, `binary_trees`), timed on uu (a Ryzen 9 3950X) on a reserved CPU, each sample the median of nine calls. "ctkc" is ctk-c's x86-64 code; "ours" is clang's own wasm32 module compiled by the toolkit's Wasm backend, which isolates the backend from ctk-c's front end and optimizer. The final run, p4b-k5, timed the PR's tree (28efdc4) and the base (main 0e7a9fa) in the same session, with the base's objects carried over from the first run of the phase (`--extra ctkc-base=…`).

![The 13 kernels, ctk-c and our backend, base and PR in one run](_assets/ctk-p4b-kernels.png)

| kernel | ctk-c, base | **ctk-c, PR** | ours, base | **ours, PR** |
|---|--:|--:|--:|--:|
| fib | 1.20 | 1.21 | 1.13 | 1.16 |
| sieve | 1.51 | **1.26** | 1.43 | 1.43 |
| matmul | 1.53 | 1.54 | 1.37 | 1.38 |
| nbody | 1.20 | 1.21 | 1.30 | 1.29 |
| mandelbrot | 1.06 | 1.06 | 0.99 | 0.99 |
| fannkuch | 1.04 | 1.03 | 0.98 | 0.95 |
| sha256 | 1.13 | 1.13 | 1.17 | 1.17 |
| chacha20 | 1.30 | 1.31 | 1.27 | 1.27 |
| crc32 | 1.00 | 1.00 | 1.00 | 1.00 |
| quicksort | 1.07 | **1.03** | 0.96 | 0.96 |
| xorshift64 | 1.00 | 1.00 | 0.96 | 0.96 |
| jacobi2d | 1.45 | **1.37** | 1.28 | 1.31 |
| binary_trees | 0.81 | **0.67** | 1.00 | **0.80** |
| **geometric mean** | 1.160 | **1.120** | 1.130 | **1.114** |

The brief's target was "clearly below 1.181, aim for 1.12"; 1.120 meets the aim. Four kernels carry nearly all of ctk-c's gain: sieve, jacobi2d, quicksort and binary_trees; its other kernels moved by 0.01 or not at all. Through our backend only binary_trees moved by more than 0.03. fib, the kernel shrink-wrapping was written for, did not move (section 7).

### 1.2 The real-world programs

The programs are CoreMark, 19 Embench programs and zlib's zbench, 21 in all. There is no same-run base for them: the comparison is between phase 4a's final run (mid4-p5, e3ab251) and this phase's (p4b-p2, 28efdc4), both on uu's reserved CPU with two rounds.

![21 real-world programs, phase 4a against phase 4b](_assets/ctk-p4b-programs.png)

The geometric mean went from 1.526 to 1.423. The largest moves were st (1.77 → 1.19), crc32 (1.00 → 0.66), CoreMark (1.59 → 1.31), qrduino (1.50 → 1.24) and huffbench (1.49 → 1.24). huffbench is the only one the diary attributes, to the narrower select rule of section 5. Five programs are slower by 0.04 to 0.09: nbody (1.33 → 1.42), matmult-int (2.94 → 3.03), cubic (2.76 → 2.83), minver (1.30 → 1.35) and zbench (1.16 → 1.20). No run isolates the cause of any program move other than huffbench.

### 1.3 Doom on the PicoCalc

The board measurement is a `-timedemo` of freedoom2's DEMO1 (2664 game tics) with the panel off, so that every millisecond of a frame is game code: ms per frame is 1000 divided by the reported fps. Four images ran in one session, all on the same firmware.

![Doom's game ms per frame on the ESP32-P4](_assets/ctk-p4b-doom-board.png)

| image | fps | game ms / frame | × gcc |
|---|--:|--:|--:|
| before this PR (libc-doom e952f1d's compiler) | 66.60 | 15.02 | 1.57 |
| phase 4b without scalar promotion (`CTK_OPT_SKIP=promote`) | 78.68 | 12.71 | 1.33 |
| **phase 4b (3b54c20)** | **80.17** | **12.47** | **1.30** |
| gcc -O2 (ESP-IDF's gcc 14.2, in the firmware) | 104.53 | 9.57 | 1.00 |

The base agrees with PR #17's 15.02 ms. The no-promotion image exists to answer one question that the static code could not: scalar promotion gave `R_RenderSegLoop` 27 spill slots, and only the board could say whether it still paid. It did, by 0.24 ms a frame (2 %).

### 1.4 Correctness

- **The full gate on the PR head** (cb3e97d, the tree merged with main after PR #17): `gate full: PASS: 38 jobs on uu, bling, 90 records, 434189 passed, 9316 skipped; 7 min 09 s; tree b71a3d141718`. Before the merge, phase 4b's own full gate on 28efdc4 passed with 35 jobs, 85 records and 433,919 passed in 6 min 45 s.
- **Csmith on 28efdc4** (seeds from 4,401,000): 420 generated, 76 discarded (58 slow, 14 by the sanitizer, 4 that assume ILP32), **344 agreed with gcc, 0 differed**, 0 undefined-behaviour errors, 0 crashes. On the tree before the revert (72b826c), two batches gave 339 agreed and 0 differed.
- **Doom's frame hashes** equal gcc's natively, 8 of 8 runs; the real-world projects (CoreMark, Embench, cJSON, zlib, SQLite, Lua, QuickJS) pass natively, and CoreMark, Embench, cJSON and zlib also on the RV32 emulator after the RV32 changes.
- **Each new optimizer rule has a test that fails with the rule removed.** The diary records the check one rule at a time: rule off, escapes ignored, empty mod sets, no speculation, no unswitching, no store parts, the front end not recording data addresses, promotion off, callee reads ignored, the fill pass off or with a wrong end.

### 1.5 What the numbers do not say

The programs' 1.423 is compared with a run from another day on another tree; the kernels' 1.120 is compared in the same run and is the stronger result. Single kernels move by layout and allocation: binary_trees measured 0.82 at the base in the first run and 0.99 in phase 4a's last run with no change of code. The board result is one run of each image. AArch64 got the same loop alignment and passes its gate on bling, but was not timed.

## 2. The concepts, in dependency order

**mid and the pipeline.** ctk-c lowers C to `mid`, an SSA IR shared with the Wasm front end. `optimizeMid` runs inlining and then, per function, simplification, GVN, LICM, and (new in this phase) the fill-loop idiom, promotion and unswitching, then strength reduction. mid then goes to a native backend (x86-64, AArch64, RV32). The RV32 and x86-64 backends were written for WebAssembly, so ctk-c's native code keeps Wasm's memory model.

**The sandbox on RV32.** Linear memory is addressed as an offset from a base held in `s11`; an access whose address is not proven in bounds is preceded by `bgeu addr, s10, trap`, where `s10` holds the bound; and the machine address is `s11 + addr`. When a loop's addresses are proven in range once, the backend uses a version of the loop with native addresses ("natBase", from [[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive|Wasm phase 6]]), where `s11` is added to a base before the loop and not on each access.

**Static data on RV32.** C's globals live in linear memory above `s11 + 2047`, the reach of a 12-bit immediate. Each access to one therefore needs the upper part of its offset in a register: `li t6, hi; add t6, t6, s11; lw x, lo(t6)`, three instructions where native code compiled by gcc uses `lui` plus the load.

**The shadow stack.** Objects whose address is taken, and the buffer for a variadic call's arguments, live on a stack in linear memory, not on the machine stack. Its pointer is a Wasm global, here the word at `140(s9)`; a function that needs such a frame loads it, subtracts and stores it back.

**Whole program.** ctk-c compiles and links every translation unit of a program, the C library included, into one module before optimizing. Nothing outside the module can hold a pointer into it except through the pointers it is given. This is the fact the alias rule of section 8 rests on.

**Alias, escape, LICM, promotion.** Two accesses *alias* if they may touch a common byte. A static object's address *escapes* if it reaches anything other than the address operand of a load, store or bulk operation. Loop-invariant code motion (LICM) moves a value out of a loop when nothing in the loop changes it; for a load, that requires that no write in the loop may alias it. Scalar promotion goes one step further for a location the loop both reads and writes: it keeps the value in a register through the loop, with one load before it and a store on each exit.

**cmov, shrink-wrapping, alignment.** On x86-64 a select becomes `cmov`, a conditional move that reads the flags of a preceding compare. Shrink-wrapping moves a function's prologue (saving callee-saved registers, making the frame) from the entry to the first block that needs it, so a path that returns early pays nothing. Loop alignment places a loop's first instruction at a 16-byte boundary, so the processor's instruction fetch for the loop does not depend on what code precedes it.

## 3. Measuring one change at a time

The phase's first action, before any code change, was a timed run of the unchanged tree on uu (p4b-k0) whose kernel objects stay on uu, so that every later run times the base in the same session. Script 21 (`21-uu-kernel-variant.sh WORKTREE NAME VARIANT`) copies a worktree to uu and builds only the kernel objects of `ours` and `ctkc` into a named directory; a later timed run takes any number of these as `--extra NAME=DIR` builds. Each commit of Step 2 was built this way, and one run, p4b-k1, timed all of them.

![The kernels' geometric mean per commit, and the lea experiment](_assets/ctk-p4b-variants.png)

| tree | ctk-c geomean | notes |
|---|--:|---|
| ours-base (0e7a9fa) | 1.135 | clang's Wasm through our backend |
| ours-v2 (6ce63cb: alignment, cmp+cmov) | 1.100 | binary_trees 1.01 → 0.67, fib 1.17 → 1.13 |
| ctkc-base (0e7a9fa) | 1.165 | |
| ctkc-v1 (8a3213f, alignment) | 1.149 | jacobi2d 1.45 → 1.37 |
| ctkc-v2 (6ce63cb, cmp+cmov) | 1.152 | |
| ctkc-v3 (a1fc5c0, carried step) | 1.147 | quicksort 1.04 → 1.03 |
| ctkc-v4 (9727981, select rule, frame slots) | 1.151 | |

The table separates two things that a single before-and-after number would mix. The x86-64 backend items move `ours` by 0.035, because clang's Wasm already has the shapes these items handle. They move ctk-c by about 0.015, within the run-to-run variation of single kernels, because ctk-c's kernels lose elsewhere: in sieve's fill loop and in jacobi2d's and matmul's vectorization. The rest of ctk-c's gain came later, from `memory.fill` (sieve) and from changes between 9727981 and 72b826c (binary_trees 0.82 → 0.67).

## 4. Loop alignment, and the sieve experiment

Phase 4a's diary had recorded the experiment that motivated this item. ctk-c's sieve, at one stage of phase 4a, ran in 590 ms; the identical instructions, moved to the start of the file so that the kernel's function came first, ran in 412 ms. The emitter aligned functions to 16 bytes (`.p2align 4`) but no block inside them, so a loop's position relative to the processor's fetch and decode windows depended on how many bytes of code preceded it in the function and in the file.

The fix is in the common layout code, used by both the x86-64 and the AArch64 emitters:

```ts
// apps/wasm/src/backend/common/layout.ts
export function loopTops(fn: AnyFn, order: readonly AnyBlock[]): Set<AnyBlock> {
  const index = new Map(order.map((b, i) => [b, i]));
  const tops = new Set<AnyBlock>();
  for (const L of tk.std.loops(fn).all) {
    let top = -1;
    for (const b of L.body as AnyBlock[]) {
      const i = index.get(b);
      if (i !== undefined && (top < 0 || i < top)) top = i;
    }
    if (top > 0) tops.add(order[top]!);
  }
  return tops;
}
```

The subtle point is in the choice of block. The layout pass may place a loop's latch before its header (a rotated loop, so that each iteration takes one branch rather than two). The block that starts the loop's code is then the latch, not the header. `loopTops` therefore aligns the first of the loop's blocks in the emitted order, whichever that is; the entry block is skipped because the function's own alignment covers it. The emitters put `.p2align 4` before each such block.

The result was not uniform. jacobi2d gained the most (1.45 → 1.37 in the per-commit run, 1.45 → 1.37 also in the final run). sieve's ctk-c time did not move with alignment (1.57 → 1.55); its remaining gap was the fill loop of section 10. The value of alignment is that a kernel's time no longer depends on unrelated code; the 1.43× swing cannot recur from position alone.

## 5. Compares done again: cmp+cmov, and when a select stays a branch

### 5.1 The selector

mid represents a comparison as a value (`i32.lt_s` and its kin, lowered on x86-64 to `setcc`, `setcci` or `settest`). The selector already fused a compare with the branch or select right after it, but only when the compare had exactly one use in the same block. Otherwise the compare's 0-or-1 value was materialized (`setcc`, `movzx`) and tested again (`test`, then `jne` or `cmovne`): four instructions where one `cmp` and one `jcc` or `cmov` suffice.

The change makes every branch and select redo the compare:

```ts
// apps/wasm/src/backend/x64/select.ts
/** compares a branch does again (with the flags it sets) when their value is used elsewhere too */
const REDO = new Set(['setcc', 'setcci', 'settest']);
…
const fuse = (c.uses.length === 1 && c.block === v.block) || REDO.has(lc.kind);
…
// the compare is done again at the cmov (as for branches above): cmp + cmov, not setcc, movzx, test and cmov
if (c.kind === 'setcc') return b.cmovc(y, x, c.args[0], c.args[1], { w, cw: c.attrs.w, cc: c.attrs.cc });
if (c.kind === 'setcci') return b.cmovci(y, x, c.args[0], { w, cw: c.attrs.w, cc: c.attrs.cc, imm: c.attrs.imm });
if (c.kind === 'settest') return b.cmovci(y, x, c.args[0], { w, cw: c.attrs.w, cc: c.attrs.cc, imm: 0 });
```

Redoing a compare is correct because its operands dominate the compare, and the compare dominates every use, so the operands are available at every branch and select that reads it. The original `setcc` stays only if something still reads the 0-or-1 value; otherwise dead-code elimination removes it. quicksort's median of three became five `cmp; cmovb` pairs. The diary names the cost: the compare's operands now live until the last select or branch that uses it, which can lengthen live ranges.

binary_trees, through our backend, went from 1.01 to 0.67 with this commit (and alignment), the largest single kernel gain of the phase.

### 5.2 Which selects should stay branches

A select inside a loop can be slower than the branch it replaced. Phase 4a had found this on Embench's aha-mont64, whose `modul64` runs `if ((x | t) >= z) { x -= z; y++; }` in a loop; as cmovs it ran 1.9 times slower. The cause is the dependence chain: with a cmov, the next iteration's `x` waits for the compare and the cmov, every iteration; with a predicted branch, it waits for nothing. Phase 4a's rule therefore kept every select that carries a value around a loop as a branch. That fixed aha-mont64, and the report on PR #16 noted that it "may have cost huffbench 20 %".

Phase 4b narrows the rule to what the dependence argument requires. A select around a loop stays a branch only if its *condition* reads the carried value:

```ts
// packages/mid/src/opt/simplify.ts (abridged)
function carried(J: AnyBlock, which: boolean[], c: V): boolean {
  …
  for (const e of edgesOf(J.terminator as V)) {
    if (blocks.indexOf(e.block) > at) continue;          // not a back edge
    const fed = e.args.flatMap((x, m) => (ps.includes(x) ? [(e.block.params as V[])[m]!] : []));
    if (fed.length && reads(c, new Set(fed))) return true;
  }
  return false;
}
```

`reads` walks the condition's operands (at most 64 values, and past that it answers yes). huffbench's `if (code[c] & mask) bout |= 1` tests a bit of the input data: its condition does not depend on `bout`, it is often unpredictable, and as a select it adds only the cmov's one cycle to `bout`'s chain. It is a select again, and huffbench went from 1.49 back to 1.24. aha-mont64's condition reads `x`, so it stays a branch (0.60 in phase 4a, 0.59 now). The diary cites LLVM's x86 cmov conversion pass as following the same criterion.

## 6. The carried step and frame slots

quicksort's partition loop ends with `do j--; while (…)` and then uses `j + 1`. In SSA, `j` is a block parameter of the loop header and `j - 1` is its value for the next iteration. The simplifier folded `(j - 1) + 1` to `j`, the previous iteration's value. That is arithmetically equal, but it makes both `j` and `j - 1` live on the back edge, so the register allocator must copy one into the other on every iteration (`mov r14, rbp` on both of quicksort's back edges). `carriedStep` blocks the fold when the inner sum is the parameter's next value on some edge into its block:

```ts
// packages/mid/src/opt/simplify.ts
function carriedStep(x: V, next: V): boolean {
  if (x.kind !== 'arg') return false;
  const B = x.block as AnyBlock;
  const j = (B.params as V[]).indexOf(x);
  for (const P of B.preds as AnyBlock[]) for (const e of edgesOf(P.terminator as V | null)) if (e.block === B && e.args[j] === next) return true;
  return false;
}
```

Computing `j + 1` from `j - 1` costs the same one instruction, and only `j - 1` is live at the exit. quicksort went from 1.07 to 1.03.

The second change of the same step concerns frame slots, the stack locations of C objects whose address is taken. legalizeMid used to compute each slot's address (`fp + offset`) once and keep it live through the function; phase 4a's report counted 67 of the 89 values live through `sqlite3VdbeExec`'s busiest loop head as such addresses. Now an access at a slot reads `fp` with the slot's offset folded into its own, and any other use of the address recomputes `fp + off` at the start of its block, once per block. The addresses are rematerialized instead of kept live.

## 7. Shrink-wrapping on x86-64

fib's code is `k < 2 ? k : fib(k - 1) + fib(k - 2)`. Its leaf path, taken by more than half of all calls, needs no saved registers and no frame, but ctk-c's prologue ran on entry. `x64/shrink.ts` does shrink-wrapping in two parts around register allocation:

- **Before allocation, `splitEntry`.** If the entry block ends in a two-way branch to a short exit region (at most 4 blocks, no calls, reached only from the entry) and to a block P whose only predecessor is the entry, every entry value read beyond the entry and the exit gets a `split` at P's start: a register copy the allocator does not coalesce. The entry's own values then live only in the entry and the exit region, across no call, and get caller-saved registers; the copies, which do cross calls, get callee-saved ones.
- **After allocation, `prologueBlock`.** The prologue goes at P when nothing outside P's region needs the frame (a callee-saved register, a spill slot, a call, a stack argument) and P's region reaches nothing outside itself. Returns inside the region restore registers; returns outside just return.

One more piece was needed: a Wasm `if` with a result produces a join block that returns, so both paths shared one exit and there was no early exit to wrap. `compileMid` now runs RV32's `duplicateReturns` on x86-64 too, which gives each path its own return. fib's code became clang's shape: `cmp edi, 2; jb .Lleaf; push rbx; push rbp; …` and the leaf `mov rax, rdi; ret`.

The diary notes afterwards that RV32 already had the same scheme (`rv32/wrapsplit.ts`); the x86-64 one is separate code. And the timing did not reward it: ctk-c's fib measured 1.20 at the base and 1.21 with shrink-wrapping in the final run. The records do not show where fib's remaining 20 % lies; they show only that the prologue on the leaf path was not it.

## 8. Doom's `cmap_to_fb` and the whole-program alias rule

### 8.1 The loop

The optimizer items came from an analysis of doomgeneric's `cmap_to_fb`, which converts a row of 8-bit palette indices to framebuffer pixels:

```c
/* doomgeneric/i_video.c (GPL-2.0), abridged */
for (i = 0; i < in_pixels; i++) {
    c = colors[*in];
    if (s_Fb.bits_per_pixel == 16) {
        uint16_t p = ((c.r & 0xF8) << 8) | ((c.g & 0xFC) << 3) | (c.b >> 3);
        for (k = 0; k < fb_scaling; k++) { *(uint16_t *)out = p; out += 2; }
    } else if (s_Fb.bits_per_pixel == 32) {
        …
    } else {
        I_Error("No idea how to convert %d bpp pixels", s_Fb.bits_per_pixel);
    }
    in++;
}
```

`s_Fb` and `fb_scaling` are globals that never change during the loop. ctk-c's code nonetheless re-read `s_Fb.bits_per_pixel` up to three times per pixel and `fb_scaling` per pixel, and copied each `struct color` through a stack slot. Two facts kept the loads in the loop. First, each store through `out` might, as far as the alias analysis knew, write `s_Fb` or `fb_scaling`. Second, the `I_Error` call in the else-arm (Doom's `I_Error` is not declared `noreturn`) counted as a write to all memory, and the LICM of phase 4a refused to move any load out of a loop that contains a call.

### 8.2 The rule

In C, the store `*(uint16_t *)out = p` may alias `s_Fb` unless the compiler can prove that `out` does not point into it. Without seeing the whole program, it cannot: some other translation unit may have taken `&s_Fb` and passed it in. clang without link-time optimization can prove it only for objects declared `static` in the file at hand, and only if the file never lets their address out.

ctk-c sees the whole program. If no function anywhere lets the address of `s_Fb` reach anything other than the address operand of a load or store, and no initializer of static data contains it, then no pointer to `s_Fb` exists, and an access through any other root cannot touch it. External linkage does not matter, because there is nothing outside the module. The escape test is a walk over the uses of each `global.addr`:

```ts
// packages/mid/src/opt/alias.ts
export function globalEscapes(fn: AnyFn): Set<string> {
  const out = new Set<string>();
  for (const g of fn.values('global.addr') as V[]) {
    const sym = g.attrs.sym as string;
    if (out.has(sym)) continue;
    const work: V[] = [g];
    const seen = new Set<V>();
    while (work.length) {
      const p = work.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      for (const u of p.uses as V[]) {
        if (u.kind === 'ptr.add' && u.args[0] === p && u.args[1] !== p) work.push(u);
        else if (accessWidth(u) !== undefined && u.args[0] === p && !(STORE_KINDS.has(u.kind) && u.args[1] === p)) continue;
        else if (u.kind === 'memory.fill' && u.args[0] === p && u.args[1] !== p && u.args[2] !== p) continue;
        else if (u.kind === 'memory.copy' && u.args[2] !== p) continue;
        else { out.add(sym); work.length = 0; break; }
      }
    }
  }
  return out;
}
```

A use that is a `ptr.add` with the address as its base is followed; a use as the address operand of a load or store (not as the stored value) is harmless; anything else, such as a block parameter, a select, a call argument, a store's value, a comparison, a return, makes the object escape. The front end supplies the other half: `Lowered.addressedInData`, the symbols whose address appears in static data. The diary notes why an unused initializer cannot cause a false escape: ctk-c emits only the static data reachable from code.

`mayAlias` then gets one more clause: a static object that does not escape aliases no access whose root is not that object.

### 8.3 Keeping the facts current

The escape sets are computed per function and counted per symbol across the program. A pass may create a new use of an object's address in the function it is changing; strength reduction, for instance, makes new block parameters out of addresses, and a block parameter is an escape. `GlobalEscapes.escaping(fn)` therefore recomputes the function at hand each time it is asked and trusts its cached sets for the others, which are unchanged while the optimizer works on one function at a time. The diary lists this as the tricky part of the step.

### 8.4 Calls with read and write sets

The second obstacle was the call. A call now carries the set of static objects that it, or any function it calls, may store to by name: a fixpoint over the call graph computed once after inlining. The sets only shrink as the optimizer runs (it removes accesses and copies them within a function but makes none to new objects), so sets made once stay valid. An import reaches nothing, because the host reaches linear memory only through pointers it is given. An indirect call first reached everything; at Step 4 it was narrowed to the functions in the table whose type matches the call's (`wholeProgram.tableFunctions`), because `R_RenderSegLoop` calls its column drawer through the pointer `colfunc`. Computing those sets on every query made Doom's compile take 14.8 s instead of 6.6 s; cached per type, it is 6.6 s again.

Scalar promotion (section 9.3) needed the other direction as well: a callee that *reads* an object must find the current value in memory, so the write sets became read and write sets (`effectSets`).

### 8.5 Speculative LICM, unswitching, store parts

With the alias rule and call sets, the loads of `s_Fb.bits_per_pixel` and `fb_scaling` are invariant. Two more steps turn that into the code one would write by hand.

- **Speculative LICM.** The `fb_scaling` load sits inside an arm of the loop, not in a block the loop always runs. Hoisting it executes a load that the original might not have executed, which is safe only if the load cannot fault. A load inside a static object at a constant offset cannot, so LICM now hoists such loads from any block of the loop.
- **Loop unswitching.** Once the compare `bits_per_pixel == 16` is in the preheader, the loop branches on an invariant condition every pixel. `unswitch.ts` copies the loop (at most 160 values, at most 3 per function) and branches once in the preheader: one copy runs the 16-bit arm with no test, the other the 32-bit or error arm.
- **Store parts.** `c = colors[*in]` copies a 3-byte struct as one word into a stack slot, then reads it back field by field. GVN now forwards a word store's bytes or halves to the narrower loads that read part of it, and simplify removes frame slots that are then only written.

The reduced `cmap_to_fb`, kept as an apps/c test, now loads five values before the loop, has three copies of the pixel loop, no stack slot, and no frame on the empty path. gcc -O2, ctk-c native and ctk-c on mid's interpreter all exit with 64.

### 8.6 Why gcc reloads `dc_source` and ctk-c does not

The same rule pays off in Doom's hottest function, `R_DrawColumn`, which draws one vertical strip of a wall:

```c
/* doomgeneric/r_draw.c (GPL-2.0), the inner loop */
do {
    *dest = dc_colormap[dc_source[(frac>>FRACBITS)&127]];
    dest += SCREENWIDTH;
    frac += fracstep;
} while (count--);
```

`dc_source` and `dc_colormap` are globals of type `byte *` (`lighttable_t *`). `*dest` is a `byte` store. In C a store through a character type may alias any object, including the pointer variables themselves, so a compiler that sees one translation unit must assume that the store can change `dc_source` and `dc_colormap`, and must reload both after every pixel. `riscv32-esp-elf-gcc -O2` does exactly that; this is its loop, from the comparison in the diary's Step 4:

```asm
.L5:                                  # gcc -O2, R_DrawColumn's loop: 13 instructions
	lw	a5,%lo(dc_source)(a7)     # reload dc_source
	srai	a4,a3,16
	andi	a4,a4,127
	add	a5,a5,a4
	lbu	a4,0(a5)
	lw	a5,%lo(dc_colormap)(a6)   # reload dc_colormap
	addi	s0,s0,-1
	add	a3,a3,a0
	add	a5,a5,a4
	lbu	a5,0(a5)
	addi	a2,a2,320
	sb	a5,-320(a2)
	bne	s0,a1,.L5
```

ctk-c's whole-program rule knows that the addresses of `dc_source` and `dc_colormap` do not escape, so the store through `dest` cannot touch them, and LICM loads both once before the loop. This is ctk-c's natBase copy of the same loop (from `/tmp/p4b/dc-new.s`, the state after Steps 2 and 3):

```asm
.Lf466.b9:                            # ctk-c, R_DrawColumn's natBase loop: 13 instructions
	addi	s0, s0, -1
	add	a0, a0, a2
	addi	a1, a1, 320
.Lf466.b10:
	srai	a3, a0, 16
	andi	a3, a3, 127
	add	a3, a5, a3                # a5 = s11 + dc_source, hoisted
	lbu	a3, 0(a3)
	add	a3, a4, a3                # a4 = s11 + dc_colormap, hoisted
	lbu	a3, 0(a3)
	bgeu	a1, s10, .Lf466.mc23      # bounds check of the store
.Lf466.m22:
	add	t6, s11, a1               # sandbox base
	sb	a3, 0(t6)
	bnez	s0, .Lf466.b9
```

Both loops have 13 instructions. gcc spends two of them on reloads that ctk-c has proved unnecessary; ctk-c spends two on the sandbox: the bounds check of the store through `dest` and the add of the memory base. (The diary describes this loop as "11 instructions with one check"; counted from the label to the branch back, it is 13, of which the check and the base add are two.) The loop body is therefore not where ctk-c loses to gcc. The function as a whole is: 65 instructions for gcc, 225 for ctk-c before this phase. The difference is per call, and the next section is about it.

## 9. Doom's renderer on RV32, function by function

### 9.1 The method

The comparison was static. A scratch worktree combined this branch with PR #17's Doom (then unmerged) and built Doom's mid program. Script 22 (`22-rv32-asm.ts TREE FILE.mid NAMES [--stats]`) prints named functions as the RV32 backend of a given tree compiles them, with instruction counts, spill slots and frame size; gcc's side was `riscv32-esp-elf-gcc -O2 -S` on `r_draw.c`, `r_segs.c`, `r_plane.c`, `r_main.c`, `r_bsp.c`, `r_things.c` and `p_map.c` with the defines of the firmware's gcc component. The counts are whole functions, cold paths included.

![Static RV32 instructions per function, relative to gcc](_assets/ctk-p4b-rv32-functions.png)

| function | gcc -O2 | before (e952f1d) | + Steps 2-3 | + t6 reuse | + promotion |
|---|--:|--:|--:|--:|--:|
| R_DrawColumn | 65 | 225 | 214 | 200 | 200 |
| R_DrawSpan | 83 | 240 | 228 | 210 | 210 |
| R_RenderSegLoop | 302 | 1657 | 1633 | 1463 | 1322 (27 spill slots) |
| R_StoreWallRange | 678 | 2321 | 2148 | 1954 | 1954 |
| R_MapPlane | 145 | 414 | 414 | 400 | 400 |
| R_DrawMaskedColumn | 89 | 396 | 396 | 352 | 289 |
| R_PointToAngle | 113 | 235 | 235 | 233 | 233 |
| code bytes (whole image) | | 604,044 | 597,332 | 589,068 | 594,464 |

ctk-c's code is 2 to 5.5 times gcc's instruction count. The diary attributes it to two sources: the sandbox (a bounds check and an `s11 +` on accesses not in a natBase loop) and static data reached with three instructions per access. The third commit of this section, 3b54c20, then took the image to 591,756 bytes and `R_StoreWallRange` to 1910.

### 9.2 Reusing `t6 = s11 + hi`

`R_DrawColumn`'s preamble reads `dc_yl`, `dc_yh`, `dc_x` and others, each one a static word above `s11 + 2047`. Before this phase, each read was three instructions even when consecutive reads shared the same upper part. This is the start of `R_DrawColumn` after Steps 2 and 3:

```asm
f466:
.Lf466.b0:
	lw	a0, 140(s9)          # shadow stack pointer
	addi	a2, a0, -16          # a 16-byte frame for I_Error's varargs
	sw	a2, 140(s9)
	li	t6, 4096
	add	t6, t6, s11
	lw	a1, -1092(t6)        # dc_yh
	li	t6, 4096             # the same upper part again
	add	t6, t6, s11
	lw	a0, -1100(t6)        # dc_yl
	sub	a0, a1, a0
	bltz	a0, .Lf466.b12       # count < 0: return
```

`constRef` in the RV32 emitter now remembers which upper part `t6` holds and skips the `li` and `add` when the next constant address has the same one. The state is forgotten whenever something else writes `t6`, at a call, and at a label, since control may arrive there from elsewhere. Out-of-line code (the slow paths of bounds checks) restores the fast path's state when it returns to it.

The first version forgot the state at every label, and `R_DrawColumn`'s range check `if ((unsigned)dc_x >= SCREENWIDTH || dc_yl < 0 || dc_yh >= SCREENHEIGHT)` is a chain of three blocks, each of which recomputed `t6`. 3b54c20 keeps the state at a label whose block has exactly one incoming edge, from the block emitted just before it. That block is entered only with the state the previous block left, whether it falls through or branches there; the diary's note on why this holds is that `constRef` is not used in terminators after a branch. Running script 22 on the PR head over the Step 4 mid file shows the result:

```asm
.Lf466.b1:
	mv	s0, a0
	mv	s1, a2
	li	t6, 4096
	add	t6, t6, s11
	lw	a1, -1108(t6)        # dc_x
	li	a0, 320
	bgeu	a1, a0, .Lf466.b4
.Lf466.b2:
	lw	a0, -1100(t6)        # dc_yl: t6 kept across the label
	bltz	a0, .Lf466.b4
.Lf466.b3:
	lw	a1, -1092(t6)        # dc_yh
	li	a0, 200
	blt	a1, a0, .Lf466.b5
```

`R_DrawColumn` is 196 instructions there, from 225 at the start of the phase.

The listing also shows the per-call cost that remains. The first three instructions of every call make a 16-byte frame on the shadow stack, because the error path passes three variadic arguments to `I_Error` through a buffer in linear memory. The frame is made on entry, before the test that returns early when `count < 0`, and on every call that does not error. The register prologue (`.Lf466.b1.pro`) is already shrink-wrapped by RV32's existing scheme; the shadow-stack frame is not. The diary estimates the cost as 5 instructions per call, once per drawn column, and puts it well under 1 % of a frame: listed, not done.

### 9.3 Scalar promotion, and its spills

`R_RenderSegLoop` is the per-column loop of wall drawing. Doom keeps its loop state in globals: `rw_x`, `rw_scale`, `topfrac`, `bottomfrac` and others are loaded and stored several times per column, and on RV32 each access cost three instructions plus a bounds check where not natBase. LICM cannot help with a value the loop writes. Scalar promotion (`promote.ts`; LLVM calls it LICM promotion, GCC store motion) can. A location qualifies when:

- it is a word of a static object whose address does not escape, at a constant offset, read and written in the loop only by plain full-width loads and stores (i32, i64, f32 or f64) at exactly that offset, and no other access of the loop names the object;
- at least one of the loop's stores writes it (a loop that only reads it is LICM's case);
- no other write of the loop may alias it, and no call of the loop may store to it *or load from it*, since a callee that reads it must find it in memory.

The pass loads the location once in the preheader, turns the loop's loads and stores into SSA values (block parameters where paths meet, the header's parameter carrying the next iteration's value), and stores it on each exit. An exit block that also has predecessors outside the loop first gets a block of its own on each loop edge, so that the store runs only on paths from the loop. The load before the loop cannot fault because the location lies inside its object. The SSA construction uses the existing SSA updater, with blocks sealed as their predecessors are filled; the header waits for its latches.

The call in `R_RenderSegLoop` is `colfunc()`, an indirect call through a function pointer. With "an indirect call reaches everything", nothing would have been promoted. With the table restriction of section 8.4, `colfunc`'s possible targets are the table's functions of type `void (void)`, and their read and write sets do not include `rw_x` and the other promoted words.

The static result was 1463 → 1322 instructions for `R_RenderSegLoop`, and 0 → 27 spill slots. Promotion turns memory locations into values live across the whole loop, and the loop contains a call, so they need callee-saved registers; RV32 has 9 of those available to the allocator (`s0`-`s8`; `s9` points at the runtime's words, such as the shadow stack pointer at `140(s9)`, `s10` holds the bound and `s11` the memory base), and the rest spill. Whether the spills cost more than the loads and stores they replaced was the open question the board answered: 12.71 ms without promotion, 12.47 ms with it.

### 9.4 The board

The board session flashed the scratch worktree's firmware with `idf.py app-flash` (chip v1.3, no `--force`), copied the images to the card, and ran `p4.ts timedemo --no-lcd` for each image and `p4.ts gcc-timedemo --no-lcd` for gcc, all within one board lease (07:01-07:09). Section 1.3 has the numbers: 15.02 → 12.71 ms for everything except promotion, 12.47 ms with it. The diary does not split the 2.31 ms of the first step between the alias rule, the call sets, the t6 reuse and the backend items, because the board was used once, at the end.

## 10. `memory.fill`

The sieve kernel fills an 8 MiB array with `for (i = 0; i < limit; i++) flags[i] = 1`, one byte per iteration. clang calls `memset`. The diary found ctk-c's sieve loops already tight; clang's advantage was `memset` for the fill and a vectorized count. `idiom.ts` recognizes the loop shape and replaces it with `memory.fill`, which the backends lower to the runtime's `memset`. A loop qualifies when:

- it is one block H, its own latch, entered from a preheader with start value `a`;
- H's one parameter `i` steps by 1, and H ends in `br (i+1 <u n) or (i+1 <s n)` with `n` and the exit's arguments defined outside the loop;
- H's only effect is one store of a loop-invariant value at `base + i·w`, where `w` is the store's width: any value for a byte store, or a constant whose bytes are all equal for 2, 4 or 8 bytes;
- nothing outside H uses H's values.

The loop is a do-while: its body runs once before the test. The fill therefore covers `w·(end − a)` bytes with `end = (a + 1 < n ? n : a + 1)`, not `n − a`. One of the three ways the test was checked to fail is exactly this mistake (`end = n`); the others are the pass turned off and a non-splat constant accepted. The pass runs only when out-of-bounds accesses are undefined behaviour (`memoryUB`, which ctk-c sets): `memory.fill` checks its whole range before writing, while the loop would have stored bytes up to the first out-of-bounds one, and only undefined behaviour makes that difference unobservable.

sieve went from 1.51 to 1.26 (final run) and from 1.53 to 1.28 in the three-kernel run p4b-k4. The diary's review note: the count for signed loops whose start is near `INT_MAX` relies on the same modulo-2³² argument as the unsigned case and was tested only with small values.

## 11. What `noinline` changed

A smaller item, listed for completeness: `noinline` and `noipa` attributes now reach mid's inliner (`FnAttrs.noinline` in sema, `meta.noinline` in the lowering, skipped in `inlineCalls`). Before this, the attributes did not reach mid's inliner, which runs after lowering.

## 12. What trace-repl showed about LLVM

Mid-phase, the user asked whether the work was using **trace-repl**, the "LLVM debug JS API" (go-go-golems/trace-repl), which captures LLVM's pass-by-pass dumps for a compilation and answers queries over them. Script 23 (`23-trace-doom-render.sh DOOMGENERIC_DIR`) captures clang 18 at -O2 on `r_draw.c`, `r_segs.c` and `r_plane.c` for riscv32 and wasm32, with the firmware's defines and ESP-IDF's newlib headers, and prints each hot function's middle-end and back-end pass timelines. The tables are in `various/mid4b-trace/doom-render-passes.md`; the 4.4 MB capture is reproducible and not in git. The capture failed twice before it worked: without a sysroot (`doomdef.h:23:10: fatal error: 'stdio.h' file not found`), and for wasm32 with newlib's headers (`machine/ieeefp.h:522:2: error: Endianess not declared!!`, fixed with `-D__IEEE_LITTLE_ENDIAN`).

**R_RenderSegLoop, middle end.** No LICM row changes the loop's loads and stores: LLVM does not promote `rw_x` and the others either. In C, the indirect call `colfunc()` may write any global with external linkage, by name or through a pointer, and a compiler that sees one translation unit cannot rule that out. SimplifyCFG sinks 4 stores (`op:store -4, op:phi +5`).

**R_RenderSegLoop, back end.** The rows that matter:

| ordinal | pass | instructions | delta |
|--:|---|--:|---|
| 301 | early-machinelicm | 309 | `op:LUI -33, op:ADDI -3` |
| 333 | greedy | 304 | `op:LUI +14, op:LW +2, op:SW +2, stackLoads +2, stackStores +2, op:ADDI +1` |
| 344 | prologepilog | 323 | `op:LW +13, op:SW +13, …` |

A RISC-V global's address is `lui` (the upper 20 bits) plus the lower 12 in the load or store. Early machine LICM hoists 33 `lui`s out of the loop, which keeps each global's upper part in a register for the whole loop. Under register pressure, the greedy allocator does not spill those registers: it rematerializes 14 of the `lui`s, recomputing them in one instruction where they are needed, and spills only 2 other values. The prologue then saves 13 callee-saved registers.

This is ctk-c's t6 reuse made loop-wide, with the trade-off made by the allocator rather than by the emitter. In ctk-c the upper part is not a value at all: it is a constant the emitter materializes into a scratch register, valid within straight-line code. The diary's conclusion is the next RV32 backend item: make the static-data base (`s11 + hi`) a value the allocator can hoist out of loops and rematerialize when it runs out of registers.

**R_DrawColumn.** SROA removes 5 allocas in the middle end. In the back end, prologepilog adds 4 saves and 4 restores, at the entry according to the diary: LLVM does not shrink-wrap this function either. But LLVM's version has no frame for `I_Error`'s varargs: RV32's calling convention passes them in `a0`-`a7`. ctk-c's go through the shadow-stack buffer of section 9.2, made on entry.

## 13. The `lea` experiment, reverted

matmul's inner loop computed `j * 8` once (`mov`, `shl`) and added it to two row bases with two `lea`s. x86-64's `lea` can scale an index by 2, 4 or 8 for free, but the selector folded a shift into a `lea` only when the shift had one user. f7f1635 let every add that reads the shift fold it (`lea r9d, [rsi + rdx*8]`), leaving the shift dead: 8 instructions per two elements instead of 10.

The kernel timing on the tree with this change (p4b-k3, quiet) showed jacobi2d at 1.61 against the base's 1.46. A three-kernel run (p4b-k4) then timed jacobi2d, matmul and sieve for five trees in one session:

| kernel | 72b826c (with f7f1635) | 72b826c without f7f1635 | 27ea738 | 9727981 | base |
|---|--:|--:|--:|--:|--:|
| jacobi2d | **1.61** | 1.38 | 1.37 | 1.38 | 1.46 |
| matmul | 1.49 | 1.52 | 1.51 | 1.51 | 1.53 |
| sieve | 1.28 | 1.28 | 1.53 | 1.53 | 1.53 |

The generated jacobi2d code of 27ea738 and of 72b826c without f7f1635 is identical (the diary diffed it), so the change alone costs jacobi2d 0.23. It gained matmul 0.03. In the diary's words, the five scaled `lea`s of jacobi2d's loop "run slower on Zen 2 than one shift and five plain leas"; no profile was taken to say which resource they contend for. The change was reverted (28efdc4). The diary's rule: "A change that removes instructions is not a win until timed."

## 14. Validation, and the merge with main

The end-of-phase checks ran twice. On 72b826c the full gate passed (35 jobs, 433,919 passed, 7 min 12 s) and Csmith gave 339 agreed, 0 differed; then the timing showed the `lea` regression, the change was reverted, and the gate (6 min 45 s), Csmith (344 of 420 agreed, 0 differed) and the kernel and program timing ran again on 28efdc4. The diary also records how timing beside a gate distorts memory-bound kernels: p4b-k2, run while the gate and Csmith were using uu, had jacobi2d at 1.55 and the base at 1.41; the quiet run had 1.61 and 1.46.

The PR head is a merge of main after PR #17 (wasi-libc and Doom). It conflicted in `apps/c/src/sema.ts` and `apps/c/src/tast.ts`, where phase 4b's `noinline` sits beside CTK-018's `weak`, `alias` and `constructor` attributes, and in `packages/mid/test/frames.test.ts`, where each side added a test; both sides were kept. The gate on the merged head passed with 38 jobs and 90 records, including PR #17's `libc-test/native` (120) and Doom's real-world rung (`realworld/doom/native`: 8 runs, 9 in the reference). Its minimums are packages/mid 54, apps/c 199, apps/wasm 260 on x86-64 and 262 on AArch64.

## 15. What failed, and how each was found

- **The first shrink-wrapping test** used a Wasm `if` with a result; its exit was a join of both paths, so there was no early exit. The fix was to run `duplicateReturns` on x86-64 (section 7).
- **The first whole-program test** put the escaping and the non-escaping function in one module and failed with `f: the load of G[1] leaves … actual: 1, expected: 0`. The behaviour was correct: escape is a property of the program, so one escaping use anywhere disables the rule everywhere. The test was split into two programs. The first promotion test made the same mistake (`f: G's accesses in the loop actual: 2, expected: 0`).
- **The first `cmap_to_fb` C test** failed with `Error [UBError]: i32.store: operand 0 is poison`: the output buffer was too small for `fb_scaling` 4, and mid's interpreter, which checks the front end's facts, caught the overflow. With `fbp = &s_Fb` unused, `fbp` was never emitted and `s_Fb`'s address was in no data, so the test now uses `fbp`.
- **Indirect-call sets computed per query** made Doom's compile 14.8 s instead of 6.6 s; cached by type, 6.6 s.
- **The `lea` change** removed instructions and cost jacobi2d 17 % (section 13); found by the end-of-phase timing, isolated by a five-tree run, reverted.
- **Smaller ones:** a select test used `I['i32.shr_u']`, which the test assembler lacks (`TypeError: I.i32.shr_u is not iterable`); a frame-slot test compared slot addresses that the interpreter and legalizeMid lay out differently (`actual: [ [ 12 ], [ 8 ] ], expected: [ [ 12 ], [ -4 ] ]`); zsh passed a quoted `"TREE FILE"` pair to script 22 as one argument; script 22 looked up a function that had been inlined away (`module has no function 'FixedMul'`); the trace script's first version passed `--format markdown`, which `trace-repl passes` refuses.

## Open questions

- **Where did the programs' gain come from?** st, crc32, CoreMark and qrduino improved by 0.26 to 0.58 each, but no run brackets the commits for the programs. The program timing at 72b826c (p4b-p1, with the `lea` change) gave 1.418; at 28efdc4, 1.423.
- **Does the whole-program rule's assumption hold everywhere?** It trusts that no pointer into a static object is made from an integer. Linker symbols such as `__data_end`, or a conservative scan of the data section, would break it. The diary lists this for review.
- **Is promotion's spill cost structural?** `R_RenderSegLoop` went from 0 to 27 spill slots. Promotion won on the board anyway, but a limit on promoted locations by register pressure, or better allocation around the `colfunc` call, may win more.
- **Is shrink-wrapping worth its code on x86-64?** fib took clang's shape and did not get faster.

## Near-term next steps

- **A static-data base the allocator sees** on RV32: `s11 + hi` as a value hoisted out of loops and rematerialized, as LLVM does with `lui` (section 12).
- **Shrink-wrapping the shadow-stack frame**, so `R_DrawColumn`'s varargs buffer is made only on the path that calls `I_Error`.
- **`R_RenderSegLoop`'s spills** after promotion.
- **Vectorization** for the rest of sieve's (its count), matmul's and jacobi2d's gap to clang, and one base with displacements for jacobi2d's per-row address `lea`s.
- **A dead-loop deletion** (the 16-bpp copy with `fb_scaling ≤ 0` still counts its pixels).
- **Moving the backends to `packages/backend`**, still listed in phase 4, and AArch64 timing of the alignment.

## Key points

- Measuring each commit against an in-run base, from objects built once on the timing machine, separated what the backend items did for clang's Wasm (1.135 → 1.100) from what they did for ctk-c (1.165 → 1.151), and isolated a regression to one commit.
- A whole program allows an alias rule that C's per-file compilation cannot use: a static object whose address never escapes is reached only by name, whatever its linkage. With call read and write sets, it let ctk-c keep `R_DrawColumn`'s table pointers in registers where gcc reloads them every pixel.
- On RV32 the remaining cost of Doom's renderer is not in its inner loops, which have gcc's instruction count, but per call and per static access: the sandbox's checks, three instructions per global, and a shadow-stack frame made on entry.
- LLVM's back end solves the static-address problem with ordinary machinery (loop-invariant code motion of `lui` and rematerialization in the allocator); ctk-c's emitter-level cache is a partial version of the same idea.
- A transformation that removes instructions can be slower: the shared-shift `lea` fold cost jacobi2d 17 % on Zen 2 and was reverted on the timing's evidence.
- Doom's game code on the ESP32-P4 went from 1.57 to 1.30 times gcc -O2; scalar promotion was kept because the board measured it as a 2 % gain despite 27 spill slots.

## Inconsistencies in the sources

- **binary_trees in the PR body.** "binary_trees through our backend: 0.82 → 0.67 (cmov)". 0.82 → 0.67 is ctk-c's figure (p4b-k0 0.82, p4b-k5 0.67; the same-run base in k5 is 0.81). Through our backend, binary_trees went 1.00 → 0.80 in the final run, and 1.01 → 0.67 between the base and the cmp+cmov commit in the per-commit run. ctk-c's own drop did not come from cmov: ctkc-v2 measured 0.81 and ctkc-v4 0.82, so it happened after 9727981. This report uses the records.
- **The programs' "before".** The PR body's table lists 1.526 under "before (main 0e7a9fa)"; 1.526 is phase 4a's run mid4-p5 on e3ab251, not a same-run measurement of 0e7a9fa.
- **Doom's image size.** The PR body's 604,044 → 591,756 bytes: 591,756 appears in 3b54c20's commit message and in no record. Running script 22 on the PR head over the Step 4 mid file (`/tmp/p4b/doom-new2/doom.mid`) prints `# code 591756 bytes`, so the number is reproducible, but that mid file predates `memory.fill`; the board image was compiled by 3b54c20's full compiler.
- **R_DrawColumn's loop.** The diary (Step 4) says the natBase copy "has 11 instructions with one check"; the listing it was taken from has 13 instructions from the loop label to the branch back, of which the check and the base add are two.

## Project files

- Ticket: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/06/CTK-015--a-shared-mid-level-ir-front-ends-lower-to-ssa-one-optimizer-wasm-and-native-code-as-targets/` (on `ctk-015/p4b-backend` and `ctk-docs/coordinator`): diary `log/08-diary-phase4b-backend.md`; records `various/mid4b-timing/` (p4b-k0 … k5, p4b-p1, p4b-p2, `p4b-board-doom.txt`, `p4b-cs{1,2,3}-summary.json`, `gate-full-28efdc4.md`), `various/mid4b-trace/doom-render-passes.md`; scripts `21-uu-kernel-variant.sh`, `22-rv32-asm.ts`, `23-trace-doom-render.sh`.
- x86-64 and common backend: `apps/wasm/src/backend/common/layout.ts` (`loopTops`), `apps/wasm/src/backend/x64/{select,shrink,emit}.ts`, `apps/wasm/src/backend/a64/emit.ts`, `apps/wasm/src/backend/compile.ts`.
- RV32: `apps/wasm/src/backend/rv32/emit.ts` (`constRef`, the label rule).
- mid: `packages/mid/src/opt/{alias,promote,idiom,unswitch,licm,gvn,simplify,util,pipeline}.ts`, `packages/mid/src/legalize.ts`; tests `packages/mid/test/{opt,frames}.test.ts`, `apps/wasm/test/layout.test.ts`, `apps/c/test/compile.test.ts`.
- ctk-c: `apps/c/src/{lower,index,sema,tast}.ts` (`addressedInData`, `tableFunctions`, `noinline`).
- The gate: `tools/gate/suites.ts`; the PR head's run `tools/gate/out/pr18-full.log` in the worktree `compiler-toolkit-wt/p4b`.
- Figures: `_assets/ctk-p4b-*.png`, made by `ttmp/2026/12/06/CTK-015--…/scripts/24-vault-report-p4b-figures.py` (on `ctk-docs/coordinator`) from the records above.
