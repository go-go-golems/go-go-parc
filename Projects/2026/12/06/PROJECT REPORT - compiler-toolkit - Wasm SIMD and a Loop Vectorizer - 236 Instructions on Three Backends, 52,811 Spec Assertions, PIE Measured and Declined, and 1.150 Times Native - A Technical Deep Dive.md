---
title: "Wasm SIMD and a loop vectorizer: the 128-bit SIMD proposal on x86-64, AArch64 and RV32, the ESP32-P4's PIE measured and declined, signed ranges with exact address folding, a vectorizer for scalar Wasm, and 1.221 to 1.150 times native"
aliases:
  - CTK-009 SIMD
  - CTK-013 vectorizer
  - apps/wasm SIMD
  - apps/wasm loop vectorizer
tags: [project, compilers, webassembly, simd, vectorization, x86-64, aarch64, risc-v, esp32-p4, optimization, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: main (PR #9 ctk-009/simd, PR #10 ctk-013/vec, PR #12 ctk-012/arm64 for NEON)
package: "@go-go-golems/ctk-wasm (private, apps/wasm); @go-go-golems/ctk-mid (packages/mid, since CTK-015); packages/rv32"
tickets: [CTK-009, CTK-013, CTK-012]
source_revision: 618c13f
code_revisions: [2dc76eb, e02a2c6, df2b5f2, 2b65b24, 9b2fbdd, 4891004, 0dd65c0, 93acc38, 1aaef88, d3641e4, a46bb6e]
merges: [78550ea (PR #9), 5e861f4 (PR #10), 9d90725 (PR #12)]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm on AArch64 - A Third Backend on an NVIDIA GB10 - Both Spec Suites, NEON for 236 SIMD Instructions, Hoisted Displacements and 1.15 Times Clang Against wazero's 2.10 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 2 - C on RV32 and the ESP32-P4, Passes Written for the Backend, and 1.027 Times Clang's Cycles - A Technical Deep Dive]]"
---

# Wasm SIMD and a loop vectorizer

apps/wasm is the WebAssembly compiler built on `@go-go-golems/compiler-toolkit`. By [[PROJECT REPORT - compiler-toolkit - Wasm Phase 6 - Fewer RV32 Instructions - Frameless Base Cases, Native Addresses, Implied Checks, Deeper Inlining and 0.993 Times Native - A Technical Deep Dive|phase 6]] it compiled WebAssembly 1.0 and the scalar parts of 2.0 to x86-64 and to the RV32 core of an ESP32-P4, and it refused anything that used the 128-bit SIMD proposal. This report covers two tickets that changed that, plus the NEON part of a third:

- **CTK-009** put the SIMD proposal into the front end and interpreter (phase S1), lowered it to SSE4.1 on x86-64 (S2) and to scalar code on RV32 (S3), and measured Espressif's vector extension PIE on the P4 to decide whether RV32 should use it (S4). The answer was no, with the numbers in section 7.
- **CTK-012**, the AArch64 backend, lowered the same 236 instructions to NEON. Only that part of CTK-012 is covered here.
- **CTK-013** started from a question about one benchmark, jacobi2d, and produced a signed range analysis with exact address folding on x86-64 (V1) and a loop vectorizer that turns counted loops of scalar Wasm into v128 code (V2).

The requests, verbatim: "Can we add SIMD support too? and PIE for rv32 esp32-p4?" (CTK-009); "why is jacobi2d so much slower than the rest?", "could our wasm backend do the vectorization?", "what does the range analysis  entail?" and "start and we'll figure out the merge, it can't be that bad, right?" (CTK-013); "can you launh one more agent and build a arm64 backend, we have a arm64 machine at manuel@bling.local for you to test" (CTK-012). All three landed on `main` on 6 December 2026: PR #9 at 22:11 UTC, PR #10 at 23:05 and PR #12 at 23:57. This report describes `main` at `618c13f`.

> [!summary]
> - **Speed.** On an i7-1165G7, clang's `-msimd128` builds of the thirteen benchmarks run through our x86-64 backend at **1.077 times native clang -O2**, against 1.149 for the scalar builds: 6.3 % faster, below clang without its own vectorizer (1.136), and 0.583 of wazero's time on the same SIMD modules. matmul drops from 1.64 to **0.92 times native**, faster than clang -O2's own binary. On a Ryzen 9 3950X, CTK-013's vectorizer takes our code on clang's *scalar* modules from 1.221 (base) to **1.150 times native**, ahead of clang without its vectorizer (1.169) and level with clang's own SIMD modules through our backend (0.994). ctk-c's modules, which contain no SIMD at all, go from 1.317 to 1.198. On the GB10's Cortex-X925, NEON takes matmul from 2.18 to 1.09 times native and jacobi2d from 1.75 to 1.40; the geometric mean stays 1.15 because chacha20's SIMD module is 3.03 times native.
> - **Coverage.** All 236 instructions of the SIMD proposal decode, validate, interpret and compile on all three targets. The WebAssembly 2.0 spec suite went from 27,343 to **52,811 passing assertions, 0 failing**, on the interpreter, x86-64 plain and checked, the RV32 legalization, the RV32 emulator, and AArch64 plain and checked. The 57 `simd_*` scripts account for the 25,468 new ones.
> - **The suite is not enough.** Mutation runs showed three wrong lowerings that pass every SIMD spec script: `nearest` as `trunc`, `extmul_high` as `extmul_low`, and `i32x4.trunc_sat_f32x4_u` as `_s`. Each backend therefore has its own differential tests against the interpreter, and each test file was itself checked by mutation: 34 of 34 caught on x86-64, 15 of 15 on RV32.
> - **PIE was measured on the board and declined.** 177 probes of 135 instruction variants matched a new emulator exactly. Every PIE instruction issues at one per cycle, adds saturate, and loads round the address down while stores do not. Costed against the dynamic op mix of the nine benchmarks that contain SIMD, a PIE lowering would bring the SIMD builds from 1.020 to 0.990 of the scalar builds' cycles, with an unreachable bound of 0.938. That gain does not pay for a new register class.
> - **Signed ranges make a class of addresses exact.** clang often counts a negative index up to zero. An unsigned range analysis cannot bound `row + counter` then, so no constant folds into the x86-64 address. With signed intervals, a "no signed wrap" fact and i32 values kept sign-extended in 64-bit registers where that helps, jacobi2d's SIMD loops go from 23 and 22 instructions to 17. Its checked SIMD build drops from 1.77 to 1.31 times native.
> - **The vectorizer had one wrong-code bug, found in review.** Two loop parameters fed by the same back-edge value were merged into one recurrence and started from one parameter's entering value. The fix refuses such loops unless both enter with the same value. No benchmark loop has this shape.

![Our compiled Wasm against native clang -O2 on three machines](_assets/ctk-simd-geomeans.png)

*Figure 1. Geometric means of time relative to native clang -O2, one panel per machine; the panels are separate measurements and are not comparable with each other. Sources: CTK-009 coordinator diary Step 6 (recomputed from the three committed runs with `scripts/51-combine-simd.ts`), CTK-013 `various/timing/uu-median-without-binary_trees.md`, CTK-012 agent diary Step 6 (recomputed from `s6-run1/2.json` with `scripts/06-combine-runs.ts`).*

The report has five parts:

- Sections 1 and 2 give the results and define the terms.
- Sections 3 to 7 follow SIMD through the compiler: the front end, x86-64, AArch64, RV32 and PIE.
- Section 8 gives the x86-64 timing of the SIMD modules.
- Sections 9 to 13 cover CTK-013: the diagnosis, signed ranges, the two register forms, the vectorizer, and the review bug.
- Sections 14 and 15 give CTK-013's timing and collect what failed. The usual closing sections follow.

## 1. The results

### 1.1 Speed, per machine

Every ratio in this report is a time (or, on the P4, cycles) divided by native clang -O2's time on the same machine for the same benchmark at the same size. Lower is faster. "gm" is the geometric mean over the benchmarks, the n-th root of the product of n ratios. The benchmarks are the thirteen of [[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive|phase 0]]. Three machines and one cycle model measured them, each with its own protocol, and their numbers are never mixed:

| Machine | Ticket | Protocol | What it measured |
|---|---|---|---|
| i7-1165G7 laptop (Tiger Lake) | CTK-009 | 3 runs of `bench/run.ts --simd`, smallest median per cell; a laptop shared with other agents | our backend on clang's scalar and `-msimd128` modules; wazero; ctk-c's modules |
| Ryzen 9 3950X, `uu` (Zen 2) | CTK-013 | 3 runs through `19-uu-timed.sh` on CPU 15 of an L3 group reserved for timing; smallest median | base, V1 and V2 of CTK-013, plain and checked, scalar and SIMD modules, ctk-c's modules |
| NVIDIA GB10, Cortex-X925 core 7 | CTK-012 | 2 runs pinned with `taskset -c 7`, 9 timed calls each, smallest median | the AArch64 backend on scalar and SIMD modules; gcc; wazero's arm64 compiler |
| ESP32-P4 (the P4 cycle model) | CTK-009 S3 and S4 | deterministic model at an eighth of the board's `n` | the RV32 split of v128, and the PIE estimate |

The geometric means, from the sources named under Figure 1:

| Machine | Configuration | gm / native | Change |
|---|---|--:|---|
| i7-1165G7 | ours, scalar modules | 1.149 | |
| | ours, `-msimd128` modules | **1.077** | 0.937 of scalar |
| | ours checked, scalar → SIMD modules | 1.213 → 1.139 | 0.940 |
| | clang -O2 without vectorization | 1.136 | |
| | wazero's compiler, scalar → SIMD modules | 2.187 → 1.849 | |
| Ryzen 9 3950X | base (before CTK-013), scalar modules | 1.221 | |
| | V1 (signed ranges), scalar modules | 1.218 | 0.998 of base |
| | V2 (vectorizer), scalar modules | **1.150** | 0.943 of V1 |
| | V1 → V2 checked, scalar modules | 1.271 → 1.194 | 0.939 |
| | V1, `-msimd128` modules | 1.156 | 0.986 of base on the same modules |
| | ctk-c's modules, V1 → V2 | 1.317 → **1.198** | 0.909 |
| | clang -O2 without vectorization | 1.169 | |
| Cortex-X925 | ours, scalar → SIMD modules | 1.15 → 1.15 | |
| | ours checked, scalar → SIMD modules | 1.17 → 1.18 | |
| | clang -O2 without vectorization; gcc -O2 | 1.20; 1.00 | |
| | wazero's arm64 compiler, scalar → SIMD | 2.10 → 1.99 | |
| P4 model | `-msimd128` builds, split into scalar code | 1.020 of the scalar builds' cycles | 9 benchmarks with SIMD |
| | PIE lowering, estimate A / bound U | 0.990 / 0.938 | not built |

The uu means leave out binary_trees: identical builds of it differed by up to 37 % under the machine's load (section 14). The x86-64 laptop numbers include all thirteen benchmarks.

![Our backend on clang's scalar and SIMD modules, per benchmark](_assets/ctk-simd-per-benchmark.png)

*Figure 2. Per benchmark, our backend on clang's scalar module (light) and on its `-msimd128` module (dark), relative to native clang -O2, log scale. Benchmarks with a change of at least 0.15 are labelled. Sources: as Figure 1.*

The per-benchmark picture has the same shape on both 64-bit targets (Figure 2). SIMD pays where clang vectorizes loops over arrays: matmul, jacobi2d, nbody and sieve. It costs on chacha20 and sha256, where clang's vector code is mostly lane moves around scalar rotates. On AArch64 chacha20's SIMD module takes 3.03 times native, and wazero's takes 3.68, so the cost lies in the module, not in either backend (section 5).

### 1.2 Coverage

| Suite or corpus | Before | After | Where |
|---|---|---|---|
| WebAssembly 1.0 spec (v1) | 18,830 passed, 0 failed | 18,830, 0 | every engine, unchanged |
| WebAssembly 2.0 spec (v2) | 27,343 passed; 57 SIMD scripts out of scope | **52,811 passed, 0 failed** | interpreter, x86-64 plain and checked, RV32 legalization, RV32 emulator (CTK-009); AArch64 plain and checked (CTK-012) |
| v2 with `--legalize vectorize,unroll,bounds,checks` | — | 52,811, 0 | CTK-013, the vectorizer on the interpreter |
| SIMD instructions | refused (`UnsupportedError`) | 236 of 236 on x86-64, AArch64, RV32 | |
| ctk-c corpus (libc, c-testsuite, GCC torture modules) | — | 3,370 files compile on x86-64 in both builds; 231 on RV32; 3,370 compile and assemble on AArch64 | CTK-009 S2, S3; CTK-012 |
| c-testsuite / GCC torture, run | 216 / 217 / 217; 1,455 | unchanged after CTK-013 | interp / native / rv32emu |
| SIMD on the P4 board | — | not run | PR #9: "The SIMD scripts have not run on the P4 board" |
| PIE instructions in `packages/rv32` | 0 | 124 (encoder, disassembler, emulator, cycle model) | CTK-009 S4 |

A v2 assertion is one `assert_return`, `assert_trap`, `assert_invalid` and so on in wazero's JSON form of the official spec tests. The 57 SIMD scripts hold 24,273 `assert_return`s, 54 `assert_trap`s, 669 binary `assert_invalid`s, 510 text `assert_malformed`s (skipped, since apps/wasm reads only binary modules) and 472 modules (front-end diary, Step 1).

### 1.3 The work as it landed

Four agents and a coordinator did CTK-009, each phase on its own branch and worktree, each with its own diary. The coordinator reran every phase's gates before merging it.

| Phase | Branch | Main commit | What |
|---|---|---|---|
| S1 | `ctk-009/simd` | `2dc76eb` | front end, validator, IR, interpreter, spec runner |
| S3 | `ctk-009/simd-rv32` | `df2b5f2` | v128 split into four i32 words on RV32 |
| S2 | `ctk-009/simd` | `e02a2c6` | SSE4.1 lowering on x86-64 |
| S4 | `ctk-009/pie` | `2b65b24`, `9b2fbdd` | PIE probe on the board, the decision; PIE in `packages/rv32` |
| review | `ctk-009/simd` | `4891004` | PR #9's review: a PIE store across a cache line |
| A4 | `ctk-012/arm64` | `93acc38` | NEON lowering on AArch64 |
| V1 | `ctk-013/vec` | `1aaef88` | signed ranges, the sign-extended i32 form on x86-64 |
| V2 | `ctk-013/vec` | `d3641e4` | the loop vectorizer |
| review | `ctk-013/vec` | `a46bb6e` | PR #10's review: two recurrences on one value |

PR #9 added 24,806 lines and removed 233 in 110 files. PR #10 added 30,513 and removed 34 in 54 files, most of the additions being timing JSON. After the merges, CTK-015 moved the target-independent parts into `packages/mid`. On `main` the vectorizer is `packages/mid/src/opt/vectorize.ts` (651 lines), the range analysis with its signed part `packages/mid/src/opt/ranges.ts` (734 lines), and the SIMD semantics `packages/mid/src/simd.ts` (359 lines). The backends' tables stay in `apps/wasm`: `backend/x64/simd.ts` (739 lines), `backend/a64/simd.ts` (530), `rv32/v128.ts` (662).

```mermaid
flowchart TD
  W["a .wasm module"] --> D["decode, validate<br/>(0xFD prefix, 236 instructions)"]
  D --> T["translate to the wasm IR<br/>18 SIMD op kinds"]
  T --> I["interpreter: exact eval<br/>(the reference)"]
  T --> X["x86-64 / AArch64 IR passes:<br/>hoist v128 constants, vectorize,<br/>unroll, bounds checks"]
  X --> S1["select x86-64:<br/>SIMD_X64 table, SSE4.1"]
  X --> S2["select AArch64:<br/>NEON table"]
  T --> R["RV32 prepare: bounds, checks, unroll<br/>(no vectorizer)"]
  R --> L["RV32 legalize:<br/>copy → v128 → i64 → f64 → f32 → div → bits"]
  L --> E["RV32 select, emulator, board"]
  P["packages/rv32: PIE encoder,<br/>emulator, cycle model"] -.-> E
  style T fill:#e8f0ff
  style X fill:#e8f0ff
  style L fill:#e8f0ff
  style P fill:#f4f4f4
```

The dashed edge is deliberate. `packages/rv32` can encode, run and cost PIE code, but no compiler path emits it (section 7).

## 2. Terms

**v128, lanes and shapes.** The SIMD proposal adds one value type, `v128`, a 128-bit value. An instruction reads it as lanes of one shape: `i8x16` (sixteen 8-bit integers), `i16x8`, `i32x4`, `i64x2`, `f32x4` or `f64x2`. Lane 0 is the lowest-addressed in memory, so a v128 in memory is little-endian lane by lane. Integer lanes wrap unless the instruction's name says `sat`.

**Scalar and `-msimd128` modules.** The benchmarks are C programs. clang compiles each to a WebAssembly module twice: once as usual (the **scalar module**, which contains no v128) and once with `-msimd128`, which lets clang's auto-vectorizer emit SIMD (the **SIMD module**). A backend that runs the SIMD module fast benefits from clang's vectorization. A backend that runs the scalar module fast must vectorize itself, which is CTK-013's V2.

**Native and native-novec.** Native is the same C compiled by clang -O2 for the host, which vectorizes with SSE2 on x86-64 and NEON on AArch64. native-novec is the same with clang's vectorizers off. On AArch64 the native builds also use `-ffp-contract=off`, because clang would otherwise fuse `a*b+c`, which Wasm cannot express, and the checksums would differ.

**Plain and checked builds.** A Wasm memory access must trap if it reaches past the memory's end. apps/wasm's default x86-64 build reserves a guard region after the memory, so an out-of-bounds access faults in hardware. The checked build tests every access explicitly, as the RV32 backend must, and uses a range analysis and loop versioning to remove most tests ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|phase 3]], §4).

**Range analysis.** For each i32 value of a function, an interval known to contain every value it takes (phase 3, §5). Until CTK-013 the intervals were unsigned, in [0, 2³²).

**ZX, SX and nsw.** On x86-64 an i32 lives in a 64-bit register. ZX (zero-extended) means the register holds u32(v), what every 32-bit instruction writes. SX (sign-extended) means it holds s32(v). An add has **nsw** ("no signed wrap") when its operands' signed ranges prove that the exact integer sum fits in 32 signed bits.

**SLP, packs and VF.** The vectorizer builds a vector operation from several isomorphic scalar operations, an approach the literature calls superword-level parallelism (SLP). A **pack** is a group of VF scalar values that become one v128 value. **VF**, the vectorization factor, is 16 bytes divided by the element size: 2 for f64, 4 for i32.

**PIE.** Espressif's 128-bit SIMD extension of the P4's RISC-V core (`xesppie` in the ESP-IDF toolchain): eight registers `q0`–`q7`, control registers such as `SAR` (a shift amount), and about 360 `esp.*` instructions.

## 3. The front end: one value type and eighteen op kinds (S1)

### 3.1 A v128 is sixteen frozen bytes

The interpreter had to run every SIMD instruction exactly, because every backend was going to be checked against it. The first decision was how to represent a v128 value in JavaScript. S1 chose a frozen array of sixteen numbers, byte 0 first (`packages/mid/src/simd.ts` on `main`):

```ts
/** a v128 value: its 16 bytes, frozen */
export type V128 = readonly number[];
/** a lane shape */
export type Shape = 'i8x16' | 'i16x8' | 'i32x4' | 'i64x2' | 'f32x4' | 'f64x2';

export const LANES: Readonly<Record<Shape, number>> = { i8x16: 16, i16x8: 8, i32x4: 4, i64x2: 2, f32x4: 4, f64x2: 2 };

/** a v128 from 16 bytes, each taken modulo 256 */
export function v128(bytes: ArrayLike<number>): V128 {
  const out = new Array<number>(16);
  for (let i = 0; i < 16; i++) out[i] = bytes[i] & 255;
  return Object.freeze(out);
}
```

The diary gives the reasons. Shuffles, swizzles, i8 lanes and memory are byte operations, so bytes are the natural unit. The representation does not depend on the host's byte order. Freezing makes immutability real: a lowering that wrote into an operand would throw in strict-mode code instead of silently corrupting a value something else still reads. And the same array converts trivially into the four 32-bit words S3 needs and the sixteen bytes of an x86-64 constant.

Lanes read out of a v128 use the scalar representation of `numeric.ts`: i64 lanes are BigInts, f32 lanes their bit patterns. The float lane operations call the scalar float functions lane by lane, so the NaN rules of SIMD arithmetic are the scalar rules by construction.

### 3.2 Eighteen kinds, named by their Wasm name

The proposal has 236 instructions. An IR with 236 op kinds would force every pass and backend to know 236 cases. An IR with a handful of generic ops and boolean attributes (`signed`, `saturating`, `high`) would allow combinations that do not exist. S1 took a middle course: five families by signature, plus the memory and lane ops whose attributes are structural.

| Family (IR kind) | Count | Signature | Examples |
|---|--:|---|---|
| `v128.unop` | 50 | v128 → v128 | `i8x16.popcnt`, `f64x2.nearest`, `i32x4.trunc_sat_f32x4_u` |
| `v128.binop` | 72 | v128, v128 → v128 | `i16x8.q15mulr_sat_s`, `i8x16.swizzle`, `i32x4.dot_i16x8_s` |
| `v128.compare` | 48 | v128, v128 → v128 mask | `i64x2.lt_s`, `f32x4.ge` |
| `v128.shift` | 12 | v128, i32 → v128 | `i8x16.shr_s` |
| `v128.test` | 9 | v128 → i32 | `v128.any_true`, `i16x8.bitmask` |
| memory, lanes, `const`, `shuffle`, `bitselect` | 45 in 13 kinds | various | `v128.load32_zero`, `v128.load16_lane`, `i8x16.shuffle` |

A family op carries `shape` and `operation`, and `${shape}.${operation}` is always the Wasm name. A backend's lowering table is therefore keyed by the Wasm name (`simdName(v.kind, v.attrs)` in `opcodes.ts`), with signedness and saturation visible in the key. The reference document `CTK-009 reference/01-simd-in-the-ir.md` lists every operation per shape, the semantics a lowering must keep (integer lanes wrap except the `_sat_` ops; `narrow_*_u` reads its input signed; `pmin(a, b)` is `b < a ? b : a` and returns an operand's bits, NaN payload included), and the memory accesses' widths.

Memory accesses reuse the scalar accesses' bounds logic. `accessWidth(v)` gives the width of any access (16 for `v128.load`, 8 for `load8x8_s`, the lane width for splats and lane accesses), and the bounds legalization puts one `mem.check` of that width before every SIMD access. A store that would run past the end therefore traps before writing any byte.

### 3.3 Engines that cannot run SIMD say so

Before S2 and S3 the native and RV32 engines could not compile SIMD. S1 made them refuse with an `UnsupportedError` after validation, and taught the spec runner to count "unsupported" as a third outcome beside passed and failed. Refusing after validation matters: an invalid SIMD module must still be rejected as invalid by every engine. A refused module also becomes a marker instance, so later commands on it, and modules that import from it, count as unsupported instead of failing with "no module". With this in place each phase could land independently, and the gates could show exactly how many SIMD commands an engine did not yet run (24,678 on the native engines and the RV32 legalization between S1 and S2/S3).

### 3.4 Where the spec suite cannot tell right from wrong

All 57 SIMD scripts passed on the interpreter on the first full run: 25,468 assertions, 0 failed. The front-end agent did not trust a first run and wrote `scripts/03-simd-mutations.ts`. It swaps twelve semantics-table entries for plausible wrong ones at run time and reruns the scripts that should notice. Ten were caught. Two were not, because the suite cannot catch them:

- **`f64x2.nearest` implemented as `trunc`.** The suite's operands are 0, ±0.5, ±1, ±6.28…, huge values and NaNs. Rounding to nearest-even and truncation agree on every one of them. Values such as 1.5, 2.5 and −2.5 separate the two.
- **`extmul_high` implemented as `extmul_low`.** Every extmul call in the three extmul scripts has uniform lanes, so the high and low halves are equal.

S3's mutation run later found a third gap on RV32: `i32x4.trunc_sat_f32x4_u` lowered as `_s` passes every script. These three findings shaped the testing of every backend. Each backend has its own differential tests against the interpreter, on lanes that differ, on rounding ties, and on out-of-range conversions. Each test file was then checked by a mutation script of its own (sections 4.4 and 6.4).

## 4. x86-64: SSE4.1 (S2)

### 4.1 Registers, without changing scalar code

S2's first finding came from reading the shared register allocator: it builds one interference node per physical register from the union of the classes' registers, so a second class over the xmm registers would give each of them two nodes. v128 values therefore join the existing float class `x`, beside f32 and f64. Nothing is lost by this, since any xmm register holds any of the three types.

Three things are wider for v128 values than for scalars: spill slots, stack arguments, and global slots. The rule that kept scalar code byte-identical was to switch every widening on per function, through a flag `f.meta.v128` set in selection:

- A function with a v128 value gets 16-byte spill slots and `movups`. Other functions keep 8-byte slots and `movsd`.
- A function with a v128 value keeps **xmm14** out of allocation as a second scratch, for sequences that need two (`i64x2.mul`, i64 compares, `popcnt`). Removing xmm14 everywhere would have changed the allocation of scalar float code.
- Every v128 global's 8-byte context slot holds a pointer to 16 aligned bytes, so the context's slot grid and the descriptor's layout of scalar globals stay as they were. The descriptor is hashed by the fingerprint gate, which is how S2 proved the scalar output unchanged.

A v128 argument goes in the next free xmm register like a float, which is also System V's convention for `__m128i`, so the C entry points needed no change.

### 4.2 The lowering table and its traps

`backend/x64/simd.ts` has one rule per Wasm name. A rule gives the result's register class, its constraints for the allocator and the instructions. SSE is two-address (`addps xmm0, xmm1` overwrites xmm0), so most rules are **tied** to operand 0: the allocator gives the result a copy of that operand. Rules that write the result before reading every operand are **early**. The baseline is SSE4.1, with SSSE3's `pshufb`, `pabs*`, `pmaddubsw`, `pmulhrsw` and `palignr`; nothing needs SSE4.2 or AVX.

About half the instructions map to one SSE instruction: `paddb` for `i8x16.add`, `pmaddwd` for `i32x4.dot_i16x8_s`, `roundpd` with mode 0 for `f64x2.nearest`. The other half are where the semantics of Wasm and of SSE differ, and the file's header lists them. Two short examples show the pattern:

```ts
R['i8x16.swizzle'] = seq(0, (e, d, a) => {
  e.i(`movdqa xmm15, ${a[1]}`);
  e.i(`paddusb xmm15, ${e.k(K.sat70)}`);
  e.i(`pshufb ${d}, xmm15`);
});
// pmulhrsw is (a·b + 2^14) >> 15, except that -32768·-32768 gives -32768 where Wasm saturates to 32767
R['i16x8.q15mulr_sat_s'] = seq(
  0,
  (e, d, a) => {
    e.i(`pmulhrsw ${d}, ${a[1]}`);
    e.i(`movdqa xmm15, ${e.k(K.min16)}`);
    e.i(`pcmpeqw xmm15, ${d}`);
    e.i(`pxor ${d}, xmm15`);
  },
  { commutative: true },
);
```

Wasm's swizzle gives 0 for an index of 16 or more. `pshufb` gives 0 only when an index byte has its top bit set, and otherwise uses the low four bits, so index 17 would select byte 1. Adding 0x70 with unsigned saturation maps every index of 16 or more to at least 0x80 and leaves 0–15 below 0x80. The q15 multiply differs in one case only, −32768 times −32768, and the sequence flips exactly those lanes.

Float min and max are the expensive case. Wasm's `f32x4.min` returns NaN if either lane is NaN and orders −0 below +0. `minps` returns its second operand when either is NaN or both are zeros. The rule computes both operand orders and merges them:

```ts
R[`${sh}.min`] = seq(
  0,
  (e, d, a) => {
    const b = a[1];
    e.i(`movap${p[1]} xmm15, ${b}`);
    e.i(`min${p} xmm15, ${d}`);
    e.i(`min${p} ${d}, ${b}`);
    e.i(`or${p} xmm15, ${d}`); // -0 if either is; a NaN stays one
    e.i(`cmpunord${p} ${d}, xmm15`);
    e.i(`or${p} xmm15, ${d}`);
    e.i(`${shr} ${d}, ${nb}`);
    e.i(`andn${p} ${d}, xmm15`);
  },
  { commutative: true },
);
```

The NaN lanes come out canonical through a shift of the unordered mask. The same file makes `pmin`, which Wasm defines as `b < a ? b : a`, a plain `minps` with the operands swapped. The two operations look alike and are lowered completely differently. S2's mutation run includes "minps for min" and "unswapped pmin", and the tests catch both.

### 4.3 Shuffles and memory

`i8x16.shuffle` takes 16 constant indices into the 32 bytes of two operands. Selection canonicalizes them first: two equal operands become one, indices that only read one operand drop the other. `shufflePlan` then matches the pattern against single instructions: `pshufd` for dword permutations, the `punpck` interleavings, `palignr` for a byte rotation across the two operands, `shufps`, `pblendw`, `pshufb` with a constant. Only what matches none of these takes the general four-instruction form, two `pshufb`s and a `por`. jacobi2d's SIMD module needs the `palignr` case, which forms `[A[i][j−1], A[i][j]]` from the previous vector and the current one.

v128 loads and stores are `movdqu`. Legacy SSE accepts a memory operand of a packed instruction only at a 16-byte-aligned address, and Wasm's `align` immediate is a hint, so a v128 load cannot fold into `addpd` the way scalar loads fold into `addsd`. Only the module's constant pool, which is 16-byte aligned, may appear as a memory operand.

### 4.4 Tests generated from the interpreter

`test/simd-x64.test.ts` does not contain expected values. It runs every case on the interpreter, writes the outcomes as a spec script, and runs that script natively in both builds with SSA verification on. The cases: every lane-wise instruction on 36 v128 operands chosen to have differing lanes, NaNs with and without payloads, ±0, the ties 0.5, 1.5, 2.5 and −2.5, and the edges of every lane range (24,121 commands); every shift with constant and variable counts, including counts above the width and negative ones (5,905); every lane of extract and replace (8,641); the 16 shuffle patterns, each also with one operand twice and with only the second read (385); every load and store kind at offsets 0, 5 and 65530, unaligned, at and past the end of memory (3,277); and the ABI (13 parameters with v128 on the stack, v128 among several results, `call_indirect`, 24 live v128 values spilled across a call, v128 globals across two modules).

Float arithmetic may produce any quiet NaN where the reference produces the canonical one, so the generated expectations accept `nan:canonical` for those ops. Bitwise ops, `abs`, `neg`, `pmin`, `pmax` and lane moves must match bit for bit. A lowering that loses a NaN payload in a move is therefore still caught.

`scripts/20-x64-simd-mutations.ts` then swaps 34 rules for plausible wrong ones (nearest as trunc, extmul high as low, minps for min, unswapped pmin, swizzle without the saturation, unmasked shift counts, an off-by-one `palignr`, …) and reruns the generated scripts. All 34 were caught. One mutation was first caught for the wrong reason: `cvttps2dq` written with a second operand did not assemble, so every command failed. The diary records it and the rewritten mutation, which 31 commands catch.

### 4.5 What the loops look like

matmul's inner loop, `C[i][j] += a * B[k][j]`, from the SIMD module, as our unroller leaves it (one of four copies) and as clang -O2 compiles the C natively (S2's diary, Step 5):

```asm
; ours, per 4 doubles                         ; clang -O2 native, per 4 doubles
lea esi, [r12 + rcx]                          movapd xmm1,XMMWORD PTR [rax+rdx*8-0x10]
lea edx, [rax + rcx]                          mulpd  xmm1,xmm0
movdqu xmm0, XMMWORD PTR [r15 + rdx]          addpd  xmm1,XMMWORD PTR [r12+rdx*8-0x10]
mulpd xmm0, xmm1                              movapd xmm2,XMMWORD PTR [rax+rdx*8]
movdqu xmm2, XMMWORD PTR [r15 + rsi]          mulpd  xmm2,xmm0
addpd xmm0, xmm2                              addpd  xmm2,XMMWORD PTR [r12+rdx*8]
movdqu XMMWORD PTR [r15 + rsi], xmm0          movapd XMMWORD PTR [r12+rdx*8-0x10],xmm1
movdqu xmm0, XMMWORD PTR [r15 + rdx + 16]     movapd XMMWORD PTR [r12+rdx*8],xmm2
mulpd xmm0, xmm1                              add rdx,0x4 ; cmp rdx,0x100 ; jne
movdqu xmm2, XMMWORD PTR [r15 + rsi + 16]
addpd xmm0, xmm2
movdqu XMMWORD PTR [r15 + rsi + 16], xmm0
lea ecx, [rcx + 32]
```

The arithmetic is the same: two `mulpd` and two `addpd` per four doubles, with the splat of `a` outside the loop. Ours spends two 32-bit `lea`s per copy on addresses and loads C separately, because clang's native code knows its arrays are aligned and ours cannot. Timed, matmul's SIMD module runs at 0.92 times native on the i7 (section 8), faster than native clang -O2's binary itself.

## 5. AArch64: NEON (CTK-012, phase A4)

The AArch64 backend as a whole is the subject of its own report, [[PROJECT REPORT - compiler-toolkit - Wasm on AArch64 - A Third Backend on an NVIDIA GB10 - Both Spec Suites, NEON for 236 SIMD Instructions, Hoisted Displacements and 1.15 Times Clang Against wazero's 2.10 - A Technical Deep Dive|Wasm on AArch64]]; this section covers only its SIMD lowering. The backend was started from `ctk-009/simd`, so its selection was written against the same IR and the same table shape from its first phase. A4 then filled `backend/a64/simd.ts` with a rule for each of the 234 SIMD instructions other than the plain `v128.load` and `v128.store`, which the emitter handles as `ldr q`/`str q`. The whole v2 suite, 52,811 assertions, passed on the first run on the GB10, plain and checked.

The most visible result is how much closer NEON's semantics are to Wasm's than SSE4.1's. The same two instructions from section 4.2:

```ts
R['i8x16.swizzle'] = two((d, a, b) => `tbl ${B16(d)}, {${B16(a)}}, ${B16(b)}`);
R['i16x8.q15mulr_sat_s'] = two((d, a, b) => `sqrdmulh ${V(d, '8h')}, ${V(a, '8h')}, ${V(b, '8h')}`);
```

`tbl` returns 0 for an out-of-range index, as swizzle does, and `sqrdmulh` saturates the one overflowing product, as q15mulr does. Float min and max are `fmin` and `fmax`, which already propagate NaN and order −0 below +0. The saturating truncations are `fcvtzs`/`fcvtzu`, which saturate and map NaN to 0 by themselves.

| Wasm | x86-64 (SSE4.1) | AArch64 (NEON) |
|---|---|---|
| `f32x4.min`, `.max` | 8, 9 instructions | `fmin`, `fmax` |
| `i8x16.swizzle` | 3 | `tbl` |
| `i16x8.q15mulr_sat_s` | 4 | `sqrdmulh` |
| `i32x4.trunc_sat_f32x4_u` | 14 | `fcvtzu` |
| `i8x16.popcnt` | 9 (nibble table) | `cnt` |
| `i64x2.mul` | 10 | 7 (`rev64`, `mul`, `addp`, two `xtn`, `shll`, `umlal`); no NEON instruction |
| `i8x16.bitmask` | `pmovmskb` (1) | 6 and a constant (`sshr`, `and` with weights, `ext`, `zip1`, `addv`, `umov`) |

Two details are specific to AArch64. `tbl` with two table registers needs them consecutive (`{v30.16b, v31.16b}`), so a two-operand shuffle that matches none of `zip1/zip2/uzp1/uzp2/trn1/trn2`, `ext`, `dup` or `rev` copies both operands into v30 and v31 first. And AAPCS64 preserves only the low 64 bits of v8–v15 across calls, so a function holding v128 values treats v8–v15 as clobbered by every call.

The timing (Figure 2, right panel, two runs on core 7) shows the vectorizable benchmarks gaining as on x86-64: matmul 2.18 → 1.09, jacobi2d 1.75 → 1.40, sieve 1.29 → 1.08, nbody 1.29 → 1.11. The geometric mean does not move (1.15 → 1.15) because chacha20's SIMD module takes 3.03 times native, against 1.04 for its scalar module. The diary's explanation is in the module: LLVM's `-msimd128` code for chacha20 moves single lanes between vector and general registers in every round (`mov w12, v4.s[2]`, `mov v0.s[1], w9`), and wazero's arm64 compiler shows the same, 3.68 times native. jacobi2d's checked SIMD build is slower than the plain one (1.79 against 1.40), because its v128 accesses keep explicit checks in the loop. These AArch64 runs were made before CTK-013 was merged, so they include neither its checked-build fixes nor its vectorizer.

## 6. RV32: a v128 as four words (S3)

### 6.1 Why split, and where

The P4's core has no floating-point vector unit, and PIE had not been probed yet. S3's job was correctness: make all 57 SIMD scripts pass on both RV32 engines (the legalized IR on the interpreter, and the machine code on the RV32 emulator) without changing any image of a module that has no SIMD.

The RV32 backend already legalizes in stages: i64 values become pairs of i32, f64 values become pairs with soft-float calls, and so on ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive|phase 4]], §4). S3 added a stage `v128` in front of all of them: `copy → v128 → i64 → f64 → f32 → div → bits`. It turns every v128 value into four i32 words (word k is bytes 4k to 4k+3) and every SIMD op into scalar ops on words or lanes. The lanes come out typed as the scalar types the later stages already handle:

| Lane | Becomes | In | Out |
|---|---|---|---|
| i8, i16 | i32, sign- or zero-extended | shifts and masks of its word | or of shifted, masked lanes |
| i32 | i32 | the word | the word |
| f32 | f32 | `f32.reinterpret_i32` | `i32.reinterpret_f32` |
| i64 | i64 | `i64.join` of two words (new op) | `i64.split` (new op) |
| f64 | f64 | `f64.join` | `f64.split` |

Placing the stage first is what made S3 small. `f64x2.nearest` becomes two `f64.nearest`, which the f64 stage turns into two `nearbyint` calls exactly as for scalar code, and the NaN rules are the scalar ops' rules. The joins and splits cost nothing, because the i64 and f64 stages fold them. The stage runs only on a module that has a v128 somewhere (`hasV128`), so every other module meets the pipeline it met before, and its image stays byte-identical. S3 checked this on the benchmarks' scalar images against the tree before S3.

### 6.2 Whole words where they are exact

Lane by lane is correct but long. Where whole 32-bit words compute the lanes exactly, the pass uses them: bitwise ops, i32x4 arithmetic, f32/f64 `abs` and `neg` on the sign bits, i64x2 extmul by `mul` and `mulh`. i8x16 and i16x8 add and subtract use SWAR, arithmetic within a register on several lanes at once (`rv32/v128.ts`):

```ts
const H8 = 0x80808080 | 0,
  L8 = 0x7f7f7f7f,
  H16 = 0x80008000 | 0,
  L16 = 0x7fff7fff;
/** lane-wise add of the bytes (h = H8) or halves (h = H16) of two words: the lanes' high bits are added apart (xor),
 * so no carry crosses a lane */
const swarAdd =
  (h: number, l: number): F2 =>
  (b, K, x, y) =>
    I(b, 'xor', I(b, 'add', I(b, 'and', x, K(l)), I(b, 'and', y, K(l))), I(b, 'and', I(b, 'xor', x, y), K(h)));
```

The identity is `((a & L) + (b & L)) ^ ((a ^ b) & H)`. The low seven bits of each byte are added with the top bit cleared, so the largest sum per byte is 0xFE and no carry leaves the byte. The top bit of each lane's sum is then the xor of the two top bits and the carry into it, which the outer xor supplies. Six RV32 operations (two `and`s, an `add`, an `xor`, an `and`, an `xor`) add four byte lanes of one word.

### 6.3 Memory under one check

The bounds pass runs before legalization and puts one `mem.check {offset, bytes: 16}` before each `v128.load` or `v128.store`. The v128 stage keeps that check and replaces the access with four word accesses at offset, offset + 4, offset + 8 and offset + 12, *on the same address value*. Every word lies inside the checked range, so the selector's rule, that an access must be covered by a check of the same address in the same block, holds. A store that straddles the end of memory traps at the check and writes nothing, which the tests confirm at 65521, 65528 and 65535.

The v128 ABI on RV32 is four consecutive i32 argument places: a0–a7 while they last, then stack words, with no alignment, so a v128 may straddle a7 and the stack. A defined v128 global is 16 bytes in the context. `RV32_ABI_VERSION` stayed 1, because nothing that existed changed and the version's hash is part of every image.

### 6.4 Tests, and what the model said

`test/rv32-simd.test.ts` uses a harness (`test/simd-harness.ts`) that builds one module with a function per SIMD instruction and runs it on three engines: the interpreter as the reference, the RV32 legalization, and the RV32 emulator. About 28,000 calls on pools of edge values, 0 failures. The harness also checks memory around every load and store at both ends of memory, before and after, so a partially written trapping store would show. `scripts/06-v128-mutations.ts` swaps 15 lowerings for wrong ones: the unit tests catch all 15, and the spec suite on the legalization engine catches only 10. It misses `extmul_high` as `extmul_low` (i16x8 signed and i64x2 unsigned), `f64x2.nearest` and `f32x4.nearest` as `trunc`, and `i32x4.trunc_sat_f32x4_u` as `_s`.

On the P4 cycle model, the `-msimd128` builds run at 1.020 of the scalar builds' cycles, as the geometric mean over the nine benchmarks that contain SIMD instructions. The extremes are quicksort at 0.969 and sha256 at 1.161, where clang's SIMD code moves words between vectors and scalars (30 `replace_lane`, 24 `extract_lane`, 12 `load8_lane`) and each move is shifts and masks on RV32. crc32's code triples in size, from 3,904 to 12,376 bytes, for a vectorized loop that runs rarely. The diary's summary: "The gains have to come from PIE."

The P4 firmware's runtime (`wasmrt.c`) does not know the v128 type yet. Code that uses v128 internally runs there, but an export with v128 parameters cannot be called from the firmware's console.

## 7. PIE on the ESP32-P4: measured, then declined (S4)

### 7.1 What was known, and what had to be measured

S4 started by reading what earlier work on this board had found. Three facts shaped the plan:

- **ESP-IDF's lazy PIE context switch is incomplete.** In ESP-IDF 5.4.2 (and 5.5.4), `pie_save_regs` stores q0, q1, q2, q4, q5, q6 and q7, but not q3. `pie_restore_regs` writes the saved FFT_BIT_WIDTH bits into SAR and the SAR bits into FFT_BIT_WIDTH. Both matter only when PIE ownership moves between tasks on one core. A compiler should still leave q3 alone and set SAR before every use.
- **PIE's address operands are 4-bit fields.** Only x8–x15 and x24–x31 can hold a PIE address or scalar operand, so a register allocator for PIE code would need a restricted class.
- **An earlier measurement from C loops** (gb-riscv32's GBRV-001) gave about 2.5 cycles per PIE operation with no overlap with scalar work. At that rate PIE would be a poor trade for i32x4 lanes, which the split computes at one cycle per word.

Saturation, alignment, shift semantics and exact costs had to be measured.

### 7.2 A probe that runs host-assembled code

S4 added a firmware command `pie HEX DOFF DLEN [REPS [SLEN]]` (`p4/firmware/main/pie_probe.c` and `.S`). The host assembles a probe with the ESP-IDF assembler and sends the bytes and an input buffer. On core 1 the firmware copies the code into an executable page, synchronizes the caches, executes `esp.zero.q q0` once so that ESP-IDF's lazy trap handler makes the worker task PIE's owner, masks interrupts, checks the PIE state CSR, and calls the code under the ISA probe's trap handler. The reply is JSON with the registers, the buffers and `mcycle`. All probe logic stays on the host, so a new question needs no reflash.

One board session of about seven minutes (lease 09:22:46 to 09:30:01) collected 602 records: semantics with 36 cases per instruction (random lanes, edge values, several SAR values), loads and stores at every offset in PSRAM and internal RAM, stores across a 64-byte cache line, and timing loops. `scripts/41-pie-check.ts` replays every record through `pieExec`, a new emulator of PIE in `packages/rv32/src/pie.ts`, and compares every output byte. After six rounds of correcting the emulator, the result was "177 probes, 0 with differences". The hypotheses the board refuted are the useful part of the record:

- `vabs` was expected to saturate. It wraps: abs(−128) = −128, which happens to be Wasm's `i8x16.abs`.
- `vst.128` was expected to round the address down like `vld.128`. **Loads ignore the low four address bits; stores write exactly at any address**, including across a cache line.
- `vsl`/`vsr` with SAR ≥ 32 were expected to give 0. With SAR 32 to 35, the largest values probed for them, they shift by SAR mod 32.
- `vldbc.N.ip`'s address increment is the encoded field times N, while the assembler encodes the immediate divided by 4 for every N.
- CFG keeps bits 0–1 and 4–8 (mask 0x1f3), not two bits. What bits 4–8 do remains open.

### 7.3 One cycle per instruction, and no dual issue

The timing probes ran 200 iterations of 16 copies of a body, in assembly. Every PIE instruction probed took the same time as 16 `addi`s: **one cycle each**, dependent or not. Multiplies have a result latency of 2, PIE loads and lane moves to scalar registers a load-use latency of 2, and a load after a store to the same 16 bytes waits 2 cycles. PIE and scalar instructions do not dual-issue: `vadd` plus one `addi` takes 2 cycles, plus four `addi`s 5. GBRV-001's 2.5 cycles from C loops did not reproduce in assembly. What PIE offers is width, sixteen bytes per instruction, not a second pipeline.

### 7.4 Wasm SIMD on PIE, op by op

With semantics and costs known, S4 costed each Wasm SIMD op in both forms. The split's cost comes from compiling each op on its own (`scripts/43-split-costs.ts`) with the ABI moves removed. The PIE cost is the sequence length at one cycle per instruction, with no stalls counted, which favours PIE. A selection (reference 02, §7):

| Wasm op | Split | PIE | Note |
|---|--:|--:|---|
| `i32x4.add`, `sub` | 4 | 7 | PIE's adds saturate; a wrapping add takes seven instructions |
| `i32x4.mul` | 4 | 16 | no 32-bit lane multiply |
| `i32x4.extract_lane`, `replace_lane`, `splat` | 0 | 1–2 (+1 stall) | in the split these are register renaming |
| `v128.load` | 4 | 3 (+1) | unaligned Wasm addresses need `ld.128.usar`, `vld`, `src.q` |
| `v128.store` | 4 | 1 | `vst.128` is exact at any address |
| `v128.bitselect` | 12 | 3 | |
| `i16x8.mul` | 55 | 2 | |
| `extmul`, `dot` | 59 | 1–3 | `vmul.s32.s16xs16` gives both halves at once |
| `i8x16`/`i16x8` add, sub | 26 | 7 | |
| min/max, add_sat/sub_sat, abs (8/16-bit) | 16+ | 1 | |
| f32x4, f64x2 | — | — | PIE has no floating point |

PIE wins by an order of magnitude on 8- and 16-bit lane arithmetic. It loses on exactly the operations that the split gets for free or nearly so: 32-bit adds, 32-bit multiplies, lane moves and splats.

### 7.5 The decision

Which side of the table matters depends on what the benchmarks execute. `scripts/42-simd-opmix.ts` counted the SIMD instructions each benchmark executes on the interpreter, and `scripts/44-pie-estimate.ts` multiplied the mix by the cost difference, scaled to S3's sizes. It produced two estimates:

- **A**: every integer v128 value lives in q registers and takes its PIE form; the f64x2 ops stay split; lane moves are costed, calls are not.
- **U**: an upper bound in which every op takes its cheaper form and moving a value between the forms is free.

![SIMD on the ESP32-P4: the split, and what PIE could have bought](_assets/ctk-simd-pie-estimate.png)

*Figure 3. P4 cycle model, the `-msimd128` build's cycles over the scalar build's, for the nine benchmarks with SIMD instructions. Source: CTK-009 `reference/02-pie-on-the-esp32-p4-semantics-and-costs-measured.md`, §8.*

| Benchmark | SIMD ops executed | split / scalar | A / scalar | U / scalar |
|---|--:|--:|--:|--:|
| matmul | 2,225,760 | 0.988 | 0.988 | 0.981 |
| sieve | 8,912,903 | 1.005 | 0.974 | 0.966 |
| jacobi2d | 180,330 | 1.008 | 1.015 | 1.001 |
| nbody | 24,917 | 0.996 | 0.996 | 0.995 |
| fannkuch | 3,743,798 | 1.068 | 1.050 | 1.013 |
| sha256 | 245,924 | 1.161 | 1.058 | 1.037 |
| chacha20 | 1,855,744 | 0.996 | 0.880 | 0.591 |
| crc32 | 2,945 | 1.000 | 0.997 | 0.997 |
| quicksort | 32,772 | 0.969 | 0.966 | 0.960 |
| **gm** | | **1.020** | **0.990** | **0.938** |

Estimate A saves 3 % on the geometric mean, nearly all of it in two kernels, chacha20 and sha256. chacha20's 11.7 % assumes no stalls. Counting one stall per `movi.32.a` that feeds the next instruction (346,368 lane extracts in its mix) brings it to about 5 %. Against that stood a q-register class in the shared allocator, 16-byte spills, address operands limited to 16 registers, SAR as global state, q3 unusable while ESP-IDF skips it, and a seven-instruction emulation of every wrapping add. The decision, which the coordinator agreed with: no PIE lowering. It would be worth reopening for code whose hot loops are 8/16-bit integer arithmetic, such as image and audio kernels or quantized inference, measured with such a benchmark first.

The measurement still left a durable result. `packages/rv32` now supports the 124 PIE instructions whose behaviour the board showed: encoder, disassembler, emulator (`Machine({ pie: true })`) and cycle model. The instruction table is not written by hand. `tools/pie-table.ts` derives every operand field from the GNU assembler itself, one operand bit at a time, and checks 24 random operand sets per instruction against `as` and `objdump`: "124 instructions, 2976 samples, 0 differ". The board's records replay in `npm test` through a fixture of 288 semantic cases and 146 memory cases.

PR #9's automated review found one flaw in the cycle model. A PIE store at an unaligned address writes into two 64-byte cache lines, but the model sent only the start address through the data cache, so the second line stayed absent and clean. A later load from that line was charged as a cold miss. Commit `4891004` makes one cache access per line the store touches, and the store-to-load wait covers every 16-byte block the store wrote. In the new test the straddling store costs two line misses, and the load after it hits and waits for the store. Loads never cross a line, so aligned code gives the same counters as before.

## 8. Timing the SIMD modules on x86-64

The coordinator timed all engines three times on the i7-1165G7 (CTK-009 coordinator diary, Step 6): runs started at 10:08, 10:24 and 10:42 and ended at 11:02, every checksum agreeing. The results are committed as `apps/wasm/bench/results/2026-12-06-simd{,-2,-3}.json`, and `scripts/51-combine-simd.ts` combines them by the smallest median per cell. An interfering process only ever makes a median slower, so the minimum over runs is the least disturbed estimate. I reran the script on the committed files and got the same table:

| Benchmark | native-novec | ours | ours+simd | ours-checked+simd | wazero+simd | ctkc |
|---|--:|--:|--:|--:|--:|--:|
| fib | 1.06 | 1.11 | 1.11 | 1.11 | 2.26 | 1.30 |
| sieve | 1.09 | 1.16 | **1.06** | 1.16 | 1.66 | 1.24 |
| matmul | 1.73 | 1.64 | **0.92** | 0.91 | 3.01 | 2.64 |
| nbody | 1.11 | 1.17 | **1.01** | 1.10 | 2.14 | 1.13 |
| mandelbrot | 0.98 | 1.02 | 1.01 | 1.01 | 1.19 | 0.99 |
| fannkuch | 1.10 | 0.94 | 0.94 | 1.03 | 1.66 | 1.20 |
| sha256 | 0.99 | 1.17 | 1.22 | 1.27 | 1.86 | 1.08 |
| chacha20 | 1.01 | 1.30 | 1.48 | 1.48 | 2.15 | 1.24 |
| crc32 | 1.00 | 1.00 | 1.00 | 1.00 | 1.37 | 0.99 |
| quicksort | 1.07 | 1.05 | 1.03 | 1.13 | 1.62 | 1.08 |
| xorshift64 | 0.99 | 0.92 | 0.93 | 0.93 | 0.99 | 1.01 |
| jacobi2d | 2.07 | 2.10 | **1.70** | 2.03 | 4.21 | 3.11 |
| binary_trees | 1.00 | 0.84 | 0.85 | 1.02 | 1.70 | 0.98 |
| **gm** | **1.136** | **1.149** | **1.077** | **1.139** | **1.849** | **1.283** |

The pairwise means the script prints: ours+simd / ours 0.937, ours+simd / wazero+simd 0.583, ours-checked+simd / ours-checked 0.940, wazero+simd / wazero 0.845, ctkc / ours 1.116. The ctkc column is ctk-c's modules compiled by our backend.

Three readings of the table:

- **Where clang vectorizes loops over arrays, SIMD pays and the backend keeps it.** matmul goes from 1.64 to 0.92, jacobi2d from 2.10 to 1.70, nbody from 1.17 to 1.01, sieve from 1.16 to 1.06.
- **Where clang's vector code is lane traffic, SIMD costs.** chacha20 goes from 1.30 to 1.48 and sha256 from 1.17 to 1.22. wazero shows the same on chacha20 (1.97 to 2.15), which places the cost in the module.
- **jacobi2d was still at 1.70, and its checked build at 2.03.** That gap became CTK-013.

The coordinator recorded one failure of its own here: run 3 overlapped a gate run of a different PR, started without waiting for the timing flag, and the load average at its end was "3.76 5.38 3.89". Because cells are combined by the minimum, a disturbed run can only make a cell read slow, never fast. CTK-013 later found that native's own times differ by a factor of 1.15 between two of these files (mandelbrot by 1.351), which is why its timing moved off the laptop (section 14).

## 9. Why jacobi2d was slow

The user asked why jacobi2d was so much slower than the other benchmarks on x86-64. The coordinator answered from the machine code (CTK-013 coordinator diary, Step 1). jacobi2d's stencil is

```c
B[i][j] = 0.2 * (A[i][j] + A[i][j-1] + A[i][j+1] + A[i+1][j] + A[i-1][j])
```

swept over 512 by 512 doubles, then the same from B back to A.

- **On the scalar module, most of the gap is vectorization.** Native clang without its vectorizer takes 2.07 times native on the i7, and ours 2.10 on the scalar module. Nothing in our pipeline vectorized.
- **On the SIMD module, the rest is instruction count.** clang's native loop does 4 points in 24 instructions. Ours did 2 points in 22 or 23. Six of them were 32-bit `lea`s computing addresses, and in the first sweep the constant 0.2 was reloaded every iteration.

The addresses come from clang's Wasm. In `jacobi2d.simd.wasm` the inner counter starts at −4080 and steps by 16 up to 0, and every neighbour's address is `row + counter + K` for a constant K. To fold K into an x86-64 memory operand, `[r15 + index + K]`, the backend must prove that adding K in 64 bits gives the same number as adding it in 32 bits with wraparound (phase 3, §6). That proof used the unsigned range of the index. The counter's unsigned range is [4294963216, 4294967280], and the sum `row + counter` has none: for some values of `row` it wraps and for others it does not. So nothing folded, and every access paid a `lea`.

[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|Phase 3]], §5.3 had already named this case among the analysis's gaps: "No signed ranges. crc32's loop counts a negative index up to 0, so `i + 17409` wraps as an unsigned sum; folding it would need signed intervals and sign-extended registers." CTK-013 built exactly that (V1), then the vectorizer the user asked about next (V2). The coordinator's diary records one more consequence of the same failure: the checked build of jacobi2d's SIMD module took 2.03 times native against 1.70 unchecked, because the check optimizer could not find the loop's largest address either.

The subagent confirmed the diagnosis before changing anything (diary Step 2) and corrected two parts of the brief. First, folding loads into `addpd` needs more than exact addresses: a legacy SSE packed memory operand must be 16-byte aligned, which Wasm's alignment hint does not promise. Second, the reason the checked build did not version the first sweep was the 0.2 constant itself, not the range. clang defines the `v128.const 0.2,0.2` inside the first sweep's loop and reuses that local in the second sweep. The loop cloner refused to copy a loop with a v128 value used after it, so the first sweep could not be versioned (section 11.3).

## 10. Signed ranges (V1, `opt/ranges.ts`)

### 10.1 A second analysis beside the first

The existing analysis (`analyzeRanges`, `Ranges.of`) was shared with RV32, which runs the same check optimizer and unroller. Changing what `of()` returns could have changed RV32's output, so V1 added a separate analysis beside it, `analyzeSignedRanges(fn, R)`, and kept every existing export unchanged. Its result is a `SignedRanges` with three members:

```ts
/** the signed view of an analysis: ranges of s32(v) */
export interface SignedRanges {
  /** the signed range of an i32 value: every s32(v) lies in [lo, hi] (-2^31 <= lo <= hi < 2^31), or null */
  of(v: V): Range | null;
  /** whether an i32.add, i32.sub, i32.mul or i32.shl never wraps as a signed operation (its operands' ranges prove it) */
  nsw(v: V): boolean;
  /** the unsigned analysis it was met with */
  unsigned: Ranges;
}
```

The transfer functions mirror the unsigned ones, with one rule. A result that could leave [−2³¹, 2³¹) is unknown, because a signed overflow is a wrap, which an interval cannot follow. Where the exact result does fit, add, sub, mul and shl get the nsw fact: the i32 result *is* the integer result. That fact is what the backend needs, because it lets the backend compute the value in 64 bits on sign-extended operands and get the sign-extended result. LLVM has the same flag, declared by the front end. Here it is derived.

Every value's signed range is then met with what the unsigned analysis knows. An unsigned range wholly below 2³¹, or wholly at or above it, is a signed range too, so the signed analysis always knows at least as much as the unsigned one.

### 10.2 Induction variables in the signed domain

The unsigned analysis recognizes induction variables from the latch test (phase 3, §5.2). The signed version handles the signed orders and `ne` (`inductionRangeSigned`):

```ts
if (rel === 'ne') {
  if (init.lo !== init.hi) return null;
  const a = init.lo;
  const d = step > 0 ? b - a : a - b;
  const s = Math.abs(step);
  if (d <= 0 || d % s) return null;
  const T = onNext ? d / s : d / s + 1;
  const last = a + (T - 1) * step;
  return { r: step > 0 ? { lo: a, hi: last } : { lo: last, hi: a }, trips: T };
}
```

For jacobi2d's counter, the start is −4080, the step 16, and the loop continues while the next value is not 0. The distance is 4080, a multiple of the step, so the header runs 255 times and the counter takes [−4080, −16]. An `ne` test whose step does not divide the distance gives no range, because such a counter would pass the bound and wrap. For orders with an exact start, the last value is computed exactly: the first version used the conservative `B + 1` and a test caught it (`inductionRangeSigned({lo:64,hi:64}, -8, 'gt_s', -72>>>0, true)` gave lo −71 instead of −64).

On jacobi2d.simd the analysis gives:

| Value | Unsigned range | Signed range | nsw |
|---|---|---|---|
| counter `%59` | [4294963216, 4294967280] | [−4080, −16] | |
| `%60 = row + counter` | unknown | [−4080, 2084848] | yes |
| next counter `%84` | — | [−4064, 0] | yes |

## 11. Two forms of an i32 in a 64-bit register (V1, `x64/forms.ts`)

### 11.1 The exactness condition

A range alone does not make the fold exact. x86-64 computes `[r15 + N(x)·scale + disp]` in 64 bits, where N(x) is whatever 64-bit number the register holding x contains. Before CTK-013, every i32 was zero-extended, so N(x) = u32(x). Folding k is exact if and only if

N(x)·scale + k ∈ [0, 2³²).

For `row + counter` with the counter in [−4080, −16], the unsigned value is near 2³² and the condition fails. If the register instead holds the *signed* value, N(x) = s32(x) ∈ [−4080, 2084848], and N(x) + K lies in [0, 2³²) for jacobi2d's displacements. So the fix is to keep exactly those values sign-extended. `forms.ts` defines the two forms and a third case:

- **ZX:** N(v) = u32(v). What every 32-bit instruction writes.
- **SX:** N(v) = s32(v). Made by a 64-bit `mov r, imm` of a negative constant, and by 64-bit `lea`/`add` of SX values whose add has nsw.
- **Dual:** a value whose signed range lies in [0, 2³¹) has the same N in both forms.

`chooseForms` starts from seeds: the index of each access whose fold fails with the unsigned range and succeeds with the signed one. It takes a seed only with everything it needs: constants, nsw adds and subtractions of SX or dual values, and block parameters whose every incoming argument is producible. A seed that needs anything else is dropped. In jacobi2d that set is the counter, its increment and the row sum.

### 11.2 Every consumer gets the form it expects

The danger of a second form is a consumer that reads all 64 bits and assumes zero extension. The subagent listed every such reader in the backend before writing code (diary Step 1): the index of every access, `i64.extend_i32_u` (until then a plain copy), `f32/f64.convert_i32_u` (which converts the 64-bit register), `br_table`'s jump-table index, `call_indirect`'s index, call arguments and stack arguments, return values, runtime calls, and the 64-bit `lea` of an offset at or above 2³¹. The rule in `select.ts` inverts the burden of proof: every operand of an SX value that is not dual gets a zero-extended copy (`mov r32, r32`), unless its reader is listed as reading only 32 bits. A forgotten reader costs one `mov`. Only the list of 32-bit readers must be right.

`test/signed.test.ts` has a function for each consumer: `extu`, `cvtu`, `cvtu32`, `callarg`, `manyargs`, `retneg`, `callret`, `exitedge`, `switch`, `callind`, `fill`, `bigoff`, `sel`. It also has functions for the folds themselves: `wrapx`, where `x + i` wraps and must not fold; `negaddr`, where a negative final address must trap; and `up`, `down` and `upne`, which loop through zero. Each runs on the reference interpreter, on the interpreter after `unroll,bounds,checks`, and natively in both builds.

### 11.3 The constant and the checked build

V1 made three smaller changes, each tied to jacobi2d:

- **`x64/hoist.ts`** moves a `v128.const` defined in a loop and used after it to the loop's preheader. The first version hoisted every in-loop v128 constant and made things worse elsewhere. sieve.simd got a zero vector spilled and reloaded, and stack references grew from 30 to 34 in nbody.simd and from 16 to 25 in sha256.simd, because the allocator does not rematerialize. The shipped rule is narrower:

  ```ts
  // only a constant that is also used after its loop (the pattern above): it is live across the loop's end
  // anyway. Constants used only inside their loop stay there: hoisted, they hold a register through the loop, and
  // the allocator, which does not rematerialize, spilled them in nbody's and sha256's loops (more stack traffic
  // than the reload it saves)
  if (!L || !(v.uses as V[]).some(u => !L.contains(u))) continue;
  ```

  All-zero and all-one constants also stay, since each is one register instruction. Across the 13 SIMD modules only jacobi2d's `0.2,0.2` qualifies.
- **`opt/clone.ts`**: `canClone` now accepts a loop with a v128 value used after it, so the checked build can version jacobi2d's first sweep.
- **`opt/checks.ts`**: `mergeChecks` counts `v128.load` as a read instead of a barrier. `decompose`, which splits an address into parts for versioning, falls back to the signed range of a part, and a part whose signed range can make the sum negative is not hoisted.

The last two are shared with RV32. Three RV32 SIMD images changed, and the P4 model gives 0.992 (jacobi2d), 0.998 (nbody) and 0.998 (quicksort) of their base cycles with equal checksums. The sign-extended form itself is x86-64's alone.

### 11.4 V1 measured

The inner loops, counted with `scripts/06-loop-sizes.ts` (the reference document, §5):

| Loop | Base | V1 |
|---|--:|--:|
| jacobi2d.simd sweep 1, per vector of 2 points | 23 | **17** |
| jacobi2d.simd sweep 2 | 22 | **17** |
| jacobi2d.simd checked, sweep 1 | 38, not versioned | **17** + a checked copy of 21 |
| jacobi2d.simd checked, sweep 2 | 22 + a checked copy of 37 | **17** + 21 |
| jacobi2d scalar, per 2 points | 20 | 20 |
| matmul scalar per 16 elements / matmul.simd per 32 | 90 / 106 | 90 / 106 |

The sign-extended form reached more benchmarks than jacobi2d. Every clang loop that counts a negative index up to zero now folds its addresses. Initialization loops of chacha20, crc32 and sha256 (`mov rcx, -16384` instead of `mov ecx, 4294950912`) and quicksort (`-1048576`) lose 16 to 76 instructions per file. fannkuch's `(n − k)·4 + 1072` stores fold in one step to `[r15 + rbx*4 + 1072]`, 4 instructions to 1 per store, after a second fix to `memOperand` (failure 6 in section 15).

Timed on uu (section 14), V1 against the base: 0.998 on the scalar modules, where little changed, and 0.986 on the SIMD modules. jacobi2d's SIMD module took 0.896 of its base time, from 1.48 to 1.33 times native, and its checked build 0.742, from **1.77 to 1.31 times native**. quicksort's scalar module took 0.968.

## 12. The loop vectorizer (V2, `opt/vectorize.ts`)

### 12.1 Scope

V2 answers "could our wasm backend do the vectorization?" for the loops clang leaves scalar. It is a pass on the target-independent wasm IR, run in the native pipeline after `hoist` and before `unroll` (option `vectorize: false` turns it off). RV32 does not run it: the P4 has no float lanes, and S4 measured too little in its integer lanes. The pass also runs on the interpreter through `npm run spec -- --legalize vectorize,…`, which is how its output was checked against the whole spec suite.

The scope is deliberately narrow: innermost loops of one block, with an induction variable of constant positive step and an exact trip count, whose memory accesses are full-width loads and stores (i32, i64, f32, f64) of one element size E. Every address must be `invariants + m·iv + k`, with one multiplier m for all accesses: clang counts bytes (m = 1), ctk-c counts elements and shifts (`i << 3`, m = 8). VF = 16/E lanes fit in a v128.

### 12.2 Packs, built from the stores backwards

A **lane** is a pair (v, c): the scalar value v of the loop body at iteration offset c within one vector iteration. The stores of each stream, sorted by address, are cut into groups of VF consecutive elements, the **seeds**. Each seed's operands are packs of its lanes' operands, recursively. A pack becomes:

- a `v128.load`, when its lanes are loads at consecutive addresses in lane order;
- one v128 operation, when its lanes are the same lane-wise operation (`f64.add` → `f64x2.add`; shifts by an invariant count → `i32x4.shl`);
- a `splat` before the loop, when every lane is the same loop-invariant value or constant;
- a **first-order recurrence**, when lane l is x at iteration l − 1, x being what a header parameter's back edge passes. Lane 0 then comes from the previous vector iteration. The pack becomes a shuffle of a carried v128 and the current pack, which is clang's `palignr` trick in jacobi2d.

Anything else is refused with a reason: lanes that are different values, a cycle through a carried value (a reduction), the counter used as data.

The window structure handles clang's own unrolling. clang unrolled matmul's inner loop twice (U = 2 copies of an iteration per body), so one body already holds two consecutive elements and a vector iteration covers one scalar iteration (F = 1). jacobi2d's loop is not unrolled (U = 1), so a vector iteration covers two (F = 2). The same pack construction treats both.

### 12.3 Seven legality rules

Wasm's semantics constrain a vectorizer more than C's do: traps are precise, there is one linear memory that every pointer may alias, and float arithmetic may not be reassociated. The file header states seven rules, and each has a function in `test/vectorize.test.ts`:

1. **Affine accesses stepping by the element size.** One multiplier for all accesses, a stream's stores contiguous. Refused: `stride`, `indirect` (an address from a load), `strides` (`i << 3` and `i << 4` in one loop), `mixed` (f64 and i32 accesses).
2. **No dependence within a vector.** The vector body performs each pack's accesses at once, packs in emission order. For any two accesses of the same invariant terms, at least one a store, whose bytes overlap within the window, the vector order must equal the scalar order. `fwd` (`A[i+1] = f(A[i])`) is refused. `back`, `far` and `inplace` vectorize. Accesses with different invariant terms are proven disjoint by their whole-loop ranges, or tested before the loop: `axpyp` is called with `Y = X + 8`, the test fails, and the scalar loop gives the scalar result.
3. **Precise traps.** Before the vector loop, one `mem.inbounds` test per stream covers every access of the whole vector part, in the checked build and in the guard-region build alike. A vector access therefore never traps, and no store happens that the scalar loop would not have made before its trap. If the test fails, the scalar loop runs from the start and traps where it would have. `oob` stores past the end of memory: the scalar loop traps at the 33rd element with the first 32 stored, natively in both builds as on the interpreter.
4. **No reassociation of floats.** Each lane computes its iteration's expression in the same order, so a float reduction (`prefix`: `B[i] = s; s += A[i]`) stays scalar.
5. **Only operations SSE4.1 lowers well.** f32/f64 add, sub, mul, neg, abs, sqrt; i32 add, sub, mul, bitwise and shifts by an invariant count; i64 add, sub, bitwise, shl, shr_u. No division, no i64 multiply, no min/max, no conversions, no narrow accesses.
6. **A scalar remainder.** T mod F iterations run in the scalar loop, entered from the vector loop with the counter and each carried pack's last lane. `rem13`, `i32add` (19 iterations of i32: 4 vector iterations of 4, then 3) and `recur` (15 with a recurrence: 7 + 1) test it.
7. **No live-outs and no other effects.** No value of the loop is used after it, and the loop has no calls or global accesses.

The cost rule requires at least four vector iterations and fewer IR values per vector iteration than the scalar loop has for the same iterations, counting address arithmetic and shuffles.

### 12.4 The code it makes

```mermaid
flowchart TD
  P["preheader P:<br/>ok = mem.inbounds(stream 1) & … & apart(streams)"] -->|ok| VP["VP: splats;<br/>carried packs = splat of entering values"]
  P -->|not ok| H["H: the original scalar loop<br/>(fallback and remainder)"]
  VP --> VH["VH: the vector body<br/>next = iv + F·S"]
  VH -->|more vector iterations| VH
  VH -->|remainder| VX["VX: extract the carried packs' last lanes"]
  VH -->|no remainder| OUT["the loop's exit"]
  VX --> H
  H --> OUT
  style VH fill:#e8f0ff
  style P fill:#f4f4f4
```

jacobi2d's first sweep in clang's scalar module carries `%68`, the value the previous iteration loaded from `A[i][j+1]`, which is this iteration's `A[i][j]`. After the vectorizer, the vector loop reads (`scripts/01-ir-after-passes.ts jacobi2d.wasm bench_run vectorize`, abridged from the reference document, §6.5):

```
  loop9.vec:
    %257 = arg                                  ; the counter
    %258 = arg                                  ; the carried pack of A[i][j+1]
    %259 = i32.add %91, %257
    %262 = v128.load %261, align=8              ; A[i][j+1 .. j+2]
    %263 = i8x16.shuffle %258, %262, 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23
    %266 = v128.load %265, align=8              ; A[i][j-1 .. j]
    %267 = f64x2.add %263, %266
    %268 = f64x2.add %267, %262
    …
    %277 = f64x2.mul %276, %255                 ; 0.2, splat before the loop
    v128.store %279, %277, align=8
    %281 = i32.add %257, %280
    %283 = i32.ne %281, %282
    br %283, loop9.vec(%281, %262), next10()
```

The shuffle takes the upper f64 of the carried pack and the lower f64 of the current load, giving `[A[i][j], A[i][j+1]]` for the two points j and j+1. All accesses share the row offset `%91`, so they form one stream, and the store is 2 MB away from the loads, so the preheader needs one `mem.inbounds` and no overlap test. 255 vector iterations of 2 points cover the 510 interior points of a row, with no remainder. On x86-64 the loop becomes 17 instructions per 2 points, against 20 for the scalar loop unrolled twice (`bench/out/ours/jacobi2d.s`):

```asm
.L__ctkw_f0_19:
  movaps xmm1, xmm0
.L__ctkw_f0_20:
  lea r8d, [rcx + rsi]
  movdqu xmm0, XMMWORD PTR [r15 + r8 + 5136]
  movaps xmm2, xmm0
  palignr xmm2, xmm1, 8
  movdqu xmm1, XMMWORD PTR [r15 + r8 + 5120]
  addpd xmm2, xmm1
  addpd xmm2, xmm0
  movdqu xmm1, XMMWORD PTR [r15 + r8 + 9224]
  addpd xmm2, xmm1
  movdqu xmm1, XMMWORD PTR [r15 + r8 + 1032]
  addpd xmm2, xmm1
  mulpd xmm2, xmm3
  movdqu XMMWORD PTR [r15 + r8 + 2102280], xmm2
  lea esi, [rsi + 16]
  cmp esi, 4080
  jne .L__ctkw_f0_19
```

This is, instruction for instruction, what V1 makes of clang's own SIMD module. Only the displacements differ, plus the 64-bit `lea`s and the `test` that the sign-extended counter needs there. matmul's inner loop becomes one `v128.load` of B, a `f64x2.mul` by the splat of a, one `v128.load` of C, a `f64x2.add` and a `v128.store`, with no overlap test, since C's rows and B's rows are disjoint by their ranges: 66 instructions per 16 elements after unrolling, against 90.

### 12.5 What it vectorizes: the census

`scripts/07-vectorize-census.ts` prints every loop's verdict and reason. Over clang's scalar modules of the 13 benchmarks:

| Verdict | Loops | Which, or why |
|---|--:|---|
| vectorized | 5 | jacobi2d's two sweeps (f64 ×2, with a recurrence); matmul's inner loop (f64 ×2, F = 1); sha256's message-schedule byte swaps (i32 ×4, one overlap test); chacha20's word loop (i32 ×4) |
| skipped: more than one block | 33 | |
| skipped: no exact trip count | 22 | `while` loops; bounds that are parameters |
| refused: counts down | 7 | binary_trees ×6, chacha20 |
| refused: a value used after the loop | 3 | reductions and searches: the checksum loops of matmul, quicksort and jacobi2d |
| refused: `i32.store8` | 3 | byte loops of sha256, chacha20, crc32 |
| refused: one each | 8 | division, a call, `i32.rotl`, a carried value passed through, `select`, `i32.load8_u`, a shift by a varying count, `f64.convert_i32_u` |

On clang's SIMD modules it vectorizes 1 loop of 83, chacha20's word loop that clang left scalar, and refuses 7 as "already SIMD". On ctk-c's modules it vectorizes 5 of 88: jacobi2d's two sweeps, matmul's inner loop and its row clearing, and chacha20's word loop. ctk-c needed one extension. Its first census refused every candidate with "step 1 is not a multiple of the element size 8", because ctk-c counts elements and scales them (`%83 = i32.shl %81, 3`). Addresses became `invariants + m·iv + k`, and a test function `scaled` pins it. A second extension came from ctk-c's matmul and nbody, which pass an outer loop's carried scalar into the inner loop: a lane-uniform value from an outer loop's header must become a splat. Before that fix the census showed `vectorize f23 loop2: refused — lanes not alike (arg)`; the test `outerk` pins it too.

The diary's observation on the refusals is that most are about shape, not legality: byte stores, rotates, selects, loops counting down, reductions. Only jacobi2d and matmul have the loops the brief targeted.

## 13. PR #10's review: two recurrences on one value

The automated review of PR #10 (comment 4819226368, priority P1) found a wrong-code bug in the recurrence rule. Its example: a loop of f64 that starts from `p = 1, q = 2` and executes

```
x = A[i];  B[i] = p + q + x;  p = x;  q = x
```

Both p and q are header parameters whose back edges pass the same value x. The pack builder normalizes a lane of p at iteration c to the lane of x at iteration c − 1, and does the same for q, so p's and q's packs become one pack. That erases which parameter a lane came from. The carried pack is then initialized from one parameter's entering value. With zero-filled input, the scalar loop computes `B[0] = 1 + 2 + 0 = 3`. The vectorized loop starts both p and q from the same entering value, and the reviewer reproduced `B[0] = 4`.

The coordinator reproduced the case as a test before fixing it. `recur2` is the reviewer's loop with 15 iterations. Before the fix it was "vectorized — 2 lanes, … 1 carried", and the differential check failed with `vectorize:54 assert_return: sum(8192) = [8868864], expected [8901632]`. The reviewer offered two fixes: keep a recurrence identity per parameter, or refuse to merge recurrences whose entering values differ. The coordinator took the second, the smallest correct change, because the first needs one carried v128 per parameter and touches the pack memo, the carried initialization and the remainder hand-off, and no benchmark loop has this shape. The check in `plan()` (commit `a46bb6e`):

```ts
// parameters whose back edges pass one value become one recurrence (lanes are normalized to that value), which is
// right only if they also enter with one value: from p = 1, q = 2, then p = q = x, they differ in the first iteration
const enter = (b: AnyBlock, q: V): V => (b.terminator as V).edges.find((e: EdgeOf) => e.block === H)!.args[params.indexOf(q)] as V;
const firstOf = new Map<V, V>();
for (const [q, x] of rec) {
  const o = firstOf.get(x);
  if (!o) firstOf.set(x, q);
  else if (entering.some(b => enter(b, o) !== enter(b, q))) refuse(`two carried values from one value, with different starts (${o.ref}, ${q.ref})`);
}
```

A second test, `recur2s`, runs the same loop from `p = q = 1` (one `local.tee`), so both parameters enter with one SSA value. There p and q are equal in every iteration, the merge is right, and the loop still vectorizes. The verdicts in the test:

```ts
['recur2', 'refused', /two carried values from one value, with different starts/],
['recur2s', 'vectorized', /7 vector \+ 1 scalar iterations, 1 carried/],
```

The check compares argument values by identity, edge by edge. Two parameters that enter equal through different value objects are refused, which is conservative. The census of the benchmark modules did not change (81 loops, 5 vectorized). The full gates on uu passed on the fix: `npm test` in every workspace in both modes, v1 18,830 and v2 52,811 on five engines, c-testsuite 216 / 217 / 217, GCC torture 1,455 on three engines. GitHub's CI was green again.

The bug shows a general hazard of SLP with recurrences. Normalizing lanes to their underlying value is what makes packs shareable, and it also discards the identity that initialization needs. Anything keyed on packs (the memo, the reverse map from a value back to its parameter) can hold only one parameter per value. Each of the seven legality rules has its own test function, and the recurrence tests (`recur`) used one carried parameter. No test had two parameters fed by one value until the review supplied `recur2`.

## 14. Timing CTK-013 on uu

### 14.1 Three machines, one kept

The timing of V1 and V2 moved twice before it produced numbers (diary Steps 8–12):

- **The laptop** was abandoned before any run started. The coordinator moved timed runs off it, and the user ended the wazero comparison ("we can stop with the wazero at this point").
- **pve's bench VM** (1 vCPU on a Xeon E-2224, Coffee Lake) completed two runs. A third was killed by another agent's `pkill -f "[b]ench/run.ts"`, a pattern meant for its own runs that matched this one. The user then moved all timing to uu ("move all tests from pve to uu which is beefy beefy"). pve's two runs are kept in the ticket as a record and not mixed into uu's numbers.
- **uu**, a Ryzen 9 3950X, has its last L3 group (CPUs 12–15 and 28–31) reserved for timing. `19-uu-timed.sh` takes one lock, pins to CPU 15, and records interference and the CPU clock. `13-uu-vec-runs.sh` built 123 objects on uu from the same clang-18 modules and ran three runs of about 24.5 minutes each (14:10–14:35, 14:46–15:11, 15:31–15:56 local time). CPU 15 stayed at 3793–3795 MHz, and checksums agreed in every run.

One more obstacle: `bench/run.ts --simd` always added wazero's SIMD engine, even with an explicit engine list. The subagent avoided it without touching `run.ts` by timing the SIMD modules as extra engines of their own: directories of symbolic links named `<bench>.so` pointing at `<bench>.simd.so`. The coordinator later fixed `run.ts` in PR #9's branch (`0dd65c0`): an explicit wazero-free engine list is now kept.

### 14.2 Noise, and why binary_trees is out

The reserved core is protected; memory bandwidth and the chip's power are not. The rest of uu carried throughput work, with the load rising from 6 to 43 during run 1 and staying around 30 in runs 2 and 3. Compute-bound benchmarks agreed within 0.5 % between runs. Memory-bound ones did not: identical builds of binary_trees took 618 to 739 ms, sieve 378 to 669 ms, and jacobi2d's V2 build of the SIMD module 706 to 1483 ms per call within run 1. Pairs of identical code show the noise floor, 0.993–1.031 on jacobi2d and 0.945–1.027 on sieve. binary_trees, whose identical builds differed by up to 37 %, is left out of the geometric means. With `--stat min`, each run's fastest call, the means agree with the medians within 0.01.

### 14.3 What V2 buys

![The loop vectorizer on x86-64](_assets/ctk-simd-vectorizer-uu.png)

*Figure 4. Time with the vectorizer (V2) over time without it (V1), per benchmark, on uu; smallest median of three runs. Source: CTK-013 `various/timing/uu-median-without-binary_trees.md`.*

| | plain | checked | +SIMD | checked +SIMD |
|---|--:|--:|--:|--:|
| matmul | **0.706** | **0.688** | 1.020 | 0.992 |
| jacobi2d | **0.751** | **0.724** | 1.031 | 0.997 |
| sha256 | 0.964 | 0.964 | 1.000 | 1.000 |
| chacha20 | 0.972 | 0.972 | 0.994 | 0.983 |
| others | 0.999–1.001 | 0.997–1.012 | | |
| **gm (12 benchmarks)** | **0.943** | **0.939** | 1.006 | 0.999 |

The SIMD columns are the control. V1 and V2 compile clang's SIMD modules to the same code except for chacha20.simd, so their ratios measure noise. On clang's scalar modules, V2 makes the code 5.7 % faster on average and the two target benchmarks about a quarter faster. Against native clang -O2:

| Configuration | gm / native |
|---|--:|
| base, scalar modules | 1.221 |
| V1, scalar modules | 1.218 |
| **V2, scalar modules** | **1.150** |
| clang -O2 with its vectorizer off | 1.169 |
| V1, clang's SIMD modules | 1.156 |
| ctk-c's modules, V1 → V2 | 1.317 → **1.198** |

V2 on scalar modules runs at 0.983 of clang-without-vectorization, and at 0.994 of what V1 makes of clang's own SIMD modules. Per benchmark the comparison with clang's SIMD modules splits both ways. jacobi2d's scalar module through V2 takes 1.28 times native against 1.33 for the SIMD module. matmul's takes 1.38 against 1.01, because clang's SIMD matmul is unrolled and interchanged beyond one inner loop. chacha20 (0.659) and sha256 (0.908) go the other way, because clang's SIMD modules of those are slower than its scalar ones through our backend (section 8).

ctk-c benefits most, because its modules contain no SIMD at all. V2 against V1 is 0.909: matmul 0.517, jacobi2d 0.676, chacha20 0.955. ctk-c's jacobi2d sweep goes from 34 instructions per 2 points to 23. ctk-c computes each access's address from its own row pointer, 5 `lea`s where clang's module has 1, which is why it stays above clang's 17.

### 14.4 A placement effect on Intel

pve's two runs gave the same picture (V2 against V1 0.944) with one oddity: V2's plain jacobi2d build was *slower* than its checked build, 810 against 681 ms in one run. The subagent found the cause in the binary. The second sweep's vector loop ends with `cmp esi,0xff0` at 0x1678 and `jne` at 0x167e–0x167f, its last byte on a 32-byte boundary. That is the condition of Intel's JCC erratum (Skylake to Coffee Lake, and the VM's Xeon E-2224 is Coffee Lake): with the microcode fix, such a loop cannot run from the decoded-instruction cache. A 17-instruction loop of 97 bytes then decodes at 16 bytes per cycle. Relinking the same assembly with `-Wa,-mbranches-within-32B-boundaries` moves the branch, and `scripts/14-jcc-branches.py` lists the backward branches that cross or end on a boundary: 4 of 12 in V2's jacobi2d.so, 0 after relinking. uu's Zen 2 has no such erratum, so the prepared A/B run had nothing to measure there and was not run. The diary's lesson: "Code placement can move a loop by 20 % on this CPU; a single build's time against another's is only meaningful with the branches checked."

## 15. What failed, and why

The diaries record each failure with its command and error. The ones that changed a design:

1. **`memOperand` zero-extended an index it had peeled.** The first SX compile of jacobi2d.simd showed a `mov r8d, r9d` before each folded access, which made the SX form pointless. The rule became: zero-extend only an index that was *not* folded.
2. **The signed induction range was too conservative.** `inductionRangeSigned({lo:64,hi:64}, -8, 'gt_s', -72>>>0, true)` returned lo −71 instead of −64, because it used `B + 1` for the last value. With an exact start, the last value is now computed exactly.
3. **Single-use sums do not keep their constant.** The test `small` expected a 64-bit sum with a folded 512 and got `lea edx, [rdx + rcx + 512]`. The selector merges a constant into a single-use `lea`, which is correct and costs the same. The signed form helps only sums with several uses, as clang's row sum in jacobi2d has, so the tests use two loads per sum.
4. **A regex matched the wrong `+ 512]`.** `/\+ 512\]/` matched the correct, unfolded 32-bit `lea`. Assertions now look only at `PTR [r15 + r + 512]`.
5. **`negaddr` folded where it was exact.** The test expected no fold. The unrolled loop's first copies folded `[r15 + rcx + 64]` correctly, because there the unsigned range was enough and the address lands in the guard region, which traps. The test now asserts only that the counter is not sign-extended.
6. **fannkuch's scaled stores did not fold.** `forms.ts` peeled `(y << 2) + k` in one step, but `memOperand` peeled one step at a time, and the shift's own range was unknown. A one-step fold of `(y << s) + k` from y's range took each store from 4 instructions to 1.
7. **Hoisting every v128 constant cost more than it saved** (section 11.3).
8. **The vectorizer's preheader anchor was stale.** The first census run failed with `TkError: jump is not in block loop8`: the builder was anchored at the preheader's jump, which had already been replaced by the branch. Everything the vector loop needs from the preheader is now computed before the branch.
9. **ctk-c's modules were refused wholesale** ("step 1 is not a multiple of the element size 8"), and an outer loop's carried scalar was refused as "lanes not alike". Both are fixed with tests (section 12.5).
10. **The recurrence bug** (section 13).
11. **On CTK-009's side**: S1's first mutation run reported four uncaught mutations, two of them aimed at the wrong script; S2's first census counted register copies as packed SSE; S3's first spec run on the legalization engine failed with `b[op] is not a function`, because `minmax` built `i32.i32.lt_s`. Each was fixed before commit.
12. **On the measurements**: the coordinator's x86-64 run 3 overlapped a gate run; pve's run 3 was killed by another agent's `pkill`; the last line of the uu job printed `17-uu.sh: line 22: --exclude: command not found`, because the coordinator rewrote `17-uu.sh` while bash was still reading it. The timed work had finished, with exit code 0.

## Inconsistencies in the sources

Reading the diaries, the PR texts and the result files against each other turned up these discrepancies. I used the number named second in each case.

- **PR #10's body** gives "against native clang -O2: base → V1 → V2 | 1.218 → 1.218 → 1.150", and its title "1.218x → 1.150x native". The uu table it was written from (`uu-median-without-binary_trees.md`) gives base 1.221, V1 1.218, V2 1.150. This report uses the table.
- **CTK-012's task list** says "ours+simd 1.14× native". The combined table of the two runs, which I recomputed from `s6-run1/2.json`, gives 1.15, as do the diary's Step 6 and the reference document.
- **jacobi2d.simd's loop length before CTK-013.** S2's diary counts "our 21 per 2" doubles and clang's "about 25 instructions per 4"; its own listing of the first sweep has 22 instructions. CTK-013's coordinator counts 23 per 2 points and clang's 24 per 4, and CTK-013's subagent, using `scripts/06-loop-sizes.ts`, 23 in the first sweep and 22 in the second. This report uses the script's 23 and 22.
- **The PIE probes' SAR range.** The S4 reference document describes the semantic cases as covering "SAR 0-63"; the S4 diary lists "SAR 36-63 for `vsl/vsr` (tested 0-35)" as open. This report uses the diary's statement for the shifts.
- **Both tickets' `index.md`** have `Status: complete` in their frontmatter and "Current status: **active**" in their body, the docmgr template's default text.

## Open questions

- Does the vectorizer pay on AArch64? `compile.ts` on `main` runs `vectorizeLoops` for both native targets, but CTK-013 measured only x86-64, and CTK-012's AArch64 timing predates the merge.
- Would aligning or padding hot backward branches remove the JCC-erratum lottery on Intel hosts, and what does it cost in code size on machines without the erratum?
- How much of the remaining gap to clang's SIMD matmul (1.38 against 1.01 times native) is loop interchange and outer unrolling, rather than anything a one-loop vectorizer can reach?
- What do PIE's CFG bits 4–8 control, and what do `vsl`/`vsr` do with SAR 36–63? Neither was probed.
- Are ESP-IDF's q3 and SAR save bugs fixed in an IDF later than 5.5.4?
- Would a benchmark of 8/16-bit integer kernels (an image filter, quantized dot products) reverse the PIE decision, as section 7.4's table suggests?
- Is chacha20's SIMD module slow for the same reason on all three targets (lane moves in LLVM's `-msimd128` code), or could a backend combine extract/replace chains into shuffles?

## Near-term next steps

From the diaries' follow-up lists:

- **Vectorizer:** unroll vector loops with odd trip counts (jacobi2d's runs 255 times, which no factor divides; peeling one iteration would allow unrolling); skip `versionLoops` on the vector loop in checked builds, where its checks are redundant after the vectorizer's test; reductions, byte lanes and loops that count down.
- **x86-64 SIMD:** fold packed loads into arithmetic where alignment can be proven, which needs a known-bits or congruence analysis; an AVX option for three-operand forms, unaligned memory operands and broadcasts (the reference machine has AVX-512); a rematerializing allocator, which would make hoisting every invariant v128 constant pay.
- **AArch64:** use the signed ranges for `[xbase, wM, sxtw]` addressing (nbody's field accesses), and measure the vectorizer there.
- **RV32:** teach the firmware's `wasmrt.c` the v128 type, and run the SIMD spec scripts on the board.

## Key points

- A v128 in the IR is a frozen array of sixteen bytes, and the 236 instructions are 18 op kinds whose Wasm name is always `${shape}.${operation}`. Every backend keys its lowering table by that name.
- Refusing SIMD after validation with a counted "unsupported" outcome let each phase land on its own and made the gates show what remained.
- The spec suite cannot distinguish `nearest` from `trunc`, `extmul_high` from `extmul_low`, or the signed from the unsigned `trunc_sat` on RV32. Differential tests against the interpreter, themselves checked by mutation, close those gaps.
- SSE4.1 needs sequences of 3 to 14 instructions where Wasm's semantics differ from the hardware's (min/max, swizzle, q15mulr, unsigned conversions). NEON matches those semantics in one instruction each.
- On RV32, a v128 legalization stage placed before the i64 and f64 stages turns every lane into a scalar value those stages already handle, so S3 needed no new arithmetic and left every non-SIMD image byte-identical.
- PIE issues one instruction per cycle without dual issue, saturates its adds, and rounds load addresses but not store addresses. Against the benchmarks' dynamic op mix it would save 3 % at best, so it is supported in `packages/rv32` but not emitted.
- Folding a constant into an x86-64 address is exact only if the 64-bit register value plus the constant lies in [0, 2³²). Signed ranges with a derived no-signed-wrap fact, and i32 values kept sign-extended exactly where that makes a fold exact, extend folding to clang's loops that count a negative index to zero.
- A second register form is safe only if every 64-bit reader gets a zero-extended copy by default; only the list of 32-bit readers must be proven.
- An SLP vectorizer under Wasm's rules needs one bounds test before the vector loop so that traps stay precise, no float reassociation, and a dependence check on the actual emission order.
- Normalizing recurrence lanes to their back-edge value merges parameters, which is correct only when they also enter with the same value. The review found the one case where they did not.
- On clang's scalar modules the vectorizer takes our x86-64 code from 1.221 to 1.150 times native, ahead of clang without vectorization. On ctk-c's modules, which contain no SIMD, it goes from 1.317 to 1.198.

## Project files

- **Front end and semantics:** `packages/mid/src/simd.ts` (v128, the semantics tables), `opcodes.ts` (the 0xFD table, `SIMD`, `simdName`), `ir.ts` (fragment `wasm-simd`, `accessWidth`), `translate.ts`, `validate.ts`; before CTK-015 these were under `apps/wasm/src/`.
- **x86-64:** `apps/wasm/src/backend/x64/simd.ts` (`SIMD_X64`, `shufflePlan`), `x64/select.ts`, `x64/emit.ts`, `x64/module.ts`, `x64/forms.ts` (CTK-013), `x64/hoist.ts` (CTK-013); `native/runtime.{h,c}`, `native/host.c`.
- **AArch64:** `apps/wasm/src/backend/a64/simd.ts`, `a64/target.ts`, `a64/module.ts`.
- **RV32:** `apps/wasm/src/rv32/v128.ts`, `rv32/split.ts`, `rv32/boundary.ts`, `rv32/legalize.ts`.
- **PIE:** `packages/rv32/src/pie.ts`, `src/pie-ops.ts` (generated), `tools/pie-table.ts`, `test/pie.test.ts`, `test/fixtures/pie-board.json`, `pie-gas.json`; firmware `apps/wasm/p4/firmware/main/pie_probe.{c,S}`.
- **Optimizer:** `packages/mid/src/opt/ranges.ts` (`analyzeSignedRanges`, `inductionRangeSigned`), `opt/vectorize.ts`, `opt/checks.ts`, `opt/clone.ts`; `apps/wasm/src/backend/compile.ts` (the `hoist`, `vectorize` and `unroll` steps).
- **Tests:** `apps/wasm/test/simd.test.ts`, `simd-x64.test.ts`, `rv32-simd.test.ts`, `simd-harness.ts`, `a64.test.ts`, `signed.test.ts`, `fold.test.ts`, `vectorize.test.ts`.
- **Results:** `apps/wasm/bench/results/2026-12-06-simd{,-2,-3}.{json,md}` (CTK-009, i7-1165G7); `2026-12-06-ctk013-uu-{1,2,3}.{json,md,state.txt}` (CTK-013, uu).
- **CTK-009** (`ttmp/2026/12/06/CTK-009--apps-wasm-simd-…/`): diaries `log/01-diary.md` (coordinator), `02-diary-front-end.md`, `03-diary-rv32.md`, `04-diary-x86-64.md`, `05-diary-pie.md`; `reference/01-simd-in-the-ir.md`, `reference/02-pie-on-the-esp32-p4-semantics-and-costs-measured.md`; scripts `03-simd-mutations.ts`, `06-v128-mutations.ts`, `07-simd-bench.ts`, `20-x64-simd-mutations.ts`, `23-simd-census.ts`, `40-pie-probe.ts`, `41-pie-check.ts`, `42-simd-opmix.ts`, `43-split-costs.ts`, `44-pie-estimate.ts`, `51-combine-simd.ts`.
- **CTK-013** (`ttmp/2026/12/06/CTK-013--apps-wasm-signed-ranges-…/`): diaries `log/01-diary.md` (coordinator), `02-diary-ranges-and-vectorizer.md`, `03-diary-vault-report.md` (this report's); `reference/01-signed-ranges-and-loop-vectorization-in-apps-wasm.md`; `various/timing/` (uu tables, pve's record); scripts `01-ir-after-passes.ts`, `06-loop-sizes.ts`, `07-vectorize-census.ts`, `10-compare.ts`, `13-uu-vec-runs.sh`, `14-jcc-branches.py`.
- **CTK-012** (`ttmp/2026/12/06/CTK-012--…/`): `log/02-diary-aarch64-backend.md` (Steps 4–7), `reference/01-the-aarch64-backend.md` ("SIMD mapping", "Measurements"), `various/results/s6-run{1,2}.*`.
- **Pull requests:** go-go-golems/compiler-toolkit #9 (review comment 4818130223), #10 (review comment 4819226368), #12.
