---
title: "Wasm phase 3: the optimizer — a range analysis, bounds checks hoisted by loop versioning, addresses folded without wrapping, unrolled loops, and 1.11 times native"
aliases:
  - CTK-006 phase 3
  - apps/wasm optimizer
  - Wasm bounds-check optimization and range analysis
tags: [project, compilers, webassembly, x86-64, optimization, bounds-checks, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-006/wasm
package: "@go-go-golems/ctk-wasm (private, apps/wasm)"
tickets: [CTK-006, CTK-007]
code_revisions: [566774e, 831c58a, d3d0798, 58d5795, 633c5f6, 278b121, fa698a0, 341cf43]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# Wasm phase 3: the optimizer

Ticket CTK-006 builds a WebAssembly compiler on `@go-go-golems/compiler-toolkit`. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive|Phase 0]] built thirteen benchmarks and measured clang `-O2` and wazero v1.9.0's compiler on them. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive|Phase 1]] built a front end that translates WebAssembly into an SSA intermediate representation in which every op has an executable `eval`. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive|Phase 2]] built the first backend, for x86-64, which ended at 1.25 times the run time of native code and named the three largest gaps in its output. This report covers phase 3, which closed most of them.

Phase 3 consists of seven code commits, each validated on the full spec suite and the benchmark checksums before the next began. The geometric mean over the thirteen benchmarks fell from 1.25 to 1.11 times native for the default build, and from 1.52 to 1.17 for the build that checks every memory access explicitly. Against clang with vectorization disabled, the fairer reference for scalar WebAssembly, the two builds run at 1.02 and 1.07 times; against wazero's optimizing compiler, at 0.53 and 0.55 times.

Section 1 places phase 3 and describes how each change was judged, section 2 follows one loop through the phase, and section 3 describes the infrastructure that makes the new passes checkable. Sections 4 to 11 take the optimizations in turn: the bounds-check passes, the range analysis they rest on, address folding, load folding, spill slots, back-edge copy placement, stored immediates and unrolling. Sections 12 to 16 cover validation, the measurements, what remains, what carries over to the RV32 backend, and the toolkit.

> [!summary]
> - **The checked build lost most of its checks without losing exactness.** Three passes on the wasm IR merge checks of one base, remove checks that a dominating check implies, and run innermost loops in a check-free copy when one test before the loop proves every access in bounds. The checked build went from 1.52 to 1.17 times native.
> - **A range analysis makes the risky folds safe.** WebAssembly's `i32.add` wraps modulo 2³² before an address is used; an x86 address does not. Folding clang's constant offsets into x86 addresses is correct only where an interval analysis with induction variables proves that the add cannot wrap.
> - **Four backend changes and loop unrolling removed most of the remaining overhead in the hot loops.** Loads fold into the arithmetic that uses them, a loop parameter and its back-edge argument share a spill slot, back-edge copies fall into the loop header, stored constants become immediates, and counted loops of one block are unrolled by 2, 4 or 8.
> - **The remaining gaps are ranked.** chacha20 (1.36 times native) needs a better spill choice; jacobi2d and matmul are at the level of clang's scalar code; nbody and sieve in the checked build need a range analysis that understands branch conditions and symbolic bounds.

## 1. Where phase 3 sits

Phase 2's report ended with three gaps, each shown in listings. Long straight-line loops spilled heavily, that is, kept many values in stack slots for lack of registers: chacha20's double round copied such values from one stack slot to another on every iteration. Address arithmetic was not folded: clang emits the constant part of an array index as a separate `i32.add`, phase 2 turned each into a `lea`, and seven of the nineteen instructions in jacobi2d's inner loop were `lea`s. And the checked build paid one compare and one branch per memory access, which made matmul 4.25 and jacobi2d 4.87 times slower than native code.

The phase 3 agent's brief made the bounds-check work mandatory, as passes on the wasm IR rather than in the x86-64 backend, so that the RV32 backend gets the same passes, together with the memory size in a register in x86-64's checked build. The rest was ordered by expected gain: loop-invariant code motion, load folding, address folding with a range analysis, better spilling. Every IR pass had to keep the spec suite passing on the interpreter, and every change had to pass the native spec suite in both builds, the test suite and the benchmark checksums. The agent worked on branch `ctk-006/phase3`, started from `d477c00`; the coordinator merged it into `ctk-006/wasm` as `341cf43`, so pull request #5 now holds phases 0 to 3.

Each change was judged with two instruments, because the machine's timing noise is larger than most single changes.

- **Static instruction counts.** The ticket script `scripts/07-hot-loops.ts` finds the natural loops of each function in a generated `.s` file and prints every innermost loop with its instruction count, memory and stack accesses, bounds checks, register moves and `lea`s. These counts do not depend on the load of the machine.
- **Alternating runs.** The first full table of phase 3 showed identical code varying by up to 1.7 times on single rows. From then on, `scripts/09-ab.ts` timed builds in rounds, each round timing every build once per benchmark, with the order of the builds reversed every other round, and reported the minimum over rounds (other processes can only add time) as well as the median.

After phase 3 the pipeline has three new IR passes before selection and three new steps in the backend:

```mermaid
flowchart LR
  tr["translate<br/>(wasm IR, SSA)"] --> un["unroll-loops<br/>(opt/unroll.ts)"]
  un --> bc["bounds-checks<br/>(checked build)"]
  bc --> co["merge · dominated ·<br/>version-loops · dominated<br/>(opt/checks.ts)"]
  co --> sel["select<br/>(addresses folded by ranges,<br/>stored immediates)"]
  un -. "plain build" .-> sel
  sel --> fl["fold-loads<br/>(x64/fold.ts)"]
  fl --> ra["register allocation"]
  ra --> sl["coalesce spill slots<br/>(common/slots.ts)"]
  sl --> lay["block layout<br/>(back-edge copies first)"]
  lay --> emit["emit"]
  rg["range analysis<br/>(opt/ranges.ts)"] -.-> un
  rg -.-> co
  rg -.-> sel
  style rg fill:#fee
  style co fill:#eef
  style un fill:#eef
```

The range analysis is not a pass. It computes, for each integer value, an interval containing every value it can take, and along the way recognizes **induction variables**, loop counters that change by a constant step. It has three clients: unrolling needs exact trip counts, loop versioning (running a loop in a copy without checks when a test before the loop passes) needs the largest address a loop reaches, and selection needs a proof that an add does not wrap.

## 2. One loop through phase 3

jacobi2d's stencil loop shows almost every change of the phase. For each interior point of a 512 by 512 grid of doubles, it adds the point and its four neighbours, multiplies by 0.2, and stores the result in a second grid. The point's own value is carried from the previous iteration, where it was loaded as the right neighbour. At the end of phase 2, the plain build emitted 19 instructions per point:

```asm
.L__ctkw_f0_8:
  lea r10d, [rcx + rsi]          ; row base + column offset
  lea r9d, [r10 + 2102280]       ; address of the store into the second grid
  lea r8d, [r10 + 5120]          ; one lea per neighbour …
  movsd xmm1, QWORD PTR [r15 + r8]
  addsd xmm1, xmm0               ; … a load and an add (xmm0: the point itself, carried)
  lea r8d, [r10 + 5136]
  movsd xmm0, QWORD PTR [r15 + r8]   ; the right neighbour: the next iteration's point
  addsd xmm1, xmm0
  lea r8d, [r10 + 9224]
  movsd xmm2, QWORD PTR [r15 + r8]
  addsd xmm1, xmm2
  lea r8d, [r10 + 1032]
  movsd xmm2, QWORD PTR [r15 + r8]
  addsd xmm1, xmm2
  mulsd xmm1, QWORD PTR [rip + .LCf3]
  movsd QWORD PTR [r15 + r9], xmm1
  lea esi, [rsi + 8]
  cmp esi, 4080
  jne .L__ctkw_f0_8
```

After phase 3 the loop is unrolled by two, and these 20 instructions cover two points:

```asm
.L__ctkw_f0_16:
  lea r8d, [rcx + rsi]
  addsd xmm0, QWORD PTR [r15 + r8 + 5120]     ; offset folded into the address, load into the add
  movsd xmm1, QWORD PTR [r15 + r8 + 5136]     ; the right neighbour, kept for the next copy
  addsd xmm0, xmm1
  addsd xmm0, QWORD PTR [r15 + r8 + 9224]
  addsd xmm0, QWORD PTR [r15 + r8 + 1032]
  mulsd xmm0, QWORD PTR [rip + .LCf3]
  movsd QWORD PTR [r15 + r8 + 2102280], xmm0  ; the store's offset folded too
  lea esi, [rsi + 8]                          ; no exit test: the trip count is even
.L__ctkw_f0_17:
  lea r8d, [rcx + rsi]
  addsd xmm1, QWORD PTR [r15 + r8 + 5120]     ; the second copy works on xmm1: no move between points
  movsd xmm0, QWORD PTR [r15 + r8 + 5136]
  addsd xmm1, xmm0
  addsd xmm1, QWORD PTR [r15 + r8 + 9224]
  addsd xmm1, QWORD PTR [r15 + r8 + 1032]
  mulsd xmm1, QWORD PTR [rip + .LCf3]
  movsd QWORD PTR [r15 + r8 + 2102280], xmm1
  lea esi, [rsi + 8]
  cmp esi, 4080
  jne .L__ctkw_f0_16
```

Four changes are visible, each with its own section.

- **The constant offsets are part of the addresses** (section 6). That needs a proof that `row + column + 5120` does not wrap modulo 2³², which the range analysis provides (section 5): the column runs from 0 to 4072 in steps of 8.
- **A load used once by the next add is the add's memory operand** (section 7). The right neighbour stays a separate load because it is used twice: in this point's sum, and as the next point's own value.
- **The loop runs two copies of its body per iteration** (section 11). The first copy has no exit test, because the loop always runs an even number of times (510), and the carried value alternates between `xmm0` and `xmm1`, so no move is needed between points.
- **Before unrolling, the carried value needed a copy on the back edge**, which the new block layout made fall into the loop header instead of jumping back to it (section 9). Unrolling then removed the copy.

The checked build's version has the same 20 instructions, because the loop runs in a copy without checks once one test before it has passed (section 4). In phase 2 it had five checks and 34 instructions per point.

The diary's static counts show the hot loops step by step, in instructions per original iteration of the plain build; a dash means the step did not change the loop.

| loop | phase 2 | address folding | load folding | slots and layout | unrolling |
|---|---:|---:|---:|---:|---:|
| jacobi2d stencil | 19 | 14 | 13 | 12 | 10 |
| matmul summation (×4 by clang) | 17 | 14 | 8 | — | 6.25 |
| matmul i-k-j inner (×2 by clang) | 17 | 15 | 13 | — | 11.25 |
| crc32 byte loop | 21 | 17 | 15 | — | 13.25 |
| sha256 rounds | 51 | 50 | 48 | 47 | 38.5 |
| nbody pair loop | 69 | — | 63 | 62 | — |
| chacha20 double round | 157 | — | — | 152 | — |

## 3. Making the passes checkable

Phase 1 established the rule that phase 3 relies on: every op of the wasm IR has an `eval`, so the reference interpreter can run the IR after any pass, and the spec suite checks the pass. The runner exposes passes by name: `npm run spec -- --legalize bounds,checks` runs the whole suite on the interpreter after the bounds legalization and the check optimization.

That rule alone does not catch a pass that removes a needed check. The interpreter's loads and stores test bounds themselves, so the access would still trap, with the same message the check would have produced. Phase 3 added a **strict mode**: the bounds legalization marks the module (`meta.boundsChecked`), the instance follows the mark, and an access that finds itself out of bounds fails with an error that is not a WebAssembly trap.

```ts
function accessEa(ctx: Instance, p: number, offset: number, n: number): number {
  const a = (p >>> 0) + offset;
  if (a + n > ctx.mem0().size) {
    if (ctx.strictBounds) throw new Error(`out-of-bounds access at ${a} (${n} bytes) that no mem.check covered`);
    trap('out of bounds memory access');
  }
  return a;
}
```

In a bounds-legalized module every access should be covered by a check that traps first, so an access that reaches this test out of bounds means a check was wrongly removed, and the suite fails. The two new ops follow the same rule; each `eval` is the op's exact meaning:

```ts
// mem.checks(p) {items: [[c, end], …]}: exactly the checks mem.check(i32.add(p, c)) with offset + bytes = end
eval: ([p], { items }, ctx) => { for (const [c, end] of items) ea(ctx, (p + c) | 0, 0, end); },
// mem.inbounds(p) {end}: 1 if u32(p) + end <= memory 0's size (computed without wrapping), else 0
eval: ([p], { end }, ctx) => ((p >>> 0) + end <= ctx.mem0().size ? 1 : 0),
```

The `(p + c) | 0` computes each member's address as `i32.add` does, wrapped to 32 bits; section 4.1 explains why that matters.

`compileWasm(bytes, { checked, opt, verify })` gained two options. `verify` runs the toolkit's `tk.std.verifySSA` after translation, after every IR pass and on the selected machine IR; the tests and the native spec runner turn it on, which closes an item phase 2 left open. `opt: false` compiles without the IR passes and the folds in selection, for comparisons. Finally, the new tests are **differential**: `test/differential.ts` runs a list of calls on the reference interpreter, on the interpreter after the passes under test (strict and verified), and natively in both builds, and compares every outcome. Memory is filled with distinct words first, so an access to the wrong address returns a wrong value rather than a plausible one.

## 4. Bounds checks

A **bounds check** compares the end of a memory access with the current memory size and branches to a trap. The default x86-64 build needs none because it relies on a **guard region**: the runtime reserves 8 GiB of address space per memory and makes only the current size accessible, so every out-of-bounds access faults, and a signal handler turns the fault into a trap. The checked build exists to compare fairly with wazero, which checks every access, and as the model for the RV32 backend, since the ESP32-P4 has no virtual memory with which to build a guard region.

Phase 2's checked build placed a `mem.check(p) {offset, bytes}` before every load and store. Phase 3 runs four passes after that legalization: merge, remove dominated checks, version loops, and remove dominated checks again (`checkOpt` in `src/opt/checks.ts`).

### 4.1 What a check must preserve

WebAssembly computes an access's address as `u32(p) + offset`, where `p` is an `i32` operand read as unsigned and `offset` is a constant of the instruction. The sum does not wrap, and the access is in bounds when `u32(p) + offset + bytes ≤ memsize`. Two properties constrain every transformation of checks.

The first is **trap order**. A module that traps must trap at the same access as before, after exactly the same stores, calls and global writes. A check may move earlier only across operations whose execution or omission nothing can observe.

The second is **wrapping**. clang computes the constant part of an index with an `i32.add`, which wraps modulo 2³², so a check of `p + c` says nothing about `p` itself. Conversely, the obvious combined condition for several checks of one base is stronger than the checks it replaces. Take `p = 0xFFFFFFF0` and 8-byte loads at `p + 32` and `p + 40`. The adds wrap, the addresses are 16 and 24, and both loads are legal in a memory of one page. The combined condition `u32(p) + 48 ≤ memsize` is false, because `u32(p)` is close to 2³², so a merged check that used only it would trap where WebAssembly does not. The diary records this as the observation that decided the design: a merged check needs an exact slow path.

### 4.2 Merging checks of one base

`merge-checks` works within one block. It splits each check's address into a base and a constant (`splitAddress` peels chains of `i32.add` with `i32.const` operands, the constant taken modulo 2³²) and groups the checks by base until it meets a **barrier**: any value that is not pure (an op is pure when it has no effect at all, a trap included), not a check and not a read, the reads being loads, `global.get`, `memory.size` and `mem.inbounds`. A group of two or more becomes one `mem.checks(base) {items}` at the place of the first.

Trapping at the first member's place is exact. Between the first and the last member there is no store, call, `global.set`, memory or table operation, and nothing that could trap differently, such as a division. The earlier trap skips only reads, which have no observable effect, and it is the same out-of-bounds trap. Members are restricted to `c < 2³¹` and `c + end < 2³¹`, so that the largest `c + end` fits a positive 32-bit displacement.

x86-64 emits a merged check as a fast test and an exact slow path out of line. In the checked jacobi2d, the stencil's five checks become:

```asm
  lea r8d, [rcx + rsi]
  lea r11, [r8 + 2102288]        ; base + max(c + end), in 64 bits: cannot wrap
  cmp r11, r14                   ; r14 holds memsize (section 4.5)
  ja .Lx0_cold                   ; rarely taken
.Lx1:
  …                              ; the five accesses
.Lx0_cold:                       ; after the function's blocks
  lea r11d, [r8 + 1032]          ; each member's address in 32 bits: wraps as i32.add does
  lea r11, [r11 + 8]
  cmp r11, r14
  ja .L__ctkw_f0_trap5
  …                              ; the same for 5120, 5136, 9224, 2102280
  jmp .Lx1
```

The fast test implies every member. If `u32(p) + max(c + end) ≤ memsize ≤ 2³²`, then for each member `u32(p) + c + end ≤ 2³²`, so `p + c` does not wrap, the member's address is exactly `u32(p) + c`, and its check passes. When the fast test fails, nothing is concluded from it: the slow path recomputes each member's address with a 32-bit `lea`, which wraps exactly as `i32.add` does, and traps only if a member really is out of bounds. The `p = 0xFFFFFFF0` case above takes the slow path, passes every member, and returns to the accesses.

### 4.3 Removing dominated checks

A block A **dominates** a block B when every path from the function's entry to B passes through A, so a check in A that has passed is a fact whenever B runs. `dominated-checks` walks the dominator tree with the facts of the checks above the current block, scoped per base, erases a check whose items are all implied, and trims a `mem.checks` whose items are partly implied. A passed check of `(base, c₀)` with end `E₀` implies a check of `(base, c)` with end `e` when

$$c_0 \le c \quad\text{and}\quad (c - c_0) + e \le E_0 .$$

The rule holds under wrapping. Let `a₀` be the passed check's wrapped address, so `a₀ + E₀ ≤ memsize ≤ 2³²`. The second address is `a₀ + (c − c₀)` modulo 2³², and since `a₀ + (c − c₀) + e ≤ a₀ + E₀ ≤ 2³²`, that sum does not wrap and the access ends within `a₀ + E₀`. The rule also holds across stores, calls and `memory.grow`, because WebAssembly memory never shrinks.

### 4.4 Loop versioning

The expensive checks are in loops, where each iteration checks a different address. **Loop versioning** removes them: the loop is copied, a test before the loop chooses the copy, and the copy that runs when the test passes has no checks. An **innermost loop** contains no other loop; a loop's **preheader** is the single block outside it whose edge enters the header, made by the pass when missing; an **induction variable** is a header parameter that changes by a constant step per iteration (section 5).

`version-loops` decomposes each check's address in an innermost loop into a **loop-invariant base**, defined outside the loop, plus a part with a known range `[lo, hi]`. The preheader then computes, per base, `mem.inbounds(base, hi + end)` with the largest `hi + end` of that base's checks, combines the tests with `i32.and`, and branches to the check-free copy when all pass and to the original loop otherwise. jacobi2d's IR after the pass (excerpt, printed with the ticket's `scripts/08-check-counts.ts --print`):

```text
  loop8:                                   ; the outer loop's body, now the preheader
    …
    %303 = mem.inbounds %91, end=2106360
    br %303, loop9.v(%62, %61), loop9(%62, %61)
  loop9:                                   ; the original loop, its checks merged
    %64 = arg                              ; the column offset: 0, 8, …, 4072
    %68 = arg                              ; the point's value, carried from the last iteration
    %65 = i32.add %91, %64
    mem.checks %65, [1032+8 5120+8 5136+8 9224+8 2102280+8]
    …
    %88 = i32.add %64, 8
    %90 = i32.ne %88, 4080
    br %90, loop9(%88, %75), next10()
  loop9.v:                                 ; the copy: the same values, no checks
    …
```

The base is `%91`, the row offset; the variable part is `%64` with range `[0, 4072]`; the largest member is `2102280 + 8`. The preheader therefore tests `u32(%91) + 4072 + 2102288 ≤ memsize`, the `end=2106360` of the listing.

The test implies every hoisted check in every iteration: if `u32(base) + hi + end ≤ memsize ≤ 2³²`, then for every part up to `hi`, `base + part` does not wrap and the access ends inside memory. When the test fails, the original loop runs with all its checks and traps exactly where it did. This is why a copy is needed. Hoisting the checks without one would make the loop trap before it starts, before earlier iterations have done their stores, and those stores remain visible after the trap.

On x86-64 the preheader's test becomes a fused compare-and-branch:

```asm
  lea r11, [rcx + 2106360]
  cmp r11, r14
  setbe r8b                      ; the unfused mem.inbounds, never read
  movzx r8d, r8b
  lea r11, [rcx + 2106360]       ; the fused branch on the same test
  cmp r11, r14
  jbe .L__ctkw_f0_28             ; the check-free copy
```

The listing shows a small inefficiency that I found while reading it; it is not in the diary. The test is computed twice, once into `r8`, which is overwritten before it is read, and once as the branch. The machine op `inbounds` is declared with an effect in `x64/ir.ts` (it reads the memory size, which can grow), so dead-code elimination keeps it after the selector has fused its use into the branch `brinb`. It costs four instructions per entry into the loop, not per iteration.

Values defined in the loop and used after it have two definitions once the loop is copied; `cloneLoop` (`src/opt/clone.ts`) makes them parameters of the loop's single exit block, and a loop with several exits and such values is not versioned. Each loop is versioned at most once, and `dominated-checks` runs once more afterwards. Several hot loops are not versioned, each for a reason the diary records: sieve's marking loop steps by a variable `i`; fannkuch's flip loop and quicksort's partition loops have two induction variables moving toward each other, so the exit test compares two loop values; and nbody's pair loop counts down from a value whose range the analysis cannot bound (section 5.3).

### 4.5 The memory size in a register

In phase 2 every check compared with `memsize` in memory: `cmp r11, QWORD PTR [rip + __ctkw_ctx + 8]`. Phase 3 keeps it in `r14` in functions with checks in loops: `r14` is saved in the prologue, loaded after it and after every call (the callee may grow memory), and not allocatable in that function.

The register is not free. `r14` is one of the five callee-saved registers available for values live across calls, and pinning it unconditionally made chacha20's double round, which contains no checks, grow from 157 to 171 instructions, and nbody's checked pair loop from 117 to 137. `pinPays` in `x64/module.ts` therefore allocates the function twice on copies, with and without `r14`, weighs the spill code of each by loop depth (10 per level), and pins only when the extra spill code is at most half the weight of the checks. In the regenerated checked build, every benchmark with checks pins `r14` in at least one function except chacha20. Copying a machine function exposed a toolkit property: `Module.clone()` does not copy `tk.regs`, the precoloured registers, so `cloneFn` copies them by position.

### 4.6 The checked build after the passes

The static counts of checks before and after `checkOpt`, without unrolling, from the ticket's script:

| benchmark | `mem.check` before | after: `mem.check` | `mem.checks` | `mem.inbounds` |
|---|---:|---:|---:|---:|
| fannkuch | 98 | 10 | 2 | 0 |
| sha256 | 87 | 43 | 3 | 5 |
| nbody | 85 | 20 | 28 | 1 |
| binary_trees | 34 | 8 | 1 | 0 |
| chacha20 | 29 | 6 | 3 | 0 |
| matmul | 25 | 15 | 4 | 4 |
| quicksort | 21 | 12 | 2 | 0 |
| jacobi2d | 20 | 6 | 3 | 4 |
| sieve | 17 | 14 | 1 | 0 |
| crc32 | 7 | 5 | 2 | 2 |

These counts include the slow copies, which run only when a preheader test fails. In the hot loops, the fast versions of jacobi2d's stencil (34 → 19 instructions) and matmul's inner loop (35 → 17) reached the plain build's counts. In the alternating runs, these passes alone brought the checked build to 0.818 of phase 2's checked code, with the large gains where loops were versioned: matmul from 2.09 to 1.04 and jacobi2d from 1.68 to 1.01 times phase 2's plain code.

## 5. The range analysis

A **range analysis** computes, for each integer value of a function, an interval `[lo, hi]` that contains every value it takes in any execution. `src/opt/ranges.ts` computes unsigned intervals of the `i32` values of the wasm IR, or "unknown". Three optimizations depend on it, so its soundness is theirs.

### 5.1 Intervals and transfer functions

Each op has a **transfer function** that computes the result's interval from its operands' intervals. An `i32.add` of `[a, b]` and `[c, d]` gives `[a + c, b + d]` when `b + d < 2³²` and unknown otherwise, since the sum might wrap; an add of a constant at or above 2³¹ (negative when read as signed) is a subtraction when the result stays non-negative. `i32.and` gives `[0, min(hi)]`, so a mask bounds its result. Shifts by a constant multiply or divide both bounds, a left shift only when the result fits; `rem_u` by a constant `m` gives at most `m − 1`; narrow loads, comparisons, `memory.size` and `select` have their obvious ranges.

The values are visited in reverse postorder until nothing changes. A block parameter that is not an induction variable takes the join, the smallest interval containing all the arguments its incoming edges pass. A parameter that has changed more than three times is **widened** to unknown, and the analysis stops after 20 rounds; if it has not reached a fixpoint by then, it returns no ranges at all. That rule was added with address folding: an interval from an unfinished iteration may be too narrow, and selection relies on ranges for exactness, so an absent range is safe and a wrong one is not.

### 5.2 Induction variables and trip counts

Intervals alone cannot bound a loop counter: the join of `0` and `i + 8` grows on every round until it is widened. The analysis therefore recognizes induction variables directly. A header parameter `p` is one when the loop's single back edge passes `p + s` for a constant step `s` and the entering edges pass values of known range. The **trip count**, the number of times the header runs per entry, comes from the **latch**, the block whose edge returns to the header. Its terminator must be a `br` with one edge back and one edge out of the loop, and its condition must compare the next value `n = p + s` (or `p`) with a constant bound `B`, by equality, inequality or an order, signed or unsigned; a bare `n` counts as `n ≠ 0`.

From the initial range, the step and the test, `inductionRange` derives every value `p` takes. In jacobi2d's stencil, `%64` starts at 0, its next value is `%64 + 8`, and the loop continues while that is not 4080. The distance is a multiple of the step, so the header runs 510 times and `%64` takes `0, 8, …, 4072`. The rules are where correctness lives:

- **An inequality test needs a step that divides the distance.** A counter stepping by 8 from 0 towards 4084 passes 4084 without equalling it and wraps around 2³²; every value it takes, before and after wrapping, is a multiple of 8, so the test never ends the loop, and any interval would be wrong. `inductionRange` gives no range then.
- **An order test must not let any value wrap.** For `n < B` with a positive step, the largest value the header sees plus one step must stay below 2³² (below 2³¹ for a signed test).
- **Signed tests are accepted while every value stays below 2³¹,** where signed and unsigned order agree, and so is the count-down idiom `n > −1` (signed) for a counter that starts below 2³¹.

Other parameters of the same loop with a constant step are **derived** induction variables; they take as many steps, so their range is their initial range extended by `(trips − 1) · step`. An induction variable also records whether its trip count is **exact**: it is when the counter starts at one value and the loop is one block, so the latch is the only exit. Otherwise `trips` is an upper bound. Unrolling (section 11) needs the exact count.

### 5.3 What the analysis does not do

The cases it misses explain the remaining gaps of the checked build.

- **No branch refinement.** nbody's pair loop counts down from the outer loop's counter, whose range is `[0, 4]`. A count-down loop started at 0 would wrap around, and the loop is only entered when its start is nonzero, behind a `br gt_u(%126, %127)`. The analysis does not narrow a value's range on the edges of a branch that tests it, so the counter has no range, and neither do the addresses derived from it.
- **No symbolic bounds.** sieve's marking loop runs `j += i` while `j < n`; neither step nor bound is a constant.
- **No signed ranges.** crc32's loop counts a negative index up to 0, so `i + 17409` wraps as an unsigned sum; folding it would need signed intervals and sign-extended registers.

## 6. Folding address arithmetic

An x86-64 memory operand has the form `[base + index·scale + disp]` with a scale of 1, 2, 4 or 8 and a signed 32-bit displacement, and the processor computes it in 64 bits. Phase 2 used `[r15 + index + offset]`, where `r15` holds the memory base and the index is the WebAssembly address operand, zero-extended, so every constant add and shift that clang emitted before an access stayed a separate instruction.

Folding `i32.add x, k` into the displacement looks like a peephole, and it is wrong in general. WebAssembly computes `u32(x + k mod 2³²) + offset`: the add wraps before the offset is added. x86 computes `r15 + x + k + offset` without wrapping. The two agree only when `x + k` does not wrap.

A concrete counterexample: `x = 0xFFFFFFF0` and `k = 32`. WebAssembly computes the address `(0xFFFFFFF0 + 32) mod 2³² = 16`, in bounds in any memory of at least one page, and the load returns the word at address 16. The folded operand `[r15 + x + 32]` addresses `r15 + 2³² + 16`, in the guard region, so the folded load faults and traps where WebAssembly returns a value. The other direction fails as well: with `i32.add x, −8` and `x = 4`, WebAssembly's address is `0xFFFFFFFC`, at the top of the 4 GiB space, while the folded address is `r15 − 4`, below the memory, where anything may be mapped. Shifts have the same problem: `y << 3` wraps when `y ≥ 2²⁹`; `index·8` does not.

The selector's `memOperand` (`src/backend/x64/select.ts`) therefore folds only under conditions on the operand's range. Selection turns `i32.add x, k` into the machine op `leai x, k`, a 32-bit `lea` with a displacement. With `k` read as a signed 32-bit number and `x` in `[lo, hi]`, the address folds the add when

$$lo + k \ge 0, \qquad hi + k < 2^{32}, \qquad k + \text{offset fits a displacement}.$$

The first condition excludes the negative wrap, the second the positive one. If the index is then a shift left by 1, 2 or 3 of a value `y`, the shift becomes the scale when `hi(y)·2ˢ < 2³²` and the displaced range stays within `[0, 2³²)`. The proof also relies on a backend invariant: an `i32` in a 64-bit register is zero-extended, which x86-64 guarantees because every 32-bit operation clears the upper half of its destination. Selection works on lowered machine values, which are not always the wasm values the ranges describe, so the selector records which wasm value each lowered value came from and asks for exactly that value's range. Checks fold the same way: `memcheck`, `memchecks` and `inbounds` take the folded scale and displacement, and the slow path of a merged check still wraps each member's address in 32 bits.

`test/fold.test.ts` probes the boundaries, for example `(x & 0xffff) − 8`, which wraps for `x < 8` and must not fold; `((x & 0x3fffffff) << 3) + 16`, whose shift wraps for `x = 2²⁹` so the load reads address 16; and `i + 512` for `i` from `2³² − 256` in steps of 16, which wraps to addresses 256 to 496 and must neither fold nor have its check hoisted. The test asserts that the expected folds appear in the assembler and compares all outcomes with the reference interpreter. Removing `hi + k < 2³²` makes it fail. Removing `lo + k ≥ 0` is not detected, and the diary explains why: the case folds to `[r15 − 4]`, which happens to be unmapped, and the signal handler classifies any fault inside compiled code as an out-of-bounds trap, which is also WebAssembly's outcome for the wrapped address. The condition stays, because memory below `r15` may be mapped.

In the alternating runs, address folding was the largest measured gain of the plain build: jacobi2d at 0.72 of phase 2's time, crc32 at 0.81, nbody at 0.93, and 0.920 in the geometric mean over nine benchmarks with memory loops (binary_trees was left out because its code was identical in the compared builds). This answers phase 2's open question whether the fold was worth a range analysis or load folding would recover most of jacobi2d's gap: the fold took jacobi2d to 0.72, load folding on top of it only to 0.71.

## 7. Folding loads into arithmetic

x86 arithmetic instructions accept one memory operand: `addsd xmm0, QWORD PTR [m]` adds a double from memory to a register. `foldLoads` in `src/backend/x64/fold.ts`, a pass on the machine IR after selection, turns a load whose only use is a float add, subtract, multiply or divide, or an integer add, subtract, and, or, xor or multiply, into that instruction's memory operand; a two-register add, which selection emits as a `lea`, becomes `add r, [m]`.

Moving a load down to its user is legal only if nothing between them can observe the move. The user must be the load's only use, in the same block, and only these may lie between them:

- **pure ops**, which have no effects;
- **other memory reads**: if either traps, it is the same out-of-bounds trap, and nothing observable happened in between;
- **bounds checks**, since each guards its own access and the moved load's check stays before it;
- **conversions that cannot trap**, which are all except the truncations of floats to integers.

A store stops the fold, because the value read could change, and so does anything that traps differently. The test `lddiv` loads from `x − 1` and then divides 100 by `x`. For `x = 0` the load reads address `0xFFFFFFFF`, out of bounds, so WebAssembly traps with "out of bounds memory access" before the division could trap with "integer divide by zero"; moving the load past the division would change the trap. Only the right operand of a subtraction or division folds, since `subsd x, [m]` computes `x − m`.

matmul's summation loop shows the effect together with address folding. In phase 2 it took 15 instructions per four elements plus a back-edge block of two:

```asm
.L__ctkw_f1_16:
  lea r8d, [rcx + rdx]
  movsd xmm0, QWORD PTR [r15 + r8]
  addsd xmm0, xmm1               ; the running sum is in xmm1 …
  lea edi, [r8 + 8]
  movsd xmm1, QWORD PTR [r15 + rdi]
  addsd xmm0, xmm1
  …                              ; two more lea, movsd, addsd
  lea edx, [rdx + 32]
  cmp edx, 2048
  jne .L__ctkw_f1_20
  …
.L__ctkw_f1_20:
  movaps xmm1, xmm0              ; … and moves back there on every iteration
  jmp .L__ctkw_f1_16
```

In phase 3, each of the eight unrolled copies is six instructions, and the sum stays in `xmm0`:

```asm
.L__ctkw_f1_30:
  lea edi, [rcx + rdx]
  addsd xmm0, QWORD PTR [r15 + rdi]
  addsd xmm0, QWORD PTR [r15 + rdi + 8]
  addsd xmm0, QWORD PTR [r15 + rdi + 16]
  addsd xmm0, QWORD PTR [r15 + rdi + 24]
  lea edx, [rdx + 32]
```

The back-edge move disappeared as a side effect: once the first load is folded, the add's register operand is the running sum itself, which is tied to the result, so the parameter and its back-edge argument coalesce. Load folding alone took this loop from 14 to 8 instructions, and matmul from 0.95 to 0.85 of phase 2's time in the alternating runs; other benchmarks moved within the noise.

Load folding does not always save an instruction. matmul's i-k-j loop multiplies a loop-invariant value by loaded elements. Phase 2 emitted `movsd xmm0, [m]; mulsd xmm0, xmm2`, leaving the invariant in `xmm2` untouched. After the fold, the register operand of `mulsd` is the tied destination, so the invariant is copied first: `movaps xmm1, xmm0; mulsd xmm1, [m]`. The count is the same; this observation is mine, from the regenerated listing. Two early attempts failed, as the diary records: a mutation letting loads pass everything went undetected because the tests used `i32.add`, which the pass did not yet fold as a `lea`; and `mulsd` did not fold while every conversion counted as an effect.

## 8. One spill slot for a loop parameter and its argument

A value's **live range** is the set of program points where it holds something that will still be read. When the register allocator cannot give every value a register, it **spills** some: a spilled value lives in a stack slot, stored after its definition and reloaded before each use. A spilled block parameter lives in its slot as well, and each incoming edge stores its argument there.

Phase 2's spiller gave each spilled value its own slot. In a loop whose header parameter is spilled, the value passed on the back edge may also be spilled, into a different slot, so every iteration copies one slot into another through a register. chacha20's back edge in phase 2 had two such copies:

```asm
.L__ctkw_f0_17:                  ; after the function's return, every iteration
  mov QWORD PTR [rsp + 0], rdx
  mov rcx, QWORD PTR [rsp + 24]
  mov rdx, QWORD PTR [rsp + 40]
  mov r13, QWORD PTR [rsp + 72]  ; slot → register …
  mov QWORD PTR [rsp + 80], rax
  mov rax, QWORD PTR [rsp + 88]
  mov QWORD PTR [rsp + 96], r14
  mov QWORD PTR [rsp + 104], r13 ; … → another slot
  mov r13, QWORD PTR [rsp + 208]
  mov QWORD PTR [rsp + 128], r13 ; the loop counter's next value into the parameter's slot
  mov r13, QWORD PTR [rsp + 224]
  jmp .L__ctkw_f0_7
```

`coalesceSlots` in `src/backend/common/slots.ts` treats slots after allocation as the allocator treats registers. A backward dataflow computes where each slot is live, with reloads reading and spills writing. Two slots **interfere** when one is stored while the other is live, except, by Chaitin's rule for moves, the source of a copy `r = reload a; spill r → b` at that copy, where both hold the same value. Copies through memory are weighted by loop depth and merged heaviest first when no members of the two classes interfere. After renumbering, a store of what was just read from the same slot is removed, with its reload if nothing else reads it. The module is target-independent: the caller names its spill and reload ops. In phase 3 the same block has seven moves instead of eleven, and it sits before the loop header (section 9):

```asm
.L__ctkw_f0_16:
  mov QWORD PTR [rsp + 0], rdx
  mov rcx, QWORD PTR [rsp + 24]
  mov rdx, QWORD PTR [rsp + 40]
  mov QWORD PTR [rsp + 80], rax
  mov rax, QWORD PTR [rsp + 88]
  mov QWORD PTR [rsp + 96], r14
  mov r13, QWORD PTR [rsp + 200]
.L__ctkw_f0_17:                  ; the loop header
```

chacha20's double round went from 157 to 153 instructions (stack accesses 39 → 35) and its frame from 240 to 208 bytes; elsewhere one copy disappeared in nbody's outer loop. The gain is small, as expected, because phase 2 had already removed reloads directly after a store to the same slot. What remains in chacha20's back edge moves values between registers and slots, which only live-range splitting can remove (section 14). A first implementation rewrote edge arguments to drop leftover reloads and broke chacha20's checksum, for a reason not found; the final version leaves the IR alone and lets the emitter skip a reload that no use reads from a register. `test/slots.test.ts` includes two words swapped on every iteration, a copy between two spilled parameters whose slots interfere, without which ignoring interference went undetected.

## 9. Back-edge copies before the loop header

Phase 2 split **critical edges**, edges from a block with several successors to a block with several predecessors, so that the copies a block-parameter edge needs have a block of their own. A loop's back edge from a conditional branch is such an edge whenever its copies were not all coalesced away, and reverse postorder placed the copy block after the loop body. Every iteration then took two branches: the conditional branch to the copy block, and its jump back to the header. Phase 2's sha256 rounds ended this way, with eight moves and a `jmp`.

`layoutBlocks` (`src/backend/common/layout.ts`) now moves such a block to just before the header. It does so when the copy block is the loop's only latch (after edge splitting, the latch is the copy block itself), is not the header, ends in an unconditional jump, and has a single predecessor that ends in a conditional branch. The block then falls into the header, and the code before the loop jumps over it once per entry. chacha20's listing in section 8 shows the result: the code before the loop ends in `jmp .L__ctkw_f0_17`, the loop's conditional branch is `jne .L__ctkw_f0_16`, and `.L__ctkw_f0_16` falls into `.L__ctkw_f0_17`.

Twelve hot loops lost a `jmp`, among them sha256's rounds (48 → 47), jacobi2d's stencil (13 → 12) and three loops of binary_trees (13 → 12). The diary's rationale is that a taken branch redirects instruction fetch and that Tiger Lake executes at most one or two taken branches per cycle, which limits a short loop with two of them per iteration. Neither this change nor slot coalescing showed in the alternating runs: the geometric means before and after differed by about 1 %, while sieve, whose code was byte-identical in both builds, measured minimums of 644 and 729 ms.

## 10. Stored constants as immediates

sieve's marking loop stores a zero byte on every iteration, and phase 2 first materialized the zero in a register:

```asm
.L__ctkw_f1_6:
  lea r9d, [rcx + rax]
  xor r8d, r8d
  mov BYTE PTR [r15 + r9], r8b
  lea ecx, [rcx + rdi]
  cmp ecx, ebx
  jb .L__ctkw_f1_6
```

A store of an integer constant is now the machine op `storei`, and the loop has five instructions:

```asm
.L__ctkw_f1_6:
  lea r8d, [rcx + rax]
  mov BYTE PTR [r15 + r8], 0
  lea ecx, [rcx + rdi]
  cmp ecx, ebx
  jb .L__ctkw_f1_6
```

The constant is cut to the store's width in a form the assembler accepts and the processor interprets correctly:

| store | immediate | why |
|---|---|---|
| 8 bits | `k & 0xff` | GNU `as` accepts a byte immediate in −128…255 |
| 16 bits | `k & 0xffff` | a word immediate in −32768…65535 |
| 32 bits | `k \| 0` | the constant as a signed 32-bit value |
| 64 bits | `k`, only if it fits a signed 32-bit value | x86 sign-extends a 32-bit immediate in a 64-bit store |

The tests store `0x1ff` as a byte (255 is stored), −2 as a 16-bit word (65534) and −3 as an i64, and check that an `i64.store32` of `0x123456789` does not produce an immediate beyond 32 bits. The checked version of sieve's loop has eight instructions, its check against `r14`; it is not versioned, because its step is not a constant:

```asm
.L__ctkw_f1_7:
  lea r8d, [rcx + rax]
  lea r11, [r8 + 1]
  cmp r11, r14
  ja .L__ctkw_f1_trap5
  mov BYTE PTR [r15 + r8], 0
  lea ecx, [rcx + rdi]
  cmp ecx, ebx
  jb .L__ctkw_f1_7
```

## 11. Unrolling counted loops

After the layout change, sha256's round loop still spent 8 of its 47 instructions on register moves. The rotation of the working variables, `h = g, g = f, …, b = a`, passes every carried value to a different header parameter, so the back edge is a permutation of eight values, of which the allocator can coalesce only a few pairs. **Loop unrolling** runs several copies of the body per iteration. Between copies the rotation is a renaming, copy 2 reading where copy 1 wrote, and only the edge from the last copy back to the first is a permutation.

### 11.1 Which loops, and how

`unrollLoops` in `src/opt/unroll.ts` is a pass on the wasm IR, so it is target-independent. It runs after translation and before the bounds legalization, in both builds, and unrolls a loop when:

- the loop is a single block, so the latch is its only exit;
- a header parameter is an induction variable with an exact trip count `T` (section 5.2);
- `T ≥ 16` (`MIN_TRIPS`), the block has at most 64 values (`MAX_BODY`), and some `k` of 8, 4 or 2 divides `T` with `k · n ≤ 320` values in all (`MAX_VALUES`); the largest such `k` is used.

The pass makes `k − 1` copies of the block with `cloneLoop`. The original block jumps to copy 1, each copy to the next, and the last copy keeps the conditional branch, back to the original block or out of the loop; the exit tests of the first `k − 1` blocks are dropped.

```mermaid
flowchart LR
  pre["preheader"] --> H["block<br/>(test dropped)"]
  H --> C1["copy 1<br/>(test dropped)"]
  C1 --> C2["copy 2<br/>(test dropped)"]
  C2 --> C3["copy 3<br/>i' = i + 4s<br/>test kept"]
  C3 -- "continue" --> H
  C3 -- "exit" --> ex["exit block<br/>(values from copy 3)"]
```

Dropping the tests is correct only with an exact trip count. If the header runs exactly `T` times per entry and `k` divides `T`, the loop leaves after a multiple of `k` iterations, so only the test in the last copy can be false. A trip count that is only an upper bound would allow an earlier exit, which a dropped test would miss. Values of the loop used after it come from the last copy, as parameters of the exit block.

### 11.2 How ranges follow the induction step

Unrolling broke the range analysis at first. After unrolling by `k`, the back edge passes the last copy's next value: copy 1's parameter is the original block's `p + s`, copy 2's is copy 1's value plus `s`, and so on. The analysis did not see an induction variable in this chain, so the unrolled loop had no ranges, no folded addresses and no versioned checks. In the agent's first build, matmul's summation loop went from 8 to 9.25 instructions per iteration instead of down, every address a separate `lea`.

The fix is in `stepOf`, which follows a value back to `p` through adds and subtractions of constants and through parameters of blocks that have exactly one incoming edge. For the unrolled loop it finds `p + s + … + s`, which is `p + k·s`, a constant step again. Following a parameter is sound because a block with one incoming edge is entered only through that edge, so its parameter equals that edge's argument in the same iteration. The diary's lesson: a pass that copies code needs the analyses that read the code to see through the copies.

### 11.3 What unrolling bought

The pass unrolled 22 loops in the benchmarks, most by 8; jacobi2d's two stencils by 2 (510 trips) and sha256's rounds by 4. Per original iteration:

| loop | before | unrolled |
|---|---:|---:|
| sha256 rounds (by 4) | 47 | 38.5 |
| sha256 message schedule | 30 | 27.25 |
| matmul summation | 8 | 6.25 |
| matmul i-k-j inner | 13 | 11.25 |
| jacobi2d stencil (by 2) | 12 | 10 |
| crc32 byte loop | 15 | 13.25 |
| binary_trees | 12 | 8.4 |
| chacha20 double round | 152 | 152 (not unrolled) |

In phase 2, sha256's round loop ended with eight moves and a jump:

```asm
.L__ctkw_f1_7:
  mov r13, rdi
  mov rdi, r10
  mov r10, r9
  mov r9, rbp
  mov rbp, r8
  mov r8, rdx
  mov rdx, rsi
  mov rsi, rbx
  jmp .L__ctkw_f1_5
```

In the unrolled loop, the junctions between copies that I read have two moves each (`mov r10, r12; mov r12, rbx`), and four rounds take 154 instructions. The checked build's fast versions have the same counts except sha256's rounds, at 40.5 per round. The diary attributes this to "two spill accesses per 4 rounds"; the regenerated listing has eight stack accesses per four rounds, two per round, which matches the difference of two instructions per round.

Two failures set the limits. Unrolling chacha20's double round (148 values, 10 trips) by 2 gave 324 instructions per two rounds with 93 stack accesses, against 2 × 152 with 70, which set `MAX_BODY`. Fully unrolling chacha20's 8-word keystream loop made the double round of the same function worse (168 instructions, 47 stack accesses instead of 35), although the double round itself was not unrolled, because the allocator chooses spills by cost over the whole function; that set `MIN_TRIPS`. Unrolling is also the last change that showed clearly in time: in the alternating runs against native, the plain build went from 1.175 to 1.126 times native (geometric mean of minimums) and the checked build from 1.205 to 1.188.

## 12. Validation

Every change passed the same gates before its commit, and the coordinator reran them on the final state.

| gate | result |
|---|---|
| spec suite on the interpreter, strict, after `bounds,checks` and after `unroll,bounds,checks` | v1 18,830 passed, v2 27,343 passed, 0 failed |
| spec suite natively, plain and checked, `verifySSA` on every compile | v1 18,830 / v2 27,343 passed, 0 failed; 1 and 2 commands trap with another message, as in phase 2 |
| `npm test`, with and without the toolkit's `TK_CHECKS=1` | 138 of 138 at the end of the phase |
| benchmark checksums | all 13 equal native's, in both builds |

The tests were themselves tested by mutation: the agent broke a condition, confirmed that a test failed, and restored the file. The diary records these mutations, among others:

| mutation | detected by |
|---|---|
| `mem.inbounds` always 1 | strict interpreter: `out-of-bounds access at 65536 (4 bytes) that no mem.check covered` |
| merging across stores | interpreter and native tests |
| the dominance rule loosened to `\|c − c₀\| + e ≤ E₀ + 8` | interpreter and native tests |
| address fold without `hi + k < 2³²` | native test |
| address fold without `lo + k ≥ 0` | **not detected** (section 6) |
| slot interference ignored | native test, once the swapped pair was added |
| unrolled back edge to copy 1 instead of the block | both unroll tests |

## 13. The results

The final table was measured at the build of `fa698a0` from 00:39:46 to 00:48:26, after the agent waited for the load to fall below 2.5; the load average was 2.04 at the start and 1.64 at the end. Each time is the median of nine calls of `bench_run(n)` after one warm-up call, in a fresh process per engine and benchmark, and every engine's checksum agrees with native's. The file is `apps/wasm/bench/results/2026-12-06-f.md`; phase 2's is `2026-12-05-f-4.md`. Ratios are times relative to native clang `-O2`; lower is faster.

| benchmark | ours, phase 2 | ours, phase 3 | checked, phase 2 | checked, phase 3 | native-novec | wazero |
|---|---:|---:|---:|---:|---:|---:|
| fib | 1.22 | 1.08 | 1.13 | 1.05 | 1.05 | 2.09 |
| sieve | 1.22 | 1.07 | 1.46 | 1.22 | 1.04 | 1.92 |
| matmul | 2.02 | 1.60 | 4.25 | 1.63 | 1.63 | 5.79 |
| nbody | 1.29 | 1.17 | 2.02 | 1.36 | 1.12 | 2.80 |
| mandelbrot | 1.04 | 1.00 | 1.05 | 1.04 | 1.00 | 1.19 |
| fannkuch | 0.92 | 0.93 | 1.23 | 0.99 | 1.11 | 1.74 |
| sha256 | 1.28 | 1.15 | 1.40 | 1.20 | 1.02 | 2.09 |
| chacha20 | 1.30 | 1.36 | 1.50 | 1.42 | 1.01 | 2.01 |
| crc32 | 1.24 | 0.80 | 1.25 | 0.82 | 0.79 | 1.08 |
| quicksort | 1.06 | 1.05 | 1.20 | 1.11 | 1.03 | 1.60 |
| xorshift64 | 0.94 | 0.97 | 0.94 | 0.93 | 1.01 | 1.00 |
| jacobi2d | 3.02 | 1.93 | 4.87 | 1.88 | 1.80 | 10.61 |
| binary_trees | 0.80 | 0.82 | 0.85 | 0.93 | 0.95 | 1.69 |
| **geometric mean** | **1.25** | **1.11** | **1.52** | **1.17** | **1.09** | **2.12** |

The last two columns are from the phase 3 table. From the JSON, ours is 1.115 times native, 1.020 times native-novec and 0.526 times wazero's compiler, and the checked build 1.167, 1.067 and 0.551; in phase 2 the same ratios were 1.25, 1.11 and 0.57, and 1.52, 1.34 and 0.69.

**The checked build changed most.** matmul (4.25 → 1.63) and jacobi2d (4.87 → 1.88) are at the plain build's level, which is where loop versioning removed every check from the hot loops. nbody (1.36 against 1.17 plain) and sieve (1.22 against 1.07) keep checks in their hot loops, for the reasons in section 4.4. **jacobi2d and matmul are at the level of scalar native code:** clang vectorizes both natively, and its scalar code takes 1.80 and 1.63 times the vectorized time, against ours at 1.93 and 1.60.

**The noise is still about ±15 % per row.** fib and xorshift64 compile to byte-identical assembler in phase 2 and phase 3, in both builds (I compared the files), yet fib's plain row moved from 1.22 to 1.08 (653 to 581 ms) and xorshift64's time from 424 to 440 ms. wazero's code did not change either, and its geometric mean moved from 2.19 to 2.12. Two rows need care for the same reason:

- **crc32 at 0.80 does not mean faster than native.** Native crc32 took 636 ms in this table, against 495 ms in phase 2's and 500 ms for native-novec in this one; against native-novec, ours is 1.01. Our own time fell from 614 to 506 ms, which agrees with the alternating runs (0.81 of phase 2's time after address folding).
- **chacha20 at 1.36 against 1.30 does not mean slower than phase 2.** Its double round lost five instructions, and the alternating runs that compared builds directly showed no consistent change (1.00 of phase 2 in one session; 1.32 and 1.37, then 1.32 and 1.30 times native in later ones).

The alternating runs (three rounds each, steps 6, 9 and 11 of the phase 3 diary) are the better evidence for individual changes. Their geometric means, over ten memory-heavy benchmarks in the first session and all thirteen in the later two:

| diary step | comparison | geometric mean (minimum over rounds) |
|---|---|---|
| 6 | checked: bounds passes, + address folding, + load folding, against phase 2's checked code | 0.818, 0.781, 0.758 |
| 6 | plain: + address folding, + load folding, against phase 2 (without binary_trees) | 0.920, 0.904 |
| 9 | plain, against native: after load folding, after slots and layout | 1.156, 1.169 (within the noise) |
| 11 | plain, against native: before and after unrolling | 1.175, 1.126 |
| 11 | checked, against native: before and after unrolling | 1.205, 1.188 |

**An independent spot check.** After the agent reported, the coordinator rebuilt from the branch head and timed the five benchmarks with the largest ratios again under the timing marker, from 00:52:47 to 00:55:59 (load 2.88 at the start, 2.39 at the end; a process named `MainThread` was at 100 % at the start).

| benchmark | ours (table) | ours (spot check) | checked (table) | checked (spot check) |
|---|---:|---:|---:|---:|
| matmul | 1.60 | 1.76 | 1.63 | 1.62 |
| nbody | 1.17 | 1.18 | 1.36 | 1.23 |
| sha256 | 1.15 | 1.14 | 1.20 | 1.15 |
| chacha20 | 1.36 | 1.34 | 1.42 | 1.38 |
| jacobi2d | 1.93 | 2.03 | 1.88 | 1.96 |
| geometric mean | 1.41 | 1.45 | 1.48 | 1.44 |

The rows agree within about 10 %, nbody's checked row differing most, and the geometric means within 3 %.

## 14. What remains

The agent's last diary step ranks the remaining work by expected gain:

1. **chacha20: spill choice and live-range splitting** (1.36 and 1.42 times native; clang's scalar code 1.01). Its double round has 35 stack accesses in 152 instructions, clang's 28 in about 140. In the regenerated listing, the loop counter itself lives in a stack slot inside the double round (`mov rcx, [rsp + 120]; lea ecx, [rcx − 1]; mov [rsp + 120], rcx; test ecx, ecx; jne`), and the block after the loop reloads the same slot `[rsp + 112]` before each of its stores; these two observations are mine, not the diary's. Phase 2's other spilling items, live-range splitting and spill choice by use density in loops, are not done.
2. **jacobi2d and matmul** (1.93 and 1.60) are at native-novec's level (1.80 and 1.63); going further needs SIMD.
3. **nbody and sieve in the checked build** (1.36 against 1.17 plain; 1.22 against 1.07) need branch refinement in the range analysis and versioning against a symbolic bound.
4. **sha256** (1.15) still copies before every rotate (`mov r12, rdi; rol r12d, 30`) and computes `~e & g` in three instructions (`mov rax, rcx; xor eax, −1; and eax, edx`). BMI's `rorx` and `andn` would remove the copies, but need a decision about which CPU features the compiler may assume.
5. **Loop-invariant code motion** was not done; xorshift64 loads its 64-bit constant twice per iteration, though it already runs at 0.97.
6. **Unrolling with a remainder loop**, and of loops whose trip count is not a known constant.

Two smaller observations from the regenerated listings belong on the same list: the duplicate `mem.inbounds` in versioned preheaders (section 4.4), and the copy of the invariant before each folded `mulsd` in matmul (section 7).

## 15. What carries over to the RV32 backend

The bounds-check work was put on the wasm IR so that the RV32 backend could use it, and that part transfers most directly.

- **The IR passes are target-independent.** `opt/checks.ts`, `opt/ranges.ts`, `opt/clone.ts` and `opt/unroll.ts` work on the wasm IR, and the interpreter checks them with the spec suite. They matter more on RV32, where every access is checked because there is no guard region.
- **The RV32 pipeline does not run them yet.** The RV32 legalization in this branch derives its IR from the wasm IR and inherits `mem.checks` and `mem.inbounds`; its legality test excludes them through `CHECK_OPT_OPS`, because its list of legal ops, owned by the CTK-007 work, does not include them. Running `checkOpt` there means listing both ops as legal (both are `i32`-only) and selecting them; `unrollLoops` can run before the legalizations.
- **Two backend pieces are in `common/`.** `coalesceSlots` takes the target's spill and reload op names, and the layout change applies to any backend that calls `layoutBlocks`; the RV32 backend in this branch calls neither yet.
- **The x86-64 folds do not transfer as such.** RISC-V addresses memory as a register plus a signed 12-bit immediate, with no scaled index and no memory operands in arithmetic, so load folding and the scaled-index fold have no RV32 equivalent, and a stored zero comes from the zero register.

Two points are my inference, not something the sources specify. On x86-64 the fast test of a merged check computes `u32(p) + max(c + end)` in a 64-bit register, where it cannot wrap; on a 32-bit target that sum can wrap, so the RV32 selection of the two ops needs its own formulation, such as a comparison against `memsize − end` with a guard, or a carry check. And if the RV32 backend forms host addresses as `membase + address` in 32-bit registers, then `membase + x + k` wraps modulo 2³² exactly as WebAssembly's `x + k` does, so moving a small `i32.add` constant into the 12-bit offset would need no range proof there; the bounds check still tests the wrapped WebAssembly address.

## 16. The toolkit after phase 3

Phase 3 did not change the toolkit; its commits touch only `apps/wasm` and the ticket. The toolkit's analyses were sufficient: dominators, natural loops with latches and depth, depth-first orders, and the pass and lowering machinery. Two needs are recorded. `Module.clone()` does not copy `tk.regs`, so a copied machine function loses its precoloured registers, and the backend copies them by position. And backend machinery keeps accumulating in the app: `common/` now holds slot coalescing and `opt/` a range analysis and loop cloning, candidates for the toolkit on the same terms phase 2 named for the register allocator and liveness, once a second backend uses them.

## Open questions

- How much of chacha20's gap would live-range splitting recover, and how much a better spill choice? The allocator's sensitivity to unrelated loops in the same function points at the spill choice, but that was not measured.
- Is branch refinement enough for nbody's pair loop, or does it also need versioning against the outer loop's bound?
- Should the compiler assume BMI (`rorx`, `andn`) on x86-64, or choose at load time?
- Does loop versioning ever cost more than it saves? It doubles the code of every versioned loop and has no cost model. The diary's first table showed binary_trees' checked row against the change (1.31 against 1.04) and attributed it to "its versioned loops", but the static counts show no versioned loop in binary_trees, so that row is not evidence either way.

## Near-term next steps

- RV32: run `unrollLoops` and `checkOpt` in the RV32 pipeline, list `mem.checks` and `mem.inbounds` as legal, and formulate the fast test in 32 bits.
- x86-64: spill choice and live-range splitting for chacha20; branch refinement and symbolic bounds in the range analysis; let dead-code elimination remove an `inbounds` whose only use was fused into a branch.

## Key points

- The checked build's checks are removed by IR passes that are exact under WebAssembly's trap order and wrapping: merging needs a span with nothing observable and an exact slow path, dominance holds because memory never shrinks, and loop versioning needs a copy because a hoisted check must not trap before earlier iterations' stores.
- A strict interpreter mode, in which an access no check covered is an error rather than a trap, lets the spec suite detect a wrongly removed check.
- Folding `i32.add x, k` into an x86 address is correct only when `x + k` provably does not wrap: with `x = 0xFFFFFFF0` and `k = 32`, WebAssembly reads address 16 while the folded load traps in the guard region.
- One range analysis with induction variables serves loop versioning, address folding and unrolling, and a pass that copies loops must keep that analysis able to see through the copies.
- The default build runs at 1.11 times native, 1.02 times scalar native and 0.53 times wazero, the checked build at 1.17, 1.07 and 0.55; single rows vary by about ±15 %, as identical code in two tables shows.

## Project files

- `apps/wasm/src/opt/`: `checks.ts` (merge, dominated, version-loops, `checkOpt`), `ranges.ts` (intervals, induction variables, trip counts), `clone.ts` (loop copies, preheaders), `unroll.ts`, `index.ts`.
- `apps/wasm/src/backend/`: `compile.ts` (the `opt` and `verify` options, pass order), `legalize.ts` (`LEGALIZATIONS.checks`, `.unroll`).
- `apps/wasm/src/backend/x64/`: `select.ts` (`memOperand`, `storei`), `fold.ts` (load folding), `module.ts` (`pinPays`, `cloneFn`), `emit.ts` (merged checks, slow paths, `r14`), `ir.ts` (the new machine ops).
- `apps/wasm/src/backend/common/`: `slots.ts` (slot coalescing), `layout.ts` (back-edge copy placement).
- `apps/wasm/src/ir.ts`: `mem.checks`, `mem.inbounds`, strict accesses (`accessEa`).
- Tests: `apps/wasm/test/checks.test.ts`, `fold.test.ts`, `unroll.test.ts`, `slots.test.ts`, `layout.test.ts`, `differential.ts`.
- Results: `apps/wasm/bench/results/2026-12-05-f-4.md` (end of phase 2), `2026-12-05-f-5.md` (first phase 3 table), `2026-12-06-f.md` (final).
- CTK-006 ticket: `log/04-diary-phase-3-optimizer.md` (Steps 1–12), `log/01-diary.md` Step 7 (verification and spot check), scripts `07-hot-loops.ts`, `08-check-counts.ts`, `09-ab.ts`, `10-ranges.ts`, `11-unroll-candidates.ts`.

## Addendum (2026-12-06, 01:45): a second run of the final table

The final table (`2026-12-06-f`) was timed while another agent briefly ran a spec suite and a build on the same machine. To check it, the coordinator reran the whole table at the same compiler under the timing marker (`2026-12-06-f-2`; load 0.35 at the start). Each run has rows disturbed by other load: in f, native crc32 took 636 ms against 496–578 ms in other runs; in f-2, fannkuch ran about 1.65 times slower on three engines at once.

Taking the smallest median of each cell over both runs (CTK-006 `scripts/12-combine-runs.ts`; a disturbed median can only be slower) gives the best estimate:

| | f | f-2 | combined |
|---|---:|---:|---:|
| native without vectorization | 1.09 | 1.16 | 1.11 |
| ours | 1.11 | 1.18 | **1.13** |
| ours, every access checked | 1.17 | 1.19 | **1.18** |
| wazero's compiler | 2.12 | 2.28 | 2.18 |

The ratios that matter for the comparison do not change: ours takes 1.02 times the time of native without vectorization and 0.52–0.53 times wazero's in each run and combined. The checked build's cost over the default build is 4 % combined, against 5 % in f. Where this report says 1.11 times native, the better figure is 1.13. The method is in the CTK-006 coordinator diary, Step 9.

A third run (`2026-12-06-f-3`, 02:11–02:21) changed none of the combined numbers above. The f-2 run had also overlapped a `find /` by another agent, which is the likely cause of its slow fannkuch row.
