---
title: "Wasm phase 6: fewer RV32 instructions on the ESP32-P4 — frameless base cases, native addresses as machine values, checks implied by an earlier fast test, three levels of inlined recursion, sunk induction values, and 0.993 times native"
aliases:
  - CTK-006 phase 6
  - CTK-007 R5
  - apps/wasm RV32 instruction count
tags: [project, compilers, webassembly, risc-v, rv32, esp32-p4, optimization, bounds-checks, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-007/rv32-r5
package: "@go-go-golems/ctk-wasm (private, apps/wasm)"
tickets: [CTK-006, CTK-007]
code_revisions: [ffbad2b, c4d940e, 7e694fe, d7486a4, ce56f02, 287a89f, 5a6a168, cbfd166, 2667c75, 3e6783a, d987a95]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
---

# Wasm phase 6: fewer RV32 instructions on the ESP32-P4

Ticket CTK-006 builds a WebAssembly compiler on `@go-go-golems/compiler-toolkit`. Since [[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive|phase 4]], the compiler has a second backend, which compiles WebAssembly to 32-bit RISC-V machine code and runs it on the ESP32-P4 microcontroller inside a PicoCalc handheld. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive|Phase 5]] made that code faster: on the board, it took 1.07 times as long as native code compiled by gcc `-O2`. The figure is a geometric mean over thirteen benchmarks, the thirteenth root of the product of the thirteen ratios. This report covers phase 6, which is CTK-007's sub-phase R5. R5 reduced the number of instructions our code executes. On the board, our code now takes 0.993 times native's time: 0.927 of R4's cycles and 0.62 of WAMR AOT's.

At the end of R4, our code already ran at about native's rate of instructions per cycle on most benchmarks, so the remaining difference was the number of instructions (phase 5, §12.2). Each of R5's changes removes instructions that R4's code executed and gcc's does not:

- **Frameless base cases.** Values computed in a function's entry block are split at the entry's branch, so that a recursive function's base case runs without a stack frame.
- **Native addresses as machine values.** The machine address of an access, `s11 + x`, becomes a value that several accesses share. Sharing happens within a block, then across blocks with no call between them, and before loops that make no calls.
- **Checks implied by an earlier fast test.** A bounds check that an earlier check's fast test already proves is left out. A cold copy of the code between the two checks keeps the result exact.
- **Deeper inlining.** Three levels of direct recursion are inlined instead of one.
- **Sinking.** Pure values move into the edge block that uses them, so that a loop's increment needs no extra copy.
- **Native induction values.** In a loop without calls, an address that steps by a constant is carried as a machine address.

Several candidates were measured and rejected. Among them are the P4's Zcmp push and pop instructions, which a board microbenchmark showed to be slower, and its hardware loops. Each change was measured on the cycle model first. The board then confirmed the changes in three sessions, and in each session the model had predicted the board's geometric mean to within 0.002.

This report continues the phase 5 report and does not repeat its explanations. "Phase 5, §8" refers to a section of that report, and "phase 4, §6.7" to a section of the phase 4 report. The listings come from the code images the board ran, as rebuilt by the coordinator from the same commits; the coordinator's board runs of those images reproduced the results table (section 12.3). As in phase 5, compressed instructions are shown in their expanded forms, `andi rd, rs, 255` is written for objdump's `zext.b`, and the comments are mine.

- Sections 1 and 2 place the phase and define the terms the report uses. Section 3 describes how the changes were found and judged.
- Sections 4 to 9 take the changes one at a time, and section 10 covers what was tried and rejected.
- Section 11 compares the model's predictions with the board, and section 12 gives the results and what parity with gcc `-O2` means.
- Section 13 covers what remains, and section 14 the path from phase 4 to here.

> [!summary]
> - **Most of what separated R4's code from gcc's was address arithmetic and frames.** Every access computed its machine address in a scratch register, even when the access before it had computed the same address. Recursive base cases also built a stack frame they did not use. R5's changes remove these instructions. Our code now executes 1.007 times native's instructions, down from 1.108.
> - **A machine address can be shared only where the memory base cannot change.** `s11`, the memory base, is a global register. Compiled code reloads it after `memory.grow`, a direct call can reach a grow, and the runtime moves a memory that outgrows its slot. So every sharing rule in R5 stops at calls, and the loop transformations apply only to loops without calls.
> - **A check that an earlier fast test of the same register implies can be left out.** The fast test proves 8 bytes, and memory never shrinks. Leaving the check out is exact only together with a cold copy of the code between the two checks, which runs the checks in full when the fast test fails and the exact test passes. sieve's `memset` goes from 27 to 13 instructions per 8 bytes.
> - **On the board, our code takes 0.993 times native's cycles, 0.927 of R4's and 0.62 of WAMR AOT's.** binary_trees went from 1.93 to 1.39 times native, fannkuch from 1.25 to 1.03, and crc32 from 1.05 to 0.87. The coordinator reproduced six benchmarks to 0.03 % and ran the whole version 2 spec suite on the board: 27,341 assertions passed, and 2 failed for the known `memory_grow` resource limit.
> - **The cycle model predicted each board session's geometric mean to within 0.002:** 0.957 against 0.955, 0.934 against 0.932, and 0.929 against 0.927. The model also showed where to stop inlining, because the misses in the 16-entry branch target buffer grew faster than the instructions fell.
> - **Parity is a geometric mean of bounds-checked, sandboxed code against unchecked native code.** The ratios range from 0.78 (fib) to 1.39 (binary_trees). Without fib, the geometric mean is 1.01.

## 1. Where phase 6 sits

R4 ended with our code at 1.07 times native on the board (phase 5, §12). Its listings and its board counts of instructions showed where the rest of the time went. On most benchmarks our code ran at native's rate of instructions per cycle. On the three benchmarks furthest from native, it executed more instructions: binary_trees 2.17 times native's, and fannkuch and quicksort 1.24 times each (phase 5, §12.2). R4's last diary step ranked the remaining work (phase 5, §13).

R5's diary (CTK-007 `log/08-diary-rv32-instruction-count.md`, Step 1) records its assignment, which the coordinator relayed. In order:

1. fix `p4.ts ours-suite` first, in its own commit, so that it never overwrites a committed results file;
2. make the machine address an IR value, so that a load and a store share it, and keep or hoist it where `s11` cannot change;
3. version loops whose two induction variables converge;
4. make binary_trees' base cases frameless, and drop the second check of a node;
5. look at quicksort's sentinel scans;
6. try Zcmp push and pop only after a board microbenchmark, and hardware loops only if ESP-IDF 5.4.2 saves their state across preemption;
7. measure every change on the cycle model, then confirm kept changes on the board in groups, taking the lease, flashing only the application partition and never passing `--force`;
8. run the gates after every change;
9. finish with a table of native, WAMR AOT, R3, R4 and R5, and stop by about 07:30.

One agent did the work, in the worktree `compiler-toolkit-wt/rv32-r5` on branch `ctk-007/rv32-r5`, which started from `ctk-007/rv32-r4` at `076053c`. Its diary has seventeen steps, with timestamps from 03:22 to 05:09 on 2026-12-06, and four board sessions.

R5 changed no shared file. The coordinator checked this with `git diff --stat 076053c HEAD -- apps/wasm/src/opt apps/wasm/src/backend/common apps/wasm/src/backend/x64 packages/toolkit`, which is empty. `sink.ts` imports the shared `splitCriticalEdges` without changing it.

The commits of the phase:

| Commit | Change | Main files | Section |
|---|---|---|---|
| `ffbad2b` | `p4.ts` never overwrites a results file | `p4/host/p4.ts` | 3.4 |
| `c4d940e` | entry values split at the entry's branch | `backend/rv32/wrapsplit.ts` | 4 |
| `7e694fe` | accesses of one block through one address register share `s11 + x` | `backend/rv32/nataddr.ts` | 5.3 |
| `d7486a4` | a check implied by an earlier fast test of the same register is left out | `backend/rv32/emit.ts` | 6 |
| `ce56f02` | three levels of direct recursion inlined, not one | `rv32/inline.ts`, `rv32/prepare.ts` | 7 |
| `287a89f` | pure values sunk into the edge block that uses them | `backend/rv32/sink.ts` | 8.2 |
| `5a6a168` | a call-free loop's accesses at invariant base plus index go through `s11 + base` | `backend/rv32/natbase.ts` | 5.5 |
| `cbfd166` | an induction value on a back edge and on exit edges is sunk with a copy per edge | `backend/rv32/sink.ts` | 8.3 |
| `2667c75` | native addresses shared across blocks where no call lies between | `backend/rv32/nataddr.ts` | 5.4 |
| `3e6783a` | a call-free loop's address induction value carried as a native address | `backend/rv32/nativ.ts` | 9 |

All source paths are under `apps/wasm/src/`. The new files are short: the diff gives 113 lines for `wrapsplit.ts`, 127 for `nataddr.ts`, 96 for `natbase.ts`, 95 for `sink.ts` and 139 for `nativ.ts`. Each new pass has an option in `compile.ts` that defaults to on when optimization is on, so each can be turned off for a comparison.

After R5, the machine-IR part of `compileRv32Image` runs these stages; the stages before selection are those of phase 5, §1:

```mermaid
flowchart TD
  A["select: the legalized IR to machine IR (phase 5)"] --> B["natbase: s11 + base before call-free loops"]
  B --> C["nativ: address induction values carried as native addresses"]
  C --> D["nataddr: one native address shared by the accesses through a register"]
  D --> E["sink: pure values into the edge block that uses them"]
  E --> F["schedule: loads and multiplies apart from their uses (phase 5)"]
  F --> G["wrapsplit: entry values split at the entry's branch"]
  G --> H["per function: split critical edges, allocate registers"]
  H --> I["emit: shrink-wrapping (phase 5), implied checks left out, cold copies"]
  I --> J["assemble"]
  style B fill:#e8f0ff
  style C fill:#e8f0ff
  style D fill:#e8f0ff
  style E fill:#e8f0ff
  style G fill:#e8f0ff
  style I fill:#e8f0ff
```

The order follows from what each stage needs, as the files' headers state:

- The address passes run on the machine IR after selection, because only there is the machine address `s11 + x` a separate instruction.
- `natbase.ts` runs before `nataddr.ts`. It replaces an address computation inside a loop with one based on a native base, and `nataddr.ts` then groups whatever accesses remain.
- `sink.ts` runs after the address passes and before the scheduler, so that it sees the final set of values.
- `wrapsplit.ts` runs last, right before allocation, because its only purpose is to change what the register allocator decides.
- The implied checks are a decision of the emitter, because the cold copy is made from the values as the emitter writes them.

## 2. Terms used in this report

The changes in this report are stated in a small vocabulary. Most of it comes from the phase 4 and phase 5 reports and is gathered here, in the order in which the terms depend on one another.

**Wasm address and native address.** A WebAssembly load or store takes a 32-bit index into the module's linear memory, plus a constant offset that is part of the instruction. This report calls the index the **Wasm address**. The machine reads or writes the **native address**, which is the memory's base address plus the Wasm address plus the offset.

**The pinned registers** (phase 4, §6.2). Three registers hold global values for the whole program, and compiled code never allocates them:

- `s9` holds the context, a per-instance block with the memory's base, size and limit and the stack limit;
- `s10` holds the memory's size minus 7;
- `s11` holds the memory's base.

Compiled code reloads `s10` and `s11` from the context after `memory.grow` (the op `reloadmem`) and after every call through a function object (phase 4, §6.7). A direct call needs no reload. If the callee grows the memory, `s11` already holds the new base when the call returns, because callees do not save and restore the pinned registers.

**A check and its two tests** (phase 4, §6.4; phase 5, §3.4). A check of a Wasm address `x` has one or more **items** `(c, e)`. Each item states that `u32(x + c) + e ≤ memsize`, where `memsize` is the memory's current size in bytes. The emitter turns a check into two tests:

- The **fast test** is one or two instructions in line, `bgeu x, s10, slow` in the common case. Because `s10 = memsize − 7`, passing it proves `u32(x) + 8 ≤ memsize`.
- The **exact test** decides the condition exactly. It sits on the check's **slow path**, in **cold code** placed after the function's body, and runs only when the fast test fails. It either traps or jumps back.

Memory never shrinks, so `memsize` and `s10` can only grow while a function runs.

**Machine IR.** Selection turns the legalized WebAssembly IR into the backend's machine IR. It is an SSA form, in which every value is defined once. Each value corresponds to one or a few RV32 instructions and lives in a virtual register until the register allocator assigns a machine register. R5 adds the following ops:

- `split`, a copy that the allocator must not remove;
- `nat`, a native address `s11 + x`; `natk`, a native address `s11 + k` for a constant `k`; and `natlim`, the bound `s11 + s10`;
- `loadn`, `storen` and `storezn`, accesses through a native address;
- `memcheckn`, a check of a native address.

**Coalescing.** The allocator coalesces a copy when it gives the copy's source and destination the same register, so that the copy emits no instruction. A block's parameters, the toolkit's form of SSA phi nodes, receive the edge arguments of the jumps into the block, and the allocator coalesces each parameter with its arguments when their live ranges do not overlap. A value's **live range** is the set of program points between its definition and its last use.

**Frames.** A function that calls, spills, or uses a **callee-saved** register (`s0` to `s8`, which a callee must preserve) needs a **frame**. Its **prologue** checks the stack limit, lowers `sp`, and saves `ra` and the callee-saved registers it uses; its **epilogue** restores them. A **caller-saved** register (`a0` to `a7`, `t0` to `t4`) costs nothing to use in a function, but a call destroys its contents. **Shrink-wrapping** builds the frame only on the paths that need it (phase 5, §8).

**Control-flow terms.** A block A **dominates** a block B when every path from the function's entry to B passes through A. In a loop, the **header** is the block the loop is entered through, a **back edge** is a jump from inside the loop to the header, the **latch** is the block that ends in the back edge, and the **preheader** is the single block outside the loop from which the loop is entered. An edge is **critical** when its source has several successors and its target has several predecessors. Splitting it inserts an **edge block**, which runs exactly when control takes that edge. An **induction value** is a loop header's parameter that changes by a constant step on every back edge.

**The P4's costs** (phase 4, §2.1). The core issues one instruction per cycle, in order. A load's or a multiply's result used by the next instruction costs one extra cycle. A taken branch costs 0.5 to 0.9 cycles if its target is in the 16-entry **branch target buffer** (BTB) and 2.0 cycles if not. A mispredicted branch costs about 3.7 cycles. **IPC** is the number of instructions retired per cycle.

## 3. How R5 found and judged its changes

### 3.1 Profiles of where the instructions go

R5's first new tool was a profile of executed instructions. CTK-007 `scripts/90-pc-profile.ts` compiles a P4-sized module with the current backend, runs `bench_run(n)` on the emulator, and counts the instructions executed at each address. It then prints the code of each function as a listing with each instruction's count, the hottest function first. A run of quicksort at an eighth of its P4 size takes 2.5 seconds.

The profiles located the work. After the frameless base cases (section 4), binary_trees executed 395.7 million instructions at `n = 1`. Of these, 62.5 % were in `bottom_up`, where the frameless leaf ran 7.4 million times at 12 instructions, and 37.4 % were in `check`. A later classification of executed instructions by kind (diary, Step 9) found that the adds forming native addresses were 10 to 15 % of all instructions in quicksort, fannkuch, binary_trees and sieve. In crc32 they were 20 %, counting the add of the array's base.

### 3.2 The cycle model at an eighth of the count

As in R4 (phase 5, §2.1), `scripts/81-model-bench.ts` runs the thirteen benchmarks on the P4 cycle model at an eighth of the P4 argument `n`. binary_trees and sieve run at `n = 1` regardless. A run takes about two minutes and is saved as JSON in `various/r5-model/`.

R5's baseline, `00-r4.json`, is R4's final compiler run again. Every benchmark gave 1.000 against R4's last model run in both cycles and instructions, so R5's runs continue R4's series exactly.

That last run of R4 used the toolchain's soft-float helpers, not the hooks that charge the board's measured cost for each `f64` helper call (phase 5, §10). R5's runs carry no record of the option. Because `00-r4.json` reproduces R4's run exactly, I infer that R5's runs used the toolchain's helpers too. For the four `f64` benchmarks, this dilutes the model's ratios, but R5 changed little in their code.

### 3.3 The gates

After every change, R5 ran `scripts/80-gates.sh rv32 rv32-emu test`. The first two engines run the spec suite on the legalized IR interpreter and on the emulator, and each passed all 18,830 assertions of version 1 and all 27,343 of version 2. `npm test` ran the unit tests. Each change added a test to `test/rv32-emu.test.ts` or `test/rv32-legalize.test.ts` that compiles a small module with and without the new pass and compares the results. The tests also count something: a `nat` value, a dropped `bgeu`, or the instructions executed. The wasm suite grew by nine tests, to 177, and each passed in both of its modes.

R5 did not run the x86-64 gates, because it changed no shared code. The coordinator ran all of them afterwards (section 12.3).

### 3.4 The board in groups, and results that are never overwritten

R5 used the board four times. Each session took the lease, rebuilt the firmware, flashed only the application partition (811,376 bytes at `0x10000`, "Hash of data verified"), and checked the firmware's version string with `p4.ts info`. The first three sessions then ran `p4.ts ours-suite`, which makes one untimed warm-up call of `bench_run(n)` and five timed calls per benchmark, and reports the median. Each of them finished with a subset of the spec suite on the board. The fourth ran only the Zcmp microbenchmark.

| Session | Compiler at | Changes it confirmed | Lease | Spec subset on the board |
|---|---|---|---|---|
| 1 | `ce56f02` | sections 4, 5.3, 6, 7 | 03:59:09–04:02:58 | v2: 2,023 passed, 0 failed |
| 2 | `cbfd166` (firmware `9bd617e`) | sections 8 and 5.5 | 04:36:40–04:40:39 | v2: 6,325 passed, 0 failed |
| 3 | `3e6783a` (firmware `59a87c4`) | sections 5.4 and 9 | 05:00:33–05:05:48 | v2: 12,754 passed, 0 failed |
| 4 | — | the Zcmp microbenchmark (section 10.4) | 05:09:02–05:09:44 | — |

The firmware commits named in the table are diary commits made after the code commit, so the compiler code they contain is that of the code commit.

In R4, `ours-suite` wrote its results to a file named by the date, and every session overwrote R3's committed results file with it (phase 5, §2.3). R5's first code commit, `ffbad2b`, routes every results file that `p4.ts` writes through one function:

```ts
/** A results path that does not exist yet (nor its .md): base.json, else base-2.json, base-3.json, … */
function freshPath(base: string): string {
  const taken = (p: string) => existsSync(p) || existsSync(p.replace(/\.json$/, '.md'));
  if (!taken(base)) return base;
  for (let k = 2; ; k++) {
    const p = base.replace(/\.json$/, `-${k}.json`);
    if (!taken(p)) return p;
  }
}
```

`ours-suite` and `engines` also take `--out FILE`, and R5's sessions wrote to `various/r5-board/`. An explicit `--out` that names an existing file also gets a suffix, so the tool never overwrites a file, even when asked to. CTK-007 `scripts/91-r5-table.py`, which builds the final table, follows the same rule.

### 3.5 The effect of each step on the model

The table below divides each of R5's saved model runs by the run before it (CTK-006 `scripts/20-r5-model-steps.py`, which reads only the JSON). It also serves as a map of sections 4 to 9.

| Step | Cycles (geomean of 13) | Instructions (geomean) | Benchmarks whose cycles changed by more than 0.5 % |
|---|--:|--:|---|
| entry values split (§4) | 0.983 | 0.979 | binary_trees 0.800 |
| native addresses within a block (§5.3) | 0.987 | 0.981 | fannkuch 0.925, sha256 0.967, chacha20 0.976, binary_trees 0.987, matmul 0.992, sieve 0.992, jacobi2d 0.994 |
| checks implied by an earlier fast test (§6) | 0.997 | 0.994 | binary_trees 0.965, sieve 0.995 |
| three levels of recursion inlined (§7) | 0.989 | 0.984 | fib 0.905, binary_trees 0.964 |
| pure values sunk into edge blocks (§8.2) | 0.994 | 0.993 | fannkuch 0.926 |
| native bases for call-free loops (§5.5) | 0.983 | 0.982 | crc32 0.827, sha256 0.971, quicksort 0.992 |
| induction values copied onto exit edges (§8.3) | 0.999 | 0.999 | quicksort 0.989 |
| native addresses across blocks (§5.4) | 0.998 | 0.998 | quicksort 0.976 |
| native induction values (§9) | 0.997 | 0.996 | fannkuch 0.956 |
| **all of R5 against R4** | **0.929** | **0.910** | |

Per benchmark, R5's model run divided by R4's gives binary_trees 0.734 (instructions 0.654), fannkuch 0.820 (0.800), crc32 0.827 (0.827), fib 0.905 (0.896), sha256 0.938, quicksort 0.957 (0.948), chacha20 0.976, sieve 0.986 (instructions 0.895), and 0.991 to 1.000 for the rest. The board's ratios follow in section 11.

## 4. Base cases without a frame: entry values split at the branch

### 4.1 The problem

R4's shrink-wrapping leaves the frame out of every block that does not need it (phase 5, §8.3). A block needs the frame when it calls, uses a stack slot, reads or writes a callee-saved register, or passes a value into a successor's parameter that lives in a callee-saved register. R4 applied this rule to fib's base case, but not to binary_trees, and phase 5, §8.5 named the reason: values defined in the entry block that live across calls on the recursive path.

binary_trees' `bottom_up(d)` allocates a node from a bump pointer at linear address 1024. If `d = 0`, it sets both children to null; otherwise it fills them by two recursive calls. Here is the path for `d = 0` in R4's image (`binary_trees.img`, `f1`):

```asm
42000560  lw    t6,20(s9)        ; stack limit
42000564  addi  sp,sp,-32
42000566  bltu  sp,t6,trap       ; stack exhausted
4200056a  sw    ra,0(sp)
4200056c  sw    s0,4(sp)         ; five saves
4200056e  sw    s1,8(sp)
42000570  sw    s2,12(sp)
42000572  sw    s3,16(sp)
42000574  lw    a2,1024(s11)     ; p = bump pointer
42000578  addi  a1,a2,8
4200057c  sw    a1,1024(s11)     ; bump pointer = p + 8
42000580  addi  s0,a2,1040       ; node = 1040 + p, in the callee-saved s0
42000584  beqz  a0,42000656      ; d = 0
        …
42000656  bgeu  s0,s10,slow      ; node->left = 0
4200065a  add   t6,s11,s0
4200065e  sw    zero,0(t6)
42000662  bgeu  s0,s10,slow      ; node->right = 0
42000666  add   t6,s11,s0
4200066a  sw    zero,4(t6)
4200066e  mv    a0,s0            ; return node
42000670  lw    ra,0(sp)         ; five restores
42000672  lw    s0,4(sp)
42000674  lw    s1,8(sp)
42000676  lw    s2,12(sp)
42000678  lw    s3,16(sp)
4200067a  addi  sp,sp,32
4200067c  ret
```

The path executes 27 instructions, and 15 of them build and dismantle a frame. The node's address is computed in the entry block. On the recursive path, the node must survive two calls, so the allocator gives it a callee-saved register, `s0`. The base case reads the same value, so it reads `s0`. By the rule above, the base case therefore needs the frame, and because the entry block flows into it, the entry block needs the frame as well.

`check(node)`, the other recursive function, has the same shape. It loads `node->left` in its entry block, branches on it, and on the recursive path keeps it across calls. In R4, `check` of a leaf executes 20 instructions, of which 15 again are the frame.

### 4.2 The pass

The fix is to give the value two live ranges, one on each side of the entry's branch. `backend/rv32/wrapsplit.ts` does this on the machine IR, after scheduling and before allocation, in three steps:

1. **Find the recursive successors.** The pass takes each successor `S` of the entry block from which a call is reachable. If `S` has other predecessors, such as a loop header, the edge from the entry gets a block of its own, and that block takes `S`'s role.
2. **Split.** For each entry value that lives across a call on `S`'s side, the pass inserts at the top of `S` either a `split` of the value or, for a constant or a context address, a new instance of it. A `split` is a copy that, unlike an ordinary copy, the allocator does not coalesce.
3. **Rename.** The uses of the value in the blocks that `S` dominates now read the copy.

After this, the original value lives only in the entry block and on the paths without calls, so it gets a caller-saved register. The copy lives across the calls and gets a callee-saved register, but only on the path that has the frame anyway.

The pass acts only where it can pay. The entry block itself must need no frame, and some successor of the entry must reach a return without a call. Otherwise no path could run without the frame, and the copies would only cost. A value is split only if it lives across a call on `S`'s side, which means one of three things:

- it is used in a block other than `S`;
- it is used in `S` after a call;
- it is passed as an edge argument.

A value with uses on both sides of a join is left alone, because it is live on both paths anyway. The transformation is exact, because the copy holds the value it copies.

The third condition came from a failure. The first version left `check` unchanged. There, the recursive side is a loop whose header takes `node->left` as a parameter, so the value's only use on that side was the jump's edge argument. The pass did not count that use as living across a call. The allocator then coalesced the value with the header's parameter, which lives in a callee-saved register, and the entry block was back where it started. As the diary puts it, what matters for a value used through a block parameter is the coalescing, not the liveness of the value itself.

### 4.3 After

Here is the same path in R5's final image (`f1`). It contains section 5.3's shared native address and section 6's implied check as well:

```asm
420005a0  lw    a2,1024(s11)     ; p = bump pointer
420005a4  addi  a1,a2,8
420005a8  sw    a1,1024(s11)
420005ac  addi  a1,a2,1040       ; node, in the caller-saved a1
420005b0  beqz  a0,420009bc      ; d = 0: no frame
420005b4  lw    t6,20(s9)        ; the recursive path: the frame starts here
        …                        ; nine saves (section 7)
420005d0  mv    s5,a1            ; the split: node's copy, in s5, lives across the calls
        …
420009bc  bgeu  a1,s10,slow      ; one check for both stores (section 6)
420009c0  add   a0,s11,a1        ; one native address for both stores (section 5.3)
420009c4  sw    zero,0(a0)
420009c8  sw    zero,4(a0)
420009cc  mv    a0,a1
420009ce  ret
```

The diary records 13 instructions after this step alone: the five of the allocation and the branch, then `bgeu; add; sw zero; bgeu; add; sw zero; mv; ret`. Sections 5.3 and 6 later bring the path to the 11 shown here. The cost of the split is the `mv s5, a1` on the recursive path, after its prologue.

`check` of a leaf, in R5 (`f2`):

```asm
42000ffc  bgeu  a0,s10,slow      ; check node
42001000  add   t6,s11,a0
42001004  lw    a1,0(t6)         ; node->left, in the caller-saved a1
42001008  bnez  a1,4200100e      ; not a leaf: build the frame there
4200100a  li    a0,1             ; a leaf counts 1
4200100c  ret
4200100e  lw    t6,20(s9)        ; the recursive path's prologue
        …
4200102a  mv    s1,a1            ; the split of node->left
4200102c  mv    s0,a0            ; and of node
```

The leaf now takes 6 instructions instead of 20.

### 4.4 Effect

On the model, binary_trees took 0.800 of its cycles and 0.762 of its instructions. The other twelve benchmarks were unchanged in cycles; quicksort gained one split that buys nothing there (52.65 to 52.66 million cycles). On the board, session 1 measured this step together with sections 5.3, 6 and 7. binary_trees took 0.721 of R4's cycles, against the model's 0.734, which brought it from 1.93 to 1.39 times native.

## 5. Native addresses as machine values

### 5.1 The problem

R3's and R4's emitter formed every access's native address in the scratch register `t6`: `add t6, s11, x`, then the access at `off(t6)`. A second access through the same `x` formed the same address again. fannkuch's flip loop in R4 shows the waste (phase 5, §13):

```asm
420001a2  bgeu  t4,s10,slow      ; check p[i]
420001a6  add   t6,s11,t4
420001aa  lw    s0,0(t6)         ; a = p[i]
420001ae  bgeu  t3,s10,slow      ; check p[j]
420001b2  add   t6,s11,t3
420001b6  lw    t1,0(t6)         ; b = p[j]
420001ba  add   t6,s11,t4        ; p[i]'s native address, again
420001be  sw    t1,0(t6)         ; p[i] = b
420001c2  add   t6,s11,t3        ; p[j]'s native address, again
420001c6  sw    s0,0(t6)         ; p[j] = a
```

R4's ranked list put "the host address as an IR value" first (phase 5, §13). If the native address is a value of the machine IR, the register allocator can keep it in a register for as long as its uses need it, and accesses can share it. Three passes do this, at increasing reach: within a block (section 5.3), across blocks (section 5.4), and from before a loop (section 5.5). Section 9 adds a fourth, which carries a native address as a loop's induction value. All four depend on one question: where can `s11` change?

### 5.2 Where `s11` can change, and why calls matter

A native address `n = s11 + x` computed at one point is correct at a later point only if `s11` has the same value at both. `s11` changes in two situations (phase 4, §6.7):

- **After `memory.grow`.** The runtime may move the memory, and the compiled code then reloads `s11` from the context (`reloadmem`). On the board, a memory moves when it outgrows the slot reserved for it in the MMU window (phase 4, §7.4). The firmware maps the same physical pages into a new slot and updates the memory's base in every context that uses it. On the host emulator, the runtime moves a grown memory every time, so that any code that keeps an old base fails its tests.
- **After a call through a function object**, because the callee may belong to another instance, and the caller reloads its own context's base afterwards.

A direct call does not reload `s11`, but it can still change it. The callee, or anything it calls, may execute `memory.grow`, and because callees do not restore the pinned registers, the caller sees the new base in `s11` when the call returns. A native address held in a register across such a call would then point into the old slot. So every R5 rule that keeps a native address alive stops at `call`, `calli`, `callr` and `reloadmem`. Calls to soft-float helpers and to most runtime functions preserve `s11`, but they are `call` values too and end the sharing as well. The diary calls this conservative; the cost is at most one add per access after such a call.

### 5.3 Within a block

`backend/rv32/nataddr.ts` runs after selection. It groups the accesses (`load`, `store`, and `storez`, the store of zero) by their address register `x`, provided the access's offset fits a 12-bit immediate. A group ends at a call or a `reloadmem`. For a group of two or more accesses, the pass inserts one value `nat(x)` before the first access, which emits `add rN, s11, x`. It then rewrites the accesses as `loadn`, `storen` or `storezn` through `rN`. An access that is alone keeps the `t6` form, which needs no allocated register.

The rewriting is exact, because the add computes the address that the emitter would have computed for each access, and `s11` does not change within the group. The scheduler (phase 5, §6) moves `nat` and `loadn` like a load, with a latency of two cycles for `loadn`.

The diary gives fannkuch's flip loop after this step:

```asm
bgeu  t4,s10,slow
add   s2,s11,t4      ; nat for p[i], shared by the load and the store
lw    s1,0(s2)
bgeu  t3,s10,slow
add   s0,s11,t3      ; nat for p[j]
lw    t1,0(s0)
sw    t1,0(s2)       ; p[i] = b, no add
sw    s1,0(s0)       ; p[j] = a, no add
addi  t4,t4,4
addi  t3,t3,-4
addi  a3,a3,-1
addi  t1,t2,1
blt   t2,a3,…
mv    t2,t1
```

That is 14 instructions instead of 16. The same pass removes an add from every `f64` access, because legalization turns a `f64` load or store into two 32-bit accesses at offsets 0 and 4 (phase 4, §4.1 and §4.4). An `f64` store in matmul now reads as follows:

```asm
42000238  add   a2,s11,s1        ; one native address
4200023c  sw    a0,0(a2)         ; low word of the f64
4200023e  sw    a1,4(a2)         ; high word
```

On the model this step gave fannkuch 0.925, sha256 0.967, chacha20 0.976, binary_trees 0.987, matmul and sieve 0.992, and jacobi2d 0.994; the geometric mean was 0.987. It also shrank the code of the benchmarks with unrolled loops and `f64` pairs (script 20's sizes). matmul went from 13,240 to 11,356 bytes, jacobi2d from 8,844 to 7,956, and sha256 from 9,724 to 9,160. quicksort gained nothing: its swap's loads are in the scan loops, and its stores are in another block.

### 5.4 Across blocks

The second version of `nataddr.ts` (`2667c75`) lets a group span blocks. The pass takes the accesses in reverse postorder, an order in which a block comes before its successors except along back edges. A later access `v` joins an earlier group whose first access is `first` when `serves(first, v)` holds:

- If both are in the same block, no call or `reloadmem` lies between them.
- Otherwise, `first`'s block must dominate `v`'s block, so that the `nat` made before `first` is defined on every path to `v`. In addition, no call or `reloadmem` may lie after `first` in its block, before `v` in its block, or in any block on a path from the one to the other.

`between(A, B)` computes the blocks on such paths. It searches forward from `A`'s successors without passing through `A` again, searches backward from `B`'s predecessors, and intersects the two sets. The diary names one subtle case. If `B` lies on a cycle that runs through it from `A`, then all of `B` must be free of calls, not only its part before `v`. Otherwise a call after `v` in `B` would come back around before the next execution of `v`.

A shared `nat` that crosses no call can live in a caller-saved register, so sharing across blocks costs no save. quicksort shows both uses of the change. Its partition swap now stores `v[i]` through the native address that the `i` scan's last load computed, in another block. Its insertion sort loads `v[j]` in the loop's header and stores `v[j + 1]` in the latch through one native address. The insertion sort's inner loop in R4 and in R5 (`quicksort.img`, `f1`):

```asm
; R4 (11 instructions per iteration)        ; R5 (9 instructions per iteration)
4200096c  mv    a3,a2       ; j = new j     420008f8  addi  a2,a2,-1   ; j -= 1, sunk (§8.3)
4200096e  bgeu  a4,s10,slow                 420008fa  addi  a3,a3,-4
42000972  add   t6,s11,a4                   420008fc  bgeu  a3,s10,slow
42000976  lw    a2,0(t6)    ; v[j]          42000900  add   a7,s11,a3  ; nat, shared with the store
4200097a  bgeu  a7,a2,exit  ; v[j] <= key   42000904  lw    a6,0(a7)   ; v[j]
4200097e  bgeu  a4,s10,slow                 42000908  bgeu  t0,a6,exit ; v[j] <= key
42000982  add   t6,s11,a4   ; again         4200090c  bgeu  a3,s10,slow
42000986  sw    a2,4(t6)    ; v[j+1] = v[j] 42000910  sw    a6,4(a7)   ; v[j+1] = v[j]
4200098a  addi  a4,a4,-4                    42000914  blt   a0,a2,420008f8
4200098c  addi  a2,a3,-1    ; the new j     42000918  addi  a2,a2,-1   ; the copy on the exit edge
42000990  blt   a0,a3,4200096c
```

The shared `nat` removes one add per iteration; section 8.3 removes the `mv`. The second check, `bgeu a3, s10` before the store, remains, because it is in another block than the load's check (section 13). The swap after the scans went from four instructions to three. Its `j` side still forms its own address, because the `j` scan decrements its address after the load, so the store goes through a different value with offset 4. Section 10.1 describes the attempt to share it anyway.

On the model, quicksort took 0.976 of its cycles and 0.971 of its instructions; sha256 took 0.999, and the rest were unchanged.

### 5.5 Native bases for loops without calls

Once loop versioning has removed a loop's checks (phase 5, §3.1 and §3.6), each access still costs two adds when its address is a sum of an array's base and an index. crc32's check-free loop copy in R4 (phase 5, §3.7) reads each byte with `add a7, a3, a5; add t6, s11, a7; lbu`, and looks up the table with `add a2, a2, a6; add t6, s11, a2; lw`. The first add computes the Wasm address and the second the native address.

`backend/rv32/natbase.ts` runs before `nataddr.ts` and takes the loops outermost first. In a loop that contains no `call`, `calli`, `callr` or `reloadmem`, it looks for an `add x, i, b` with these properties:

- one operand, the base `b`, is defined outside the loop;
- every use of `x` is the address of a load, store or `storez` in the loop, with a 12-bit offset;
- `x` is not used by a check or stored as a value.

For such an add, the pass makes `nbase = nat(b)` once in the loop's preheader, creating a preheader on the entry edge if the loop has none. It then replaces the add with `x' = add nbase, i` and rewrites the accesses to go through `x'`. Because the loops are taken outermost first, a base defined outside a loop nest is made before the whole nest.

The rewrite is exact for two reasons:

- **The address.** `s11 + u32(i + b)` and `(s11 + b) + i` are the same 32-bit number, because both are sums reduced modulo 2³². This is phase 5, §3.5's argument for folding constants, applied to a register.
- **`s11`.** Nothing in a loop without calls or `reloadmem` changes `s11`, so the base made in the preheader stays valid through every iteration.

The condition that `x` has no other use matters. The Wasm address itself disappears, so nothing else may need it.

crc32's check-free copy in R5:

```asm
4200058a  lui   a3,0x4           ; 0x4401, before the loop nest (phase 5, §4)
4200058c  addi  a3,a3,1025
42000590  lui   a7,0x4           ; 0x4400
42000592  addi  a7,a7,1024
42000596  lui   a4,0xffffc       ; the first i: -16384
42000598  add   a5,s11,a3        ; native base s11 + 0x4401, once
4200059c  add   a6,s11,a7        ; native base s11 + 0x4400, for the buffer and the table
        … the outer loop's inbounds test (phase 5, §3.7) …
420008bc  mv    a3,a4            ; the copy without checks: i = -16384
420008be  add   t0,a5,a3         ; s11 + 0x4401 + i
420008c2  lbu   t2,0(t0)
420008c6  add   t0,a6,a3         ; s11 + 0x4400 + i
420008ca  lbu   t1,0(t0)
420008ce  srli  t0,a2,0x8
420008d2  xor   a2,t1,a2
420008d6  andi  a2,a2,255
420008da  slli  a2,a2,0x2
420008dc  add   a2,a2,a6         ; table entry: s11 + 0x4400 + 4·index
420008de  lw    a2,0(a2)
420008e0  addi  a3,a3,2          ; i += 2
420008e2  xor   t1,a2,t0
420008e6  xor   a2,t2,t1
420008ea  andi  a2,a2,255
420008ee  slli  a2,a2,0x2
420008f0  add   a2,a2,a6
420008f2  lw    t0,0(a2)
420008f6  srli  a2,t1,0x8
420008fa  xor   a2,t0,a2
        … seven more copies (phase 3's unrolling by 8) …
42000abe  bnez  a3,420008be
```

Each copy is 19 instructions per two bytes, against R4's 23. gcc's loop has 20 (phase 5, §3.7). One add of `s11` per access is gone, four per two bytes.

On the model, crc32 took 0.827 of its cycles, sha256 0.971 and quicksort 0.992. On the board, crc32 took 0.827 of R4's cycles in session 2, exactly the model's prediction, which brought it from 1.05 to 0.87 times native.

The four `f64` benchmarks are untouched by this pass. Their loops call the soft-float helpers, and a helper call is a `call`. The diary notes the finer rule this suggests: end eligibility only at calls that can reach `memory.grow`. It also notes that the gain would be small, because those benchmarks spend their time in the helpers, as native code does.

## 6. Checks implied by an earlier fast test

### 6.1 The problem

Phase 3's merging pass combines the checks of one base address within a block into one check, up to a barrier (phase 5, §3.1). A store is a barrier. If the second of two stores were out of bounds, WebAssembly requires the first store to happen and the trap to come after it, so the second check cannot move before the first store.

Code that stores several fields of one object therefore keeps one check per store. Two cases are common in the benchmarks:

- a binary_trees node gets two stores, `node->left` and `node->right`;
- sieve's `memset` stores 8 bytes per iteration of its loop, which clang unrolled by eight.

R4's `memset` loop (`sieve.img`, `f0`):

```asm
42000014  add   a2,a0,a4         ; x = dst + k
42000018  bgeu  a2,s10,slow      ; check (0, 1)
4200001c  add   t6,s11,a2
42000020  sb    a1,0(t6)
42000024  bgeu  a2,s10,slow      ; check (7, 1)
42000028  add   t6,s11,a2
4200002c  sb    a1,7(t6)
        … the same three instructions for offsets 6, 5, 4, 3, 2 …
4200006c  bgeu  a2,s10,slow      ; check (1, 1)
42000070  add   t6,s11,a2
42000074  sb    a1,1(t6)
42000078  addi  a4,a4,8
4200007a  bne   a5,a4,42000014
```

The loop runs 27 instructions per 8 bytes. All eight checks test the same register with the same instruction, `bgeu a2, s10`. The first one, if it passes, already proves the other seven.

### 6.2 Why the later checks are implied

The first check's fast test proves more than the first check needs. `bgeu x, s10` passes only when `u32(x) < memsize − 7`, that is when `u32(x) + 8 ≤ memsize`, while a 1-byte store at offset 0 needs only `u32(x) + 1 ≤ memsize`. In general, let `F` be the number of bytes the fast test proves:

- `F = 8` for the one-instruction form, used when the check's largest `c + e` is at most 8;
- `F = K` for the two- and three-instruction forms of phase 5, §3.4, where `K` is the largest `c + e` and is at most the memory's declared minimum.

Now take a later check of the same SSA value `x` in the same block. Suppose every item `(d, e)` of the later check has `0 ≤ d < 2³¹` and `d + e ≤ F`. If the first fast test passed, the later check passes too. When the first test ran, `u32(x) + F ≤ memsize₁`. A memory never shrinks, so `memsize₁ ≤ memsize₂`, the size when the later check runs. This holds even when a call or a `memory.grow` lies between the two checks. Since `u32(x) + d + e ≤ u32(x) + F ≤ memsize₁ ≤ 2³²`, the sum `x + d` does not wrap, so `u32(x + d) = u32(x) + d`. Therefore `u32(x + d) + e ≤ memsize₂`, which is the later check's condition.

The implication covers only the case in which the first fast test passed. The fast test also fails for some addresses that are in bounds: an `x` within 8 bytes of the end of memory fails `bgeu x, s10` and then passes the exact test of a 1-byte store. For such an `x`, the first store is legal, the second may not be, and WebAssembly requires the first store to happen and then a trap. Leaving the later checks out unconditionally would skip that trap.

### 6.3 The cold copy

R5 (`d7486a4`) implements this in the emitter, `emit.ts`:

1. **Find the regions.** For each block, `findRegions` pairs a check that has a fast test with the later checks of the same value whose items lie within its `F` bytes. The **region** runs from just after the first check to the last such check. Regions do not overlap, and a check inside a region does not start one.
2. **Leave the implied checks out of the hot code.** In the straight-line code, the implied checks emit nothing, and a label marks the point after the last of them.
3. **Redirect the first check's slow path.** When the first check's exact test passes, it no longer jumps back after the check. It jumps to a cold copy of the region's values, in which every check is emitted in full, and the copy jumps back to the label after the last implied check.

```mermaid
flowchart TD
  A["first check's fast test: bgeu x, s10"] -->|passes: x + F within memory| B["the region's values, implied checks left out"]
  A -->|fails| C["first check's exact test, in cold code"]
  C -->|fails| T["trap"]
  C -->|passes: x near the end of memory| D["cold copy of the region's values, every check in full"]
  D -->|a check fails| T
  D -->|all pass| E["label after the last implied check"]
  B --> E
  style D fill:#e8f0ff
  style T fill:#ffe8e8
```

On every path, the machine executes the checks it would have executed without the change, or checks that cannot fail. Consider the three cases:

- **The fast test passed.** By section 6.2 the implied checks pass, and leaving them out changes nothing.
- **The fast test and the exact test both failed.** The first check traps, as before.
- **The fast test failed and the exact test passed.** The copy runs the same values in the same order with all their checks, so it stores and traps exactly where the original code would.

The copy is emitted into a buffer of its own and appended to the cold section afterwards. A check inside the copy emits its own slow path into the cold section before its fast test, so writing the copy directly into the cold section would have placed that slow path in the middle of the copy, and execution would have fallen into it. Two conditions warrant review, as the diary notes. `fastK` must match the emitter's fast forms exactly, and `s10` may only grow between the two checks. Calls may reload `s10`, and a grow raises it.

### 6.4 sieve's `memset` and binary_trees' nodes

R5's `memset` loop, with section 5.3's shared native address:

```asm
42000012  add   a5,a0,a2         ; x = dst + k
42000016  bgeu  a5,s10,42000066  ; the only check in the hot loop
4200001a  add   a4,s11,a5        ; one native address for the eight stores
4200001e  sb    a1,0(a4)
42000022  sb    a1,7(a4)
42000026  sb    a1,6(a4)
4200002a  sb    a1,5(a4)
4200002e  sb    a1,4(a4)
42000032  sb    a1,3(a4)
42000036  sb    a1,2(a4)
4200003a  sb    a1,1(a4)         ; the label after the last implied check is here
4200003e  addi  a2,a2,8
42000040  bne   a6,a2,42000012
```

And its cold part:

```asm
42000066  lw    t6,4(s9)         ; first check's exact test: memsize
4200006a  li    t5,1
4200006c  bltu  t6,t5,trap
42000070  sub   t6,t6,t5
42000074  bltu  t6,a5,trap       ; x > memsize - 1: trap
42000078  j     42000122         ; passed: into the copy, not back
        …
42000122  add   a4,s11,a5        ; the copy of the region
42000126  sb    a1,0(a4)
4200012a  bgeu  a5,s10,4200007a  ; check (7, 1), in full: its exact test at 4200007a
4200012e  sb    a1,7(a4)
42000132  bgeu  a5,s10,42000092  ; check (6, 1)
        … through check (1, 1) …
4200015a  bgeu  a5,s10,4200010a
4200015e  j     4200003a         ; back, to the store after the last implied check
```

The hot loop has 13 instructions per 8 bytes, against R4's 27. In the copy, every fast test fails again, because the copy runs only when `x ≥ s10`. Each item therefore goes through its exact test, and the copy traps at the first byte that lies outside memory, after the bytes before it have been stored.

In binary_trees, a region can contain a call. `bottom_up` stores the left child, calls itself for the right child, and then stores the right child:

```asm
4200061e  mv    a0,s3
42000620  jal   ra,420005a0      ; left = bottom_up(d - 1)
42000622  bgeu  s2,s10,420009d0  ; check node, item (0, 4); the fast test proves 8 bytes
42000626  add   t6,s11,s2
4200062a  sw    a0,0(t6)         ; node->left = left
4200062e  mv    a0,s3
42000630  jal   ra,420005a0      ; right = bottom_up(d - 1)
                                 ; check node, item (0, 8): left out
42000632  add   t6,s11,s2        ; native address again, after the call (section 5.2)
42000636  sw    a0,4(t6)         ; node->right = right
        …
420009d0  …exact test of (0, 4)…
420009e2  j     420009f8         ; passed: into the copy
420009f8  add   t6,s11,s2        ; the copy, with its call
420009fc  sw    a0,0(t6)
42000a00  mv    a0,s3
42000a02  jal   ra,420005a0
42000a04  bgeu  s2,s10,420009e4  ; check (0, 8), in full
42000a08  j     42000632
```

The call between the two checks may grow the memory, and section 6.2's argument covers this case: growth only adds bytes. The call may also move the memory, which is why the native address is formed again after the call, while the check of the Wasm address `s2` stays implied.

The leaf in section 4.3, `bgeu; add; sw zero; sw zero`, is the same transformation without a call between the stores.

### 6.5 Effect

On the model, binary_trees took 0.965 of its cycles and sieve 0.995. sieve's `memset` is 13 instructions per 8 bytes instead of 27, but its time is mostly PSRAM stores. In R4, stores that missed into PSRAM accounted for 84 % of sieve's modeled cycles (phase 5, §6.4), so the instructions removed save few cycles.

The cold copies cost code. At this step nbody grew from 6,248 to 7,596 bytes, binary_trees from 2,168 to 2,228, and sieve from 848 to 884. The R5 test `put2(p, a, b)`, two stores that the passes cannot merge, checks the trap order. At `p = 65532`, where only the first store fits in the test's memory, the first store happens and then the trap comes; at `p = 65536` the trap comes first; and both outcomes are the same with and without the change. The test also checks that one `bgeu` fewer executes when the address is in bounds. Its first version counted the `bgeu` instructions in the function's code and found two both ways, because the cold copy holds the second check in full; it now counts executed instructions.

## 7. Three levels of direct recursion inlined

### 7.1 Why more levels pay after section 4

R4's inliner replaced each call that a self-recursive function makes to itself with a copy of the function's body, once (phase 5, §7.3). The copies still call the function, so each real call handles two levels of the recursion. R4 stopped at one level.

After section 4, the trade changed. A leaf of binary_trees costs about 11 instructions without a frame, while every real call around it still builds a frame. Inlining more levels makes fewer real calls.

### 7.2 The change

`inlineCalls(ir, selfLevels)` in `rv32/inline.ts` (`ce56f02`) copies level by level. After a function's first-level copies, each further level copies the intact body into the calls to the function that the previous level's copies make. `prepare.ts` uses three levels. A real call now runs four levels of the recursion: the function's own body and three copies nested inside it. `MAX_CALLER`, the bound of 4,000 IR values per function, still limits growth.

As in R4, a copy is made from a snapshot of the function's body as it was before any call was rewritten, and the copies are wired in afterwards. The first version made the second level's copies from the snapshot after wiring the first level. The model run then failed in fib:

```text
TkError: select-rv32: %36 (i32.add) in fib.loop3.i' uses %16 before it is lowered
```

The first wiring had moved and rewritten values that the snapshot still listed. The fix makes every copy, of every level, before wiring any. The new test in `test/rv32-legalize.test.ts` takes fib, which has two self-calls, and a one-call recursion that traps for a negative argument. At two and three levels, the counts of inlined calls (8 and 16) and the outcomes, results and traps, match the module without inlining.

### 7.3 fib with three levels

fib's recursive function in R5 (`fib.img`, `f1`; compare R4's in phase 5, §7.4):

```asm
42000054  li    a1,0
42000056  li    a2,2
42000058  bltu  a0,a2,42000100   ; k < 2: the base case, without a frame
4200005c  lw    t6,20(s9)        ; the frame: stack check, nine saves
42000060  addi  sp,sp,-48
42000062  bltu  sp,t6,trap
42000066  sw    ra,0(sp)
        … sw s0 to s7 …
42000078  mv    s1,a0            ; j = k: clang's loop
4200007a  li    s0,0
4200007c  addi  s3,s1,-1         ;   level 1: fib(j - 1) in line
42000080  li    a0,2
42000082  bltu  s3,a0,420000d6
42000086  li    s2,0
42000088  addi  s5,s3,-1         ;     level 2
4200008c  li    a0,2
4200008e  bltu  s5,a0,420000c4
42000092  li    s4,0
42000094  addi  s7,s5,-1         ;       level 3
42000098  li    a0,2
4200009a  bltu  s7,a0,420000b2
4200009e  li    s6,0
420000a0  addi  a0,s7,-1         ;         the one real call
420000a4  jal   ra,42000054
420000a6  add   s6,s6,a0
420000a8  addi  s7,s7,-2
420000aa  li    a0,1
420000ac  bltu  a0,s7,420000a0
        … the three outer loops close the same way …
420000e6  add   a0,s1,s0
        … nine restores …
420000fe  ret
42000100  add   a0,a0,a1         ; base case: k + 0
42000102  ret
```

The function is now four nested loops, clang's and three inlined ones, with one call in the innermost loop. It saves `ra` and `s0` to `s7`, nine registers, where R4's saved five. gcc's `fib` is also a nest of loops with one call to itself; it saves `ra` and twelve callee-saved registers (phase 5, §7.2).

### 7.4 Effect, and where the model said to stop

On the model, fib took 0.905 of its cycles and binary_trees 0.964 (instructions 0.902); the other eleven were unchanged. Two levels gave fib 0.933 and binary_trees 0.987. On the board, fib took 0.925 of R4's cycles in the final session, which brought it from 0.84 to 0.78 times native.

The model also showed why three levels is where to stop. Its cycles are a sum of charges by class (phase 4, §5.5), and for binary_trees the classes moved in opposite directions at this step:

| Class (binary_trees, model, million cycles) | Before (§6) | Three levels |
|---|--:|--:|
| instructions retired (`retire`) | 383.2 | 345.8 |
| taken branches whose target was not in the BTB (`br.nobtb`) | 0.4 | 21.5 |
| mispredicted branches (`br.mis`) | 18.9 | 20.2 |
| predicted returns (`ret.hit`) | 7.5 | 4.0 |
| all other classes (PSRAM, load-use, …) | 143.3 | 141.5 |
| **total** | **553.2** | **533.0** |

The names in parentheses are the model's counters; the descriptions are my reading of them and of phase 4, §5.5. 37.4 million fewer instructions were partly offset by 21.2 million more cycles of taken branches whose target missed the 16-entry BTB. My reading, not measured, is that the larger body has more taken branches than the buffer holds. The diary concludes that "the model's branch costs (BTB capacity) now limit inlining more than instruction count does". It also records that four levels would take binary_trees' code past 8 KB. Code size at this step: binary_trees went from 2,228 to 4,640 bytes and fib from 192 to 264.

The coordinator's verification (CTK-007 `log/01-diary.md`, Step 6) flags the size. It also notes that fib's result counts R5's inlining of three recursion levels, and that gcc inlines fib's recursion as well. The latter corrects the coordinator's own Step 5, which had said that gcc did not. Section 12.5 returns to what this means for the comparison.

## 8. Sinking pure values into edge blocks

### 8.1 The problem

A loop's next induction value is computed in the latch and passed to the header on the back edge. fannkuch's flip loop in R4 ends like this:

```asm
420001a0  mv    t2,t1            ; the back edge's copy, every iteration
        …
420001d0  addi  t1,t2,1          ; i' = i + 1
420001d4  blt   t2,a3,420001a0   ; compares the old i
```

The latch computes `i' = i + 1` and then compares the old `i`. Both values are live at the branch, so the allocator cannot give them one register. The back edge's block (placed at the loop head, and skipped by the loop's entry) then needs `mv t2, t1` on every iteration. quicksort's insertion sort has the same pattern (section 5.4's R4 listing: `addi a2,a3,-1; blt a0,a3`, then `mv a3,a2`).

### 8.2 The rule

`backend/rv32/sink.ts` (`287a89f`) moves a pure value into the successor of its block that holds all its uses, provided that successor has no other predecessor. The value is placed before its first use there. After the move, `i'` is defined in the back edge's block, after the branch has read `i` for the last time. The two values no longer overlap, the allocator coalesces them, and the back edge's block holds `addi t2, t2, 1`: one instruction where there were two.

The move is exact for three reasons:

- The target block runs only when control takes that edge, so at most as often as the value's block.
- The value's operands are defined in or above its block, which is the target's only predecessor, so they dominate the target.
- All the value's uses are in the target block.

Only arithmetic on registers moves: constants, ALU and floating-point operations, comparisons and moves between register files. Other values stay where they are, each for its own reason:

- Loads stay, because a store after the load could change what it reads.
- `nat` values stay, because a call after the value can move `s11`.
- Tied and effectful ops stay.

The pass repeats until nothing moves, so chains of values move together.

The first version had no effect. When `sink.ts` ran, the back edge was still a direct edge of the conditional branch to the header, because `splitCriticalEdges`, which creates the edge block, ran later, before allocation in `module.ts`. The pass now splits critical edges itself first. The diary notes a consequence for the reviewer. `wrapsplit.ts`, which runs after it, now sees edge blocks as the entry's targets; since they have a single predecessor, it takes them as the heads directly. Its test and the model showed no change.

On the model, fannkuch took 0.926 of its cycles (instructions 0.917), and quicksort and mandelbrot 0.999. After this step, the diary counts the flip loop as 10 instructions plus 3 in the back edge's block. Of the loop's 4.54 million iterations at the model's size, 2.63 million take the back edge; the rest are first iterations, which enter past the back edge's block.

### 8.3 A copy per edge for induction values

quicksort's insertion sort kept its `mv` after this step. Its new `j` goes both to the header and to the exit block, so its uses are in two successors and the rule above does not apply. `cbfd166` extends the rule. When a value is used only as an edge argument on several edges out of its block, the pass moves it to the first of those edge blocks and places a copy of it in each of the others. Every path out of the block runs exactly one of them, and each edge's uses read that edge's copy. Section 5.4's listing shows the result: `addi a2, a2, -1` in the back edge's block at `0x420008f8`, and its copy on the exit edge at `0x42000918`.

The extension is narrow on purpose. It applies only to an `alu` or `alui` value used only as edge arguments, one of which is a back edge to a header whose parameter the value is computed from, and only when the latch reads that parameter again after the value. The first version copied any value used on several out-edges and made the model worse: fib 1.045 and fannkuch 1.023. fib's accumulator went into edge blocks that had been empty after coalescing, and each then needed a jump. The diary states the lesson in one line: "An edge block that stays empty is free; one that gets an instruction costs a jump when it is not placed before its target."

On the model, quicksort took 0.989 of its cycles, and the rest were unchanged.

## 9. Address induction values carried as native addresses

### 9.1 The problem

After sections 5.3 and 8, fannkuch's flip loop still added `s11` to the `i` side's Wasm address on every iteration. That address starts at the constant 1120 and steps by 4. If the loop carried the native address `q = s11 + x` instead of the Wasm address `x`, the add would disappear: the start would be `s11 + 1120`, the step `q += 4`, and the accesses `0(q)`. The obstacle is the check. The loop's check tests the Wasm address with `bgeu x, s10`, and with only `q` at hand the loop no longer has `x`.

### 9.2 The pass

`backend/rv32/nativ.ts` (`3e6783a`) runs after `natbase.ts` and before `nataddr.ts`. A header parameter `x` of a loop qualifies when all of the following hold:

- the loop has no `call`, `calli`, `callr` or `reloadmem`, so `s11` and `s10` keep their values, and it has a single entry edge;
- every back edge passes `x + s` for one constant `s`, and that value has no other use;
- `x`'s other uses are the loop's accesses, as the address with a 12-bit offset, and at most one check in the header;
- if there is a check, its items all have `c = 0` and `K ≤ 8`, and the start value `x0` is a constant with `0 ≤ x0` and `x0 + K` at most the memory's declared minimum.

The pass then makes these replacements:

- **The start.** The entry edge passes `natk(x0)`, which is `addi q, s11, x0`. For a loop without a check, the start may be any value and becomes `nat(x0)`.
- **The accesses.** They go through `q`.
- **The check.** It becomes `memcheckn`. For `s > 0`, its fast test is `bgeu q, lim`, where `lim = natlim = s11 + s10` is made before the outermost loop without calls that contains this one. For `s < 0`, the fast test is `bltu q, s11`.
- **The exact test** stays out of line. It recovers the Wasm address `y = q − s11` and traps unless `y + K ≤ memsize`.

### 9.3 Why the fast test on `q` decides as the fast test on `x` did

The argument is in the header of `nativ.ts`. The comparison `q ≥ lim` is the comparison `s11 + x ≥ s11 + s10`, and the two agree with `x ≥ s10` as long as neither sum wraps around 2³². `s11 + memsize` is at most `0x4c000000` on the P4 and `0xff000000` on the emulator, so `s11 + s10` does not wrap. The question is whether `x` can grow far enough to make `s11 + x` wrap, and induction over the iterations shows that it cannot:

- **The start.** `x0` is in bounds, because `x0 + K` lies within the declared minimum, below which a memory never shrinks.
- **Going up.** Each later `x` is the previous `x` plus `s`, and the previous `x` passed its check, either by the fast test (`x < s10`) or by the exact test (`x + K ≤ memsize`). Either way the previous `x` is below `memsize`, and since `|s|` fits in 12 bits, the new `x` is below `memsize + 2048`, far from wrapping.
- **Going down.** `x` stays at or below `x0`, and is therefore in bounds, until it passes below 0. At that point the Wasm address wraps to the top of the 32-bit range, which is out of bounds, and `q` falls below `s11`. `bltu q, s11` catches exactly that case.

Every case that the fast test sends out of line is decided by the exact test, so the traps are those of the original check.

The new test in `test/rv32-emu.test.ts` covers the edges of this argument, and in each case it compares the outcome and the memory with and without the pass:

- a loop going up from 65,520 on a one-page memory: the last word goes through the out-of-line test, and the fifth access traps after four stores;
- a loop going down from 8, which traps when the address wraps;
- a loop preceded by a `memory.grow`;
- a loop with a call, which the pass leaves alone.

The diary names the step's uses and the start's bound as the conditions that most need a second reader.

### 9.4 fannkuch's flip loop

R5's final flip loop (`fannkuch.img`):

```asm
42000014  add   a7,s11,s10       ; natlim: lim = s11 + s10, once per bench_run
        …
4200019e  addi  t4,s11,1120      ; natk: q = s11 + 1120
420001a2  j     420001aa         ; enter past the back edge's block
420001a4  addi  t2,t2,1          ; the back edge's block: i += 1 (sunk, §8)
420001a6  addi  t3,t3,-4         ;   p[j]'s Wasm address -= 4
420001a8  addi  t4,t4,4          ;   q += 4
420001aa  bgeu  t4,a7,420004e4   ; memcheckn: q >= lim exactly when x >= s10
420001ae  lw    s2,0(t4)         ; a = p[i], through q
420001b2  bgeu  t3,s10,420004fc  ; check p[j]
420001b6  add   s1,s11,t3        ; nat, shared by p[j]'s load and store (§5.3)
420001ba  lw    s0,0(s1)         ; b = p[j]
420001bc  sw    s0,0(t4)         ; p[i] = b
420001c0  sw    s2,0(s1)         ; p[j] = a
420001c4  addi  t1,t1,-1         ; j -= 1
420001c6  blt   t2,t1,420001a4
        …
420004e4  sub   t5,t4,s11        ; out of line: y = q - s11, the Wasm address
420004e8  lw    t6,4(s9)         ; memsize
420004ec  bltu  t6,t5,trap       ; memsize < y
420004f0  sub   t6,t6,t5
420004f4  li    t5,4
420004f6  bltu  t6,t5,trap       ; memsize - y < 4
420004fa  j     420001ae
```

`lim` is computed once per call of `bench_run`, at its top, because no loop around the flip loop makes a call; the image's only external symbol is the trap handler. An iteration that takes the back edge now executes 12 instructions, against R4's 16. R4's diary counts gcc's at 7.

The `j` side is not converted, because its start is a loaded value, not a constant. Carrying it natively would need a check before the loop, about two instructions per entry of the loop, against 2.4 iterations per entry. The first version of the pass gained less (0.975 instead of 0.956), because the start constant `li 1120` stayed in the preheader after its only use had become the `natk`. The pass now erases it.

On the model, fannkuch took 0.956 of its cycles (instructions 0.951), and the rest were unchanged. On the board, fannkuch went from 489.5 million cycles in R4 to 403.2 in R5, from 1.25 to 1.03 times native.

## 10. What was tried and rejected

Most of R5's assignment named candidates. Some paid, some did not, and the diary records why the others were dropped. The rejections are as informative as the changes, because each one rests on a measurement or on a count.

### 10.1 Grouping native addresses by the root of an `addi` chain

The `j` side of quicksort's swap stores through `x' + 4`, where `x' = x − 4` and the `j` scan loaded at `x`. These are the same native address. R5 let `nataddr.ts` key its groups by the root of an `addi` chain. The access at `x'` with offset `off` becomes an access at `x` with offset `off + c`, because `s11 + x' + off` and `s11 + x + c + off` are the same 32-bit sum. The model got worse: quicksort took 1.057 of its cycles (50.40 to 53.28 million) and 1.025 of its instructions, while the rest were unchanged. The change was reverted without a commit.

The diary's explanation was not investigated further. The groups then span the scan loops, keeping a `nat` per iteration alive out of the loop, and they merge accesses whose roots stay live longer. Its suggestion for a later attempt is to form a root's group only when it would not span a loop that the access lies outside of.

### 10.2 Copies on every out-edge, and four levels of inlining

Two rejected variants of kept changes are described where they belong:

- copying any value used on several out-edges, which made fib 1.045 and fannkuch 1.023 (section 8.3);
- inlining four levels of recursion, which would have taken binary_trees past 8 KB of code while the model's BTB misses grew (section 7.4).

### 10.3 Hardware loops

The P4 has Espressif's hardware loops, `esp.lp` instructions that run a loop body a counted number of times without a branch. R0's ISA probe found them (phase 4, §2.2). Their state lives in registers that the operating system must save when it switches tasks. R5 first checked whether ESP-IDF 5.4.2 preserves their state when a task is preempted, reading the following:

- `portasm.S` saves the hardware-loop registers at interrupt entry when their state is dirty, and restores them on a context switch.
- `soc_caps.h` describes the erratum: "HWLOOP state doesn't go to DIRTY after executing the last instruction of a loop". ESP-IDF works around it for chip revisions up to `CONFIG_ESP32P4_REV_MIN_FULL 1`.
- The firmware's `sdkconfig.h` has `#define CONFIG_ESP32P4_REV_MIN_FULL 1`.

So the state survives preemption. The diary notes that it read only the save and restore paths, not every exit path of the interrupt handler.

R5 still did not use hardware loops, for two reasons:

- **Early exits.** A WebAssembly loop can leave by a branch, by a trap (a check's slow path, a division check) or by a call. A counter left armed by an early exit would fire later, at the loop's end address. Every exit would have to clear it, and the hot loops here, the scans and flips, exit early.
- **No tool support.** `packages/rv32` has no `esp.lp` in its encoder, emulator or cycle model, so neither the spec gates nor the model could have checked the change.

### 10.4 Zcmp's `cm.push` and `cm.popret`

Zcmp is a RISC-V extension whose `cm.push` saves `ra` and a list of callee-saved registers and adjusts `sp` in one 16-bit instruction. Its `cm.popret` restores them and returns. The P4 has them (R0's probe). Saves and restores are 21 % of fib's instructions and 11 % of binary_trees', and most of the cost of binary_trees' framed calls, so Zcmp looked attractive. The assignment required a board microbenchmark first.

CTK-007 `scripts/92-zcmp-microbench.ts` assembles five blobs with the ESP-IDF toolchain's `as`. Each blob is a loop of 100,000 calls to a leaf, with these variants:

- the leaf saves and restores `{ra, s0–s7}` (nine registers, as in binary_trees' framed calls after section 7) or `{ra, s0–s2}` (four);
- it does so either with `cm.push` and `cm.popret`, written as `.insn` halfwords whose encodings were checked against R0's probe, or with the emitter's own sequence of `c.addi16sp`, `c.swsp`, `c.lwsp` and `ret`;
- the `empty` blob's leaf only returns.

The firmware's `exec` command runs each blob from the executable PSRAM alias twice, and the script takes the second call's cycles, with the caches warm. Board session 4 ran it at 05:09:41.

| Variant | Bytes | Cycles (second call) | Per call | Per call above `empty` |
|---|--:|--:|--:|--:|
| `empty` (only `ret`) | 32 | 803,811 | 8.04 | 0.00 |
| `zcmp-9` (`cm.push`; `cm.popret`) | 32 | 3,316,805 | 33.17 | 25.13 |
| `swlw-9` (`addi`; 9 `c.swsp`; 9 `c.lwsp`; `addi`; `ret`) | 72 | 2,613,406 | 26.13 | 18.10 |
| `zcmp-4` | 32 | 2,412,940 | 24.13 | 16.09 |
| `swlw-4` | 52 | 1,607,691 | 16.08 | 8.04 |

Zcmp is slower at both sizes: 25.1 against 18.1 cycles for nine registers, and 16.1 against 8.0 for four. The diary's reading is that `cm.push` and `cm.popret` cost about 2 cycles per register plus about 8, while the sequence runs at one load or store per cycle. Zcmp is denser, 4 bytes against 40 and 20, but not faster, so the emitter keeps its sequences. Because the measurement settled the question, the encoder, emulator and model needed no Zcmp support. One limitation remains: the measured leaf stores nothing of its own between push and pop, so an interaction with the store buffer in real prologues was not measured. The diary notes that nothing suggests it would favor Zcmp.

### 10.5 Versioning converging induction variables, and quicksort's sentinel scans

R4's list included versioning loops whose two induction variables converge, such as `for (i = 0, j = k; i < j; i++, j--)`. One test before the loop would cover the whole range `[i, j]`, and the loop would run without checks. R4's list also included quicksort's partition scans, which run until they meet a sentinel. R5 decided against both after counting how often the loops are entered:

| Loop | Iterations (model size) | Entries | Iterations per entry |
|---|--:|--:|--:|
| fannkuch's flip loop | 4.54 million | 1.91 million | 2.37 |
| quicksort's two scans | 1.64 and 1.72 million | 0.65 million | about 2.5 |

A versioning test before the loop costs 7 or 8 instructions per entry in its exact form, or 2 or 3 in a fast form. It saves 1 or 2 address instructions per iteration, which at about two and a half iterations per entry is 2.5 to 5 instructions per entry. The exact form therefore costs more than it saves, and the fast form leaves at most a few instructions per entry. The diary concludes that the test before the loop "costs more than the adds of 2-3 iterations" in these loops. Its lesson is that "for this suite, the per-entry cost of a loop transformation matters as much as the per-iteration saving". What paid instead in these loops was the native start for a constant (section 9) and shared native addresses (sections 5.3 and 5.4).

## 11. The method's record: the model against the board

Each board session tested a prediction. The model's prediction for a session is the ratio of the model run with the session's compiler to R4's model run. The board's result is the ratio of the session's cycles to R4's board cycles in R4's final session. CTK-007 `scripts/84-board-vs-model.py` computes both. Its column headers still say R3, because it was written for R4, but here the base is R4.

| Session | Compiler at | Board / R4 (geomean) | Model / R4 | Board / native |
|---|---|--:|--:|--:|
| 1 | `ce56f02` | 0.955 | 0.957 | 1.024 |
| 2 | `cbfd166` | 0.932 | 0.934 | 0.999 |
| 3 | `3e6783a` | 0.927 | 0.929 | 0.993 |

In each session the model's geometric mean was 0.002 higher than the board's. Per benchmark, in session 3:

| Benchmark | R4, Mcycles | R5, Mcycles | Board / R4 | Model / R4 | Model error |
|---|--:|--:|--:|--:|--:|
| fib | 306.7 | 283.7 | 0.925 | 0.905 | −2.2 % |
| sieve | 1566.5 | 1547.0 | 0.988 | 0.986 | −0.1 % |
| matmul | 315.1 | 310.3 | 0.985 | 0.991 | +0.6 % |
| nbody | 357.4 | 354.5 | 0.992 | 0.997 | +0.5 % |
| mandelbrot | 373.5 | 375.4 | 1.005 | 0.999 | −0.6 % |
| fannkuch | 489.5 | 403.2 | 0.824 | 0.820 | −0.5 % |
| sha256 | 335.6 | 315.0 | 0.939 | 0.938 | −0.0 % |
| chacha20 | 362.7 | 354.2 | 0.976 | 0.976 | −0.0 % |
| crc32 | 371.0 | 306.8 | 0.827 | 0.827 | +0.0 % |
| quicksort | 450.4 | 417.5 | 0.927 | 0.957 | +3.2 % |
| xorshift64 | 351.3 | 351.3 | 1.000 | 1.000 | +0.0 % |
| jacobi2d | 366.8 | 363.1 | 0.990 | 0.994 | +0.4 % |
| binary_trees | 705.9 | 509.0 | 0.721 | 0.734 | +1.8 % |
| **geomean** | | | **0.927** | **0.929** | |

The model predicted every benchmark's ratio to within 3.2 %, and five of them to within 0.1 %. The errors have a pattern:

- **quicksort.** The model predicted too little gain in every session: +3.1 %, +3.0 % and +3.2 %. In session 1 it predicted no change at all (1.000), and the board measured 0.970. Up to session 1, the only change to quicksort's code was section 4's split in `bench_run`'s entry, which made its `n = 0` path frameless and shrank the image by 16 bytes. The model counted 7,347 more instructions and 1.0001 of the cycles. The sources do not explain the board's 3 %. My inference, not examined, is an effect of code placement like fannkuch's in R4 (phase 5, §11), here three times larger, because the hot recursive function now starts at another address. The offset then persisted through sessions 2 and 3.
- **fib.** The model predicted more gain than the board measured, by 2.1 to 2.2 %.
- **The `f64` benchmarks.** matmul, nbody and jacobi2d gained slightly more on the board than on the model. This fits section 3.2's inference that the model runs charged the toolchain's helpers, which dilute any change to the compiled code. mandelbrot went the other way: the board measured it 0.5 % slower (373.5 to 375.4 million cycles), while the model predicted 0.999. Its code changed only by section 4's split and section 8's sinking (768 to 748 to 740 bytes). My guess is an effect of code placement, of the kind phase 5, §11 observed in fannkuch, but it was not examined.

The agreement of the geometric means is therefore better than the agreement per benchmark. As in R4, part of it comes from errors that cancel (phase 5, §11). The per-benchmark errors are nevertheless small enough that R5 could plan on the model alone and use the board to confirm. The board itself repeats to about 0.03 % (section 12.3).

## 12. Results

### 12.1 The table

The final table is `apps/wasm/bench/results/2026-12-06-picocalc-p4-ours-r5.md`, written by CTK-007 `scripts/91-r5-table.py`:

- native, WAMR AOT and R3 are R3's measurements;
- R4 is R4's final session;
- R5 is R5's session 3, with the compiler at `3e6783a`.

WAMR AOT, R3, R4 and R5 run the same `.wasm` modules, all with bounds checks. Each value is the median of five timed calls, in millions of cycles at 360 MHz, with the ratio to native in parentheses.

| Benchmark | n | native | WAMR AOT | R3 | R4 | R5 | R5 / R4 | R5 / WAMR |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| fib | 48 | 365.5 | 1068.3 (2.92) | 451.4 (1.23) | 306.7 (0.84) | 283.7 (0.78) | 0.925 | 0.27 |
| sieve | 1 | 1538.9 | 1571.4 (1.02) | 1592.8 (1.03) | 1566.5 (1.02) | 1547.0 (1.01) | 0.988 | 0.98 |
| matmul | 2 | 317.2 | 395.1 (1.25) | 351.8 (1.11) | 315.1 (0.99) | 310.3 (0.98) | 0.985 | 0.79 |
| nbody | 8000 | 350.3 | 380.5 (1.09) | 365.8 (1.04) | 357.4 (1.02) | 354.5 (1.01) | 0.992 | 0.93 |
| mandelbrot | 4 | 391.0 | 377.6 (0.97) | 373.1 (0.95) | 373.5 (0.96) | 375.4 (0.96) | 1.005 | 0.99 |
| fannkuch | 4 | 392.3 | 673.5 (1.72) | 629.4 (1.60) | 489.5 (1.25) | 403.2 (1.03) | 0.824 | 0.60 |
| sha256 | 270 | 355.0 | 606.2 (1.71) | 458.5 (1.29) | 335.6 (0.95) | 315.0 (0.89) | 0.939 | 0.52 |
| chacha20 | 720 | 357.3 | 437.0 (1.22) | 384.4 (1.08) | 362.7 (1.02) | 354.2 (0.99) | 0.976 | 0.81 |
| crc32 | 1950 | 352.9 | 673.6 (1.91) | 593.4 (1.68) | 371.0 (1.05) | 306.8 (0.87) | 0.827 | 0.46 |
| quicksort | 58 | 360.0 | 880.6 (2.45) | 464.7 (1.29) | 450.4 (1.25) | 417.5 (1.16) | 0.927 | 0.47 |
| xorshift64 | 10000000 | 361.3 | 366.3 (1.01) | 411.5 (1.14) | 351.3 (0.97) | 351.3 (0.97) | 1.000 | 0.96 |
| jacobi2d | 44 | 363.5 | 422.8 (1.16) | 380.0 (1.05) | 366.8 (1.01) | 363.1 (1.00) | 0.990 | 0.86 |
| binary_trees | 1 | 365.4 | 2057.0 (5.63) | 853.4 (2.34) | 705.9 (1.93) | 509.0 (1.39) | 0.721 | 0.25 |
| **geomean** | | 1.00 | **1.60** | **1.25** | **1.07** | **0.993** | **0.927** | **0.62** |

Every checksum agrees across native, WAMR AOT, R3, R4, R5 and the host. The table shows the following:

- Our code is at or below native on eight benchmarks: fib, crc32, sha256, mandelbrot, xorshift64, matmul, chacha20, and jacobi2d at 0.999.
- Three benchmarks are within 3 % of native: sieve (1.005), nbody (1.012) and fannkuch (1.028).
- Two are clearly above native: quicksort (1.16) and binary_trees (1.39).
- Our code is below WAMR AOT on every benchmark; mandelbrot's 0.99 and sieve's 0.98 are the closest.

The largest gains over R4 are in binary_trees (0.721), fannkuch (0.824) and crc32 (0.827). xorshift64 is unchanged: its 488 bytes of code are identical in R4's and R5's images.

### 12.2 Instructions and the rate at which they run

As in phase 5, §12.2, dividing the board's counts of retired instructions by native's separates instruction count from rate (CTK-006 `scripts/21-r5-instret-ipc.py`, from the results files):

| Benchmark | R4 instructions / native | R5 instructions / native | R5 / R4 | R5 cycles / native | IPC native | IPC R4 | IPC R5 |
|---|--:|--:|--:|--:|--:|--:|--:|
| fib | 0.83 | 0.74 | 0.896 | 0.776 | 0.97 | 0.96 | 0.93 |
| sieve | 1.33 | 1.19 | 0.897 | 1.005 | 0.09 | 0.12 | 0.11 |
| matmul | 0.99 | 0.97 | 0.980 | 0.978 | 0.89 | 0.88 | 0.88 |
| nbody | 1.02 | 1.01 | 0.992 | 1.012 | 0.83 | 0.83 | 0.83 |
| mandelbrot | 0.97 | 0.97 | 0.999 | 0.960 | 0.82 | 0.83 | 0.83 |
| fannkuch | 1.24 | 0.99 | 0.800 | 1.028 | 0.91 | 0.90 | 0.88 |
| sha256 | 0.93 | 0.87 | 0.937 | 0.887 | 1.00 | 0.98 | 0.98 |
| chacha20 | 1.00 | 0.97 | 0.972 | 0.991 | 0.99 | 0.98 | 0.97 |
| crc32 | 1.16 | 0.96 | 0.827 | 0.869 | 0.91 | 1.00 | 1.00 |
| quicksort | 1.24 | 1.18 | 0.947 | 1.160 | 0.80 | 0.79 | 0.81 |
| xorshift64 | 0.97 | 0.97 | 1.000 | 0.972 | 1.00 | 1.00 | 1.00 |
| jacobi2d | 1.01 | 1.00 | 0.988 | 0.999 | 0.87 | 0.87 | 0.87 |
| binary_trees | 2.17 | 1.42 | 0.654 | 1.393 | 0.67 | 0.75 | 0.68 |
| **geomean** | 1.108 | 1.007 | 0.909 | 0.993 | | | |

R5 executes 1.007 times native's instructions. The board's ratio of R5's instructions to R4's, 0.909, matches the model's 0.910; on the integer benchmarks, the model's instruction counts track the board's to about 0.2 % (phase 4, §10.6). Three observations follow from the table:

- **binary_trees** executes 1.42 times native's instructions at native's rate, 0.68 against 0.67 instructions per cycle. Its rate fell from R4's 0.75 because the instructions R5 removed, saves, restores and adds, were cheap ones, and what remains waits on loads and PSRAM (section 13). Its remaining gap is instruction count.
- **fannkuch** now executes fewer instructions than native (0.99) but at a lower rate (0.88 against 0.91). Its remaining 3 % is rate, not count. The sources do not say which events cost the rate; the model attributed 8 % of fannkuch's cycles to mispredicted branches in R4 (phase 5, §6.4).
- **sieve** executes 19 % more instructions than native in 0.5 % more time, because both wait on PSRAM.

### 12.3 Verification

The coordinator checked R5 independently (CTK-007 `log/01-diary.md` in the `wasm` worktree, Step 6):

- **Shared files.** The `git diff --stat` of section 1 is empty.
- **Host gates,** after `npm ci`. `npm test` ran 9 suites with 0 failures. `spec`, `spec:native`, `spec:rv32` and `spec:rv32-emu` each passed 18,830 assertions of version 1 and 27,343 of version 2, with none failing.
- **Other sizes on the emulator.** R5's transformations depend on sizes and trip counts, through the cold copies and the bounds on native induction values. The coordinator therefore ran CTK-007 `scripts/61-rv32-bench.ts` with the desktop-sized modules at `--div 997` and `--div 131`, against native x86-64 at the same `n`. Every benchmark that the emulator finishes agrees: fib, sieve, nbody at `n` 100 and 763, fannkuch, sha256, chacha20, crc32 at `n` 1 and 3, quicksort, xorshift64 at `n` 4,012 and 30,534, and binary_trees. matmul, mandelbrot and jacobi2d exceed the emulator's limit of 400 million instructions even at `n = 1` at desktop size, which is the emulator's limit and not a failure.
- **The board,** with the lease held from 05:37:15 to 05:45:44. The firmware flashed ("Hash of data verified") and the images were rebuilt; binary_trees has 4,640 bytes of code. Six benchmarks were timed with five calls each:

| Benchmark | Coordinator, Mcycles | R5's table |
|---|--:|--:|
| fib | 283.71 | 283.7 |
| fannkuch | 403.18 | 403.2 |
| crc32 | 306.81 | 306.8 |
| quicksort | 417.49 | 417.5 |
| binary_trees | 509.14 | 509.0 |
| sha256 | 315.03 | 315.0 |

The largest difference is binary_trees', 0.14 million cycles or 0.03 %. Checksums agree in every run.

The coordinator also ran the whole version 2 spec suite on the board, which R5 had run only in subsets: `npm run spec:rv32-board -- v2` from 05:38:48 to 05:45:44 gave "v2: 27341 passed, 2 failed, 602 skipped … scripts failing: memory_grow". These are R3's two failures: a 50 MiB grow on a board with 32 MiB of PSRAM.

### 12.4 Code size

I measured the code sections of the images the board ran in R4 and in R5:

| Benchmark | R4, bytes | R5, bytes | R5 / R4 |
|---|--:|--:|--:|
| fib | 192 | 272 | 1.42 |
| sieve | 900 | 884 | 0.98 |
| matmul | 13,240 | 11,420 | 0.86 |
| nbody | 6,628 | 7,596 | 1.15 |
| mandelbrot | 768 | 740 | 0.96 |
| fannkuch | 1,300 | 1,320 | 1.02 |
| sha256 | 9,724 | 9,080 | 0.93 |
| chacha20 | 3,200 | 3,032 | 0.95 |
| crc32 | 4,164 | 3,904 | 0.94 |
| quicksort | 2,732 | 2,604 | 0.95 |
| xorshift64 | 488 | 488 | 1.00 |
| jacobi2d | 8,844 | 7,980 | 0.90 |
| binary_trees | 2,228 | 4,640 | 2.08 |
| **total** | **54,408** | **53,960** | **0.99** |

The growth is concentrated:

- binary_trees doubled, from inlining three levels of two recursive functions, with cold copies;
- fib grew from inlining;
- nbody grew from cold copies (section 6.5).

Sharing native addresses shrank every benchmark with unrolled loops or `f64` pairs, so the total fell slightly. Against R3's 23,524 bytes (phase 5, §12.4), the images are 2.29 times as large, mainly from R4's unrolling and versioning.

### 12.5 What parity with gcc -O2 means here, and what it does not

The headline is that our code runs at 0.993 times native, the geometric mean over thirteen benchmarks. Four facts bound what the number says.

**The two sides do different work.** Our code is compiled from WebAssembly and is sandboxed. Every access to linear memory is checked against the memory's current size or covered by a check proven earlier. Every framed call checks the stack limit, `call_indirect` checks the table index, the null element and the type, and each check ends in a trap rather than undefined behavior. gcc's code is compiled from the C sources and checks nothing. The comparison is between a sandboxed and an unsandboxed version of the same programs, which is the comparison CTK-006 set out to make. It does not show that the checks cost nothing; on binary_trees, each field access still pays a check (section 13). It shows that, in the geometric mean over this suite, what the checks cost is offset by benchmarks on which our code executes fewer instructions than gcc's, fib above all.

**The mean hides a spread.** The ratios run from 0.78 (fib) to 1.39 (binary_trees). Computed from the same results file, the geometric mean without fib is 1.014, and without fib and binary_trees it is 0.985. Parity in the mean therefore depends on fib's result. fib's 0.78 comes from inlining policy: both compilers inline fib's recursion into itself, and ours executes 0.74 of gcc's instructions (phase 5, §7.5, and section 7.3). It measures two inlining decisions applied to one program, not two code generators applied to one call structure.

**Code grew where speed came from inlining.** binary_trees' code doubled to 4,640 bytes, and fib's grew by 42 %. The total is still 2.29 times R3's. The P4 has a 1 MiB code arena, and on these benchmarks the larger code ran at native's rate. Whether larger programs would miss in the 16 KB instruction cache was not measured. The coordinator flags the size: "the P4 has room, but smaller targets would not".

**The scope is one board and one suite.** These are thirteen benchmarks chosen in phase 0, at sizes calibrated for the P4, compiled natively by the ESP-IDF toolchain's gcc at `-O2`, and measured on one chip revision. The result says nothing about `-O3`, link-time optimization, or programs outside the suite.

## 13. What remains

R5's last diary step ranks what remains on the board, and Step 17 adds a note after the Zcmp measurement:

1. **binary_trees, 1.39 times native.**
   - A check implied by a dominating fast test *in another block* would need the code after it versioned, which covers about 3.5 % of binary_trees' instructions.
   - Inlining leaves eight callee-saved registers to save and restore per framed call. Zcmp was the candidate for this, and section 10.4 measured it slower.
2. **quicksort, 1.16 times native.** Its scans run about 2.5 iterations per entry, so a check or a test before them costs more than it saves (section 10.5). The `j` side of the swap is also open (section 10.1).
3. **fannkuch, 1.03 times native.** The flip loop's `j` side starts from a loaded value and would need a check before the loop. Comparing addresses instead of counters would need a range guard on the loaded `k`.

The coordinator's verification sums up the first two items as "binary_trees' pointer chasing (check, add, load per access) and quicksort's short scans". The listings show both. Here is `check` walking down a node's children in R5 (`f2`):

```asm
420010c2  bgeu  s1,s10,slow      ; check node
420010c6  add   t6,s11,s1        ; its native address
420010ca  lw    s1,4(t6)         ; node = node->right
420010ce  bgeu  s1,s10,slow      ; check the new node
420010d2  add   t6,s11,s1
420010d6  lw    s3,0(t6)         ; node->left
```

Each field access costs a check, an add and a load. An unchecked load through a pointer is one instruction. The model's breakdown of binary_trees after R5 says where its 533 million modeled cycles go (n = 1):

| Class | Million cycles |
|---|--:|
| instructions retired | 345.8 |
| data loads served from PSRAM (`d.psram`) | 48.1 |
| stores to PSRAM (`s.psram`) | 51.0 |
| loads used by the next instruction | 37.4 |
| taken branches whose target missed the BTB | 21.5 |
| mispredicted branches | 20.2 |
| other | 8.9 |

The table's PSRAM classes are named by the model's counters; their reading as loads and stores is mine, from the names. About a fifth of the cycles wait on PSRAM, and another 7 % are loads used at once, which is what pointer chasing produces.

quicksort's `i` scan is unchanged from R4, at 6 instructions per element (`addi; addi; bgeu; add; lw; bltu`), against the 3 that R4's diary counts for gcc.

sieve is not on the list. It retires 1.19 times native's instructions in 1.005 times native's cycles, because both versions wait on PSRAM stores.

Three further observations are mine, not the diary's:

- `nataddr.ts`'s future-work note proposes sharing native addresses across calls in modules where no call can grow memory. In such a module, `s11` cannot change. binary_trees' node stores around the recursive calls and quicksort's swap after the scans are its examples. This would remove the second `add t6, s11, s2` in section 6.4's listing.
- Phase 5's observation that an `inbounds` test of the constant base 0 within the declared minimum is always true still holds for crc32's outer loop (phase 5, §3.7 and §13). Its checked loop copy still cannot run.
- The model under-predicts quicksort's gains by about 3 % in every session (section 11), and does not explain mandelbrot's 0.5 % loss. Work on quicksort should be confirmed on the board.

CTK-007's task list names R6, if there is one, as compiling on the P4 under QuickJS and using the P4's SIMD extension for `v128`. The coordinator names binary_trees' pointer chasing and quicksort's scans as candidates. This report does not predict R6's results.

## 14. Phases 4 to 6 on the board

Across three phases, the same thirteen `.wasm` modules, run on the same board against the same native build, went from WAMR AOT's 1.60 times native to 0.993:

| Engine | Geomean / native | Instructions / native | What made it possible |
|---|--:|--:|---|
| WAMR AOT | 1.60 | — | the baseline engine for the P4 (phase 4, §10.1) |
| R3 (phase 4) | 1.25 | 1.306 | a backend whose checks and calls are cheap by construction |
| R4 (phase 5) | 1.07 | 1.108 | phase 3's IR passes reused on 32 bits, classic local optimizations, a recalibrated model |
| R5 (phase 6) | 0.993 | 1.007 | instruction count on the machine IR, located by profiles and judged by the model |

**R3 (phase 4)** made the costs low before any optimization. It pins the context, the memory limit and the memory base in registers (phase 4, §6.2), which has three effects:

- a check is one compare;
- a call costs two instructions of overhead, against about ten in WAMR AOT's wrappers (phase 4, §10.4);
- a trap never returns, so calls need no exception flag.

R3's code beat WAMR AOT before it was optimized, mostly on calls: fib at 0.42 of WAMR's cycles and binary_trees at 0.41.

**R4 (phase 5)** made the code faster with passes that already existed. Phase 3 had placed check merging, loop versioning and unrolling on the WebAssembly IR instead of in the x86-64 backend. They ran on RV32 after one change to the shared range analysis, the rule for sums that all wrap. R4 added constant hoisting, a list scheduler, one level of inlining, shrink-wrapping and stores from `x0`, and recalibrated the model's `f64` costs with the board's measurements.

**R5 (phase 6)** worked below the IR passes, on the machine IR, where a native address, a frame or an edge block's copy is a value that a pass can move or share. Its changes needed facts about the target that only the backend knows: which register holds the memory base, when it changes, and which bytes a fast test proves.

What tied the three phases together was the cycle model in `packages/rv32` (phase 4, §5.5), for three reasons:

- **It is deterministic.** The same image gives the same cycles on every run, so a 0.5 % change is visible at once. The x86-64 machine of phases 2 and 3, by contrast, varied by about ±15 % per row ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|phase 3]], §13).
- **It is cheap.** Thirteen benchmarks at an eighth of their size take about two minutes, so every change, and every rejected variant, got its own run. R5 made ten saved runs and several rejected ones in under two hours.
- **It is calibrated against the board, and its errors are known.** R3 measured its error on the integer benchmarks, a mean of 2.8 % (phase 4, §10.6). R4 measured the ROM's `f64` helpers on the board and gave the model their costs (phase 5, §10). Since then, its predictions of each board session's geometric mean have been within 0.003:

| Session | Model | Board |
|---|--:|--:|
| R4, session 1 (/ R3) | 0.890 | 0.887 |
| R4, session 2 | 0.857 | 0.856 |
| R4, session 3 | 0.855 | 0.855 |
| R5, session 1 (/ R4) | 0.957 | 0.955 |
| R5, session 2 | 0.934 | 0.932 |
| R5, session 3 | 0.929 | 0.927 |

Because the model charges cycles by class, it explains as well as predicts. In R4 it showed the load-use and mul-use stalls that the scheduler then removed (phase 5, §6). In R5 it showed the BTB misses that set the inlining depth (section 7.4).

The board's role changed accordingly. It became the instrument that confirms a group of changes, three sessions per phase of a few minutes each, and that measures what the model cannot: the ROM's helpers in R4, and Zcmp in R5. The model's known gaps are PSRAM costs for sieve, code placement (fannkuch in R4, perhaps mandelbrot in R5), and quicksort's 3 %. They are why the board stays in the loop.

The user's question for CTK-006 was how to build a WebAssembly compiler for RISC-V, on this toolkit, that is competitive with wazero. On this board and this suite, the answer so far:

- The compiler's code is below WAMR AOT on every benchmark, at 0.62 of WAMR's cycles in the geometric mean.
- It is at gcc `-O2`'s level in the geometric mean, with its checks in place.
- Getting there took a backend that keeps checks and calls cheap, optimization passes shared across targets, and a cycle model accurate enough to decide each change before the board did.

## Inconsistencies in the sources

Reading the diaries, the results, the code and the images against one another turned up these discrepancies. None of them changes a number in the results table.

- **The results file's list of changes.** The closing paragraph of `2026-12-06-picocalc-p4-ours-r5.md` lists six of R5's changes. It omits native addresses across blocks (`2667c75`), copies of induction values on exit edges (`cbfd166`) and native induction values (`3e6783a`). The measured compiler, at `3e6783a`, contains all three, and the model attributes fannkuch's last 4.4 % and part of quicksort's gain to them.
- **Code sizes in diary 08, Step 6.** The step records "binary_trees 3100 -> 4640 bytes, fib 228 -> 264", which reads as the change made by the step. 3,100 and 228 are the sizes at two levels of inlining (`04b-inline2-part.json`). Against R4's one level, the step took binary_trees from 2,228 to 4,640 bytes and fib from 192 to 264, and fib reached 272 after sinking.
- **R4's instruction ratios.** Diary 08's introduction and Step 1 give R4's binary_trees as 2.23 times native's instructions and sieve as 1.47. These are from R4's session 2. R4's final table, session 3, gives 2.17 and 1.33 (phase 5, §12.2), after the change to stores of zero.
- **Where R5's ranking is.** The coordinator's Step 6 says that R5's ranking of what remains is in diary 08, Step 17. It is in Step 16; Step 17 is the Zcmp microbenchmark, which adds a note to Step 16's list.

## Open questions

- Why does the model under-predict quicksort's gains by about 3 % in every session, including session 1, where it predicted no change and the board measured 0.970?
- Is mandelbrot's 0.5 % loss on the board a placement effect, as fannkuch's 1 % was in R4? If so, aligning loop heads would be worth a measurement.
- Which events cost fannkuch its rate (0.88 against native's 0.91 instructions per cycle), now that it executes fewer instructions than native?
- How much of binary_trees' remaining gap would checks implied across blocks and native addresses shared across calls (in modules without `memory.grow`) remove?
- Would a rule that ends native bases only at calls that can reach `memory.grow`, rather than at every helper call, measurably help the `f64` benchmarks?
- Do the larger images (binary_trees at 4,640 bytes) cost instruction-cache misses in programs larger than these benchmarks?

## Near-term next steps

- The vault report's successor, if CTK-007 continues: R6 (compiling on the P4 under QuickJS; PIE for `v128`), or the binary_trees and quicksort items above.
- Checks implied by a dominating fast test in another block, with the code after it versioned (binary_trees, quicksort's insertion sort).
- Native addresses kept across calls in modules without `memory.grow`, which needs a module-level fact the backend does not yet compute.
- Model runs with the `f64` hooks for any change that touches `f64` code.

## Key points

- After R4, our RV32 code ran at native's rate, so what remained was instruction count. Most of the extra instructions were address arithmetic and frames.
- A native address `s11 + x` can be shared or hoisted only where `s11` cannot change. `s11` is global, it is reloaded after `memory.grow`, a direct call can reach a grow, and the runtime moves memories, so every sharing rule stops at calls.
- A bounds check is implied by an earlier fast test of the same register, because the fast test proves 8 bytes and memory never shrinks. Leaving it out is exact only with a cold copy of the code between the checks, which keeps the trap order when the fast test fails and the exact test passes.
- Splitting entry values at the entry's branch made recursive base cases frameless. That made three levels of inlined recursion worth their code, and the model's BTB misses set the limit at three.
- Sinking an increment into the back edge's block lets the allocator coalesce it. Copying it to every edge pays only for induction values, because an edge block that gets an instruction costs a jump.
- On the board, R5's code runs at 0.993 times gcc `-O2`, 0.927 of R4 and 0.62 of WAMR AOT, with all checks in place. The ratios range from 0.78 to 1.39, and the coordinator reproduced them to 0.03 % and passed the whole version 2 spec suite on the board, apart from the known resource limit.
- A deterministic, calibrated cycle model predicted each board session's geometric mean to within 0.002. It made it possible to judge every change, and to reject several, before the board confirmed them.

## Project files

- `apps/wasm/src/backend/rv32/`:
  - `wrapsplit.ts` (`splitEntryRanges`), `nataddr.ts` (`shareNativeAddresses`, `serves`, `between`), `natbase.ts` (`hoistNativeBases`), `nativ.ts` (`nativeInductions`), `sink.ts` (`sinkValues`);
  - `emit.ts`: `findRegions`, `fastK`, the `memcheck` case with its cold copy, `nat`, `natk`, `natlim`, `memcheckn`, `loadn`, `storen`, `storezn`;
  - `ir.ts`: the ops `split`, `nat`, `natk`, `natlim`, `memcheckn`, `loadn`, `storen`, `storezn`;
  - `compile.ts` (the options `shareChecks`, `nat`, `natBase`, `nativ`, `sink`, `wrapSplit`), `module.ts`, `sched.ts`.
- `apps/wasm/src/rv32/inline.ts` (`inlineCalls(ir, selfLevels)`) and `prepare.ts` (`selfLevels`, default 3).
- Tests: the last tests of `apps/wasm/test/rv32-emu.test.ts` and `apps/wasm/test/rv32-legalize.test.ts`.
- `apps/wasm/p4/host/p4.ts` (`freshPath`, `--out`).
- Results: `apps/wasm/bench/results/2026-12-06-picocalc-p4-ours-r5.{md,json}`, and R4's `2026-12-06-picocalc-p4-ours-r4.md`.
- CTK-007 ticket (`ttmp/2026/12/05/CTK-007--apps-wasm-an-rv32-backend-for-the-esp32-p4-after-the-x86-64-backend/`):
  - the diary `log/08-diary-rv32-instruction-count.md` (Steps 1–17) and `tasks.md` (R5);
  - scripts `90-pc-profile.ts`, `91-r5-table.py`, `92-zcmp-microbench.ts`, with `80-gates.sh`, `81-model-bench.ts` and `84-board-vs-model.py` from R4;
  - `various/r5-model/` (model runs `00-r4` to `09-nativ`, `04b-inline2-part`) and `various/r5-board/` (sessions 1–3, the Zcmp log, the spec logs);
  - the coordinator's verification in the `wasm` worktree's `log/01-diary.md`, Step 6, and the correction in Step 5.
- CTK-006 ticket: `scripts/12-rv32-image-disasm.py` (the listings in this report), `scripts/20-r5-model-steps.py`, `scripts/21-r5-instret-ipc.py`, and `log/09-diary-phase-6-report.md`.
