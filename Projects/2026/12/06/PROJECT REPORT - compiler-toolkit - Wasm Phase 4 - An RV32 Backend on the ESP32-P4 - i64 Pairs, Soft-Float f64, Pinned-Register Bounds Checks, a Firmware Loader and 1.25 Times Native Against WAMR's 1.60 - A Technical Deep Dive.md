---
title: "Wasm phase 4: an RV32 backend on the ESP32-P4 — i64 pairs, soft-float f64, pinned-register bounds checks, a firmware loader, and 1.25 times native against WAMR AOT's 1.60"
aliases:
  - CTK-006 phase 4
  - CTK-007 R0 to R3
  - apps/wasm RV32 backend
  - Wasm on the ESP32-P4
tags: [project, compilers, webassembly, risc-v, rv32, esp32-p4, embedded, bounds-checks, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-007/rv32-board
package: "@go-go-golems/ctk-wasm (private, apps/wasm); @go-go-golems/rv32 (packages/rv32)"
tickets: [CTK-006, CTK-007]
code_revisions: [7c2c7b7, 4e26cd6, f57271b, 4188f2c, d52b4ce, 59d897b, 90b384f, 5f2276a, 72c834c, b8010c8, e82d43b, b887cde, 5ce6c11, 1dfca24, ad52972, 3e7afb5, 3b01897]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# Wasm phase 4: an RV32 backend on the ESP32-P4

Ticket CTK-006 builds a WebAssembly compiler on `@go-go-golems/compiler-toolkit`. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive|Phase 0]] built thirteen benchmarks and measured native code and wazero on them. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive|Phase 1]] built a front end that translates WebAssembly into an SSA intermediate representation in which every op has an executable `eval`, so the official spec suite runs on an interpreter of the IR. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive|Phase 2]] built an x86-64 backend, and [[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|phase 3]] an optimizer for it. This report covers phase 4: a second backend, which compiles the same WebAssembly to 32-bit RISC-V machine code and runs it on the ESP32-P4 microcontroller inside a PicoCalc handheld. The work was planned and carried out in ticket CTK-007 as four sub-phases, R0 to R3, which this report treats as one phase.

On the board, over the thirteen benchmarks, our compiled code takes 1.25 times the time of native code compiled by gcc `-O2` (geometric mean), and WAMR's ahead-of-time compiler, the competitor the ticket chose, takes 1.60 times. Ours is faster than WAMR AOT on 11 of the 13 benchmarks. The whole spec suite runs on the board and passes except for two assertions per suite that grow a memory to 50 MiB on a board with 32 MiB of external RAM. Phase 3's optimizer is not part of this backend; every number in this report comes from code that checks every memory access with an explicit compare.

Section 1 places the phase. Section 2 describes the target from first principles, including a probe of which instructions the chip executes. Section 3 follows one computation from C to the machine code the board ran. Sections 4 to 7 take the components in order: the legalization that rewrites 64-bit and double-precision values into what a 32-bit core with single-precision floating point can execute, the package that assembles, emulates and times RV32 code, the backend, and the runtime in the board's firmware. Section 8 describes the tests from the fastest to the most real, section 9 the benchmark sizes chosen for the board, section 10 the results, and sections 11 and 12 what remains and what the phase means for the toolkit.

> [!summary]
> - **A 32-bit core without double precision needs a legalization stage.** Every `i64` value becomes a pair of 32-bit values, every `f64` value a pair whose arithmetic calls libgcc's soft-float routines, and `f32` and integer division are rewritten for RISC-V's semantics, which differ from WebAssembly's in NaN handling, rounding and division by zero. The spec suite passes on the IR interpreter after every one of these passes.
> - **Without virtual memory for internal RAM there is no guard region, so every access is checked.** Two pinned registers make the common check one compare: `s11` holds the memory's base and `s10` the memory's size minus 7, so `bgeu index, s10, slow` covers every access of up to 8 bytes. An exact slow path decides the rare remaining cases.
> - **The toolchain the board needs is written in TypeScript.** `packages/rv32` assembles with compressed instructions and linker relaxation byte-identically to GNU as and ld over 705,948 instructions, emulates RV32IMFC exactly, writes relocatable code images, and charges cycles with a model of the P4 that matches the board within 2.8 % on average for integer code.
> - **The firmware loads, relocates and instantiates images itself.** Code runs from an executable alias of external RAM, linear memories live in a window of MMU address space where they can move when they grow, and a trap returns to the entry point by a longjmp.
> - **1.25 times native against WAMR AOT's 1.60.** WAMR loses most on calls, where its code checks the stack through a wrapper and tests an exception flag after every call. Ours loses on xorshift64, where constants are rebuilt inside the loop and multiplies are not scheduled.

## 1. Where phase 4 sits

The user's goal for the project is a WebAssembly compiler that is competitive with wazero, built on the toolkit. Phases 0 to 3 pursued that goal on x86-64. CTK-007's design document plans the second target, in the user's words "a riscv32 backend too, which we can then implement once we are satisfied with our performance". wazero has no RV32 backend, so the design document names other competitors on the P4, all measured on the same `.wasm` files:

| Engine | What it is | Role |
|---|---|---|
| native | the C sources compiled by `riscv32-esp-elf-gcc -O2` with ESP-IDF 5.4.2's flags for the P4 | the reference; every result is a ratio to it |
| WAMR AOT | the WebAssembly Micro Runtime, with modules compiled ahead of time by `wamrc` (LLVM) | the competitor: an LLVM-optimized Wasm compiler with explicit bounds checks |
| WAMR fast interpreter, wasm3 | two interpreters with ESP-IDF support | sanity references |

The ticket's exit criteria are three: the spec suite passes on a host emulator of the target and on the board; every benchmark runs on the board with the right checksum; and the geometric mean of our times is at or below WAMR AOT's. R3 met all three.

The four sub-phases divided the work as follows.

| Sub-phase | Content | Diary |
|---|---|---|
| R0 | an instruction-set probe on the chip; native benchmarks on the board; WAMR AOT, WAMR's interpreter and wasm3 on the board; executable external RAM and MMU mapping for memory growth | CTK-007 `log/04` |
| R1 | the legalization: bounds checks, `i64` pairs, `f64` helper calls, `f32` and division fixups; the spec suite on the interpreter after each pass | `log/03` |
| R2 | `packages/rv32` (assembler, disassembler, emulator, code images, cycle model); the RV32 backend; the spec suite on the emulator | `log/02`, `log/05` |
| R3 | the runtime and loader in the firmware; the spec suite and the benchmarks on the board; the cycle model compared with the board | `log/06` |

Several agents did this work in parallel, each in its own git worktree, and the coordinator merged their branches into `ctk-007/rv32-board`. The PicoCalc is a single shared device, so every use of its serial port went through a lease, and every board session began by flashing that session's own firmware. The coordinator verified the result independently (section 10.7).

One point matters for reading every number below: the RV32 pipeline does not run phase 3's optimizer. The branch has no `apps/wasm/src/opt/` directory, and `compile.ts` applies no pass between translation and selection other than the bounds-check insertion, the legalization and dead-code elimination. The board results therefore contain no check elimination, no address folding, no loop unrolling by our compiler and no hoisting of loop-invariant values. Loops that appear unrolled in the listings below were unrolled by clang when it produced the `.wasm` files.

## 2. The target

The ESP32-P4 has two high-performance RISC-V cores at 360 MHz. The facts that decide the design come from three sources: GBRV-003, an earlier ticket in the gb-riscv32 project that fitted a cycle model of this exact board to 196 measured kernels with an rms error of 2.0 %; the ESP-IDF documentation; and R0's probe of the instruction set.

### 2.1 The core and its memories

Each core is a five-stage in-order pipeline: it issues at most one instruction per cycle, in program order, and an instruction waits when an operand is not ready. The costs a compiler can influence are these:

| Event | Cost in cycles |
|---|---|
| a load's result used by the next instruction (load-use) | 1 extra |
| a multiply's result used by the next instruction (mul-use) | 1 extra |
| a load right after a store to the same word | 2 extra |
| a taken branch found in the 16-entry branch target buffer | 0.5 to 0.9 |
| a taken branch not in the buffer | 2.0 |
| a mispredicted branch | 3.66 |
| an indirect jump | 3.45 |
| a mispredicted return (the return-address stack has 4 entries) | 4.14 |

The memory system has a 16 KB instruction cache, a 64 KB data cache, and a 256 KB second-level cache (L2) with 64-byte lines. The L2 caches only flash and PSRAM, the 32 MB of external RAM on the module; it does not cache internal SRAM. A data-cache miss costs about 8.2 cycles when the line is in L2, 9.0 cycles from internal SRAM and about 154 cycles from PSRAM; an instruction-cache miss costs 12.2 cycles from L2 and about 164 from PSRAM. Data that fits in L2 is therefore nearly as fast as internal SRAM, and data that does not is an order of magnitude slower.

The address space is 32 bits wide. PSRAM is reached through an MMU with 64 KB pages, which maps physical PSRAM pages into a region of virtual addresses. Internal SRAM has no such mapping. This is the first fact that separates the P4 from x86-64: phase 2's x86-64 runtime reserved 8 GiB of virtual address space around each linear memory, so that any 32-bit index plus offset lands either inside the memory or in unmapped pages, and an out-of-bounds access faults without any check in the code. A 32-bit address space cannot hold such a guard region, and the P4 does not deliver faults on its own internal memory in a way a runtime could use. Every access must be checked by an instruction.

### 2.2 What the instruction set has: the probe

ESP-IDF compiles for the P4 with `-march=rv32imafc_zicsr_zifencei_xesppie -mabi=ilp32f`. The letters name RISC-V extensions: I is the base integer set, M integer multiply and divide, A atomics, F single-precision floating point, C compressed 16-bit encodings, and `xesppie` Espressif's own SIMD and loop extensions. D, double-precision floating point, is absent. The ABI `ilp32f` passes `float` values in floating-point registers and everything else, including `double`, in integer registers.

A `-march` string says what the compiler may emit, not what the core executes, so R0 probed the core. Each instruction under test was emitted with `.insn`, so that the assembler accepts encodings it does not know. On one core, with interrupts masked (`mstatus.MIE = 0`), the machine trap vector `mtvec` pointed at a handler in internal RAM aligned to 64 bytes, because the P4's interrupt controller (CLIC) jumps to `mtvec[31:6] << 6`. The floating-point unit was enabled first (`mstatus.FS = 3`). A probe that trapped was recorded with its cause, value and address (`mcause`, `mtval`, `mepc`) and resumed at a landing pad that returned `0xDEAD0000`; a probe that executed had its result compared with the expected one. Every trap had `mcause = 0x30000002`, illegal instruction. Each core ran 90 probes, and both cores gave identical results.

| Extension | Result | What it would give a compiler |
|---|---|---|
| Zba (`sh1add` …) | illegal | address arithmetic stays `slli` + `add` |
| Zbb (`clz`, `ctz`, `cpop`, `min`, `rol`, `ror` …, 18 probes) | illegal | bit counts need library calls; rotates take 3 to 4 instructions |
| Zbs, Zbc, Zbkb, Zicond | illegal | `select` is a branch or a `neg`/`and` sequence |
| Zfa (`fli.s`, `fminm.s`, `fround.s` …) | illegal | `f32.min`/`max` and rounding need fixup sequences |
| Zfhmin | illegal | — |
| Zcb (11 probes: `c.zext.b`, `c.sext.b`, `c.mul`, `c.lbu` …) | present, correct | 16-bit forms of byte loads, sign extension, multiply |
| Zcmp (`cm.push`, `cm.pop`, `cm.popret`, `cm.mva01s`, `cm.mvsa01`) | present, correct | a prologue or epilogue in one 16-bit instruction |
| Espressif hardware loops (4 forms) | present, correct | a loop without a counter update and branch |
| A, Zicntr | present | — |

The machine ISA register reads `misa = 0x40901125`: a 32-bit core with A, C, F, I, M, U and X (non-standard extensions), and no B. A hardware loop ran 1,000 iterations of a two-instruction body in 2,008 cycles, against 4,009 cycles for the same body with an `addi` and a `bnez`. In R3 a second probe found that misaligned loads and stores are handled in hardware, in internal RAM, in PSRAM and across 64-byte lines (12 probes).

The design document had assumed, from IDF's `-march`, that Zcb and Zcmp were absent. The probe found both. The backend does not use them yet: its assembler targets `rv32imafc`, and the listings below save registers with `c.swsp` sequences, not `cm.push`.

### 2.3 What the target means for the compiler

Four consequences follow, and the rest of the report is organized around them.

- **64-bit integers do not fit in a register.** Every `i64` operation becomes a sequence on two 32-bit halves.
- **Double precision has no hardware.** Every `f64` addition, multiplication, division, square root and comparison becomes a call to a soft-float routine, a function that computes the IEEE 754 result with integer instructions.
- **There is no guard region.** Every load and store carries an explicit bounds check.
- **The board has no assembler or linker.** The compiler must produce finished machine code itself, and the firmware must place it in memory and resolve its references.

## 3. One computation through the stages

The benchmark xorshift64 runs Vigna's xorshift64* generator. Its loop body, in C, is:

```c
x ^= x >> 12;
x ^= x << 25;
x ^= x >> 27;
acc += x * 0x2545F4914F6CDD1Dull;
acc ^= acc >> 29;
```

Both `x` and `acc` are `uint64_t`. In WebAssembly they are `i64` locals, and the first line is a sequence such as the following, written here by hand (clang's output for the loop is equivalent, but its local numbering and ordering differ):

```wasm
local.get $x
local.get $x
i64.const 12
i64.shr_u
i64.xor
local.set $x
```

The front end of phase 1 removes the operand stack and the locals and produces SSA values. In this report's notation, which is not the toolkit's printed form:

```text
v1 = i64.shr_u x0, 12
x1 = i64.xor   x0, v1
```

The legalization pass `rv32-i64` replaces every `i64` value with two `i32` values, its low word and its high word. For a right shift by a constant `k` below 32, the low word of the result takes the low word shifted right and the bits that the high word shifts into it; the high word is simply shifted. The code is `shrK` in `apps/wasm/src/rv32/i64.ts`; written out for `k = 12`:

```text
a     = i32.shr_u x0.lo, 12
b     = i32.shl   x0.hi, 20       ; 32 - 12
v1.lo = i32.or    a, b
v1.hi = i32.shr_u x0.hi, 12
x1.lo = i32.xor   x0.lo, v1.lo
x1.hi = i32.xor   x0.hi, v1.hi
```

Every op in this listing is a 32-bit op the core executes directly. Selection maps each to one instruction, folding the constant shift amounts into the immediate forms, and the register allocator assigns registers. The multiplication `x * C` becomes four 32-bit products. Writing $\mathrm{lo}(\cdot)$ and $\mathrm{hi}(\cdot)$ for the lower and upper halves of a full 64-bit product of two 32-bit numbers, the low 64 bits of a product of two 64-bit numbers have

$$\text{low word} = \mathrm{lo}(x_{lo} c_{lo}), \qquad \text{high word} = \bigl(\mathrm{hi}(x_{lo} c_{lo}) + x_{lo} c_{hi} + x_{hi} c_{lo}\bigr) \bmod 2^{32},$$

where RISC-V's `mul` computes $\mathrm{lo}$ and `mulhu` computes $\mathrm{hi}$. The term $x_{hi} c_{hi}$ would only affect bits 64 and above, so it is not needed.

The listing below is the machine code the board ran, taken from the code image `xorshift64.img` with `objdump` (CTK-006 `scripts/12-rv32-image-disasm.py`). Compressed instructions are shown in their expanded form, the encodings are dropped, and the comments are mine. clang unrolled the C loop by two when it produced the `.wasm`, so the loop holds two copies of the step; the copy shown is the single step after the loop that handles an odd count. It is the same instruction sequence with other registers. `x` is in `a3` (low) and `a2` (high), `acc` in `a0` and `a1`.

```asm
42000156  srli  a5,a3,12        ; x ^= x >> 12
4200015a  slli  a4,a2,20
4200015e  or    a5,a5,a4
42000160  srli  a4,a2,12
42000164  xor   a5,a5,a3        ;   x.lo
42000166  xor   a6,a4,a2        ;   x.hi
4200016a  slli  a4,a5,25        ; x ^= x << 25
4200016e  slli  a3,a6,25
42000172  srli  a2,a5,7
42000176  or    a2,a2,a3
42000178  xor   a5,a5,a4        ;   x.lo
4200017a  xor   a4,a2,a6        ;   x.hi
4200017e  srli  a3,a5,27        ; x ^= x >> 27
42000182  slli  a2,a4,5
42000186  or    a3,a3,a2
42000188  srli  a2,a4,27
4200018c  xor   a6,a3,a5        ;   x.lo
42000190  xor   a4,a4,a2        ;   x.hi
42000192  lui   a5,0x4f6ce      ; C.lo = 0x4f6cdd1d
42000196  addi  a5,a5,-739
4200019a  lui   a2,0x2545f      ; C.hi = 0x2545f491
4200019e  addi  a2,a2,1169
420001a2  mul   a3,a6,a2        ; x.lo * C.hi
420001a6  mul   a2,a4,a5        ; x.hi * C.lo
420001aa  add   a3,a3,a2        ;   cross terms (uses the mul just before)
420001ac  mul   a4,a6,a5        ; product.lo = lo(x.lo * C.lo)
420001b0  mulhu a2,a6,a5        ; hi(x.lo * C.lo)
420001b4  add   a2,a2,a3        ;   product.hi (uses the mulhu just before)
420001b6  add   a3,a4,a0        ; acc += product: low word
420001ba  add   a1,a1,a2        ;   high words
420001bc  sltu  a0,a3,a4        ;   carry out of the low word
420001c0  add   a2,a1,a0
420001c4  srli  a1,a3,29        ; acc ^= acc >> 29
420001c8  slli  a0,a2,3
420001cc  or    a0,a0,a1
420001ce  srli  a1,a2,29
420001d2  xor   a0,a0,a3        ;   acc.lo
420001d4  xor   a1,a1,a2        ;   acc.hi
```

Three properties of the whole backend are visible in these 38 instructions. Each 64-bit shift costs six 32-bit instructions, and the 64-bit add needs `sltu` to recover the carry, because RISC-V has no flags register. The multiplication is the same six instructions gcc emits for it (section 10.5). And the two halves of the constant are built with `lui` and `addi` inside the step, every time the step runs: the constant is an `i64.const` in the loop body, the legalization turns it into two `i32.const` values in the same place, and nothing in this pipeline moves a constant out of a loop. Section 10.5 argues that this, together with the order of the multiplies, accounts for the difference between this loop and gcc's.

## 4. Legalization

A legalization is a rewriting of the IR into a form in which every op is something the target can execute: a single instruction, a short sequence the selector knows, or a call. The RV32 legalization lives in `apps/wasm/src/rv32/` and produces a module in a new IR, `wasm-rv32`.

### 4.1 The IR and the order of the passes

`wasm-rv32` contains the wasm IR's ops that RV32 executes directly, plus target ops whose semantics are RISC-V's rather than WebAssembly's. Each has an `eval`, so the interpreter can run a legalized module. The target ops are:

- `rv.mulh`, `rv.mulhu`: the upper 32 bits of a signed or unsigned 64-bit product.
- `rv.div`, `rv.divu`, `rv.rem`, `rv.remu`: RISC-V division, which never traps; dividing by zero gives −1 (all ones) for the quotient and the dividend for the remainder.
- `rv.fmin.s`, `rv.fmax.s`, `rv.feq.s`, `rv.flt.s`, `rv.fle.s`, `rv.fsgnj.s`, `rv.fsgnjn.s`, `rv.fsgnjx.s`: RISC-V's single-precision instructions with their own NaN and sign rules.
- `rv.fcvt.*`: conversions between `f32` and `i32` with a static rounding mode.
- `trap_if`: trap with a given message when the operand is nonzero.
- `helper {sym, ty}`: a call to a named library routine with a given signature.
- `pair.load`, `pair.store`, `global.get_pair`, `global.set_pair`: 64-bit memory and global accesses as two words.

The passes run in this order:

| Pass | Code | What it does |
|---|---|---|
| `rv32-i64` | `split.ts`, `i64.ts` | rebuilds every function; each `i64` value becomes a pair |
| `rv32-f64` | `split.ts`, `f64.ts` | rebuilds again; each `f64` value becomes a pair, arithmetic calls helpers |
| `rv32-f32` | `fixups.ts` | in place: `f32` min, max, rounding, conversions, comparisons in terms of F instructions |
| `rv32-div` | `fixups.ts` | in place: trap checks, then RISC-V division |
| `rv32-bits` | `fixups.ts` | in place: `clz`, `ctz`, `popcnt` as libgcc calls (skipped with Zbb) |
| `dce`, `verifySSA`, `rv32-legal` | toolkit, `legalize.ts` | dead-code elimination, SSA verification, legality |

The last pass, `rv32-legal`, throws unless every value's op is in an allowlist (`LEGAL_OPS`) and no value has type `i64` or `f64`. The allowlist names every `i32` and `f32` op that survives, the target ops, the memory accesses of `i32` and `f32` types, control flow, calls, the table and bulk-memory ops that become runtime calls, and `mem.check`.

### 4.2 Why the splitting passes rebuild functions

The toolkit's lowering mechanism, `tk.lower`, maps one source value to one target value and one source parameter to one target parameter. A function whose parameter is an `i64` needs two parameters after splitting, and a toolkit function's parameters are fixed when it is created. The two splitting passes therefore rebuild each function with `mod.fn(name, params)` and build its values in reverse postorder with the block builders, inside a module pass so that every new value records the pass as its origin. The shared engine is `split.ts`, about 300 lines. A source value maps to a list of target values: one, two (a pair), or none. The engine handles parameters, block parameters, edge arguments, returns, calls, `select`, constants, globals and loads and stores of the split type by itself; every other op that consumes or produces the split type needs a case in `i64.ts` or `f64.ts`, and a missing case is an error that names the op.

### 4.3 `i64` as pairs

A pair is always ordered low word first. This matches the RISC-V psABI, the calling convention that gcc and libgcc follow: a value twice the register width is passed in two consecutive integer registers, low word first, without any alignment to an even register, and under `ilp32f` an `f64` travels the same way, because the floating-point registers are only 32 bits wide. With the same order inside the compiler, a pair can be handed to a libgcc routine without shuffling.

The expansions follow from arithmetic modulo $2^{32}$.

- **Addition.** `lo = al + cl`; the carry out of the low word is `lo <u al` (the sum wrapped exactly when it is smaller than an operand); `hi = ah + ch + carry`. Subtraction uses the borrow `al <u cl`.
- **Multiplication.** `lo = al * cl`; `hi = mulhu(al, cl) + al*ch + ah*cl`, as derived in section 3.
- **Shifts by a constant.** Two to three instructions per word, as in section 3. A shift by 32 or more moves one word into the other.
- **Shifts by a variable count.** RISC-V shifts use only the low five bits of the count, so a shift by 32 leaves the value unchanged instead of producing 0. The expansion computes both cases and selects. For a left shift, the bits crossing from the low into the high word are `(lo >>> 1) >>> (n ^ 31)`: for `n` in 0..31 this equals `lo >>> (32 − n)`, written so that `n = 0` gives 0 rather than `lo`. A test `big = n & 32` then selects between the small-shift and large-shift results.
- **Comparisons.** The high words decide, signed or unsigned according to the op, and the low words decide, always unsigned, when the high words are equal: `a < c` is `(ah < ch) | ((ah == ch) & (al <u cl))`.
- **Division and remainder.** Calls to libgcc's `__divdi3`, `__udivdi3`, `__moddi3` and `__umoddi3`, preceded by `trap_if` for a zero divisor and, for signed division, for `INT64_MIN / −1`.
- **Conversions between floats and `i64`.** Range checks in the float type (they trap with "invalid conversion" for NaN and "integer overflow" out of range), then libgcc's `__fixsfdi` family.

The module boundary keeps WebAssembly's types: imports, exports and the host's view of values still see `i64` and `f64`, and `boundary.ts` converts between a value and its pair where a module meets the host.

### 4.4 `f64` through soft-float helpers

The second splitting pass turns each `f64` into a pair of words holding its IEEE 754 bit pattern and each arithmetic op into a `helper` call: `__adddf3`, `__subdf3`, `__muldf3`, `__divdf3` from libgcc, `sqrt` from newlib's libm, and the conversions `__extendsfdf2`, `__truncdfsf2`, `__floatsidf`, `__fixdfsi` and their unsigned forms. Operations that only touch the sign stay inline as integer instructions on the high word: negation flips bit 31, absolute value clears it, `copysign` combines two high words with masks. A test for NaN is also inline: a value is NaN when its exponent bits are all ones and its fraction is nonzero.

Comparisons call libgcc's comparison routines, whose contract is a small integer rather than a boolean. The result for each outcome is:

| Routine | equal | less | greater | unordered (a NaN operand) |
|---|---|---|---|---|
| `__eqdf2`, `__nedf2` | 0 | 1 | 1 | 1 |
| `__ltdf2`, `__ledf2` | 0 | −1 | 1 | 2 |
| `__gtdf2`, `__gedf2` | 0 | −1 | 1 | −2 |

So `a < b` is `__ltdf2(a, b) < 0`, which is false for a NaN because the routine returns 2, and `a > b` is `__gtdf2(a, b) > 0`, false for a NaN because it returns −2. `f64.min` and `f64.max` are inline: about 20 instructions, eight selects and two comparison calls, because WebAssembly requires a NaN result when either operand is NaN and orders −0 below +0.

**NaN rules.** WebAssembly does not fix the bit pattern of a NaN result, but it constrains it. A canonical NaN, in WebAssembly's definition, has either sign, an exponent of all ones, and a fraction whose only set bit is the most significant one. An arithmetic NaN is any NaN whose most significant fraction bit is set, that is, any quiet NaN. The rule is: if no operand is a NaN, a NaN result must be canonical; if some operand is a NaN, the result must be an arithmetic NaN. The design document assumed that libgcc propagates the payload of an input NaN, which would satisfy the second rule but would have to be checked against the first. The R2 diary measured libgcc instead. `__adddf3`, `__subdf3`, `__muldf3` and `__divdf3` return `0x7ff8000000000000` for every NaN result, whatever the operands' payloads, because the RISC-V port of libgcc's soft-float defines `_FP_CHOOSENAN` to produce the canonical NaN. A canonical NaN is also an arithmetic NaN, so this satisfies both rules, and no wrappers are needed. `__truncdfsf2` returns the canonical single-precision NaN `0x7fc00000`. `__extendsfdf2` keeps an input NaN's payload and sign and sets its quiet bit, which also conforms. The conversions to integers saturate out of range, and a NaN converts according to its sign bit, so `trunc_sat` needs an explicit test that maps NaN to 0.

### 4.5 `f32` with RISC-V's semantics

The F extension provides single-precision arithmetic in hardware, but several of its instructions differ from WebAssembly's ops.

- **min and max.** RISC-V's `fmin.s` implements IEEE 754-2019's minimumNumber: if one operand is a NaN it returns the other. WebAssembly requires a NaN. The expansion is `feq(x,x) & feq(y,y) ? fmin.s(x,y) : x + y`; `feq(x,x)` is false only for a NaN, and an addition with a NaN operand produces a NaN. `fmin.s` already orders −0 below +0.
- **floor, ceil, trunc, nearest.** Without Zfa there is no rounding instruction. The expansion converts to an integer with the wanted rounding mode and back, which is exact when $|x| < 2^{23}$, and restores the sign so that, for example, −0.25 rounded up gives −0: `|x| < 2^23 ? fsgnj(fcvt.s.w(fcvt.w.s(x, rm)), x) : x + 0`. A value with $|x| \ge 2^{23}$ is already an integer; `x + 0` returns it unchanged and turns a signaling NaN into a quiet one.
- **trunc to integer.** `fcvt.w.s` saturates and converts a NaN to $2^{31}-1$; WebAssembly traps on both. The expansion tests the range and NaN first, with `trap_if`.
- **trunc_sat.** Saturation matches, except for NaN, which must give 0: `fcvt.w.s(x, rtz) & −feq(x, x)`.
- **No fused multiply-add.** `fmadd.s` rounds once; WebAssembly rounds after the multiplication and again after the addition. The legalization never produces a fused op.
- **Explicit rounding modes.** A floating-point instruction whose rounding-mode field is 7 uses the dynamic mode in the `frm` register. Every instruction the legalization creates names its mode, round-to-nearest-even unless the op needs another, so the result does not depend on `frm`.

### 4.6 Division and bit counts

`i32.div_s`, `div_u`, `rem_s` and `rem_u` become a `trap_if` for a zero divisor, a `trap_if` for `INT32_MIN / −1` on `div_s`, and then RISC-V's instruction. `rem_s` needs no overflow check: RISC-V defines `INT32_MIN % −1` as 0, which is WebAssembly's result.

Without Zbb, `i32.clz`, `ctz` and `popcnt` become calls to libgcc's `__clzsi2`, `__ctzsi2` and `__popcountsi2`. libgcc leaves `clz` and `ctz` of 0 undefined, while WebAssembly defines both as 32, so a select handles 0. With the option `zbb`, the pass is skipped and the three ops are legal instructions; the probe showed that the P4 needs the default.

### 4.7 Bounds checks before the pair split

The bounds checks are not part of this legalization. They come from CTK-006's pass `boundsChecks`, which inserts a `mem.check` op before every memory access in the wasm IR, and `compile.ts` applies it before `legalize`. The order matters. An `i64.store` is an 8-byte access; checked before the split, it gets one 8-byte check, and if that check fails nothing is written. Checked after the split, it would be two 4-byte stores with a 4-byte check each, and an access whose low word is in bounds and whose high word is not would write the low word and then trap. WebAssembly forbids that partial write: a trapping store changes no memory. Selection enforces the arrangement from the other side: an access without a covering `mem.check` in its block is a compile error, so a missing check cannot go unnoticed.

### 4.8 Checking the legalization

Because every target op has an `eval`, the spec suite runs on the interpreter after each stage of the legalization. It passed after every stage: 18,830 assertions of the version 1 suite and 27,343 of version 2. Two mutation checks tested whether the suite is sensitive enough. A wrong carry in `i64.add` was caught. A wrong crossing word in the variable `shr_u` expansion was missed, so a differential test was added that compares the legalized ops with the source ops on chosen values, and it catches that mutation.

Over the 2,163 modules of the spec suite, the legalization grows the IR from 37,121 to 47,453 values and produces 1,060 helper calls, 350 `trap_if`, 2,214 `pair.load`, 2,186 `pair.store` and 41 `rv.mulhu`. One performance pathology appeared: a getter for a block's edges rebuilt a list on every access, which made the pass quadratic in the size of a `br_table`; `br_table.0.wasm` took 79,522 ms before the fix and 161 ms after.

## 5. `packages/rv32`: an assembler, an emulator and a cycle model in TypeScript

### 5.1 Why the compiler needs its own assembler

The P4 has no GNU toolchain, and a later phase (R5) plans to run the compiler on the P4 itself. The compiler must therefore produce finished machine code without calling `as` and `ld`. `packages/rv32` (`@go-go-golems/rv32`, a publishable package) contains the encoder, the decoder and disassembler, the emulator, the code-image format and the cycle model. It is a port of the gb-riscv32 project's encoder and cost model, with the earlier machine IR replaced by records that each correspond to one line of GNU assembler input.

### 5.2 Byte-identical to GNU as and ld

The goal was stronger than correct encodings: the bytes must equal what GNU as and ld (binutils 2.43.1 from ESP-IDF 5.4.2) produce for the same assembler text, linked at the same address. Matching the tools exactly makes them a test oracle for any input.

The difficulty is that the tools choose instruction sizes. With the C extension enabled, `as` encodes an instruction in 16 bits when its opcode table allows, and the choice depends on the text: `ret` becomes `c.jr ra`, but `jalr zero, 0(ra)` stays 32 bits, although both mean the same thing. That is why the encoder's input is one record per assembler line rather than a semantic instruction. Branches and jumps are sized by relaxation, the process in which the assembler starts from an estimate of each branch's length and lengthens branches whose targets are out of reach until nothing changes. The linker then relaxes calls: `call f` is an `auipc` and a `jalr` (8 bytes), which `ld` shortens to `jal` or `c.jal` when the target is in reach, deleting bytes and moving everything after them.

The assembler in `asm.ts` replays these three stages as the tools perform them.

1. **`as`, per line:** the encoding `as` picks for each line, compressed where possible; `call` and `tail` are 8 bytes with relocations; `j`, `jal label` and conditional branches are variable.
2. **`as`, per function section:** the sizes of the variable branches by gas's own relaxation algorithm, replayed step by step: an initial estimate, sweeps until nothing grows, again while any fragment moved. A `j` is 2 bytes (`c.j`, reach ±2 KiB) or 4; a `beq`/`bne` of registers x8 to x15 against zero is 2, 4 or 6 bytes (an inverted compressed branch over a `jal`); other branches are 4 or 8.
3. **`ld`:** sections at 4-byte-aligned addresses; calls relaxed in rounds until none changes, each round deciding on the addresses at its start, with the linker's safety margin of the largest section alignment; then alignment padding deleted and every relocation resolved.

A consequence of this design is that a branch keeps the size gas gave it even when relaxed calls later bring its target closer. The layout is gas's fixed point over gas's addresses followed by ld's deletions, not a minimal layout over the final addresses, and only reproducing that sequence gives the same bytes.

The check is `tools/gas-check.ts`, which generates a corpus, assembles and links it with both the package and the GNU tools, and compares. The corpus had 256 units with 705,948 instructions (91,143 of them compressed) and 2,648,856 bytes, including 643 calls that stayed far, 498 relaxed to `jal` and 488 to `c.jal`. Zero bytes differed. The one discrepancy found along the way was `li` with destination `x0`: gas's `load_const` emits an `addi` when the register for the upper part is `x0`. The CRCs of GNU's output are stored in a fixture, so `npm test` checks the encoder without the toolchain installed.

The disassembler was checked the same way: 706,324 lines against `objdump -M no-aliases`, zero differences, and every one of the 37,015 legal 16-bit encodings decoded identically.

### 5.3 The emulator

The emulator executes RV32IMFC. Single-precision arithmetic is computed exactly with BigInt arithmetic and rounded per IEEE 754, so results do not depend on the host's double-precision operations. Compressed instructions are expanded through a 65,536-entry table built by the decoder. Memory consists of regions with explicit bounds, so an access outside any region is a fault (`Rv32Fault`) rather than silent garbage, and host functions are hooks at fixed addresses. It was tested on C programs compiled by gcc for the target: `int.c` (361,534 instructions), `float.c` (102,041) and `double.c` (8,599,611, which exercises libgcc's soft-float). For each soft-float operation, 2,147 operand pairs gave results bit-equal to JavaScript's double arithmetic.

### 5.4 Code images

A code image is the file the compiler writes and the board loads. Its layout is:

| Offset | Content |
|---|---|
| 0 | magic `RV32IMG1` |
| 8 | version (1), header size (80) |
| 16 | ABI hash, flags (`RELOCATABLE`), link base address |
| 28 | code: offset, size |
| 36 | symbols: offset, count (8 bytes each: name, offset in the code) |
| 44 | externs: offset, count (names of symbols the loader must bind) |
| 52 | relocations: offset, count (16 bytes each: position, kind, extern or none, addend) |
| 60 | strings, metadata (JSON): offsets and sizes |
| 76 | CRC-32 of everything after the header |

Relocations name symbols rather than addresses, and there are six kinds: `call` (an `auipc` and a `jalr`), `hi20` (a `lui`), `lo12_i` and `lo12_s` (the low 12 bits in an I-type or S-type instruction), `pcrel` (an `auipc` and an `addi`) and `abs32` (a 32-bit word, used by jump tables). A loader can place the code at any address and bind the externs by name. 150 generated units relocated to two different bases gave the same bytes as assembling at those bases. The ABI hash identifies the runtime contract: the board's images carry `0xaa9c120f`, and both the firmware and the host's board driver refuse an image with another hash.

### 5.5 The cycle model

The cycle model is a port of GBRV-003's model, rewritten as a timing layer over the emulator. After each executed instruction it charges cycles from the emulator's record of that step: an instruction-cache access for each new 64-byte line, operand interlocks (load-use, mul-use, divide), the store-then-load penalty, data accesses through a simulated L1 and L2 with write-backs, branches through a model of the branch history table, target buffer and return-address stack, and retirement. Each charge is counted as an event of a class with a cost, so a run's events can be re-priced with new costs without running it again. The port reproduces the original's counters exactly on five runs totalling 9.55 million instructions.

## 6. The backend

### 6.1 The pipeline

```mermaid
flowchart TD
  A[".wasm bytes"] --> B["decode, validate"]
  B --> C["translate: wasm IR in SSA with block parameters"]
  C --> D["boundsChecks: a mem.check before every access"]
  D --> E["legalize: i64, f64, f32, div, bits; IR wasm-rv32"]
  E --> F["select: tk.lower to the RV32 machine IR"]
  F --> G["per function: split critical edges, allocate registers, emit assembler lines"]
  G --> H["packages/rv32: assemble with compressed encodings and relaxation"]
  H --> I["code image RV32IMG1 with JSON metadata"]
```

`compileRv32Image` in `backend/rv32/compile.ts` runs these stages in order. Selection is a `tk.lower` from `wasm-rv32` to the RV32 machine IR, with one case per legal op. Beyond one instruction per op, it puts constants that fit 12 bits into immediate fields; fuses a compare used only by the following branch, select or `trap_if` into a compare-and-branch, a conditional select or a conditional trap; turns calls into precoloured copies to the argument registers; and turns each `mem.check` into a `memcheck` op. Values with several results (a `pair.load`, a call returning a pair) lower to one carrier value whose parts are recorded for the `proj` ops that use them. After selection, each function's critical edges are split, its registers allocated, and its code emitted as assembler lines for `packages/rv32`.

### 6.2 Registers

| Registers | Use |
|---|---|
| `s9` | the context: a per-instance block of memory with the memory base, size, limit and stack limit, then imports, tables, globals and function objects |
| `s10` | the memory limit: memory size minus 7, or 0 when the memory is smaller than 8 bytes |
| `s11` | the memory base |
| `t5`, `t6` | scratch for emitted sequences; `t6` also carries a trap code |
| `ft11` | floating-point scratch |
| `a0`–`a7`, `t0`–`t4`, `s0`–`s8` (22) | allocatable integer registers, caller-saved first |
| `fa0`–`fa7`, `ft0`–`ft10`, `fs0`–`fs11` (31) | allocatable floating-point registers |
| `zero`, `ra`, `sp`, `gp`, `tp` | not allocated |

`s9`, `s10` and `s11` are pinned for the whole program: compiled code never allocates them, and callees do not save and restore them as they would callee-saved registers. They are global values that every function sees. This is a deliberate choice with a consequence described in section 6.7.

### 6.3 The context

The context starts with a fixed header: `membase` at offset 0, `memsize` at 4, `memlimit` at 8, the runtime's memory object at 12, its instance at 16 and `stackLimit` at 20. From offset 32 come the imported function slots, the tables, the globals and the canonical type ids, with function objects last. A function object is 24 bytes: the entry address of its code, the context its code runs with, its type id, an entry for hosts, the runtime's instance and the runtime's type descriptor. An import slot, a table element and a `funcref` all hold the address of a function object. A table is 16 bytes: the address of its elements, its size and its maximum. The listings below read `stackLimit` as `lw t6,20(s9)` and `memsize` as `lw t6,4(s9)`.

### 6.4 Bounds checks in one compare

A WebAssembly access at index `i` (the 32-bit address operand) with static offset `k` reads or writes `n` bytes at `i + k` and must trap unless `i + k + n ≤ memsize`, computed without wrapping. The backend keeps `memsize − 7` in `s10`. If `i <u memsize − 7`, then `i + 8 ≤ memsize`, so one unsigned compare proves every access of up to 8 bytes at offset 0. The sequences are:

- **Offset 0:** `bgeu i, s10, slow`.
- **Offset `k` with 0 < k ≤ 2047 and k no larger than the declared minimum size minus 8:** `addi t6, s10, -k; bgeu i, t6, slow`. The condition on `k` guarantees that `s10 − k` does not wrap, because a memory never shrinks below its declared minimum.
- **Any other case, and the slow path of the two above:** the exact check, `lw t6, memsize(s9); li t5, K; bltu t6, t5, trap; sub t6, t6, t5; bltu t6, i, trap`, where `K = k + n`. It traps when the memory is smaller than `K` or when `i > memsize − K`.

The fast check is conservative: it sends some in-bounds accesses near the end of memory to the slow path, which then lets them through. Setting `s10` to 0 for a memory smaller than 8 bytes sends every access to the exact path. The address is formed as `add t6, s11, i` followed by the access with `k` as its immediate offset. A check of a constant address whose access ends inside the declared minimum size is dropped, because memory only grows.

The inner loop of crc32 shows the result. The C loop processes one byte per iteration; clang unrolled it by two. The 16 KiB buffer is at linear address `0x400` and the 1 KiB table at `0x4400`; clang counts the index `a3` from −16384 up to 0 and adds `0x4400` or `0x4401` to address the buffer. In this listing, branch targets outside the excerpt are replaced by names.

```asm
4200012e  lui   a4,0x4          ; buffer byte at 0x4401 + a3
42000130  addi  a4,a4,1025
42000134  add   a4,a4,a3
42000136  bgeu  a4,s10,slow1    ; bounds check
4200013a  add   t6,s11,a4       ; host address
4200013e  lbu   a6,0(t6)
42000142  lui   a4,0x4          ; buffer byte at 0x4400 + a3
42000144  addi  a4,a4,1024
42000148  add   a4,a4,a3
4200014a  bgeu  a4,s10,slow2
4200014e  add   t6,s11,a4
42000152  lbu   a4,0(t6)
42000156  xor   a4,a4,a2        ; (crc ^ byte) & 255
42000158  andi  a4,a4,255
4200015c  slli  a5,a4,2         ; table index * 4
42000160  lui   a4,0x4          ; table at 0x4400
42000162  addi  a4,a4,1024
42000166  add   a4,a4,a5
42000168  bgeu  a4,s10,slow3
4200016c  add   t6,s11,a4
42000170  lw    a4,0(t6)
        … the same for the second table lookup …
420001a0  addi  a3,a3,2
420001a2  bnez  a3,4200012e
        …
42000214  lw    t6,4(s9)        ; slow3: exact check, K = 4
42000218  li    t5,4
4200021a  bltu  t6,t5,trap5
4200021e  sub   t6,t6,t5
42000222  bltu  t6,a4,trap5
42000226  j     4200016c        ; in bounds after all: back to the access
        …
4200023c  li    t6,5            ; trap5: code 5, out-of-bounds memory access
4200023e  auipc t1,0x0          ; tail __ctkw_trap (relocated by the loader)
42000242  jalr  zero,0(t1)
```

The loop has 36 instructions for two bytes, 18 per byte. gcc's native loop (`bench_crc32.o`) has 10 per byte, with the table's address held in a register and a pointer stepping through the buffer. Of our 8 extra instructions per byte, four are the checks and host-address adds of the two accesses and four rebuild the two constant bases with `lui` and `addi`; one more `add` forms the buffer address, and the unrolled loop saves one instruction of loop control. The slow paths sit at the end of the function, out of the loop's way, and all of them share one trap stub.

### 6.5 Calls, frames and the stack check

The internal calling convention applies `ilp32f`'s assignment to the legalized values: `i32` values and references in `a0`–`a7`, `f32` values in `fa0`–`fa7`, the rest in 4-byte stack words. Results return the same way, and results that do not fit in registers go to stack words in the caller's outgoing area. Because the legalization splits pairs into words, an `i64` parameter is two `a` registers, low word first, exactly as gcc would pass it.

The frame, from `sp` upward, holds the outgoing area (stack arguments and stack results of calls), the saved registers (`ra` if the function calls, then the callee-saved registers it uses), and the spill slots, padded to 16 bytes. A function checks the stack when it calls or when its frame exceeds 1 KiB (`STACK_RESERVE`): it loads `stackLimit` from the context and traps with code 9, "call stack exhausted", when the new `sp` is below it. A leaf function with a smaller frame relies on the reserve below the limit. On the board the limit sits 16 KiB above the bottom of the stack, which leaves room for runtime functions, host functions, helpers and interrupts.

The recursive function of fib, as the board ran it (`f1` in `fib.img`). clang turned the second recursive call of `fib(k−1) + fib(k−2)` into a loop when it produced the `.wasm`, so one call remains:

```asm
42000054  lw    t6,20(s9)       ; stackLimit
42000058  addi  sp,sp,-16
4200005a  bltu  sp,t6,trap9     ; call stack exhausted
4200005e  sw    ra,0(sp)
42000060  sw    s0,4(sp)
42000062  sw    s1,8(sp)
42000064  li    s0,0
42000066  li    a1,2
42000068  bltu  a0,a1,done      ; k < 2
4200006c  li    s0,0
4200006e  mv    s1,a0
42000070  addi  a0,s1,-1        ; loop: fib(k - 1)
42000074  jal   ra,42000054     ; a call relaxed to c.jal by the assembler's ld stage
42000076  add   s0,s0,a0
42000078  addi  s1,s1,-2
4200007a  li    a0,1
4200007c  bltu  a0,s1,42000070
42000080  mv    a0,s1
42000082  add   a0,a0,s0        ; done
42000084  lw    ra,0(sp)
42000086  lw    s0,4(sp)
42000088  lw    s1,8(sp)
4200008a  addi  sp,sp,16
4200008c  ret
4200008e  li    t6,9            ; trap9
42000090  auipc t1,0x0
42000094  jalr  zero,0(t1)
```

The cost of the stack check is the `lw` and the `bltu`; the `addi sp` is needed anyway. The context is in `s9` and needs no passing. There is no flag to test after a call, because a trap does not return (section 6.6). Two small inefficiencies are visible: `li s0,0` appears twice, and the constants 2 and 1 are loaded into registers because RISC-V branches compare two registers and have no immediate form.

### 6.6 Traps

Each function has one stub per trap code it can raise, at its end: `li t6, code` followed by `tail __ctkw_trap`. A conditional trap is a branch to the stub. The codes are 1 unreachable, 2 integer divide by zero, 3 integer overflow, 4 invalid conversion to integer, 5 out-of-bounds memory access, 6 undefined element (an indirect call's index beyond the table), 7 uninitialized element, 8 indirect call signature mismatch, 9 call stack exhausted, and 10 out-of-bounds table access. `__ctkw_trap` is a runtime function; it never returns to compiled code. Every trap comes from an explicit check, none from a hardware fault, so the runtime needs no fault handler and the emulator can treat any fault as a compiler bug.

### 6.7 Calls through function objects, `memory.grow`, and the reloads

Because `s9`, `s10` and `s11` are global, the code must make sure they are correct at every point, and two events can make them stale.

**`memory.grow`.** Growing a memory changes its size, and it may move the memory. On the emulator the runtime always moves a grown memory, to catch any code that keeps an old base. On the board a memory moves when it outgrows its reserved slot (section 7.4). `memory.grow` is therefore a call to the runtime function `__ctkw_memory_grow` followed by `reloadmem`, which reloads `s11` and `s10` from the context. A grow deep inside a chain of direct calls needs nothing more: the registers are not callee-saved, so the callers see the new values when the calls return. Helpers and other runtime functions preserve `s9`, `s10` and `s11`, and nothing else changes a memory's size.

**Calls through function objects.** An imported function, or a table element called by `call_indirect`, may belong to another instance with another context and another memory. The calling sequence (`callThrough`) loads the target's code address and context from the function object, loads that context's base and limit, calls, and afterwards restores its own context from the symbol `__ctkw_ctx` and reloads its own base and limit:

```asm
lw    t5, 0(t6)          ; code
lw    s9, 4(t6)          ; the callee's context
lw    s11, 0(s9)         ; its membase
lw    s10, 8(s9)         ; its memlimit
jalr  t5
lui   s9, %hi(__ctkw_ctx)
addi  s9, s9, %lo(__ctkw_ctx)
lw    s11, 0(s9)
lw    s10, 8(s9)
```

The reload after the call covers both cases at once: the callee may have run with another context, and it may have grown this instance's memory if the memory is shared by import. Before such a call, `call_indirect` checks the index against the table's size (code 6, with the index in `t5` for the message), the element against null (code 7), and the element's type id against the expected one (code 8).

### 6.8 The shared allocator with an RV32 target

The register allocator is phase 2's iterated register coalescing in `backend/common/regalloc.ts`, which works over block parameters, the toolkit's form of SSA phi nodes. A target describes itself to it through a `Target` object: register classes with their registers in order of preference and a scratch register, the class of a value, and per-op information about operands tied to the result, registers an op clobbers, and copies. `rv32Target` in `target.ts` is 40 lines. It lists the integer registers caller-saved first, because those are free in a leaf, and callee-saved after, because each of those costs a save and a restore once per function. `sel` and `fsel` tie their result to the first operand; calls clobber the caller-saved registers. Critical-edge splitting, the sequentialization of parallel copies on edges, and block layout come from `common/` as well. The RV32 backend required no change to `common/`, which suggests that phase 2 drew the line between target-independent and target-specific code in the right place.

### 6.9 What the hot loops look like

The marking loop of sieve, `for (j = i*i; j < limit; j += i) flags[j] = 0`, in our code and gcc's:

```asm
; ours (sieve.img)                      ; gcc -O2 (bench_sieve.o)
420001f4  add   a6,a1,a0   ; j + flags  96  sb    zero,0(a3)
420001f8  li    a3,0                    9a  add   a4,a4,a2
420001fa  bgeu  a6,s10,slow             9c  add   a3,a3,a2
420001fe  add   t6,s11,a6               9e  bltu  a4,a6,96
42000202  sb    a3,0(t6)
42000206  add   a1,a1,a2   ; j += i
42000208  bltu  a1,s5,420001f4
```

Ours has seven instructions and gcc's four. Both loops have two adds, gcc's to step an index and a pointer, ours to step the index and form the address. The difference is the bounds check, the host-address add, and a `li a3, 0` that stores a constant zero through a register although RISC-V has a zero register: the `i32.const 0` sits inside the loop in the IR and is selected there. sieve touches 8 MiB of flags, far more than L2, so it is bound by PSRAM: ours retires 1.58 times gcc's instructions but takes 1.03 times its time.

Two patterns recur in every listing, and both follow from the pipeline described in section 1.

- **Each constant is built where it is used.** Every `i32.const` in the IR becomes one `li` (a `lui` and an `addi` when it does not fit 12 bits) where it stands. The pipeline has no pass that moves a loop-invariant value out of a loop or merges equal constants. In crc32 this costs four instructions per byte; in xorshift64 four per step.
- **Every access is checked individually.** sieve's `memset` (the module's own function, unrolled by eight by clang) has eight checks per iteration, one per byte stored. Phase 3's passes merge such checks or hoist them out of loops on x86-64; they do not run here.

## 7. The runtime on the board

### 7.1 Where things live

```mermaid
flowchart TB
  host["host (Node): compile, upload in base64, w inst, w call, w bench"]
  subgraph fw["firmware p4wasm on the ESP32-P4"]
    loader["wasmrt.c: CRC and ABI check, relocation, instantiation from JSON"]
    arena["code arena: 1 MiB of PSRAM, mapped a second time at an executable address"]
    ctx["contexts, function objects, tables: internal SRAM"]
    win["memory window: up to 24 MiB of MMU address space, one slot per memory, pages from the PSRAM heap"]
    task["task on core 1: static 64 KiB stack, ctkw_enter and __ctkw_trap"]
  end
  host -- "USB serial, 115200 baud" --> loader
  loader --> arena
  loader --> ctx
  loader --> win
  task --> arena
```

The runtime is `apps/wasm/p4/firmware/main/wasmrt.c` (1,632 lines) and `wasmrt_asm.S`, in the firmware app `p4wasm`. Its contract is the reference document `reference/02-the-rv32-runtime-abi.md`, and it follows `backend/rv32/emu.ts`, the same runtime on the host's emulator, function by function.

| Object | Place | Reason |
|---|---|---|
| code | a 1 MiB PSRAM arena, mapped a second time with `esp_mmu_map` at an executable address | the P4 executes from PSRAM through such an alias; R0 tested it |
| contexts, function objects, tables | internal SRAM | read on every call and every slow-path check |
| element arrays | SRAM up to 16 KiB, else PSRAM | |
| linear memories | slots in an MMU window reserved at boot | a memory can grow by mapping pages, without copying |
| the stack | a static 64 KiB in internal RAM, a dedicated task on core 1 | stack accesses are frequent; the task separates compiled code from the console |
| bookkeeping, the parsed metadata | PSRAM, freed by `w reset` | |

### 7.2 Loading and relocating on the board

The host uploads an image in chunks of 2,400 bytes, base64-encoded (`w up N`, then `w put OFF BASE64`). The firmware checks the magic, the CRC-32 (with the ROM's `esp_rom_crc32_le`) and the ABI hash, copies the code into the arena at a 128-byte boundary, and applies the relocations in place. Externs are bound by name against a table in the firmware: `__ctkw_ctx` to the new instance's context, `__ctkw_trap` and 13 runtime functions to `wasmrt.c`, and the 37 helpers to the firmware's libgcc and newlib's libm. On the P4, libgcc's soft-float routines are in the chip's ROM, so our `f64` helpers are the same routines native code calls. After relocation the firmware synchronizes the caches: it writes the data cache back to memory, invalidates the instruction cache for the range, and executes `fence.i`. R0 measured this synchronization at about 4,300 cycles.

Relocation happens on the firmware rather than on the host for a reason recorded in the R3 diary: a later phase is to load images from the SD card without a host, and that loader needs relocation on the board anyway.

### 7.3 Instantiation

The image's JSON metadata describes the module: its imports, exports, memories, tables, globals, data and element segments and start function. The firmware parses it with cJSON, with cJSON's allocations directed to PSRAM, and instantiates in the same order as the emulator runtime, with the same link errors. The host resolves imports to references of the form `instance:export-index`, and instance ids are assigned in order, so a spec script's host-side bookkeeping can predict them. An instance whose instantiation fails stays allocated until `w reset`: WebAssembly 2.0 keeps the table elements that a trapping instantiation has already written into a shared table, and those elements point into the failed instance's code.

### 7.4 Memories in an MMU window

At boot, before anything else maps PSRAM, the firmware reserves a window of MMU address space (`esp_mmu_map_reserve_block_with_caps`): 24 MiB, or the largest free block minus 4 MiB if that is smaller. Each memory gets a slot of the window with a fixed base. The slot's size is the memory's declared maximum, at most its minimum plus 256 pages (64 KiB each); without a maximum, the minimum plus 16 pages; just the minimum if the window is short. Pages come from the PSRAM heap, one heap block per instantiation or `memory.grow`, and are mapped on demand into the slot (`p4_map_pages`, which programs the MMU through `mmu_hal_map_region`). R0 measured 35,000 to 56,000 cycles per 64 KiB page mapped and showed that the mapped pages need not be physically contiguous.

A memory that outgrows its slot moves (`mem_move`): the firmware reserves a new slot with room for the new size plus 16 pages of headroom, maps the same physical pages into it, and updates the `membase` of every context that uses the memory. No byte is copied. Compiled code tolerates the move because of the reloads of section 6.7. The first board run of the spec suite found the need: three assertions failed on a 306-page grow, and `mem_move` fixed them.

### 7.5 Entering compiled code and leaving by a trap

`ctkw_enter(ctkw_call_t *c)` is the only way from C into compiled code. It saves `ra`, `s0`–`s11` and `fs0`–`fs11` in its 112-byte frame, links that frame into a list headed by `ctkw_jb`, reserves the outgoing area for stack arguments, sets `s9` from the function object's context and `s11` and `s10` from that context, loads the argument registers, and calls. On return it stores the result registers and stack words back into `c` and returns 0.

The frame is also the jump buffer. `__ctkw_trap`, which compiled code reaches by `tail` with the code in `t6`, records the code and the element index, sets `sp` to the innermost `ctkw_enter` frame and jumps to its restore sequence, which returns the trap code instead of 0. This is a longjmp: the stack frames of the compiled functions in between are abandoned, which is correct because compiled code holds no resources that need releasing. Runtime functions written in C trap through `ctkw_trap_c(code, index)`, which enters the same path. Because the frames are linked, entries can nest, and a trap returns to the innermost one.

Host functions, such as the spec suite's `print`, are function objects whose code is `ctkw_host_entry`. The calling sequence leaves the function object in `t6`; the stub saves `a0`–`a7` and `fa0`–`fa7` and calls a C dispatcher with the registers and the caller's stack words, and the dispatcher may overwrite them with results.

### 7.6 The host protocol

The protocol is a set of console commands, each answered with tagged lines and ending with `#OK w`.

| Command | Effect | Reply |
|---|---|---|
| `w info` | the window, arena, instances, heap, ABI hash | text |
| `w reset` | drop every instance, memory, table and image; recreate the spectest instance (id 0) | |
| `w up N`, `w put OFF BASE64` | upload an image | |
| `w inst REF…` | instantiate the uploaded image with the given imports | `#I id us code ctx pages`, `#LINK`, `#TRAP` or `#ERR` |
| `w call ID EXP HEX…` | call an export with values as hex bit patterns | `#R hex…` or `#TRAP code index` |
| `w get ID EXP` | read an exported global | `#R hex` |
| `w bench ID EXP N W R` | W untimed and R timed calls of `EXP(N)`, timed with `mcycle` | one `#JSON` line |
| `w mem ID OFF LEN` | read linear memory | hex |

The board engine of the spec runner (`src/spec/rv32board.ts`) resolves imports on the host, sends `w reset` before each script, and checks the ABI hash when it opens the board.

## 8. Testing from fastest to most real

The phase built a ladder of tests in which each rung runs closer to the real machine and more slowly, and a failure at one rung is debugged at the rung below.

| Rung | What runs | Time | Result |
|---|---|---|---|
| 1. interpreter, after each legalization stage | the spec suite on the `eval` of every op | — | v1 18,830, v2 27,343 passed at every stage |
| 2. differential tests | legalized expansions against the source ops | — | catches the shift mutation the suite missed |
| 3. emulator | the spec suite as RV32 machine code on `packages/rv32` | about 12 s per suite | v1 18,830, v2 27,343 passed, 0 failed |
| 4. cycle model | the benchmarks, checksums against native | — | all 13 equal native |
| 5. board | the whole spec suite over the serial port | 5.5 min (v1), 7 min (v2) | v1 18,828, v2 27,341 passed, 2 failed each |
| 6. board benchmarks | 13 benchmarks, checksums against the host's | — | all 13 agree |

**The emulator rung.** The emulator's regions are exactly the size of the objects they hold, so a missing bounds check shows up as an emulator fault even when the access would have landed in other memory. One machine runs each spec script, and instances import each other's functions, tables, memories and globals by address, as they do on the board. Version 2 has one assertion refused with a different message (`select:324`, an `assert_invalid` for which the front end reports "type mismatch" instead of "invalid result arity"); the interpreter gives the same message, so it is a front-end difference, not an RV32 one. Two mutations tested the rung's sensitivity: emitting `or` for `xor` left 814 of 832 assertions in the `i32` and `i64` scripts passing and failed 18; removing the bounds check (`NOCHECK=1`) left 216 passing and failed 199 in `address` and `memory_trap`, with emulator faults.

**The board rung.** Both suites ran in full on the board, every script, about 8 ms per command and 12.5 minutes in all. The only failures are two assertions per suite, `memory_grow:45` and `:48` in version 2 and their equivalents in version 1, which grow a 3-page memory by 800 pages, to about 50 MiB, on a board with 32 MiB of PSRAM; the runtime returns −1, which the specification permits for a resource limit. They are kept in the counts as failures rather than special-cased. The board's refusals are one more than the emulator's in each suite; the extra one was a message difference in the host engine, which left the element index off "uninitialized element". It was fixed, and a fourth board session confirmed the fix (`elem` in version 1 and `bulk`, `elem` in version 2, with no message differences).

## 9. P4 sizes and the byte-identity proof

Phase 0 sized the benchmarks for a desktop machine, where about one second per call needs large working sets. On the P4 several of them then miss L2 on every pass and measure PSRAM rather than code: at the desktop sizes matmul's matrices take 1.5 MiB, jacobi2d's grids 4 MiB and quicksort's array 1 MiB, and matmul and mandelbrot take 8.8 and 4.4 seconds at the smallest count of 1.

The fix had to change the sources without changing any existing measurement. R3 added `#ifndef` guards around the size macros of nine sources (`1dfca24`), so that `-D` flags can override them, and recorded the P4 sizes in `apps/wasm/bench/p4.ts`, which every P4 build uses: the firmware's native objects, the `.wasm` files, WAMR's AOT files, our images and the host's checksums.

| Benchmark | P4 size | Working set | Where it lives | n | Native time |
|---|---|---|---|---|---|
| matmul | N = 96 | 3 × 72 KiB of doubles | L2 | 2 | 0.88 s |
| jacobi2d | N = 96 | 2 × 72 KiB of doubles | L2 | 44 | 1.01 s |
| quicksort | LEN = 32768 | 128 KiB of u32 | L2 | 58 | 1.00 s |
| mandelbrot | W = 64 | none (registers) | registers | 4 | 1.09 s |
| sieve | unchanged | 8 MiB of flags | PSRAM, deliberately | 1 | 4.27 s |
| binary_trees | unchanged | about 2 MiB of nodes | PSRAM | 1 | 1.02 s |

The other seven benchmarks keep their desktop sizes and fit in registers or L1. `n`, the argument of `bench_run`, was calibrated natively for about one second per call; R3 timed two values of `n` for each resized benchmark to separate the per-call initialization from the per-unit time (for matmul, 431.7 ms per product plus 17.7 ms).

The guards must not change any build that does not set the macros, or every earlier measurement would refer to different code. `scripts/70-bench-artefacts.sh` hashed 93 build outputs, 67 from `bench/out` and 26 gcc objects with debug information stripped, three times: before the change, before it again to show the hashes are reproducible, and after it. The three files of hashes have the same SHA-256, `fa5d9a45db635bfe1ecff3d6e5f7ceb781b32958830c1ffae81d172bd657a400`. The default builds are byte-identical.

## 10. Results

### 10.1 R0: the baselines

R0 built the native firmware and the three other engines before any of our code existed. Two native build problems are instructive. The benchmark objects define their own `memcpy` and `memset`, because the `.wasm` builds have no C library, and GCC 14 recognized the loop inside `memset` as a memset and replaced it with a call to `memset`, which recursed; `-fno-tree-loop-distribute-patterns` stops that transformation. And each benchmark exports `bench_run`, so `objcopy` renames it per benchmark and localizes the helper symbols before linking. WAMR 2.4.6 ran with modules compiled by `wamrc` for `riscv32`, `ilp32f`, `+m,+a,+f,+c`, with its bounds checks enabled (the default); its memory-mapping function was wrapped to return executable PSRAM, and it must run on a pthread. wasm3 ran from internal RAM at `-O3`.

At the desktop sizes, the geometric means over 13 benchmarks were 1.58 times native for WAMR AOT, 9.70 times for WAMR's fast interpreter and 7.21 times for wasm3. WAMR AOT's worst ratios were binary_trees (5.63), fib (2.92) and quicksort (2.24): the call-heavy benchmarks. R0 also measured the run-to-run spread of native code at 0.1 % or less, which sets the resolution of every comparison on the board.

### 10.2 R3: the table

The R3 table uses the P4 sizes. Each time is the median of 5 timed calls after 1 untimed warm-up, on core 1, measured with `mcycle` with interrupts enabled. WAMR AOT and ours run the same `.wasm` files from the same firmware image; native runs from the native firmware.

| Benchmark | native ms | WAMR AOT ms (× native) | ours ms (× native) | ours / WAMR |
|---|--:|--:|--:|--:|
| fib | 1015.3 | 2967.4 (2.92) | 1253.8 (1.23) | 0.42 |
| sieve | 4274.8 | 4365.1 (1.02) | 4424.4 (1.03) | 1.01 |
| matmul | 881.0 | 1097.5 (1.25) | 977.3 (1.11) | 0.89 |
| nbody | 973.0 | 1057.0 (1.09) | 1016.2 (1.04) | 0.96 |
| mandelbrot | 1086.1 | 1048.9 (0.97) | 1036.4 (0.95) | 0.99 |
| fannkuch | 1089.8 | 1870.8 (1.72) | 1748.3 (1.60) | 0.93 |
| sha256 | 986.0 | 1683.9 (1.71) | 1273.7 (1.29) | 0.76 |
| chacha20 | 992.5 | 1214.0 (1.22) | 1067.7 (1.08) | 0.88 |
| crc32 | 980.3 | 1871.1 (1.91) | 1648.3 (1.68) | 0.88 |
| quicksort | 1000.0 | 2446.0 (2.45) | 1290.7 (1.29) | 0.53 |
| xorshift64 | 1003.5 | 1017.4 (1.01) | 1142.9 (1.14) | 1.12 |
| jacobi2d | 1009.7 | 1174.4 (1.16) | 1055.5 (1.05) | 0.90 |
| binary_trees | 1015.0 | 5713.9 (5.63) | 2370.5 (2.34) | 0.41 |
| **geometric mean** | 1.00 | **1.60** | **1.25** | **0.79** |

Ours is faster than WAMR AOT on 11 benchmarks and slower on two: xorshift64 by 12 % and sieve by 1 %. The images are small, from 152 bytes of code for fib to 6,124 for nbody, and compile in 3 to 67 ms on the host. Upload takes 103 to 1,056 ms at the console's speed; instantiation takes 1.9 to 3.9 ms, and about 74 ms where an 8 MiB memory must be zeroed and mapped. None of this is inside the timed calls.

The four `f64` benchmarks (matmul, nbody, mandelbrot, jacobi2d) are within 11 % of native in our code and within 25 % in WAMR's. Native code and ours call the same soft-float routines in the P4's ROM, so the part of these benchmarks' time spent inside those routines is the same in both, and only the compiled code around the calls differs. mandelbrot runs faster than native in both Wasm engines, 0.95 and 0.97; no source explains why.

### 10.3 Where the time goes: mostly instructions

The board's results record the instructions retired in every run, alongside the cycles. Dividing them shows whether our code is slower because it executes more instructions or because it executes them less efficiently. The ratios below are computed from the results files.

| Benchmark | instructions, ours / native | cycles, ours / native | instructions per cycle, native | ours |
|---|--:|--:|--:|--:|
| fib | 1.24 | 1.235 | 0.97 | 0.97 |
| sieve | 1.58 | 1.035 | 0.09 | 0.14 |
| fannkuch | 1.62 | 1.604 | 0.91 | 0.92 |
| sha256 | 1.23 | 1.292 | 1.00 | 0.95 |
| chacha20 | 1.07 | 1.076 | 0.99 | 0.99 |
| crc32 | 1.80 | 1.681 | 0.91 | 0.97 |
| quicksort | 1.34 | 1.291 | 0.80 | 0.83 |
| xorshift64 | 1.08 | 1.139 | 1.00 | 0.95 |
| binary_trees | 2.83 | 2.335 | 0.67 | 0.81 |

For the integer benchmarks that fit in the caches, the cycle ratio is within about 7 % of the instruction ratio: our code executes at nearly the same rate as gcc's, and it is slower mainly because it executes more instructions. The extra instructions are the ones section 6.9 shows: bounds checks, host-address adds, constants rebuilt in loops. sieve and binary_trees, which are bound by PSRAM, retire many more instructions at a smaller cost in time, because the core waits on memory either way.

### 10.4 Where WAMR AOT loses: calls

R0 disassembled WAMR's AOT code for fib, compiled with the same `wamrc` flags (diary 04, Step 7). Every function has a wrapper, `aot_func#N`. The wrapper saves `ra`, loads the callee's frame size from a table `aot_stack_sizes` (`lui` and `lw`), subtracts it from `sp`, compares the result with the execution environment's `native_stack_boundary` (`lw a4,16(a0)` and two `bltu`), and tail-jumps with `auipc` and `jalr` to the function's body, `aot_func_internal#N`. Recursive calls go to the wrapper. After every call the caller reloads the module instance's exception flag (`lbu a1,104(s3)`) and branches on it. The execution environment travels in `a0` through every call. In all, about ten extra instructions and two extra branches per call.

Our fib does the same job with two instructions per call (section 6.5): the stack limit is one load from the context, which is in a pinned register and needs no passing, and there is no exception flag, because a trap never returns. The board's cycle counts show the effect: fib takes 451.4 million cycles in our code, 1,068.3 million in WAMR's and 365.5 million natively. The other two call-heavy benchmarks show the same ranking, binary_trees (0.41 of WAMR's time) and quicksort (0.53). That their gap has the same cause is plausible but has not been checked in their disassembly.

### 10.5 Where we lose: xorshift64

xorshift64 is the one benchmark where WAMR AOT is clearly ahead: 366.3 million cycles against our 411.5 million, with native at 361.3 million. The R3 diary attributes the loss to "i64 multiply in 32-bit halves, our sequence is longer". The listings support the first half of that sentence and not the second.

Per step, gcc's loop (`bench_xorshift64.o`) has 36 instructions and ours 39. The 64-bit multiplication is six instructions in both: three `mul`, one `mulhu` and two `add`. The difference lies elsewhere. Ours builds the two halves of the constant with `lui` and `addi` in every step, four instructions that gcc executes once, before the loop. Our loop is unrolled by two and so pays one instruction per step for its counter and branch, against gcc's two: 4 − 1 = 3 instructions. The order of the multiplies also differs. In section 3's listing, `add a3,a3,a2` uses the result of the `mul` immediately before it, and `add a2,a2,a3` the result of the `mulhu` immediately before it: two mul-use interlocks per step, one cycle each. gcc places an independent instruction between each multiply and its use, and our loop copy has the same two adjacent pairs per step as the remainder copy shown.

Three extra instructions and two interlocks give five extra cycles per step. The measured difference is 41.15 against 36.13 cycles per step, 5.02. The cycle model, which charges exactly these interlocks, predicts xorshift64 within 0.3 % (section 10.6). This attribution is my inference from the listings and the model's parameters, not a measurement of the individual effects. If it is right, the fix is not a different multiplication sequence but loop-invariant code motion and instruction scheduling, the second of which is on R4's list.

### 10.6 The cycle model against the board

R3 ran the 13 images the board ran on the cycle model, at the P4 counts, with the code mapped at a PSRAM address as on the board, and compared the predicted cycles with the board's medians.

| Benchmark | model / board, cycles |
|---|--:|
| fib | 1.057 |
| sieve | 0.889 |
| matmul | 1.867 |
| nbody | 1.763 |
| mandelbrot | 2.020 |
| fannkuch | 1.016 |
| sha256 | 1.003 |
| chacha20 | 0.996 |
| crc32 | 0.997 |
| quicksort | 1.008 |
| xorshift64 | 0.997 |
| jacobi2d | 1.636 |
| binary_trees | 1.039 |

On the nine benchmarks without `f64`, the geometric mean of the ratios is 0.999 and the mean absolute error of the logarithms is 2.8 %. That figure is an average, not a bound: sieve, the PSRAM-bound benchmark, is predicted 11 % low, because the model's PSRAM miss cost, calibrated on GBRV-003's kernels, is lower than what this access pattern sees. The model's instruction counts are 0.998 of the board's on every non-`f64` benchmark; the board retires about 0.2 % more, which the R3 diary attributes, without measuring it, to the handler of the 1 kHz timer interrupt.

On the four `f64` benchmarks the model predicts 1.6 to 2.0 times the board's cycles. The model retires 1.925, 1.861, 2.018 and 1.659 times the board's instructions on matmul, nbody, mandelbrot and jacobi2d, while its cycles per instruction agree with the board's (ratio 0.976). The compiled code is the same bytes; the helpers are not. The board's helpers are the P4 ROM's soft-float routines, and the emulator's are the toolchain's libgcc and newlib, linked into a 16,972-byte helper library. That the helpers explain the whole difference is the R3 diary's inference, consistent with the agreement on every other benchmark; the instructions per helper call were not counted. The consequence for R4 is direct: integer changes can be judged on the model, `f64` changes only on the board, until the model has the ROM routines or a cost table for them.

### 10.7 Verification and repeatability

The coordinator checked R2 and R3 independently. R2's spec results on the emulator reproduced exactly (v1 18,830, v2 27,343). For R3, `npm test` passed (`packages/rv32` 28 of 28, the toolkit 32 of 32 twice, `apps/wasm` 142 of 142 twice). In a first board session the coordinator flashed the firmware and ran the version 2 scripts `i32`, `i64`, `traps` and `linking` on the board: 1,031 passed, 0 failed. In a second session the coordinator timed three benchmarks, two that we win and the one that we lose, and compared millions of cycles with the R3 agent's:

| Benchmark | ours, coordinator (agent) | WAMR AOT, coordinator (agent) |
|---|--:|--:|
| fib | 451.4 (451.4) | 1068.0 (1068.3) |
| quicksort | 464.6 (464.7) | 880.6 (880.6) |
| xorshift64 | 411.5 (411.5) | 366.3 (366.3) |

The two sessions agree to 0.3 million cycles or better, 0.03 %. Within the R3 run, the widest spread between the fastest and slowest of the five timed calls is 0.13 % for ours (matmul), 0.19 % for native (mandelbrot) and 0.35 % for WAMR AOT (fib), and the coordinator measured our counts varying by less than 0.1 % between runs. The board is a far quieter instrument than the shared x86-64 machine of phases 2 and 3, where single rows varied by about ±15 %, so differences of a few percent in the board's table are real.

## 11. What remains

R4 is now in progress, done by a separate agent; this report does not predict its results. The ticket lists its scope as check elimination, instruction scheduling, hot and cold code layout, fast paths for `f64`, and the P4's hardware loops. Its stated criterion, a geometric mean at or below WAMR AOT's, is already met by R3; R4 works on the margin.

The R3 diary's open problems, in its order of importance:

1. **`f64` in the cycle model.** The model runs the toolchain's soft-float routines, the board the ROM's, which retire about half the instructions. Until the model has the board's helper costs, `f64` work must be measured on the board.
2. **Where we trail.** xorshift64 against WAMR AOT; fannkuch (1.60 times native) and crc32 (1.68) are the largest integer gaps against native; fib (1.23) and sha256 (1.29) follow.
3. **Our engine needs the engines firmware.** In the native build, the benchmarks' 23.6 MB of static arrays leave no virtual address space for the memory window; the reservation fails with `ESP_ERR_NO_MEM`. This was not checked on the board in R3.
4. **Per-script resources.** Code space and window space are allocated by bumping a pointer and freed only by `w reset`, and moved memories leave their old slots unused. This suffices for every spec script, but a long-running host would need freeing.
5. **`memory_grow`'s 50 MiB grow** cannot pass on a 32 MiB board.
6. **Upload speed.** Base64 at 115,200 baud takes 0.1 to 1 s per image. It does not affect timing, but the spec suite's 12.5 minutes are mostly serial round trips.

The listings add three observations, which are mine and not the diaries'. Every constant is rebuilt at its use, inside loops (section 6.9). A stored zero goes through a register although `x0` exists. And the core's Zcb and Zcmp extensions, which the probe found, are unused: prologues and epilogues are sequences of `c.swsp` and `c.lwsp` where `cm.push` and `cm.popret` would each be one 16-bit instruction. Zcmp would reduce code size; whether it would reduce time on this core has not been measured.

## 12. The toolkit after phase 4

Phase 4 is the toolkit's first compiler with two backends for one front end, and the evidence it gives is mixed in a useful way.

What carried over unchanged: the IR as a type, `tk.lower` for selection, the pass machinery with its recorded origins, `verifySSA`, dead-code elimination, and, from the app's own `common/` directory, the register allocator, edge splitting, parallel-copy sequentialization and block layout. The RV32 target for the allocator is 40 lines.

What did not fit: `tk.lower` maps one value to one value and one parameter to one parameter, so a legalization that splits a type cannot use it. `split.ts` rebuilds functions with the module's lower-level builders instead, in about 300 lines that any 32-bit target of any toolkit compiler would need again. A one-to-many lowering, in which a case returns a list of target values and the parameters of functions and blocks expand accordingly, is the toolkit need this phase records. The legalization also confirmed the value of executable ops: because every target op of `wasm-rv32` has an `eval`, a pass that rewrites `i64` arithmetic into 32-bit arithmetic is tested by the same spec suite as the front end, before any machine code exists.

`packages/rv32` is a second package in the monorepo with its own tests and a publishable layout. It does not depend on the toolkit, and the backend consumes it as a library.

## Inconsistencies in the sources

Reading the diaries, the references, the results and the code against each other turned up these discrepancies. None changes a result in the table.

- The design document assumed that libgcc propagates input NaN payloads; libgcc's RISC-V soft-float returns the canonical NaN (section 4.4).
- The design document assumed from IDF's `-march` that Zcb and Zcmp were absent; the probe found both (section 2.2).
- CTK-007's task list says the integer benchmarks are "within 2.8 %" of the model. 2.8 % is the mean absolute log error; sieve is 11 % off (section 10.6).
- The R3 diary's summary says the emulator's helpers "retire 1.86× the instructions" of the ROM's. 1.86 is the geometric mean of whole-benchmark instruction ratios on the four `f64` benchmarks (1.925, 1.861, 2.018, 1.659), and that the helpers account for all of it is an inference.
- The R3 diary attributes xorshift64's loss to a longer multiplication sequence; the multiplication is the same six instructions as gcc's (section 10.5).
- The R3 diary's remark that "presumably our calls and frames are cheaper" than WAMR's on quicksort and binary_trees was not checked in their disassembly; only fib was disassembled.
- R0's engines table says its times are "at the P4 n of p4.ts"; the counts were R0's, but the sizes were the desktop sizes, before the P4 sizes existed.
- The R0 diary's proposed jacobi2d size of 128 × 128 was replaced by 96 × 96 in R3, so that both grids fit L2 (2 × 72 KiB).
- R0's results recorded a wrong `memory_bytes` value for WAMR's instances; the timings are unaffected.
- R0's interpreter columns are one timed call each, while every engine in R3's table is the median of five.
- The phase 3 report says the RV32 legalization excludes phase 3's check ops through `CHECK_OPT_OPS`. That describes the branch the phase 3 report examined; the branch that produced the board results has no `opt/` directory, so no phase 3 pass ran in it.
- R2's cycle-model geometric mean against gcc (1.28 over eight benchmarks) was not rerun by the coordinator.
- CTK-007's task list leaves R0 and R1 unchecked, although their diaries report them complete.
- During R3, a spec run and an incremental build ran on the shared machine during another agent's x86-64 timing window; the R3 diary records the slip. While this report was being written, its author ran a filesystem-wide `find` during the coordinator's second x86-64 timing run (table f-2 of the phase 3 report's addendum); by an estimate from the run's timings it overlapped the rows from fannkuch to crc32, and the addendum reports f-2's fannkuch row as disturbed (CTK-006 diary 06).

## Open questions

- Is the gap on fannkuch (1.60 times native) and crc32 (1.68) mostly checks and rebuilt constants, as crc32's listing suggests, or does fannkuch have another cause? fannkuch's listing has not been examined.
- Why is mandelbrot faster than native in both Wasm engines, when native code and ours call the same ROM routines?
- Would `cm.push` and `cm.popret` save cycles on this core, or only bytes?
- Which phase 3 passes transfer to 32 bits unchanged? The phase 3 report notes that the merged check's fast test was formulated in 64-bit arithmetic and needs a 32-bit form.
- How much of WAMR's per-call cost appears in quicksort and binary_trees, which were not disassembled?

## Near-term next steps

- R4, in progress by a separate agent: check elimination, scheduling, layout, `f64` fast paths, hardware loops.
- A cost table for the ROM's soft-float routines in the cycle model, so that `f64` changes can be judged without the board.
- A one-to-many lowering in the toolkit, to replace `split.ts`'s function rebuilding.

## Key points

- A 32-bit target without double precision needs a legalization in which `i64` values become pairs (low word first, as the psABI orders them) and `f64` arithmetic becomes soft-float calls. Executable target ops let the spec suite test each pass before any machine code exists.
- libgcc's RISC-V soft-float returns the canonical NaN for every NaN result, which satisfies both of WebAssembly's NaN rules, so no wrappers are needed. `f32` needs fixups for min, max, rounding and conversions, because RISC-V's NaN semantics differ from WebAssembly's.
- Without a guard region, a pinned register holding the memory size minus 7 makes the bounds check of every access of up to 8 bytes one `bgeu`, with an exact slow path out of line. Checks run before the pair split, so a trapping 8-byte store writes nothing.
- Pinning the context, base and limit as global registers makes calls cheap, at the price of reloading the base and limit after `memory.grow` and after every call through a function object, because a memory may move.
- On the board: 1.25 times native against WAMR AOT's 1.60, faster on 11 of 13 benchmarks; the spec suite passes except two assertions per suite that need 50 MiB; repeated measurements agree within 0.1 %.

## Project files

- `packages/rv32/src/`: `asm.ts` (assembler and linker relaxation), `isa.ts`, `rvc.ts`, the decoder and disassembler, `emu.ts` (emulator), the image writer, reader and relocator, `cycles/` (`model.ts`, `bpred.ts`, `memsys.ts`, `p4-v1.ts`); `tools/gas-check.ts`.
- `apps/wasm/src/rv32/`: `legalize.ts` (stages, legality), `split.ts` (the splitting engine), `i64.ts`, `f64.ts`, `fixups.ts` (`f32`, division, bit counts), `boundary.ts`, `ir.ts` (`wasm-rv32`).
- `apps/wasm/src/backend/rv32/`: `compile.ts` (pipeline), `select.ts`, `ir.ts` (machine ops), `target.ts` (allocator target), `emit.ts` (frames, checks, calls, traps), `module.ts` (images), `abi.ts` (context and function object layout), `emu.ts` (emulator runtime), `helpers-lib.ts`; `apps/wasm/tools/rv32-helpers.ts`.
- `apps/wasm/p4/firmware/main/`: `wasmrt.c`, `wasmrt_asm.S`, `mmu_grow.c`, the ISA probe; `apps/wasm/p4/host/` (`p4.ts`, `wasmrt.ts`); `apps/wasm/src/spec/rv32board.ts`.
- `apps/wasm/bench/p4.ts` (P4 sizes and counts); results `bench/results/2026-12-05-picocalc-p4.md`, `2026-12-05-picocalc-p4-engines.md`, `2026-12-06-picocalc-p4-ours.md`, `2026-12-06-picocalc-p4-ours-model.md`.
- CTK-007 ticket: design document; `reference/01-rv32-legalization-every-expansion.md`, `02-the-rv32-runtime-abi.md`, `03-esp32-p4-hp-core-instruction-set-probe.md`; diaries `log/02` (`packages/rv32`), `03` (legalization), `04` (R0), `05` (backend), `06` (R3); the coordinator's verification in the wasm worktree's CTK-007 `log/01-diary.md`, Steps 3 and 4.
- CTK-006 ticket: `scripts/12-rv32-image-disasm.py` (the listings in this report), `log/06-diary-phase-4-report.md`.
