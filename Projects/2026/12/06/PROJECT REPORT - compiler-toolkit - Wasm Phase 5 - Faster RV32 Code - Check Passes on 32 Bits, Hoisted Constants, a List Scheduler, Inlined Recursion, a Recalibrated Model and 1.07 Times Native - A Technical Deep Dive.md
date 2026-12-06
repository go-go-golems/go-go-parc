---
title: "Wasm phase 5: faster RV32 code on the ESP32-P4 — phase 3's check passes on 32 bits, constants out of loops, a list scheduler, inlined recursion, shrink-wrapping, a recalibrated cycle model, and 1.07 times native"
aliases:
  - CTK-006 phase 5
  - CTK-007 R4
  - apps/wasm RV32 code quality
tags: [project, compilers, webassembly, risc-v, rv32, esp32-p4, optimization, bounds-checks, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-007/rv32-r4
package: "@go-go-golems/ctk-wasm (private, apps/wasm)"
tickets: [CTK-006, CTK-007]
code_revisions: [1b42854, 17c7381, 5549b85, 437cb38, 9127789, 968d28e, d6e5397, 9223b7d, 38fcf00, 366bce6, 076053c]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive]]"
---

# Wasm phase 5: faster RV32 code on the ESP32-P4

Ticket CTK-006 builds a WebAssembly compiler on `@go-go-golems/compiler-toolkit`. In [[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive|phase 4]] the compiler gained a second backend. It compiles WebAssembly to 32-bit RISC-V machine code and runs it on the ESP32-P4 microcontroller inside a PicoCalc handheld. On the board, that code took 1.25 times as long as native code compiled by gcc `-O2`. This is the geometric mean over thirteen benchmarks; WAMR's ahead-of-time compiler took 1.60 times as long. This report covers phase 5, which is CTK-007's sub-phase R4, and which made the backend's code faster. Our code now takes 1.07 times native's time on the board. That is 0.855 of R3's cycles and 0.67 of WAMR AOT's. Ours is at or below WAMR AOT on each of the thirteen benchmarks.

The phase consists of seven changes to the emitted code and one change to the instrument that judges them:

- [[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|Phase 3's]] passes on the WebAssembly IR now run in the RV32 pipeline. These are bounds-check merging, removal and loop versioning, and loop unrolling. One rule of the shared range analysis changed to make them work.
- Large constants move out of loops that make no calls.
- Accesses at constant addresses use the memory base register directly.
- A list scheduler separates loads and multiplies from the instructions that use their results.
- Small calls and one level of direct recursion are inlined.
- Functions build their stack frame only on the paths that need it.
- Stores of zero use the zero register.

The change to the instrument recalibrates the P4 cycle model's costs for double-precision arithmetic, using costs measured on the board. Each change was measured on the cycle model before the board ran it, and the board then confirmed the changes in three groups.

This report continues the phase 4 report and does not repeat its explanations of the target, the legalization of 64-bit and double-precision values, `packages/rv32`, the backend or the runtime. "Phase 4, §6.4" refers to a section of that report, and "phase 3, §5" to a section of the phase 3 report.

- Section 1 places the phase, and section 2 describes how each change was judged.
- Sections 3 to 9 take the changes in the order they were made.
- Section 10 covers the recalibration of the cycle model, and section 11 compares the model's predictions with the board.
- Section 12 gives the results.
- Sections 13 and 14 cover what remains and what the phase means for the toolkit.

> [!summary]
> - **Phase 3's passes, written for x86-64, run on RV32 after one change to the range analysis.** clang compiles many array loops as a negative index that counts up to 0 and is added to the array's end address, so every address computation wraps modulo 2³². The analysis now accepts a sum in which every value wraps, which is exact. Loop versioning accepts it per item of a merged check. crc32's inner loop now runs without checks. On the model, the passes and address folding together bring sha256 to 0.79 of its cycles.
> - **On RV32, a constant folded into an address needs no proof; the check is where the work lies.** RV32 address arithmetic wraps modulo 2³² exactly as `i32.add` does, so `x + c` folds into a load's 12-bit immediate unconditionally. The merged check's fast test compares the index with `memsize − 7` minus a constant. That subtraction cannot wrap, because the constant is at most the memory's declared minimum size.
> - **Four backend changes remove the overheads that R3's listings showed.** Large constants leave loops without calls, constant addresses become `off(s11)`, and zeros are stored from `x0`. A list scheduler fills load-use and mul-use slots without changing instruction counts. xorshift64 goes from 1.14 to 0.97 times native and is now faster than WAMR AOT.
> - **Inlining one level of recursion and shrink-wrapping take fib from 1.23 to 0.84 times native.** gcc `-O2` also inlined fib's recursion into itself, more deeply. Our code retires 0.83 of its instructions.
> - **The cycle model now charges the ROM's measured cost for each `f64` helper call.** Its mean error on the four `f64` benchmarks falls from 87.9 % to 5.4 %. Over all thirteen benchmarks the mean error is 3.8 %; this mean includes nbody at −13.6 % and sieve at −11.4 %.
> - **The model predicted the board's geometric mean to within 0.003: 0.890 against 0.887, then 0.857 against 0.856.** The agreement is partly cancellation, because the per-benchmark predictions differed from the board by up to 9.8 %.

## 1. Where phase 5 sits

R3 was the last sub-phase of phase 4, and it met CTK-007's three exit criteria (phase 4, §1):

- the spec suite passes on the host emulator and on the board;
- every benchmark runs on the board with the right checksum;
- our geometric mean is below WAMR AOT's.

R4's criterion was the same, so R4 worked on the margin. Its diary (CTK-007 `log/07-diary-rv32-quality.md`, Step 1) records its assignment, ordered by expected gain:

1. merge phase 3 and validate it on every engine;
2. run phase 3's check passes in the RV32 pipeline;
3. fold constant offsets into the 12-bit immediates of loads and stores;
4. fix xorshift64;
5. attack the largest remaining gaps to native;
6. try the P4's push/pop instructions (Zcmp) and hardware loops, if they measure no slower;
7. measure the cost of the `f64` helpers on the board and give the cycle model those costs;
8. finish with a board table of native, WAMR AOT, R3 and R4.

The work ran overnight, on a board that other agents shared and that nobody could power-cycle. So every session took the board's lease, flashed only the application partition, and never overrode a chip-revision check.

One agent did the work, in the worktree `compiler-toolkit-wt/rv32-r4` on branch `ctk-007/rv32-r4`. The branch started from `ctk-007/rv32-board` at `b7e566e`. Its diary has twelve steps, from the merge at about 01:40 to the end of the third board session at 03:10 on 2026-12-06.

The R3 branch had no `apps/wasm/src/opt/` directory, so no phase 3 pass had run on RV32 (phase 4, §1). R4 began by merging `ctk-006/wasm`, the branch that holds phase 3, into its own branch (`1b42854`). The only conflict was in the spec runner's command line, where both sides had added flags.

The merge alone changed our RV32 code. On the cycle model, R3's thirteen benchmarks took 0.992 of their former cycles, with fannkuch at 0.960, quicksort at 0.975 and sha256 at 0.977. The images of fib, sieve, crc32 and xorshift64 stayed byte-identical. R4's diary attributes the change to phase 3's changes to the shared allocator's spill slots and to the placement of copies on edges (phase 3, §8 and §9).

The commits of the phase:

| Commit | Change | Main files |
|---|---|---|
| `1b42854` | merge of `ctk-006/wasm` (phase 3, main's newer toolkit) | — |
| `17c7381` | phase 3's IR passes in the RV32 pipeline; checks with items; `inbounds`; address folding | `rv32/prepare.ts`, `backend/rv32/{select,emit,ir}.ts` |
| `5549b85` | ranges and loop versioning accept sums that all wrap (shared with x86-64) | `opt/ranges.ts`, `opt/checks.ts` |
| `437cb38` | constants that need `lui` move out of call-free loops | `rv32/hoist.ts` |
| `9127789` | accesses at constant addresses as `off(s11)` | `backend/rv32/{select,emit,ir}.ts` |
| `968d28e` | a local list scheduler before register allocation | `backend/rv32/sched.ts` |
| `d6e5397` | inlining of small calls and of one level of direct recursion | `rv32/inline.ts` |
| `9223b7d` | shrink-wrapping, with return blocks copied per path | `backend/rv32/emit.ts`, `rv32/retdup.ts` |
| `38fcf00` | the cycle model's `f64` helpers at the board's measured cost | `backend/rv32/rom-f64.ts`, scripts 81 and 83 |
| `366bce6` | stores of the constant 0 store `x0` | `backend/rv32/{select,emit,ir}.ts` |

All paths are under `apps/wasm/src/`. R4's own commits touch only `apps/wasm` and the ticket; none of them changes `packages/toolkit` or `packages/rv32`.

After R4, `compileRv32Image` runs these stages:

```mermaid
flowchart TD
  A[".wasm: decode, validate, translate to the wasm IR"] --> B["inline: small calls, one level of direct recursion"]
  B --> C["retdup: small return blocks copied per incoming edge"]
  C --> D["unroll: counted loops of one block (phase 3)"]
  D --> E["boundsChecks: a mem.check before every access"]
  E --> F["checkOpt: merge, dominated, version loops, dominated (phase 3)"]
  F --> G["legalize: i64 pairs, f64 helpers, f32, division, bit counts"]
  G --> H["hoist: large constants out of call-free loops"]
  H --> I["select: address folding, off(s11), stores from x0"]
  I --> J["schedule: loads and multiplies apart from their uses"]
  J --> K["split edges, allocate registers, emit with shrink-wrapping, assemble"]
  style B fill:#e8f0ff
  style C fill:#e8f0ff
  style F fill:#e8f0ff
  style H fill:#e8f0ff
  style J fill:#e8f0ff
```

Each stage's position has a reason:

- Inlining and the copying of return blocks come first, so the code they copy then receives bounds checks, merging and versioning like any other code.
- Unrolling precedes the bounds checks, as in phase 3.
- Constant hoisting runs after legalization, because only there has a 64-bit constant become the two 32-bit constants that the machine materializes.
- Scheduling runs on the machine IR after selection, when the instructions exist. It runs before register allocation, so the allocator sees the new order.
- Shrink-wrapping is a decision of the emitter, because the emitter places the prologue.

## 2. How each change was judged

### 2.1 The cycle model at an eighth of the count

The P4 cycle model of `packages/rv32` (phase 4, §5.5) executes an image instruction by instruction. It charges cycles for instruction fetch, operand interlocks, data accesses through simulated caches, and branch prediction. The model is deterministic, so its measurements do not depend on the host being quiet.

R4's script `81-model-bench.ts` runs the thirteen benchmarks on the model at an eighth of the P4 argument `n`, except binary_trees and sieve, which run at `n = 1` regardless. It runs in three worker processes and takes about 85 seconds. Each run is saved as JSON in the ticket's `various/r4-model/`, and `82-model-compare.ts` divides one run by another, per benchmark. The script can write the images first and run them later (`--emit-img`, then `--img-dir`), so the source tree is free for the next edit while a model run is going.

The baseline is R3's thirteen images run at `n / 8` (`00-r3.json`). R3's model numbers at the full `n` are not comparable with these runs. Each step was compared with the step before it.

### 2.2 The gates

`scripts/80-gates.sh` runs the root `npm test` and then five spec engines, one after another:

- the reference interpreter;
- the x86-64 backend, in its default build and in its checked build;
- the legalized RV32 IR, on the interpreter;
- the RV32 machine code, on the emulator.

After every change, each engine passed both suites: 18,830 assertions of version 1 and 27,343 of version 2, with none failing. The gates are quick enough to run after every step; for the merge they ran from 01:44 to 01:47. For the change to the shared `opt/` directory, R4 also rebuilt the x86-64 benchmarks and compared their checksums in both builds.

### 2.3 The board, in groups

A board session flashes a firmware, which takes time and wears the flash, so R4 confirmed its changes in three groups rather than one at a time. Each session did the following:

1. build the firmware with the runtime (`72-r3-firmware.sh engines`);
2. take the board's lease and flash the application partition;
3. check the firmware's version string with `p4.ts info`;
4. compile the thirteen images from the same source tree;
5. run `p4.ts ours-suite`, which, for each benchmark, makes one untimed warm-up call of `bench_run(n)` at the P4 `n`, then five timed calls, and reports the median of the five.

Each session held the lease for about three to five minutes.

| Session | Compiler at | Changes it confirmed | Lease |
|---|---|---|---|
| 1 | `968d28e` | the merge and sections 3 to 6 | 02:31:15–02:34:14 |
| 2 | `9223b7d` | sections 7 and 8 | 02:53:34–02:58:08 |
| 3 | `366bce6` | section 9 | 03:08:08–03:10:53 |

One tool problem recurred in every session. `ours-suite` writes its results to a file named by the current date. That date was also R3's, so each session overwrote R3's committed results file. R4 copied each session's file into `various/r4-board/` and restored R3's with `git checkout`. The coordinator later recorded that the tool should not overwrite.

### 2.4 The effect of each step on the model

The table below divides each saved model run by the run before it (CTK-006 `scripts/16-r4-model-steps.py`). It also serves as a map of sections 3 to 9.

| Step | Cycles (geomean of 13) | Instructions (geomean) | Benchmarks whose cycles changed by more than 0.5 % |
|---|--:|--:|---|
| merge of phase 3 | 0.992 | 0.995 | fannkuch 0.960, sha256 0.977, quicksort 0.975 |
| phase 3's passes, folding, sums that all wrap (§3) | 0.955 | 0.949 | sha256 0.787, crc32 0.868, fannkuch 0.935, chacha20 0.952, quicksort 0.971, binary_trees 0.975, matmul 0.984, jacobi2d 0.987, sieve 0.989 |
| constants out of call-free loops (§4) | 0.968 | 0.966 | crc32 0.751, xorshift64 0.902, quicksort 0.983, sha256 0.987, chacha20 0.994 |
| constant addresses as `off(s11)` (§5) | 0.982 | 0.979 | fannkuch 0.847, binary_trees 0.930 |
| list scheduler (§6) | 0.988 | 1.000 | xorshift64 0.946, sha256 0.956, crc32 0.959 |
| inlining (§7) | 0.973 | 0.973 | fib 0.758, binary_trees 0.921 |
| shrink-wrapping (§8) | 0.989 | 0.989 | fib 0.870 |
| stores of 0 from `x0` (§9) | 0.997 | 0.990 | binary_trees 0.980, sieve 0.986 |
| **all of R4 against R3** | **0.855** | | |

These runs use the model as it was before section 10's recalibration, with the toolchain's soft-float routines for `f64`. For the four `f64` benchmarks (matmul, nbody, mandelbrot and jacobi2d), their numbers therefore understate what the board gains; section 10 explains why.

## 3. Phase 3's passes on 32 bits

### 3.1 What the passes do

Phase 3 added passes on the WebAssembly IR, the SSA form that the front end produces, together with a range analysis that they rely on. They were written for x86-64, but phase 3 placed them on the IR so that the RV32 backend could use them. In brief (phase 3, §4, §5, §11):

- **Unrolling** (`opt/unroll.ts`). Consider a loop of one block whose trip count is known exactly and is at least 16. Unrolling makes it run 8, 4 or 2 copies of its body per iteration. The exit tests of all copies but the last are dropped; this is exact only because the trip count is a multiple of the unrolling factor.
- **Merging checks** (`merge-checks`). Consider the checks of one base address within a block, up to a barrier, which is a store, a call, or anything else with an effect other than a read. They become one check `mem.checks(base) {items}`. Each item is a pair of a constant `c` and an end `e`, and stands for the condition `u32(base + c) + e ≤ memsize`. The merged check traps at the place of its first member. This is exact, because only reads lie between the members.
- **Removing dominated checks** (`dominated-checks`). Block A **dominates** block B when every path from the function's entry to B passes through A, so a check in A that passed still holds whenever B runs. Suppose a check of `(base, c₀)` with end `E₀` has passed, and a later check tests `(base, c)` with end `e`. The earlier check implies the later one when `c₀ ≤ c` and `(c − c₀) + e ≤ E₀`, and the later check is then erased.
- **Loop versioning** (`version-loops`). The pass copies an innermost loop and places a test in its **preheader**, the single block outside the loop from which the loop is entered. The test, `mem.inbounds(base, n)`, asks whether `u32(base) + n ≤ memsize`, where `n` bounds every access of every iteration. If the test passes, execution runs a copy of the loop without checks. If it fails, the original loop runs with all its checks and traps exactly where it would have trapped.
- **The range analysis** (`opt/ranges.ts`). For each `i32` value, it computes an unsigned interval `[lo, hi]` that contains every value the value takes. It recognizes **induction variables**, the loop counters that change by a constant step per iteration, and their trip counts. Versioning needs the analysis to bound the part of an address that varies in the loop.

### 3.2 Why the passes matter more on RV32

On x86-64, the default build has no bounds checks at all. It relies on a guard region, 8 GiB of reserved address space around each memory in which any out-of-bounds access faults. Phase 3's check passes therefore served only the checked build, where they reduced the geometric mean from 1.52 to 1.17 times native.

The P4 has a 32-bit address space and no virtual memory for its internal RAM, so it cannot have a guard region (phase 4, §2.1). R3 therefore checked every access with an explicit compare, `bgeu x, s10, slow`, where `s10` holds the memory size minus 7 (phase 4, §6.4). The RV32 build is a checked build, and it is the only build. In R3's crc32 loop, four of the 36 instructions per two bytes were checks. In sieve's `memset`, which clang unrolls by eight, there were eight checks per iteration (phase 4, §6.9). On RV32, the passes therefore act on every benchmark.

### 3.3 Where the passes run, and what checks them

The new file `apps/wasm/src/rv32/prepare.ts` runs the passes on the translated module, in the order of section 1's diagram. Two callers share it:

- `compileRv32Image`, which produces images;
- the legalization engine behind `npm run spec:rv32`, which runs the legalized module on the IR interpreter.

So for every spec assertion, the interpreter executes exactly the IR that selection starts from. The option `--no-opt` turns the passes off in all three RV32 engines.

R3's selector carried a safety net: an access with no covering `mem.check` in the same block was a compile error (phase 4, §4.7), so a missing check could not go unnoticed. The passes break that net by design. A dominated check is erased because a check in another block covers it, and the copy of a versioned loop has no checks at all. R4 therefore keeps the net only when the check optimization is off.

With the optimization on, the interpreter's strict mode takes the net's place. In strict mode, an out-of-bounds access that no check covered is an error in the test run, not a trap. R4 tested that the replacement is sensitive: a scratch script dropped every check after the passes, and the spec script `memory_trap` then failed with `out-of-bounds access at 65533 (4 bytes) that no mem.check covered`.

### 3.4 Checks with items, tested in 32 bits

Selection maps the IR's `mem.check` and `mem.checks` to one machine op, `memcheck(x) {items: [[c, end], …], min}`. The op traps unless `u32(x + c) + end ≤ memsize` holds for every item; `min` is the memory's declared minimum size in bytes. A single check is the case of one item with `c = 0`. The IR's `mem.inbounds(x) {end}` becomes the machine op `inbounds`, which produces 1 when `u32(x) + end ≤ memsize` and 0 otherwise.

Let `K = max(c + end)` over the items. If `u32(x) + K ≤ memsize`, every item holds. To see this, note that a memory is at most 2³² bytes, so `u32(x) + c + end ≤ 2³²` for each item. Therefore `x + c` does not wrap, and `u32(x + c) + end ≤ u32(x) + K ≤ memsize`.

The emitter turns this implication into a **fast test**, whose form depends on `K`:

| `K` | Fast test | Instructions |
|---|---|--:|
| `K ≤ 8` | `bgeu x, s10, slow` | 1 |
| `8 < K ≤ 2056` and `K ≤ min` | `addi t6, s10, -(K-8)`; `bgeu x, t6, slow` | 2 |
| `2056 < K ≤ min` | `li t6, K-8`; `sub t6, s10, t6`; `bgeu x, t6, slow` | 3–4 |
| `K > min`, one item at offset 0 | R3's exact check, in line (phase 4, §6.4) | 5 |
| `K > min`, several items | `lw t6, memsize(s9)`; `li t5, K`; `bltu t6, t5, slow`; `sub t6, t6, t5`; `bltu t6, x, slow` | 5–6 |

The middle rows rest on one fact. `s10` holds `memsize − 7`. When `K` is at most the declared minimum, `memsize ≥ min ≥ K`. So `s10 − (K − 8) = memsize − K + 1 ≥ 1`, the subtraction cannot wrap, and `x <u memsize − K + 1` holds exactly when `u32(x) + K ≤ memsize`. A memory never shrinks below its declared minimum, so the fact holds for the whole run.

Phase 3's report had noted that its x86-64 fast test computes `u32(base) + max(c + end)` in a 64-bit register, where the sum cannot wrap. It inferred that a 32-bit target would need its own formulation, such as a comparison against `memsize − end` with a guard (phase 3, §15). R4's formulation needs no guard: it subtracts from the limit a constant that cannot wrap, instead of adding to the address a constant that might wrap.

When the fast test fails, the code jumps to a cold block at the end of the function. The cold block tests each item exactly, with the 32-bit wrapping of `x + c` that WebAssembly specifies, and jumps back if all items pass:

```asm
lw    t6, 4(s9)          ; memsize
li    t5, end
bltu  t6, t5, trap       ; memsize < end
sub   t6, t6, t5         ; memsize - end
addi  t5, x, c           ; u32(x + c), wrapping as i32.add does (lui, addi, add for a large c)
bltu  t6, t5, trap       ; u32(x + c) > memsize - end
```

Formulating the fast test in terms of `K` also shortens some single checks. R3 tested an access at offset `k` with `addi t6, s10, -k; bgeu`, which tests `u32(x) + k + 8 ≤ memsize`; that is more than a 4-byte access at offset 4 needs. With `K = 4 + 4 = 8`, R4 emits a single `bgeu x, s10`. Section 9 shows the difference in binary_trees' store of a node's right child.

### 3.5 Constants folded into addresses, without a range proof

clang computes the constant part of an address with an `i32.add` before the access, `x + 1072` for example. On x86-64, folding that constant into the memory operand's displacement required phase 3's range analysis (phase 3, §6). x86-64 forms the address in 64 bits, where `x + 1072` does not wrap, while WebAssembly's `i32.add` wraps modulo 2³².

On RV32, the host address is `s11 + u32(x + c) + off`, computed in 32-bit registers. `s11 + x + c + off` is the same 32-bit number, because both expressions are reduced modulo 2³², the width of the address. The fold is therefore exact for the access itself, without any range information. Phase 3's report had inferred this as well (phase 3, §15).

The check needs no proof either. A check of `x + c` with end `e` becomes the item `(c, e)` on the base `x`, which states the same condition, `u32(x + c) + e ≤ memsize`. Selection (`select.ts`, `accessAddr` and `memcheck`) folds the constant into the 12-bit immediate of the load or store when `c + off` fits, and into the check's items.

The first version of this change made crc32 1.6 times slower on the model. The listings showed two causes, and each became a rule:

- **Fold only when the add dies** (`foldable`). In binary_trees, the address `s2 + 1040` is also the function's return value. Folding 1040 into two stores' checks left the add alive and added an `addi t6, s10, -k` to each check. The result was more instructions, not fewer.
- **Fold into a check only when its fast test stays short** (`quick`). In crc32, folding `x + 0x4400` into a check made `K = 0x4401`, beyond the two-instruction fast test. The check became the exact test of five or more instructions, with a load of `memsize`, instead of a `bgeu` on the address that the access computes anyway.

R4 also added the three-instruction form for large `K` from the table above, which needs no load. The following table gives the model's results for the first version and its variants, each divided by the merge's cycles (CTK-007 diary 07, Step 3):

| Benchmark | first version | without unrolling | without check optimization | without folding | with the folding rules | final (§3.6) |
|---|--:|--:|--:|--:|--:|--:|
| sha256 | 0.793 | 0.911 | 0.882 | 0.827 | 0.788 | 0.787 |
| chacha20 | 0.991 | 0.990 | 1.023 | 0.984 | 0.977 | 0.952 |
| crc32 | 1.612 | 1.515 | 2.232 | 1.608 | 1.554 | 0.868 |
| quicksort | 1.098 | 1.082 | 1.144 | 1.000 | 0.976 | 0.971 |
| binary_trees | 1.043 | 1.042 | 1.043 | 0.975 | 0.975 | 0.975 |
| fannkuch | 0.935 | 0.935 | 1.000 | 0.935 | 0.935 | 0.935 |
| **geomean (13)** | 1.020 | 1.026 | 1.072 | 1.012 | 1.001 | **0.955** |

The table holds two lessons:

- Folding is a gain only when the add dies and the check stays short. With the two rules, folding is worth about 5 % on sha256: 0.788 with folding, 0.827 without it.
- Even with the rules, crc32 stayed 1.55 times slower than before the passes. Section 3.6 explains why.

### 3.6 clang's negative-index loops: sums that all wrap

clang compiles a loop such as `for (i = 0; i < N; i++) … a[i]` into a loop that counts a negative index up to 0 and adds it to the address of the array's end. crc32's buffer of 16 KiB lies at linear address `0x400`, so its end is `0x4400`. clang's loop is unrolled by two: it counts `i` from −16384 up to 0 in steps of 2 and reads the bytes at `i + 0x4400` and `i + 0x4401` (phase 4, §6.4).

The range analysis reads every `i32` as an unsigned 32-bit number. Read that way, `i` lies in `[0xffffc000, 0xfffffffe]`, and every sum `i + 0x4400` is at least 2³² and wraps. Before R4, the analysis returned no range for an add that might wrap, with one special case for adding a negative constant. So the loop was versioned, but the buffer's checks stayed in the copy, because their addresses had no range.

R4's new rule in `ranges.ts` covers the sum of two intervals `x = [x.lo, x.hi]` and `y = [y.lo, y.hi]` of unsigned 32-bit values:

1. If `x.hi + y.hi < 2³²`, no sum wraps, and the range is `[x.lo + y.lo, x.hi + y.hi]`, as before.
2. If `x.lo + y.lo ≥ 2³²`, every sum wraps, and the range is `[x.lo + y.lo − 2³², x.hi + y.hi − 2³²]`.
3. Otherwise, some sums wrap and some do not, and the range is unknown.

**Why case 2 is exact.** Take any true sum `s = a + b` with `a ∈ x` and `b ∈ y`. It satisfies `2³² ≤ x.lo + y.lo ≤ s ≤ x.hi + y.hi ≤ 2·(2³² − 1) < 2³³`. A number in `[2³², 2³³)` reduced modulo 2³² is that number minus 2³²; it wraps exactly once. So every value that `i32.add` produces is `s − 2³²`. The map `s ↦ s − 2³²` is a translation: it preserves order, and it carries the interval of true sums onto `[x.lo + y.lo − 2³², x.hi + y.hi − 2³²]`, which lies within `[0, 2³² − 2]`. The result is case 1's interval arithmetic, shifted, with no loss of precision.

In case 3 the values form two pieces, `[x.lo + y.lo, 2³² − 1]` and `[0, x.hi + y.hi − 2³²]`. The smallest single interval that contains both is, in the worst case, all of `[0, 2³² − 1]`. The analysis therefore reports "unknown" rather than an interval that would claim too little. The new rule generalizes the old special case: adding a negative constant `k ≥ 2³¹` to a range whose `lo ≥ 2³² − k` is an instance of case 2.

The range fix alone did not help crc32, and the reason shows how the passes interact. Merging runs before versioning. By the time `version-loops` saw crc32's loop, its two buffer checks were already one check of the bare index, `mem.checks %101, [17408+1 17409+1]` in the IR printer's notation: items `(17408, 1)` and `(17409, 1)`, where 17408 is `0x4400`. `versionOne` computed the bound `n` as the top of `i`'s range plus `max(c + end)`, without wrapping. That sum is about 2³², so the pass gave up.

R4 changed `versionOne`, and the matching function `decompose`, to apply the same three cases per item. (`decompose` splits an address into a loop-invariant base and a part that varies in the loop.) Consider a varying part `p ∈ [d.lo, d.hi]` and an item `(c, e)`:

- If `d.lo + c ≥ 2³²`, every `p + c` wraps, and the item contributes `d.hi + c − 2³² + e` to `n`.
- If `d.hi + c < 2³²`, no `p + c` wraps, and the item contributes `d.hi + c + e`.
- If only some wrap, `n` is infinite, and the loop is not versioned.

**Why versioning stays exact.** The preheader tests `u32(base) + n ≤ memsize`, and `memsize ≤ 2³²`. Let `w = 2³²` if all of an item's sums wrap, and `w = 0` otherwise. For any iteration and any item, the item's wrapped offset `p + c − w` lies in `[0, n − e]`. It is never negative, because `w` is subtracted only when the smallest sum already reaches 2³². So `u32(base) + (p + c − w) + e ≤ u32(base) + n ≤ memsize ≤ 2³²`. The final sum does not wrap. The address that WebAssembly computes, `u32(base + p + c)`, therefore equals `u32(base) + p + c − w`, and the access ends inside memory. When the preheader's test fails, the original loop runs with its checks. The coordinator reviewed both files and found nothing wrong.

For crc32, the numbers are as follows:

- The buffer's items, `c = 17408` and `c = 17409` on `i ∈ [0xffffc000, 0xfffffffe]`, both wrap. They give `n = 17407` and `n = 17408`.
- The table lookups compute `((crc ^ byte) & 255) · 4 + 0x4400`. The analysis bounds this range directly as `[0x4400, 0x47fc]`, so with 4-byte loads, `n = 0x4800`.
- Every address in the loop has the constant 0 as its loop-invariant base, so the preheader tests `0 + 0x4800 ≤ memsize`.

The test case `neg` in `test/checks.test.ts` covers this pattern. It is a loop from −64 up to 0 that loads at `i + 1028` and stores at `i + 1024`. The test asserts that the two checks merge and that the loop is versioned.

The change is in the shared `opt/` directory, so x86-64's checked build now versions these loops too. Its benchmark checksums agree in both builds; its timing was not measured in R4.

### 3.7 crc32 after the passes

The listing below is the crc32 loop that the board ran at the end of R4 (`crc32.img` at 366bce6, disassembled with CTK-006 `scripts/12-rv32-image-disasm.py`). As in phase 4, compressed instructions are shown in their expanded forms, and the comments are mine.

```asm
420005c6  lui   a5,0x4           ; 0x4401, built once, before the loop nest (§4)
420005c8  addi  a5,a5,1025
420005cc  lui   a6,0x4           ; 0x4400, shared by the buffer and the table
420005ce  addi  a6,a6,1024
420005d2  lui   a4,0xffffc       ; the first i: -16384
420005d4  li    a3,0             ; outer loop (one pass over the buffer): inbounds(0, 0x4800)
420005d6  lw    t6,4(s9)         ;   memsize
420005da  lui   t5,0x5
420005dc  addi  t5,t5,-2048      ;   0x4800, the largest end of any access in the loop
420005e0  bltu  t6,t5,420005f2   ;   memsize < 0x4800: the result is 0
420005e4  sub   t6,t6,t5
420005e8  sltu  t6,t6,a3
420005ec  xori  a3,t6,1          ;   1 when 0 + 0x4800 <= memsize
420005f0  j     420005f4
420005f2  li    a3,0
420005f4  bnez  a3,42000930      ; to the copy without checks
        … the original loop, with its checks …
42000930  mv    a3,a4            ; the copy: i = -16384
42000932  add   a7,a3,a5         ; the byte at 0x4401 + i
42000936  add   t6,s11,a7
4200093a  lbu   t1,0(t6)
4200093e  add   a7,a3,a6         ; the byte at 0x4400 + i
42000942  add   t6,s11,a7
42000946  lbu   t0,0(t6)
4200094a  srli  a7,a2,8          ; crc >> 8, between the load and its use (§6)
4200094e  xor   a2,t0,a2
42000952  andi  a2,a2,255
42000956  slli  a2,a2,2
42000958  add   a2,a2,a6         ; the table at 0x4400
4200095a  add   t6,s11,a2
4200095e  lw    a2,0(t6)
42000962  addi  a3,a3,2          ; i += 2, between the load and its use
42000964  xor   t0,a2,a7
42000968  xor   a2,t1,t0
4200096c  andi  a2,a2,255
42000970  slli  a2,a2,2
42000972  add   a2,a2,a6
42000974  add   t6,s11,a2
42000978  lw    a7,0(t6)
4200097c  srli  a2,t0,8
42000980  xor   a2,a7,a2
        … seven more copies of these 23 instructions (phase 3's unrolling by 8) …
42000bc2  bnez  a3,42000932
```

R3's loop had 36 instructions per two bytes (phase 4, §6.4):

- four checks;
- four `lui`/`addi` pairs that rebuilt `0x4400` and `0x4401` on every iteration;
- four host-address adds;
- the index adds;
- the loop branch.

R4's copy has 23 instructions per two bytes. The checks are gone, the constants live in `a5` and `a6`, and the loop branch is paid once per eight copies; each copy still increments `i`. gcc's loop has 20 instructions per two bytes, ten per byte. The remaining difference is in how addresses are formed. For each of its four accesses, our copy adds the array's offset to the index and then adds the memory base (`add a7, a3, a5; add t6, s11, a7`). gcc's loop addresses its arrays through pointers (phase 4, §6.4). The constant `0x4401` does not fit a 12-bit immediate, so section 3.5's folding does not help this loop.

The following property of this code is my observation, not the diary's. The original loop is kept for the case in which the preheader's test fails, but in this module it cannot run. crc32 declares a minimum memory of two pages, 131,072 bytes, which is more than `0x4800`, and a memory never shrinks. Selection drops a check of a constant address that ends inside the declared minimum, but it does not fold an `inbounds` with the constant base 0 in the same way. The unreachable loop is 233 instructions. Together with unrolling, it is why crc32's code grew from 584 bytes in R3 to 4,164 bytes (section 12.4).

### 3.8 What the passes bought

On the model, the passes, folding and the range change together reduced cycles to 0.955 of the merge's in the geometric mean. sha256 fell to 0.787, crc32 to 0.868, fannkuch to 0.935 and chacha20 to 0.952.

Unrolling stays on. Compared with the final version of this step, turning it off costs sha256 15 % (1.152) and crc32 3 % (1.027). For sha256 this repeats phase 3's finding on x86-64. The round loop rotates eight working variables, which costs register copies on every back edge; unrolling the loop by four turns that rotation into renaming between copies.

On the board, session 1 confirmed these passes together with sections 4 to 6. sha256 took 0.732 of R3's cycles and crc32 0.625; section 11 compares those numbers with the model's.

## 4. Large constants out of call-free loops

### 4.1 The problem

A RISC-V immediate field holds 12 bits, a value in `[−2048, 2047]`. A larger constant must be **materialized** with two instructions: `lui` for the upper 20 bits and `addi` for the lower 12. R3's selection materialized every `i32.const` where it stood in the IR, and no pass moved a value out of a loop. So a large constant inside a loop was rebuilt on every iteration (phase 4, §6.9).

The phase 4 report traced xorshift64's loss to WAMR AOT to this (phase 4, §10.5). After legalization, the 64-bit multiplier `0x2545F4914F6CDD1D` is two 32-bit constants. R3's loop rebuilt both halves with `lui`/`addi` in every step: four instructions, which gcc executes once, before the loop. R3's step was three instructions longer than gcc's (39 against 36). It also contained two multiply results used by the very next instruction, each a one-cycle stall. Together, these accounted for the five cycles per step between R3 and gcc: 41.15 against 36.13, measured.

The coordinator relayed this finding to R4 during this step, and R4's own listing of its current image agreed. This section removes the rebuilt constants; section 6 removes the stalls.

### 4.2 The pass

`rv32/hoist.ts` runs on the legalized IR. For every loop that contains no call, it moves two kinds of constant:

- each `i32` constant outside `[−2048, 2047]`;
- each `f32` constant other than +0, which costs a `li` and an `fmv.w.x`.

Each constant moves to the preheader of the outermost call-free loop that contains it. If that loop has no preheader, the pass creates one, with `ensurePreheader` from phase 3's `opt/clone.ts`. The pass makes one value per distinct constant, so the two uses of `0x4400` in crc32 share a register. Constants that fit an immediate stay where they are, because selection folds them into the instruction that uses them.

Moving a constant is always exact. A constant has no operands, so it computes the same value anywhere, and it has no effect, so nothing observes where it is computed.

The restriction to loops without calls is a matter of cost. Across a call, a hoisted value must live either in a callee-saved register, which the function must save and restore, or in a stack slot, which costs a load at each use. Either costs about what the hoist saves. `hoist.ts` lists the ops that count as calls: `call`, `call_indirect`, helper calls, and the runtime calls for `memory.grow`, the bulk-memory ops and the table ops. A missing entry would cost a spill, never correctness.

The pass runs after legalization, because only there has a 64-bit constant become two 32-bit constants. Before legalization, xorshift64's multiplier is a single `i64.const`, which the pass does not consider.

### 4.3 xorshift64 before and after

In R3's loop, the multiplication rebuilt the constants in each of the two steps of clang's unrolled loop. The listing is from R3's `xorshift64.img`; at this point, registers `t3` and `a6` hold the low and high halves of the multiplier.

```asm
420000ba  lui   t3,0x4f6ce       ; C.lo = 0x4f6cdd1d, in every iteration
420000be  addi  t3,t3,-739
420000c2  lui   a6,0x2545f       ; C.hi = 0x2545f491
420000c6  addi  a6,a6,1169
420000ca  mul   a7,a3,a6         ; step 1: x.lo * C.hi
        …
420000e0  lui   t3,0x4f6ce       ; step 2 builds both halves again
420000e4  addi  t3,t3,-739
420000e8  lui   t2,0x2545f
420000ec  addi  t2,t2,1169
420000f0  mul   t2,t0,t2
```

In R4, both halves are built once, before the loop (R4's `xorshift64.img`):

```asm
42000034  lui   a7,0x4f6ce       ; C.lo, in the preheader
42000038  addi  a7,a7,-739
4200003c  lui   a6,0x2545f       ; C.hi
42000040  addi  a6,a6,1169
42000044  j     420001d8         ; into the loop, through the prologue (§8)
42000046  srli  t1,a3,12         ; the loop: two steps, 70 instructions, no constant
        …
42000144  bnez  a4,42000046
```

R3's loop had 78 instructions per two steps, 39 per step. R4's loop has 70, which is 35 per step. That is one fewer than gcc's 36, because clang's unrolling by two halves the loop control.

R4's own code shows the effect of the call-free restriction. fib's `bench_run` mixes each result with `0x9e3779b1`, and its loop still rebuilds that constant with `lui`/`addi` on every iteration, because the loop calls `fib`. The cost is two instructions per call of `fib(27)` or `fib(28)`, which is negligible.

### 4.4 Effect

On the model, this step reduced cycles to 0.968 of the previous step's in the geometric mean:

- crc32: 0.751, because its constants were in the innermost loop, used twice per byte;
- xorshift64: 0.902;
- quicksort: 0.983;
- sha256: 0.987.

## 5. Constant addresses as `off(s11)`

### 5.1 The problem

clang addresses a global variable in linear memory with a constant address: `i32.load offset=1024 (i32.const 0)`. R3 selected this like any other access. It materialized the constant 0 in a register and added it to the memory base: `li a1, 0; add t6, s11, a1; lw a2, 1024(t6)`.

Two benchmarks do this in hot code. In binary_trees, the allocator's bump pointer lives at linear address 1024 and is read and written once per node. fannkuch keeps its permutation arrays at fixed addresses, and its initialization and inner loops access them by constant address.

### 5.2 The change

Two new machine ops, `loadk {ty, off}` and `storek(value) {ty, off}`, address `s11 + off` directly. The emitter's `constRef` produces `off(s11)` when `off` fits in 12 bits. Otherwise, it produces `lui t6, hi; add t6, t6, s11`, followed by the access at the low 12 bits. The fold is exact for section 3.5's reason: `s11 + off` is the address modulo 2³². No check is needed when the access ends inside the declared minimum, a rule R3 already had.

### 5.3 Before and after

binary_trees' allocation of a node, in R3 and in R4:

```asm
; R3 (binary_trees.img, f1)                 ; R4 (binary_trees.img, f1)
42000380  li    a3,0                        42000574  lw    a2,1024(s11)   ; p = bump pointer
42000382  li    a1,0                        42000578  addi  a1,a2,8        ; p + 8
42000384  add   t6,s11,a1                   4200057c  sw    a1,1024(s11)   ; bump pointer = p + 8
42000388  lw    a2,1024(t6)                 42000580  addi  s0,a2,1040     ; the node at 1040 + p
4200038c  addi  a1,a2,8
42000390  add   t6,s11,a3
42000394  sw    a1,1024(t6)
42000398  addi  s0,a2,1040
```

Eight instructions became four. fannkuch's initialization of its permutation array shows the same pattern. For each element, R3 wrote `li a5, 0; … add t6, s11, a5; sw a4, 1048(t6)`, and R4 writes `sw a4, 1048(s11)`.

### 5.4 Effect

On the model: fannkuch 0.847 (its instructions 0.835), binary_trees 0.930, and 0.982 in the geometric mean.

## 6. A local list scheduler

### 6.1 The problem

The P4's cores are in-order and issue one instruction per cycle. When an instruction uses the result of a load or a multiply that immediately precedes it, the core stalls for one cycle. The model charges this as `cpu.loadUse = cpu.mulUse = 1`, calibrated on the board (phase 4, §2.1). Placing an independent instruction between the two fills that cycle.

R3's selection kept the WebAssembly order, which in most loops puts a use right after its load. Examples are crc32's table lookups, the rounds of sha256 and chacha20, and the partial products of a 64-bit multiplication.

### 6.2 The scheduler

**List scheduling** orders a set of instructions by repeatedly choosing, among the instructions whose operands are already computed, the one that best fits the current cycle. `backend/rv32/sched.ts` does this within each block of the machine IR, after selection and before register allocation.

It reorders only **runs** of movable values. A movable value has no effect and no fixed register. Constants, ALU and floating-point operations, conversions, loads and context addresses are movable. Any other value ends a run and keeps its place: a store, a check, a call together with the copies into its argument registers, a select, a block parameter, the terminator.

Within a run, any order that respects operands is exact, because no value in a run writes memory or traps. The barriers keep every load after the check that guards it and before any store that follows it. Nothing moves between a copy into a fixed register and the use of that register.

The schedule is greedy over a simulated clock:

```text
t = 0
ready = values of the run whose operands are outside the run
while ready is not empty:
    pick = the first value in program order with readyAt[v] <= t
    if none: pick = the value with the smallest readyAt (program order breaks ties)
    t = max(t, readyAt[pick])
    done = t + size(pick) - 1 + latency(pick)     ; latency: 2 for a load or a multiply, else 1
    t = t + size(pick)                            ; size: instructions the value emits
    for each user u of pick in the run:
        readyAt[u] = max(readyAt[u], done)
        add u to ready once all its operands in the run are scheduled
```

Without stalls, this reproduces the program order. Values move only to fill a stall, so register pressure stays close to what selection produced.

The sizes matter. A `li` of a large constant is two instructions, and its result comes from the second. So a `li` placed before a load's use does not count as filling the load's slot. A load is also two instructions: `add t6, s11, x` and the access.

### 6.3 xorshift64 before and after

The listing below shows the multiplications of both steps. The left column is from after section 4 and before the scheduler (`out/img-07-loadk/xorshift64.img`, an intermediate image that R4 kept). The right column is from the final image.

```asm
; before scheduling                          ; after scheduling (R4)
mul   t1,a3,a6    ; x.lo * C.hi              mul   t4,a3,a6    ; x.lo * C.hi
mul   t0,a2,a7    ; x.hi * C.lo              mul   t1,a2,a7    ; x.hi * C.lo
add   t4,t1,t0    ; stall: t0 not ready      mul   t0,a3,a7    ; lo(x.lo * C.lo), moved up
mul   t0,a3,a7    ; lo(x.lo * C.lo)          add   s0,t4,t1    ; cross terms; t1 is ready
mulhu t1,a3,a7    ; hi(x.lo * C.lo)          mulhu t1,a3,a7    ; hi(x.lo * C.lo)
add   t1,t1,t4    ; stall                    mul   t4,t2,a6    ; the second step's product, moved up
mul   t4,t2,a6    ; second step              add   t1,t1,s0    ; product.hi; t1 is ready
mul   t3,t3,a7                               mul   t3,t3,a7
add   t3,t3,t4    ; stall                    mul   s0,t2,a7
mul   t4,t2,a7                               add   t4,t4,t3
mulhu t2,t2,a7                               mulhu t2,t2,a7
add   t2,t2,t3    ; stall                    add   t3,s0,a0    ; s0 from two instructions back
```

Both versions of the loop have 70 instructions. CTK-006 `scripts/15-listing-range-stats.py` counts adjacent load-use and mul-use pairs in a listing. It finds four mul-use pairs per iteration before scheduling and none after.

In crc32's check-free copy, the script finds eight load-use pairs per 16 bytes before scheduling (each `lbu` followed by the `xor` that uses it) and none after. Section 3.7's listing shows the `srli` and the `addi` that the scheduler placed in those slots.

In xorshift64, the scheduler needed one more register. `s0` is now used, and it is saved once, outside the loop.

### 6.4 Effect

On the model, the scheduler reduced cycles to 0.988 of the previous step's in the geometric mean, with xorshift64 at 0.946, sha256 at 0.956 and crc32 at 0.959. It changed no instruction count: the geometric mean of the instruction ratios is 1.000.

After this step, crc32 and xorshift64 run at one instruction per cycle on the model, and almost everywhere the remaining stall cycles are small. The model's breakdown of cycles after this step (R4's diary, Step 6) shows what remains:

- **Branches.** Mispredictions are 12 % of quicksort's cycles and 8 % of fannkuch's. Taken branches that miss the branch target buffer are 10 to 11 % of matmul's and mandelbrot's.
- **PSRAM.** Store misses are 84 % of sieve's cycles.
- **Loads used immediately in pointer chasing.** These account for 4.7 % in binary_trees and in quicksort.

The scheduler does not model a barrier that uses the last value of a run, such as a branch on a value that was just loaded.

Session 1 confirmed sections 3 to 6 on the board. xorshift64 took 351.3 million cycles against R3's 411.5, which is 35.13 cycles per step for 35 instructions. That is 0.97 times native and 0.96 times WAMR AOT; R3 had been 1.12 times WAMR AOT. The model had predicted the ratio to R3, 0.854, exactly.

## 7. Inlining small calls and one level of direct recursion

### 7.1 The problem

A call on the P4 costs far more than its `jal` (phase 4, §2.1 and §6.5):

- the callee checks the stack against the context's limit, which takes a load and a branch;
- the callee saves `ra` and the callee-saved registers it uses, and restores them before returning;
- the caller moves arguments and results;
- the return may be mispredicted, which costs about 4 cycles.

In fib and in binary_trees' recursive functions, calls are most of the work, and R3 ran fib at 1.23 and binary_trees at 2.34 times native. **Inlining** replaces a call with a copy of the callee's body. This removes the call's fixed costs and lets the copy be optimized together with the caller.

### 7.2 What gcc did with the same source

fib's C source is the doubly recursive `fib(k) = k < 2 ? k : fib(k − 1) + fib(k − 2)`. When clang produced the `.wasm`, it turned the second call into a loop. The WebAssembly function loops over `j = k, k − 2, …`, adds `fib(j − 1)` to an accumulator, and makes one call per iteration (phase 4, §6.5).

The native object the board ran shows that gcc went further. This is `bench_fib.o`, compiled with `-O2` and linked into the firmware whose ELF the native results identify by the SHA-256 prefix `aca8a15fd`. Its `fib` is 287 instructions with a single call to itself (one `R_RISCV_CALL_PLT fib` relocation). gcc inlined the recursion into itself repeatedly, which produced a nest of loops, one for each inlined level, with the call in the innermost loop. The function:

- saves `ra` and all twelve callee-saved registers in its prologue;
- contains 94 register-to-register moves (`c.mv`);
- stores and reloads 14 caller-saved registers around the remaining call.

R4's diary describes the same object as fib's recursion inlined "several levels with 13 callee-saved registers in play", and binary_trees' `check()` as inlined nine levels deep. I did not read binary_trees' object.

### 7.3 The pass

`rv32/inline.ts` runs first among the passes on the WebAssembly IR. It inlines two kinds of call:

- **Small callees.** A direct call to a function of at most 30 IR values (`MAX_CALLEE`) that does not call itself is replaced by a copy of the callee, at every call site.
- **One level of recursion.** In a function of at most 80 values (`MAX_SELF`) that calls itself, each call to itself is replaced by a copy of the function's body as it was translated. The copies therefore still call the function. Each call of the function then handles two levels of the recursion, and the copies' own calls are not inlined again.

Inlining never makes a function grow beyond 4,000 values (`MAX_CALLER`).

A copy is made as follows:

1. The caller's block is split at the call. The values after the call move to a new block whose parameters are the call's results.
2. The call becomes a jump to the copy of the callee's entry block.
3. Each `ret` in the copy becomes a jump to the new block, with the returned values as arguments.
4. The callee's parameters map to the call's arguments.

The copy runs the callee's values, in the callee's order, on the caller's values. So it computes the same results and traps where the callee would trap. The one observable difference is stack exhaustion. With fewer frames, a runaway recursion traps later, and WebAssembly leaves the depth at which the stack is exhausted to the implementation. The spec suite, including its assertions of stack exhaustion, still passes on the interpreter and on the emulator.

Two details of the implementation were not obvious:

- **Copying a function into itself.** The copy must come from the function's body as it was before any of its calls were rewritten; otherwise it would contain the half-rewritten call. The pass therefore works in two phases. It first makes all copies, from snapshots of the intact bodies, and only then splits the blocks and wires the copies in.
- **Mapping parameters.** The first version mapped the callee's `param` values to the arguments only when it met them among the entry block's values. But they are the function's parameters, not values in a block. So the copy of fib compared the outer `n` (`%25 = i32.lt_u %0, %24`). R4 found this by printing the IR before any test ran, and fixed it by mapping `callee.params`.

The pass lives in `rv32/`, not in `opt/`, so the x86-64 pipeline is unchanged. Raising `MAX_SELF` to 160 would also inline quicksort's recursion, which has 144 values. The model gave 0.999 for 1.1 KB more code, so the limit stayed at 80.

### 7.4 fib after inlining

The recursive function as the board ran it at the end of R4 (`fib.img`, `f1`), with section 8's shrink-wrapping already applied:

```asm
42000054  li    a1,0             ; f1(k): 0 for the base case's sum
42000056  li    a2,2
42000058  bltu  a0,a2,420000b2   ; k < 2: the base case, without a frame (§8)
4200005c  lw    t6,20(s9)        ; the frame, only on the path that calls
42000060  addi  sp,sp,-32
42000062  bltu  sp,t6,420000b6   ; call stack exhausted (trap 9)
42000066  sw    ra,0(sp)
42000068  sw    s0,4(sp)
4200006a  sw    s1,8(sp)
4200006c  sw    s2,12(sp)
4200006e  sw    s3,16(sp)
42000070  li    s0,0             ; acc = 0
42000072  mv    s1,a0            ; j = k
42000074  addi  s3,s1,-1         ; outer loop: the inlined copy computes fib(j - 1)
42000078  li    s2,0
4200007a  li    a0,2
4200007c  bltu  s3,a0,42000092   ;   j - 1 < 2: the copy's base case, in line
42000080  li    s2,0
42000082  addi  a0,s3,-1         ;   the copy's loop: one real call per iteration
42000086  jal   ra,42000054      ;   fib(m - 1)  (c.jal)
42000088  add   s2,s2,a0
4200008a  addi  s3,s3,-2         ;   m -= 2
4200008c  li    a0,1
4200008e  bltu  a0,s3,42000082
42000092  add   a0,s3,s2         ;   the copy's result: fib(j - 1)
42000096  add   s0,s0,a0         ; acc += fib(j - 1)
42000098  addi  s1,s1,-2         ; j -= 2
4200009a  li    a0,1
4200009c  bltu  a0,s1,42000074
420000a0  add   a0,s1,s0         ; fib(k) = acc + j, with j in {0, 1}
420000a4  lw    ra,0(sp)
420000a6  lw    s0,4(sp)
420000a8  lw    s1,8(sp)
420000aa  lw    s2,12(sp)
420000ac  lw    s3,16(sp)
420000ae  addi  sp,sp,32
420000b0  ret
420000b2  add   a0,a0,a1         ; base case: k + 0
420000b4  ret
```

The outer loop is clang's. The inner loop is the inlined copy of the same function, and the call inside it is the one level of recursion that remains. Four values live across the call, in callee-saved registers. gcc's deeper nest keeps twelve.

### 7.5 Effect, and why fib beats native

On the model, inlining reduced fib to 0.758 and binary_trees to 0.921 of their previous cycles; the other eleven images were byte-identical. Session 2 measured this change together with section 8's. fib took 306.7 million cycles, against 451.4 in R3 and 365.5 natively: 0.84 times native. binary_trees went from 771.5 million cycles in session 1 to 716.0 in session 2.

The sources establish two facts about fib:

- gcc `-O2` inlined fib's recursion into itself, more deeply than R4 does.
- Our code retires 294.3 million instructions per run against native's 355.5 million, 0.83 as many, at nearly the same rate: 0.96 instructions per cycle against native's 0.97 (CTK-006 `scripts/14-r4-instret-ipc.py`).

The following explanation of why gcc's deeper inlining executes more instructions is my inference from its object, not a measurement. The nest keeps so many values live that the remaining call is surrounded by 14 stores and 14 loads of caller-saved registers, and the levels pass values to one another through 94 moves.

The comparison on fib therefore measures two inlining policies applied to the same program, not the quality of the code generated for the same call structure. The coordinator's verification states that gcc `-O2` did not inline the recursion for this source, but the object shows that it did (see "Inconsistencies in the sources").

## 8. Shrink-wrapping, with return blocks copied per incoming edge

### 8.1 The problem

After inlining, fib's base case still paid for the whole frame. In R3, `f1(k)` with `k < 2` executed 15 instructions to return `k` (phase 4, §6.5):

- the stack check: a load and a branch;
- the adjustment of `sp`;
- three stores of saved registers;
- two constants;
- the branch on `k < 2`;
- the add;
- three loads to restore the registers;
- the readjustment of `sp`;
- `ret`.

The base case runs about as often as all other calls together, because every call that is not a base case ends in base cases. **Shrink-wrapping** places the prologue and the epilogue, which build and dismantle the frame, only on the paths that need them. A path that makes no call and uses no callee-saved register then runs without a frame.

### 8.2 Shaping the IR first: copied return blocks and sunk constants

Shrink-wrapping can leave out the frame only on a path that touches no callee-saved register, and the way paths meet often prevents that. A function's paths frequently join in one small block that returns, such as `end(%a, %b): %r = add %a, %b; ret %r`. The block's parameters are live on every path into it. When one of those paths calls, the register allocator gives the parameters callee-saved registers, which every other path must then also write. So a recursive function's base case writes them too, and it needs the frame.

`rv32/retdup.ts` makes a copy of every return block of at most six pure values for each incoming edge after the first. This transformation is called **tail duplication**. Each path then has its own copy of the block, with its own parameters, and a path without calls touches no callee-saved register. A copy computes the same values from the same arguments, so it is exact. Edges from a jump table (`switch`) are not redirected.

The same pass also moves a constant out of the entry block when all its uses are in one other block. WebAssembly's locals start at zero, so translation puts their zero constants in the entry block. There, the allocator gave them the callee-saved register of the loop they flow into; for this reason, R3's fib executed `li s0, 0` in its entry block.

### 8.3 The emitter

`emit.ts` decides, per block, whether the block needs the frame (`needsFrame`). A block needs it when it does any of the following:

- calls;
- uses stack words or spill slots;
- reads or writes a callee-saved register;
- passes a value into a successor's parameter that lives in a callee-saved register.

The set of framed blocks is closed under successors, because once the frame exists, it must be dismantled on the way out.

Shrink-wrapping applies when three conditions hold:

- the entry block does not need the frame;
- some frameless block returns;
- no frameless block jumps through a jump table into a framed one.

The function then starts without a prologue, and a frameless block returns with a bare `ret`. An edge from a frameless block into a framed one goes through a copy of the prologue. The copy is placed in line, before a framed block whose predecessors are all frameless; otherwise it goes into a cold copy at the end of the function, which builds the frame and jumps on.

The register allocator is unchanged. R4 shaped the IR so that the allocator's ordinary choices leave the base case without callee-saved registers.

### 8.4 Before and after

In section 7.4's listing, the base case is the first three instructions and the last two: `li a1, 0; li a2, 2; bltu a0, a2, base; …; base: add a0, a0, a1; ret`. It executes 5 instructions and touches no memory, against R3's 15.

The same mechanism shows in xorshift64. Its `bench_run` returns without a frame when `n = 0`, and it enters the loop through a cold copy of the prologue:

```asm
42000000  bnez  a0,42000008      ; n != 0
42000002  li    a0,0             ; n = 0: return 0, without a frame
42000004  li    a1,0
42000006  ret
        …
42000044  j     420001d8         ; into the loop through the prologue's copy
        …
420001d8  addi  sp,sp,-16        ; the cold copy of the prologue
420001da  sw    s0,0(sp)
420001dc  j     42000046         ; the loop
```

### 8.5 What did not work

R4's first test used the source form `n < 2 ? n : f(n − 1) + f(n − 2)`, whose WebAssembly has two calls. `f(1)` still executed 17 instructions, and then 18. The listings showed two causes:

- The entry block copied `n` into `s0`, because `n` is live across both calls.
- In the second form, WebAssembly's zero-initialized local sat in the entry block, in `s0`.

Sinking constants fixed the second cause. The first needs **live-range splitting** at the entry block's branch: giving `n` one register on the path that returns at once and another on the path that calls. R4 did not do this. binary_trees' base case writes the new node through a callee-saved register, so it keeps its frame, and this step did not change its image.

### 8.6 Effect

On the model, shrink-wrapping reduced fib to 0.870 of its cycles after inlining, and every other benchmark stayed at 1.000. Board session 2 measured sections 7 and 8 together: fib took 0.680 of R3's cycles, against the model's 0.660.

## 9. Stores of the constant 0 from `x0`

RISC-V's register `x0`, written `zero`, always reads 0. R3 nevertheless stored zeros through another register. sieve's marking loop materialized `li a3, 0` on every iteration (phase 4, §6.9). Each leaf of binary_trees stored two null children, with a `li a0, 0` before each store. Phase 3's report had noted that on RISC-V a stored zero comes from the zero register (phase 3, §15).

R4's selection turns an integer store of the constant 0 into the machine op `storez`, or `storekz` for a constant address. The emitter writes either as a store of `zero`. Dead-code elimination then removes the `li` if nothing else uses it.

```asm
; sieve's marking loop, R3 (7 instructions)   ; R4 (6 instructions)
420001f4  add   a6,a1,a0                       42000200  add   a3,a1,a0
420001f8  li    a3,0                           42000204  bgeu  a3,s10,slow
420001fa  bgeu  a6,s10,slow                    42000208  add   t6,s11,a3
420001fe  add   t6,s11,a6                      4200020c  sb    zero,0(t6)
42000202  sb    a3,0(t6)                       42000210  add   a1,a1,a2
42000206  add   a1,a1,a2                       42000212  bltu  a1,s5,42000200
42000208  bltu  a1,s5,420001f4
```

binary_trees' leaf, in R3 and in R4, also shows section 3.4's shorter check for the store at offset 4:

```asm
; R3: a leaf (9 instructions)                 ; R4 (6 instructions)
420003d2  li    a0,0                           42000656  bgeu  s0,s10,slow
420003d4  bgeu  s0,s10,slow                    4200065a  add   t6,s11,s0
420003d8  add   t6,s11,s0                      4200065e  sw    zero,0(t6)
420003dc  sw    a0,0(t6)      ; left = 0       42000662  bgeu  s0,s10,slow    ; K = 4 + 4 = 8
420003e0  li    a0,0                           42000666  add   t6,s11,s0
420003e2  addi  t6,s10,-4     ; offset 4       4200066a  sw    zero,4(t6)
420003e6  bgeu  s0,t6,slow
420003ea  add   t6,s11,s0
420003ee  sw    a0,4(t6)      ; right = 0
```

On the model, binary_trees took 0.980 and sieve 0.986 of their previous cycles. Board session 3 measured binary_trees at 0.986 of session 2 (716.0 to 705.9 million cycles) and sieve at 0.997. sieve gains less on the board than on the model because it is bound by PSRAM, whose cost the model underestimates (section 10.4).

## 10. The cycle model's `f64` costs, measured on the board

### 10.1 The problem

At the end of R3, the cycle model predicted the nine integer benchmarks with a mean error of 2.8 %, but it predicted the four `f64` benchmarks at 1.6 to 2.0 times the board's cycles (phase 4, §10.6). The compiled code was the same bytes on both; the soft-float helpers were not.

These helpers, `__adddf3`, `__muldf3` and others, implement double-precision arithmetic with integer instructions. On the board they come from the P4's ROM. In the model, they came from the toolchain's libgcc, linked into the emulator's helper library.

The phase 4 report recorded R3's inference that the helpers explained the whole difference. It also recorded the consequence: changes to `f64` code could be judged only on the board. Session 1 showed this in R4's own work: matmul took 0.896 of R3's cycles on the board but 0.984 on the model.

### 10.2 Measuring the helpers

CTK-007 `scripts/83-f64-microbench.ts` builds one WebAssembly module per helper. Its `bench_run(n)` performs one `f64` operation `n` times, in a dependency chain in which each result feeds the next iteration. The loop has an `i32` counter, and its result depends on every iteration, so nothing can be removed. A `base` module runs the same loop without the operation. The cost of one call is `(kernel − base) / n`. R4 ran the kernels on the board in session 1 at `n = 200,000`, and on the model at `n = 20,000`:

| Kernel | Board, cycles per call | Board, instructions | Model (libgcc), cycles | Model, instructions | Model / board |
|---|--:|--:|--:|--:|--:|
| add | 83.7 | 74.1 | 119.2 | 113.0 | 1.42 |
| sub | 88.3 | 76.2 | 123.6 | 117.0 | 1.40 |
| mul | 91.3 | 73.2 | 228.7 | 217.4 | 2.50 |
| div | 284.5 | 237.8 | 237.2 | 225.8 | 0.83 |
| sqrt | 726.0 | 678.7 | 752.2 | 677.2 | 1.04 |
| lt | 34.1 | 30.1 | 44.6 | 37.0 | 1.31 |
| from i32 | 71.8 | 63.1 | 60.2 | 54.0 | 0.84 |
| to i32 | 113.1 | 94.2 | 166.1 | 118.0 | 1.47 |

The counts include the call around the helper. The largest difference is the multiplication: the ROM's `__muldf3` retires about 73 instructions per call, and libgcc's about 217. Division goes the other way: the ROM's is slower.

### 10.3 The hooks

`backend/rv32/rom-f64.ts` replaces the helpers in the model with **hooks**. A hook is a host function installed at a helper's address with `CycleModel.stub`. It computes the result with JavaScript numbers and charges a fixed number of cycles. JavaScript numbers are IEEE 754 binary64 values with round-to-nearest-even, which is the arithmetic the soft-float routines implement, so the results are the same. For unordered operands, the comparison hooks return libgcc's values: 1 for `lt` and `le`, −1 for `gt` and `ge`. The hooks are used only for measuring; every spec engine keeps the real helpers.

The cost charged to a hook must not count the call twice. The `calibrate` command of script 83 runs each kernel on the model with zero-cost hooks. This gives the cycles the model spends around a call, 5.7 to 11.7. The command subtracts those cycles from the board's cycles per call. The resulting costs are in `various/r4-model/rom-f64-cycles.json`:

| Helper | Cycles per call |
|---|--:|
| `__adddf3` | 74.0 |
| `__subdf3` | 78.6 |
| `__muldf3` | 82.6 |
| `__divdf3` | 275.8 |
| `sqrt` | 720.3 |
| `__floatsidf`, `__floatunsidf` | 64.1 |
| all six comparisons | 22.4 |

The six comparisons all take `__ltdf2`'s measured cost. The conversions to integers are not hooked. By construction, the kernels then match the board.

### 10.4 The model against the board

The benchmarks were not used for calibration, so they test the hooks. R4 ran session 1's images on the model at the board's full `n`, once with libgcc and once with the hooks, and compared both with session 1's board cycles (`various/r4-model/calibration-s1.json`):

| Benchmark | Board, Mcycles | Model with libgcc | Model with ROM hooks |
|---|--:|--:|--:|
| matmul | 315.1 | 645.9 (+105.0 %) | 334.9 (+6.3 %) |
| nbody | 357.7 | 641.9 (+79.5 %) | 308.9 (−13.6 %) |
| mandelbrot | 375.2 | 753.1 (+100.7 %) | 376.4 (+0.3 %) |
| jacobi2d | 366.8 | 610.7 (+66.5 %) | 362.2 (−1.3 %) |
| fib | 451.3 | 477.1 (+5.7 %) | the same |
| sieve | 1573.2 | 1394.1 (−11.4 %) | the same |
| quicksort | 450.3 | 434.2 (−3.6 %) | the same |
| binary_trees | 771.5 | 804.3 (+4.2 %) | the same |
| fannkuch, sha256, chacha20, crc32, xorshift64 | | within 0.7 % | the same |

The mean absolute error on the four `f64` benchmarks falls from 87.9 % to 5.4 %. On the nine integer benchmarks it is 3.0 %, and over all thirteen it is 3.8 %.

These figures are means, not bounds: nbody is predicted 13.6 % low and sieve 11.4 % low. sieve's error is the one phase 4 described: the model's cost for a PSRAM miss is lower than the cost this access pattern sees on the board. For nbody, R4's diary attributes the error to its operands. With nbody's operands the ROM's add, subtract and multiply would be slower than in the microbenchmarks, whose operands are values such as 1.25 + 10⁻⁷, and a constant cost per call cannot follow costs that depend on the operands. That explanation was not measured.

The result also settles phase 4's inference. Changing nothing but the helpers' costs brings the `f64` benchmarks' errors from 66–105 % down to between 0.3 % and 13.6 %, so the helpers were the cause.

The hooks are opt-in (`81-model-bench.ts --rom-f64`), and they arrived after session 1. R4's step-by-step model runs at `n / 8` were made without them. This includes the runs that judged sections 7 to 9 and the runs that predicted sessions 2 and 3. So for the `f64` benchmarks, those runs' ratios remained far from the board's. In those runs, matmul's helpers take about half of its modeled cycles: 646 million cycles with libgcc against 335 million with the hooks, at the full `n`.

## 11. The method's record: the model's predictions against the board

Every change was measured on the model first, and the board then measured each group. The model's prediction for a group is the ratio of the model run for that group to R3's model run. The board's result is the ratio of the session's cycles to R3's board cycles. CTK-007 `scripts/84-board-vs-model.py` computes both. For session 1:

| Benchmark | R3, Mcycles | Session 1 | Board / R3 | Model / R3 | Model error |
|---|--:|--:|--:|--:|--:|
| fib | 451.4 | 451.3 | 1.000 | 1.000 | +0.0 % |
| sieve | 1592.8 | 1573.2 | 0.988 | 0.984 | −0.3 % |
| matmul | 351.8 | 315.1 | 0.896 | 0.984 | +9.8 % |
| nbody | 365.8 | 357.7 | 0.978 | 0.995 | +1.8 % |
| mandelbrot | 373.1 | 375.2 | 1.006 | 0.999 | −0.6 % |
| fannkuch | 629.4 | 489.5 | 0.778 | 0.761 | −2.2 % |
| sha256 | 458.5 | 335.6 | 0.732 | 0.726 | −0.8 % |
| chacha20 | 384.4 | 362.7 | 0.943 | 0.941 | −0.2 % |
| crc32 | 593.4 | 371.0 | 0.625 | 0.625 | +0.0 % |
| quicksort | 464.7 | 450.3 | 0.969 | 0.927 | −4.3 % |
| xorshift64 | 411.5 | 351.3 | 0.854 | 0.854 | −0.0 % |
| jacobi2d | 380.0 | 366.8 | 0.965 | 0.983 | +1.8 % |
| binary_trees | 853.4 | 771.5 | 0.904 | 0.907 | +0.3 % |
| **geomean** | | | **0.887** | **0.890** | |

Session 2 gave 0.856 against the model's 0.857, and session 3 gave 0.855 against 0.855.

The agreement of the geometric means to three decimals is real, but it is partly a cancellation. Per benchmark, the model's ratio differed from the board's in both directions:

- by +9.8 % for matmul, whose `f64` helpers the model still emulated with libgcc (section 10);
- by −4.3 % for quicksort;
- by −3.1 % for fannkuch and −2.9 % for fib, both in session 2.

For the nine integer benchmarks, the model predicted each ratio to within 4.3 % in all three sessions. For three of the four `f64` benchmarks, it predicted less gain than the board measured: matmul by 9.8 %, and nbody and jacobi2d by about 1.8 %.

The sources do not explain two board results:

- **matmul gained in cycles per instruction, not in instructions.** Between R3 and R4, matmul's instructions fell 3 %, from 1.02 to 0.99 times native's. Its cycles fell 10.4 %, and its instructions per cycle rose from 0.81 to 0.88. So the extra cycles saved are stalls or branch costs. The model's step runs cannot show which, because about half of matmul's modeled cycles in those runs are libgcc's helpers (section 10.4).
- **fannkuch moved by 1 % with its code placement.** fannkuch took 489.5 million cycles in session 1, 494.2 in session 2 and 489.5 in session 3, while the model gave identical cycles for all three images. The images differ only outside the hot loop: shrink-wrapping changed the function's entry, and section 9 removed one `li` from its initialization. These changes shifted the flip loop (section 13), which starts at `0x420001a4` in session 1, `0x420001a2` in session 2 and `0x420001a0` in session 3. The slow session is the one whose loop starts at an address that is 2 modulo 4. The cause is my inference and not established: the core may charge for a taken branch to a target that is not 4-byte aligned, or for some other property of the placement. Three runs do not establish which, and the cycle model charges for neither.

The board is repeatable enough for such observations to be real. Within each session, the five timed calls of a benchmark differ by at most 0.12 % between the fastest and the slowest. The coordinator's later session also reproduced R4's numbers (section 12.5).

## 12. Results

### 12.1 The table

The final table is `apps/wasm/bench/results/2026-12-06-picocalc-p4-ours-r4.md`. Native, WAMR AOT and R3 are R3's measurements. R4 is board session 3, with the compiler at `366bce6`. WAMR AOT, R3 and R4 run the same `.wasm` files. Each value is the median of five timed calls, in millions of cycles at 360 MHz; the ratio to native is in parentheses.

| Benchmark | n | native | WAMR AOT | R3 | R4 | R4 / R3 | R4 / WAMR |
|---|--:|--:|--:|--:|--:|--:|--:|
| fib | 48 | 365.5 | 1068.3 (2.92) | 451.4 (1.23) | 306.7 (0.84) | 0.679 | 0.29 |
| sieve | 1 | 1538.9 | 1571.4 (1.02) | 1592.8 (1.03) | 1566.5 (1.02) | 0.984 | 1.00 |
| matmul | 2 | 317.2 | 395.1 (1.25) | 351.8 (1.11) | 315.1 (0.99) | 0.895 | 0.80 |
| nbody | 8000 | 350.3 | 380.5 (1.09) | 365.8 (1.04) | 357.4 (1.02) | 0.977 | 0.94 |
| mandelbrot | 4 | 391.0 | 377.6 (0.97) | 373.1 (0.95) | 373.5 (0.96) | 1.001 | 0.99 |
| fannkuch | 4 | 392.3 | 673.5 (1.72) | 629.4 (1.60) | 489.5 (1.25) | 0.778 | 0.73 |
| sha256 | 270 | 355.0 | 606.2 (1.71) | 458.5 (1.29) | 335.6 (0.95) | 0.732 | 0.55 |
| chacha20 | 720 | 357.3 | 437.0 (1.22) | 384.4 (1.08) | 362.7 (1.02) | 0.944 | 0.83 |
| crc32 | 1950 | 352.9 | 673.6 (1.91) | 593.4 (1.68) | 371.0 (1.05) | 0.625 | 0.55 |
| quicksort | 58 | 360.0 | 880.6 (2.45) | 464.7 (1.29) | 450.4 (1.25) | 0.969 | 0.51 |
| xorshift64 | 10000000 | 361.3 | 366.3 (1.01) | 411.5 (1.14) | 351.3 (0.97) | 0.854 | 0.96 |
| jacobi2d | 44 | 363.5 | 422.8 (1.16) | 380.0 (1.05) | 366.8 (1.01) | 0.965 | 0.87 |
| binary_trees | 1 | 365.4 | 2057.0 (5.63) | 853.4 (2.34) | 705.9 (1.93) | 0.827 | 0.34 |
| **geomean** | | 1.00 | **1.60** | **1.25** | **1.07** | **0.855** | **0.67** |

Every checksum agrees across native, WAMR AOT, R3, R4 and the host. The table shows the following:

- Ours is at or below WAMR AOT on all thirteen benchmarks. sieve, the one at 1.00, is bound by PSRAM in every engine.
- Ours is faster than native on five benchmarks: fib, sha256, mandelbrot, xorshift64 and matmul.
- Ours is within 2 % of native on four more: jacobi2d, sieve, chacha20 and nbody.
- The largest gaps to native are binary_trees (1.93), quicksort and fannkuch (1.25 each), and crc32 (1.05).

### 12.2 Instructions and the rate at which they run

Code can be slower in two ways: it can execute more instructions, or it can execute fewer instructions per cycle. Dividing the board's instruction counts by native's separates the two (CTK-006 `scripts/14-r4-instret-ipc.py`, from the results files):

| Benchmark | R3 instructions / native | R4 instructions / native | R4 cycles / native | IPC native | IPC R3 | IPC R4 |
|---|--:|--:|--:|--:|--:|--:|
| fib | 1.24 | 0.83 | 0.839 | 0.97 | 0.97 | 0.96 |
| sieve | 1.58 | 1.33 | 1.018 | 0.09 | 0.14 | 0.12 |
| matmul | 1.02 | 0.99 | 0.993 | 0.89 | 0.81 | 0.88 |
| nbody | 1.03 | 1.02 | 1.020 | 0.83 | 0.81 | 0.83 |
| mandelbrot | 0.97 | 0.97 | 0.955 | 0.82 | 0.83 | 0.83 |
| fannkuch | 1.62 | 1.24 | 1.248 | 0.91 | 0.92 | 0.90 |
| sha256 | 1.23 | 0.93 | 0.946 | 1.00 | 0.95 | 0.98 |
| chacha20 | 1.07 | 1.00 | 1.015 | 0.99 | 0.99 | 0.98 |
| crc32 | 1.80 | 1.16 | 1.051 | 0.91 | 0.97 | 1.00 |
| quicksort | 1.34 | 1.24 | 1.251 | 0.80 | 0.83 | 0.79 |
| xorshift64 | 1.08 | 0.97 | 0.972 | 1.00 | 0.95 | 1.00 |
| jacobi2d | 1.03 | 1.01 | 1.009 | 0.87 | 0.86 | 0.87 |
| binary_trees | 2.83 | 2.17 | 1.932 | 0.67 | 0.81 | 0.75 |
| **geomean** | 1.306 | 1.108 | 1.072 | | | |

R4 executes 1.11 times native's instructions, down from 1.31, and on most benchmarks it runs them at native's rate or better. The remaining gaps are instruction counts. binary_trees, fannkuch and quicksort run at about native's rate, but they execute 2.17, 1.24 and 1.24 times native's instructions. sieve executes 33 % more instructions in 2 % more time, because it waits on PSRAM either way.

### 12.3 Where the gains came from

Each of the four largest gains has a dominant cause:

- **crc32 (0.625 of R3):** loop versioning removed its checks, and hoisting removed its rebuilt constants.
- **fib (0.679):** inlining and shrink-wrapping.
- **sha256 (0.732):** unrolling, check optimization and folding, then scheduling.
- **fannkuch (0.778):** the merge's register-allocation changes, the passes, and constant addresses.

The four `f64` benchmarks moved less, from 0.895 (matmul) to 1.001 (mandelbrot), because much of their time is spent in the ROM's helpers, which no compiler change touches.

### 12.4 Code size

The images grew. I measured the code sections of the thirteen images that R3 and R4 ran:

| Benchmark | R3, bytes | R4, bytes | R4 / R3 |
|---|--:|--:|--:|
| fib | 152 | 192 | 1.26 |
| sieve | 896 | 900 | 1.00 |
| matmul | 1,944 | 13,240 | 6.81 |
| nbody | 6,124 | 6,628 | 1.08 |
| mandelbrot | 744 | 768 | 1.03 |
| fannkuch | 2,012 | 1,300 | 0.65 |
| sha256 | 3,996 | 9,724 | 2.43 |
| chacha20 | 2,232 | 3,200 | 1.43 |
| crc32 | 584 | 4,164 | 7.13 |
| quicksort | 1,444 | 2,732 | 1.89 |
| xorshift64 | 476 | 488 | 1.03 |
| jacobi2d | 1,616 | 8,844 | 5.47 |
| binary_trees | 1,304 | 2,228 | 1.71 |
| **total** | **23,524** | **54,408** | **2.31** |

The growth comes from unrolling by up to 8, and from versioning, which keeps a checked copy of each versioned loop. Inlining adds less. fannkuch shrank, because constant addresses removed most of its address arithmetic.

None of this growth is in the timed calls' cost directly, and the code arena on the board holds 1 MiB. Whether the larger hot loops cause instruction-cache misses was not measured. On the board, matmul, the largest image, runs at native's rate of instructions per cycle.

### 12.5 Verification

The coordinator checked R4 independently (CTK-007 `log/01-diary.md` in the `wasm` worktree, Step 5):

- **The shared change.** The coordinator reviewed `opt/ranges.ts` and `opt/checks.ts` (5549b85) and found nothing wrong. Its summary of the argument is the one in section 3.6.
- **Host gates at 076053c**, after `npm ci`. `npm test` ran 9 suites with 0 failures. `spec`, `spec:native`, `spec:native -- --checked`, `spec:rv32` and `spec:rv32-emu` each passed 18,830 and 27,343 assertions, with none failing. The x86-64 benchmark checksums were correct for all 13 benchmarks, in both builds.
- **The board**, with the lease held from 03:17:59 to 03:20:28. The firmware flashed ("Hash of data verified"), the images were rebuilt, and six benchmarks were timed with five calls each:

| Benchmark | Coordinator, Mcycles | R4's table |
|---|--:|--:|
| fib | 306.66 | 306.7 |
| crc32 | 370.96 | 371.0 |
| sha256 | 335.62 | 335.6 |
| xorshift64 | 351.26 | 351.3 |
| binary_trees | 705.87 | 705.9 |
| fannkuch | 489.45 | 489.5 |

Across a reflash and a rebuild of the images, the largest difference from the rounded table is 0.05 million cycles, about 0.01 %.

Spec subsets also passed on the board, with none failing:

- the coordinator's version 2 subset `i32 i64 f32 f64 memory traps linking call_indirect`: 6,287 assertions;
- R4's subsets in session 2: 9,077 assertions;
- R4's subsets in session 3: 1,744 assertions.

The full spec suite was not rerun on the board in R4.

## 13. What remains

The phase 4 report listed R4's scope as check elimination, instruction scheduling, hot and cold code layout, fast paths for `f64`, and the P4's hardware loops. R4 did the check elimination and the scheduling. It did not change hot and cold layout beyond the cold slow paths that already existed, did not add fast paths for `f64`, and did not try Zcmp's `cm.push`/`cm.popret` or the hardware loops.

R4's last diary step ranks what remains by expected gain on the board, from its reading of the final listings:

1. **The host address as an IR value.** Every access computes `add t6, s11, x` in the emitter's scratch register, so a load and a store to the same address each compute it. If the host address were an IR value, selected rather than emitted, the load and the store could share it. In modules without `memory.grow`, where `s11` never changes, it could also be shared across calls and hoisted. Expected: fannkuch's flip loop from 16 to 14 instructions, and fewer still with its counters.
2. **Versioning loops whose two induction variables converge**, such as `for (i = 0, j = k; i < j; i++, j--)`, with one check of `[base, base + 4k]` before the loop. This is a change to the shared `opt/checks.ts`, so x86-64's checked build would gain too.
3. **binary_trees (1.93 times native).** Two changes:
   - Split the live ranges of entry-block values, so that base cases become frameless (section 8.5).
   - Drop the second check of a node's two stores. The first check's fast test, `bgeu s0, s10`, already proves `s0 + 8 ≤ memsize`. But its slow path is exact for the first 4 bytes only, so the second check can be dropped only if the slow path continues in a copy of the code between the two stores.
4. **quicksort (1.25).** Its partition scans take 6 instructions per element (`addi i; addi addr; bgeu addr, s10; add t6, s11, addr; lw; bltu`); R4's diary counts gcc's at 3. These are sentinel loops, whose trip count no analysis knows, so versioning does not apply. Comparing addresses instead of indices is not exact for `i32` indices without ranges. quicksort's mispredicted branches are as frequent as native's. R4 found nothing exact at hand.
5. **Zcmp push/pop and hardware loops.** Not tried. Whether the hardware-loop registers survive preemption by ESP-IDF has not been checked.
6. **Inline fast paths for `f64`**, for the helpers that dominate matmul, nbody, mandelbrot and jacobi2d. These benchmarks already run at 0.96 to 1.02 times native.

fannkuch's flip loop, the subject of the first two items, as the board ran it:

```asm
420001a0  mv    t2,t1
420001a2  bgeu  t4,s10,slow      ; check p[i]
420001a6  add   t6,s11,t4
420001aa  lw    s0,0(t6)         ; a = p[i]
420001ae  bgeu  t3,s10,slow      ; check p[j]
420001b2  add   t6,s11,t3
420001b6  lw    t1,0(t6)         ; b = p[j]
420001ba  add   t6,s11,t4        ; the host address of p[i], again
420001be  sw    t1,0(t6)         ; p[i] = b
420001c2  add   t6,s11,t3        ; the host address of p[j], again
420001c6  sw    s0,0(t6)         ; p[j] = a
420001ca  addi  t4,t4,4
420001cc  addi  t3,t3,-4
420001ce  addi  a3,a3,-1
420001d0  addi  t1,t2,1
420001d4  blt   t2,a3,420001a0
```

The loop runs 16 instructions per swap; R4's diary counts gcc's at 7. Ours has two checks, four host-address adds (two of which repeat an earlier add), three counter updates and a copy.

Three further observations are mine, not the diary's:

- An `inbounds` whose base is the constant 0 and whose end lies within the declared minimum is always true, but it is still emitted, together with the checked loop it guards, which cannot run (section 3.7). Folding it would remove dead code from crc32, and probably from other images.
- Code placement moved fannkuch by 1 % (section 11), and the model does not represent this.
- The `f64` hooks are opt-in, and R4's step-by-step model runs did not use them. Later work that touches `f64` code should compare runs made with the hooks.

A separate agent is now working on R5. CTK-007's task list names R5's work as compiling on the P4 under QuickJS and using the P4's SIMD extension for `v128`. The coordinator's diary names R4's ranked items above as candidates for R5. This report does not predict R5's results.

## 14. The toolkit after phase 5

R4 changed nothing in `packages/toolkit` or `packages/rv32`; every change is in `apps/wasm`. Three points about the toolkit follow.

First, phase 3's decision to put check optimization on the WebAssembly IR, instead of in the x86-64 backend, paid off. Phase 3's passes ran on RV32 with one change, the range rule for sums that all wrap, and x86-64 shares that change. Phase 3's report listed what running them would take, including listing `mem.checks` and `mem.inbounds` as legal in `CHECK_OPT_OPS` (phase 3, §15); R4 did exactly that. The new RV32 work reused one more piece of phase 3's machinery: `hoist.ts` calls `ensurePreheader` from `opt/clone.ts` on the legalized IR.

Second, `prepare.ts` is one function shared by the compiler and the interpreter's engine. So the interpreter tests exactly the IR that selection starts from. This is how the toolkit's executable ops, every one of which has an `eval`, become a test of passes that the selector's local safety net cannot check.

Third, the new passes are general in shape, but they live in the application. Inlining, the copying of return blocks, constant hoisting and list scheduling are not specific to WebAssembly or to RISC-V. `inline.ts` and `retdup.ts` each contain the same `copyValue` function, which copies a value with its attributes through a builder; a second compiler on the toolkit would need it a third time. These passes are candidates for the toolkit, on the terms phase 3 named for its range analysis and loop cloning: once a second user needs them.

## Inconsistencies in the sources

Reading the diaries, the results, the code and the objects against one another turned up these discrepancies. None of them changes a number in the results table.

- **gcc's fib.** The coordinator's CTK-007 diary (Step 5) says that fib runs at 0.84 times native "because R4 inlines one level of direct recursion, which gcc -O2 did not do for this source". The object contradicts this. gcc's `fib` in `bench_fib.o` is the object linked into the native firmware that the table measured (ELF SHA-256 prefix `aca8a15fd`, compiled with `-O2`). It is 287 instructions with one call to itself, in a nest of loops: the recursion is inlined into itself several levels deep. R4's diary (Step 9) and the header of `inline.ts` say the same. Section 7.5 states what the object shows.
- **fannkuch in session 3.** R4's diary (Step 12) reports fannkuch at 0.991 of session 2, next to the `x0` change, without an explanation. The `x0` change touches fannkuch's initialization, not its loop, and the model gives identical cycles for fannkuch before and after it. Between the two images, the hot loop differs only in its address, two bytes apart. Session 1's image, with the loop at yet another address, ran at session 3's speed (section 11).
- **"The same cycle count to 0.05 % across sessions."** The coordinator's diary says this of the board. For identical code it holds, and the six reproduced medians differ from R4's table by about 0.01 %. Across R4's sessions, however, fannkuch's cycles moved by about 1 % with a two-byte shift of its loop, which the model does not explain (section 11).

## Open questions

- Does the P4 charge for a taken branch to a target that is 2 modulo 4, as fannkuch's three sessions suggest? If so, aligning loop heads would be a cheap gain, and the cycle model would need the cost.
- What part of matmul's 10 % board gain, which does not appear in its instruction count, comes from branches, and what part from stalls?
- Is nbody's −13.6 % model error caused by operand-dependent costs of the ROM's helpers, as R4's diary suggests? Microbenchmarks with nbody's operands would answer this.
- Does the 2.3-fold growth in code size cause instruction-cache misses in programs larger than these benchmarks?
- How much code would folding an `inbounds` of a constant within the declared minimum save, across the benchmarks?

## Near-term next steps

- R5, in progress by a separate agent.
- From R4's ranked list: the host address as an IR value, and versioning of loops whose induction variables converge (shared with x86-64).
- Operand-dependent costs for the `f64` hooks, if `f64` code becomes a target, and model comparisons made with the hooks.

## Key points

- Phase 3's check passes, placed on the WebAssembly IR, transferred to the RV32 backend with one change to the shared range analysis. A sum in which every value wraps modulo 2³² is an exact interval, because each value is the true sum minus 2³², exactly once. This change versions clang's negative-index loops, which are common in these benchmarks.
- On a 32-bit target, folding a constant into an address is exact without a proof, because address arithmetic wraps exactly as `i32.add` does. The check compares the index with the memory limit minus a constant. That subtraction cannot wrap, because the constant is at most the declared minimum.
- The backend changes removed the overheads that R3's listings showed. Large constants leave loops without calls, constant addresses use `s11` directly, and zeros come from `x0`. A list scheduler fills load-use and mul-use slots without changing instruction counts.
- Inlining one level of recursion and shrink-wrapping made fib faster than native. gcc `-O2` had also inlined fib's recursion, more deeply, and executes more instructions; the comparison measures two inlining policies.
- The cycle model now charges the ROM's measured cost for each soft-float call. Its error on the `f64` benchmarks fell from 87.9 % to 5.4 %. Its overall 3.8 % is a mean, and it includes errors of −13.6 % and −11.4 %.
- On the board, R4's code runs at 1.07 times native: 0.855 of R3's cycles and 0.67 of WAMR AOT's. It is at or below WAMR AOT on all thirteen benchmarks, and the coordinator reproduced the numbers to about 0.01 %.

## Project files

- `apps/wasm/src/rv32/`: `prepare.ts` (the passes before and after legalization), `inline.ts`, `retdup.ts`, `hoist.ts`, and `engine.ts` (the legalization engine, which shares `prepare.ts`).
- `apps/wasm/src/backend/rv32/`:
  - `select.ts`: `accessAddr`, `memcheck`, `foldable`, `quick`, constant addresses, stores from `x0`;
  - `emit.ts`: the fast tests of `memcheck`, `exactItem`, `inbounds`, `constRef`, shrink-wrapping;
  - `ir.ts`: `memcheck {items}`, `inbounds`, `loadk`, `storek`, `storez`, `storekz`;
  - `sched.ts`, `rom-f64.ts`, `compile.ts`.
- `apps/wasm/src/opt/`: `ranges.ts` (the rule for sums that all wrap) and `checks.ts` (`decompose`, `versionOne`). The test is in `apps/wasm/test/checks.test.ts` (`neg`).
- Results: `apps/wasm/bench/results/2026-12-06-picocalc-p4-ours-r4.{md,json}`, and R3's `2026-12-06-picocalc-p4-ours.md`.
- CTK-007 ticket:
  - the diary `log/07-diary-rv32-quality.md` (Steps 1–12) and `tasks.md`;
  - scripts `80-gates.sh`, `81-model-bench.ts`, `82-model-compare.ts`, `83-f64-microbench.ts`, `84-board-vs-model.py`, `85-r4-table.py`;
  - `various/r4-model/` (model runs, `calibration-s1.json`, `rom-f64-cycles.json`) and `various/r4-board/` (the three sessions, the `f64` kernels);
  - the coordinator's verification in the `wasm` worktree's `log/01-diary.md`, Step 5.
- CTK-006 ticket: `scripts/12-rv32-image-disasm.py` (the listings in this report), `scripts/14-r4-instret-ipc.py`, `scripts/15-listing-range-stats.py`, `scripts/16-r4-model-steps.py`, and `log/07-diary-phase-5-report.md`.
