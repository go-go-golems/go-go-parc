---
title: "Phase 4c: vector loops that count bytes, rematerialization, always_inline and AArch64 timing; kernels at 1.07 times clang on x86-64 and AArch64"
date: 2026-12-07
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
pr: https://github.com/go-go-golems/compiler-toolkit/pull/27
ticket: CTK-015
tags: [compiler-toolkit, optimizer, vectorization, register-allocation, aarch64, riscv, project-report]
status: pr-open
---

# Phase 4c

**PR #27** (`ctk-015-4c/combined`) is the third optimizer phase of CTK-015's shared mid-level IR. Three agents worked on three branches, and the branches were merged into one PR without conflicts:

1. **The vectorizer** gains integer reductions, loop counts known only at run time, narrow loads, and vector loops that step a byte offset instead of an element index.
2. **The register allocator** recomputes constants and fixed addresses instead of spilling them (rematerialization). On RV32, accesses to static data share a base register.
3. **`always_inline`** reaches mid's inliner, and the kernels get their first measurement on AArch64.

**Headline numbers:**

| | before | after |
|---|--:|--:|
| ctk-c kernels, x86-64 (geometric mean, × clang) | 1.136 | **1.068** |
| ctk-c kernels, AArch64 (geometric mean, × clang) | 1.149 | **1.058** |
| AArch64 matmul (× clang) | 2.63 | **1.17** |
| Doom on the PicoCalc's ESP32-P4 (ms per frame) | 12.46 | **12.21** |

**Spill slots across the programs:**

| target | before | after | change |
|---|--:|--:|--:|
| RV32 | 327 | 240 | −27% |
| x86-64 | 643 | 536 | −17% |
| AArch64 | 262 | 181 | −31% |

**One regression:** MicroPython under ctk-c on x86-64 is 2.8% slower. It is measured, but its cause is not yet found.

**The combined gate found a real bug.** None of the three branches showed it in its own checks. It is described in §5, because it says as much about how this repository tests as about the allocator.

The previous report in this series covers phases 4a and 4b: [[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive]].

## 1. Where phase 4b left the gap

After phase 4b, ctk-c's thirteen kernels ran at 1.136 times clang -O2 on x86-64. The design doc for phase 4c named the three kernels furthest behind:

| kernel | ctk-c × clang |
|---|--:|
| sieve | 1.28 |
| matmul | 1.50 |
| jacobi2d | 1.38 |

**The diagnosis: building clang with `-fno-vectorize`.** The `clang-novec` row shows what clang gets without its vectorizer:

| | clang-novec | ctk-c |
|---|--:|--:|
| sieve | 1.29 | 1.26 |
| matmul | 1.89 | 1.51 |
| jacobi2d | 1.74 | 1.41 |

This table separates two causes:
- **matmul and jacobi2d.** ctk-c already beats unvectorized clang on both, so it was already vectorizing them. Their remaining gap had to be in the vector loop itself.
- **sieve.** ctk-c sits at clang-novec's level, so its gap was a loop ctk-c did not vectorize at all: the loop that counts the primes.

## 2. Vectorization

### 2.1 Address arithmetic: one base per stream, and a byte counter

**The old vector loop** kept one element index `i` and computed each access as `base + i * size`. On x86-64 the scaled-index addressing mode hides the multiply, so the cost is small.

**On AArch64 the cost is visible.** A 128-bit load `ldr q` has no scaled-index form with an immediate offset, so every access needs its own `lsl`. This is why matmul on AArch64 ran at 2.63 times clang while x86-64 ran at 1.50: the same loop with an extra instruction per access.

**The new vector loop** gives each stream its own base pointer. When all streams share an element size, the loop counts bytes instead of elements. The loop is unrolled 2 or 4 times, and the copies are interleaved, so each copy's distance becomes a constant folded into the access's offset. On AArch64, matmul's inner loop is now:

```
ldr q0, [x1]        ldr q1, [x1, #16]   ldr q2, [x1, #32]   ldr q3, [x1, #48]
…
add w2, w2, #64
cmp w2, #2048
b.ne loop
```

There is no shift and no per-access address computation. matmul on AArch64 went from 575 ms to 256 ms, which is 2.63 to 1.17 times clang.

**An earlier estimate of the gain.** The inline/AArch64 agent had identified the `lsl` as the cause and estimated the gain with a hand-edited assembly loop, which ran in 337 ms. The compiler's own loop runs faster than that hand edit, because it also interleaves the copies.

### 2.2 What else the vectorizer learned

- **Integer reductions:** a sum, product, and, or or xor over `i32` or `i64`, with values that live out of the loop.
- **Run-time trip counts.** Loops whose bound is a variable, with the forms `lt_u`, `lt_s` and `ne`. The vector loop runs only when the count is large enough and the memory streams provably do not overlap:
  - the length test comes first, so a short loop skips the bounds and overlap tests entirely;
  - this ordering fixed a fannkuch regression that the first version caused.
- **8- and 16-bit loads, and per-stream strides.**
- **A sum of bytes at 16 bytes per iteration,** using `pmaddubsw`, `pmaddwd` and `paddd` on x86-64. This is the loop that counts primes in sieve, and it took sieve from 1.28 to 0.98 times clang, faster than clang.

**What stays forbidden: reassociating floating-point reductions.** None of the thirteen kernels needs it, and it changes results. The decision log records each such loop as refused: "a float reduction … it would reassociate".

### 2.3 Census of the innermost loops

A census script counted the vectorizer's decisions over the 114 innermost loops of the thirteen kernels:

| | before | after |
|---|--:|--:|
| vectorized, ctk-c | 5 | 9 |
| vectorized, clang → wasm32 (`ours`) | 5 | 6 |

**ctk-c's largest remaining refusals:**

| reason | loops |
|---|--:|
| a call in the loop | 10 |
| more than one block | 6 |
| an `i32.store8` | 5 |
| a float reduction | 4 |
| no exact count | 4 |
| too few iterations | 3 |

## 3. Rematerialization and RV32's static-data bases

### 3.1 Recomputing instead of spilling

**The old behaviour.** When the graph-coloring allocator runs out of registers, it spills a value: a store after the value's definition, and a load before each use.

**The new rule.** For a constant, or the address of a fixed place, the store and loads are wasted, because the value can be recomputed where it is needed. The target says which values qualify through a new hook, `remat`. The rule follows Chaitin's rematerialization, which LLVM's greedy allocator also uses:
- **No slot, no stores, no loads.** A rematerializable value that spills gets no slot. Each instruction that reads it gets its own copy just before it.
- **Folding.** Where the target can, the value folds into the instruction itself (`foldRemat`); on RV32, an address goes into a load's immediate.
- **Cheaper to spill.** Its spill weight is halved, so under register pressure a constant goes before a value that would need a store and reloads.

The spill-slot reductions in the summary come from this rule: 27% on RV32, 17% on x86-64, 31% on AArch64.

### 3.2 Static-data bases on RV32

**The problem.** On RV32, the module's linear memory is addressed through `s11`. An access to a global above 2,047 bytes needs the upper part of its address built first, because a load's immediate is only 12 bits.

**The new pass,** `rv32/statbase.ts`:
- builds `s11 + upper part` once, in the preheader of the outermost call-free loop, or shares it along call-free paths;
- leaves to the allocator whether to keep the base in a register, or rematerialize it and fold each access back into a single load.

A base never lives across a call or a `memory.grow`, because a callee may move memory and with it `s11`.

**The effect:** Doom's code shrinks by 3,025 instructions (1.7%), and `R_StoreWallRange` by 10%.

**Also:**
- **A cheaper multiply.** FixedMul's 64-bit multiply of two sign-extended words now uses `mul` and `mulh` rather than the general sequence.
- **Promotion stays unlimited.** Phase 4c's design doc asked whether limiting scalar promotion would remove spills. It would not:
  - 25 of `R_RenderSegLoop`'s 27 spill slots hold loads of read-only globals that loop-invariant code motion hoisted;
  - spilling one costs a single stack load per use, which is cheaper than reloading the global.
  - Phase 4b's board measurement of "no promotion" was 12.71 ms against 12.47 ms, so hoisting wins.

**Measured on the board:** Doom on the ESP32-P4 runs at 12.46 → 12.21 ms per frame, 1.31 → 1.28 times gcc. The frame hashes matched on the board.

## 4. always_inline, and what `__GNUC__` is worth

**The change.** ctk-c now records `__attribute__((always_inline))` in every spelling and on any declaration. The lowering marks the function (`meta.alwaysInline`), and mid's inliner treats a call to it differently:
- **The usual limits don't apply.** The callee's size limit and the caller's normal growth limit of 4,000 values are skipped.
- **A larger cap instead.** The caller may grow to 40,000 values (`MAX_ALWAYS_CALLER`) through such copies.
- **Refusals are reported.** A recursive callee is never copied, and each refusal becomes a warning.

**zstd spells the attribute only for GCC-like compilers.** Its `FORCE_INLINE_ATTR` reads `#if defined(__GNUC__) || defined(__IAR_SYSTEMS_ICC__)`, and ctk-c defines neither, so the attribute never reached ctk-c. A one-line port patch adds `|| defined(__ctk_c__)`.

**callgrind measurements on zstd's benchmark** (`zbench 1024 1`; every build printed the same checksums):

| build | instructions | vs base |
|---|--:|--:|
| ctk-c before | 1,999,725,978 | 1.000 |
| ctk-c, always_inline honoured | 1,888,644,439 | 0.944 |
| ctk-c, `-D__GNUC__=4` (experiment) | 858,910,638 | 0.430 |
| ctk-c, `-D__GNUC__=4` and always_inline | 746,434,282 | 0.373 |
| clang → wasm32 → ours | 606,592,888 | 0.303 |
| clang -O2 native | 424,748,908 | 0.212 |

**always_inline alone is worth 6%** (6.67 → 6.41 times clang). Defining `__GNUC__` is worth far more.
- **What the define switches on in zstd's headers:** GCC's builtins for counting trailing zeros (`__builtin_ctz`), byte swaps, branch hints, and unaligned access through packed structs.
- **Where it shows:** `ZSTD_count` drops from 153.4M to 14.7M instructions.

**Why it isn't in this PR.** Defining `__GNUC__` changes the path every GCC-aware header takes, in every program on the ladder. So it is planned as its own PR, gated on the whole real-world ladder.

**AArch64 timing.** Phase 4c also gives the first kernel table for AArch64, on bling, a Cortex-X925:
- **Before phase 4c:** ctk-c 1.149 times clang, ours 1.072.
- **After:** ctk-c 1.058, ours 1.049.

## 5. The bug the combined gate found

**The rule being followed.** Each agent ran only targeted suites, and the coordinator ran the one full gate on the combined branch. That rule was adopted this phase, after the agents' first per-branch full gates kept uu and bling busy for hours.

**The first combined gate failed 2 of its 42 suites,** in apps/c's resumable-decoder test and in liblzma's `lzma_decode`:

```
lzma_decode: no register left for a value that cannot be spilled (%19920)
```

**Bisection by branch.** Running the failing test in each worktree showed the RV32 rematerialization branch failed on its own; the vectorize and inline branches passed.

**The cause.** A rematerialized value gets a copy before each use, and that copy is marked as never to be spilled again. When the use is a jump that passes the value to a block parameter, the copy lives up to the jump.

The allocator has a mechanism, `relieve`, for exactly this crowding: a jump that passes more spilled values than there are registers. `relieve` spills the parameters the values go to, moves their stores up, and frees the registers.

But `relieve` recognises only reloads, values that came from a spill slot. A rematerialized copy is not a reload, so `relieve` could do nothing, and the allocator stopped with the error above.

**The fix (92b3a67).** A value that any jump passes to a block parameter is not rematerialized; it is spilled as before. Every other use still gets the cheaper treatment.

**Why the RV32 branch's checks missed it.** The RV32 agent's targeted list was spec, bench, Doom, the backend tests and the apps/wasm tests. It left out `test/apps/c` and the xz round trip, the two suites containing the one shape of function that reaches this path.

**The lesson about testing.** Narrowing the agents' testing is right only if someone runs the full gate before merging, which is what happened here. The incident also shows what a planner (CTK-029) should know: an allocator change should bring in the suites that exercise the allocator's special cases.

The second gate, on the fixed tree: `gate affected: PASS: 42 jobs on uu, bling, 102 records, 435139 passed, 9315 skipped; 25 min 38 s`.

## 6. MicroPython: a measured regression

**Measurement.** MicroPython was timed on uu under `tools/uu/timed.sh`, 5 rounds each, main against the combined tree. uu's load average was about 1, and clang's cells moved by 0.4%.

| workload | clang (main / 4c) | ctk-c main | ctk-c 4c | change |
|---|--:|--:|--:|--:|
| micropython | 1,985 / 1,978 ms | 3,948 ms | 4,059 ms | +2.8% |
| micropython-nothrow | 702 / 706 ms | 1,016 ms | 1,043 ms | +2.7% |

**Status.** The regression is real and small. It is not explained, and it is recorded in the PR as a follow-up.

**Where the evidence points.** The vectorize branch alone showed it, so the vectorizer is the more likely cause:
- vectorize branch: 3,937 → 4,087 ms;
- RV32 branch alone: about +3% in its own run on a busier uu.

**Leading hypothesis:** an interpreter's many short loops with run-time counts now pay a length test on every entry.

**Testing it** needs two builds of the same tree, because ctk-c has no flag to switch the vectorizer off for one program. Such a flag would be a useful addition.

## 7. Evidence

- **The gate on the final tree,** quoted in §5.
- **Csmith, natively against gcc, on each part's final tree:**

  | part | programs that agreed |
  |---|--:|
  | vectorize | 380 |
  | rematerialization | 337 |
  | inline / AArch64 | 253 |

  0 differed and 0 crashed in every campaign. The few timeouts also time out with the change off.
- **Package tests:** mid 63, backend 12, apps/wasm 266, apps/c 221 in both modes.
- **Timing records:** `ttmp/2026/12/06/CTK-015--…/various/mid4c-timing/`, starting from `before-after.md`. The MicroPython runs are `p4c-mpy-main-bench.md` and `p4c-mpy-p4c-combined.md`.

## 8. What is next

- **Defining `__GNUC__` in ctk-c,** gated on the whole ladder. This is the largest single gain left for real-world C.
- **MicroPython's +2.8%.** First a switch to disable the vectorizer per program, then an A/B.
- **jacobi2d's remaining 1.14.** clang uses a `shufpd` recurrence.
- **Loops that mix element sizes** still count elements; they could count in the smallest size.
- **An extra move per byte-sum iteration.** The register allocator copies the vector accumulator once per iteration in byte sums: a phi-coalescing issue.

## Sources

- PR #27: https://github.com/go-go-golems/compiler-toolkit/pull/27
- Design doc: `ttmp/2026/12/06/CTK-015--…/design-doc/02-phase-4c-…md`
- Diaries: `ttmp/2026/12/06/CTK-015--…/log/09-diary-phase-4c-vectorization.md`, `09-diary-phase-4c-rv32-rematerialization.md`, `09-diary-phase4c-inline-a64.md`
- Code:
  - `packages/mid/src/opt/vectorize.ts` and `opt/inline.ts`
  - `packages/backend/src/common/regalloc.ts` (`rematerializable`, `rematNode`, `relieve`)
  - `packages/backend/src/rv32/statbase.ts`
