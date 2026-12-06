---
title: "Wasm phase 2: an x86-64 backend on the toolkit — register allocation over block parameters, a guard-region runtime, and 1.25 times native"
aliases:
  - CTK-006 phase 2
  - apps/wasm x86-64 backend
  - Wasm native backend on the compiler toolkit
tags: [project, compilers, webassembly, x86-64, register-allocation, typescript]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-006/wasm
package: "@go-go-golems/ctk-wasm (private, apps/wasm)"
tickets: [CTK-006, CTK-007]
code_revisions: [11f48e3, 57167a1, 123a158, a01080d, 8bb7aad, c55ab27, 8091515, 4ea0d1f, 7494f64]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# Wasm phase 2: an x86-64 backend on the toolkit

Ticket CTK-006 builds a WebAssembly compiler on `@go-go-golems/compiler-toolkit`. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive|Phase 0]] built thirteen benchmarks and measured two references on them: clang `-O2` compiled natively, and wazero v1.9.0's optimizing compiler. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive|Phase 1]] built the front end: a decoder, a validator, and a translation into an SSA intermediate representation whose every op has an `eval` with WebAssembly's exact semantics, so that the official spec suite runs on the IR itself. This report covers phase 2, the first backend. It turns that IR into x86-64 assembly, links it against a small C runtime into a shared object, and runs it.

Phase 2 had two exit conditions, and it meets both. The spec suite passes natively with the interpreter's counts exactly: 18,830 commands of WebAssembly 1.0 and 27,343 of 2.0 without SIMD, none failing. The thirteen benchmarks all compute native's checksums, and their geometric-mean run time is 1.25 times that of clang `-O2` and 0.57 times that of wazero's compiler. Every benchmark is faster than under wazero. The default build relies on a guard region: an inaccessible range of address space after the memory, large enough that every out-of-bounds access faults instead of reaching other data. A second build that checks every memory access explicitly runs at 1.52 times native and 0.69 times wazero.

The sections follow one function through the pipeline (sections 1 and 2), then take its stages in order: the machine IR (3), instruction selection (4), register allocation (5), the copies on control-flow edges (6), the runtime and its ABI (7) and the checked build (8). Sections 9 and 10 report the tests and the measurements, section 11 the three largest remaining gaps in the generated code, and sections 12 to 14 the measurement incidents, what the RV32 backend inherits, and what the toolkit gained and still lacks.

> [!summary]
> - **The spec suite passes natively, in both builds, with the interpreter's counts.** v1: 18,830 passed, 0 failed. v2 without SIMD: 27,343 passed, 0 failed. The only differences are three commands that trap correctly but with a different message text.
> - **The generated code runs at 1.25 times native and 0.57 times wazero (geometric means over thirteen benchmarks).** Against clang with auto-vectorization disabled, which is the fairer native reference for scalar WebAssembly, it is 1.11 times. The checked build is 1.52 times native and 0.69 times wazero.
> - **The backend is mostly target-independent machinery written in the app.** The toolkit had no register allocator, no liveness and no notion of a two-address instruction. Phase 2 added an iterated-register-coalescing allocator that takes its constraints from the target as data, parallel copies for block parameters, critical-edge splitting and block layout, all reusable by the RV32 backend.
> - **The remaining gaps are known and listed with their code.** Spilling in long straight-line loops (chacha20, sha256), address arithmetic that is not folded into loads (jacobi2d, matmul), and one bounds check per access in the checked build. They are the input to phase 3.

## 1. Where phase 2 sits

The design divides CTK-006 into five phases. Phase 0 built the benchmarks and baselines, phase 1 the front end, phase 2 the first x86-64 backend, phase 3 the optimizer and the backend's code quality, and phase 4 the RV32 target. A parallel ticket, CTK-007, plans and prepares the RV32 backend; three of its streams ran during phase 2 and are mentioned in section 13.

Phase 0's measurements set the bar. On the same machine (an Intel i7-1165G7 with the `powersave` governor and turbo enabled), wazero's compiler ran the benchmarks 2.21 times slower than clang `-O2` and 1.97 times slower than clang with vectorization disabled. The design stated the goal of phase 3 as a geometric mean at or below wazero's. Phase 2's first backend already meets that goal, so the question phase 3 now answers is how close to native the code can get.

The pipeline has seven stages. The first three are phase 1's; the bounds-check legalization is optional and only runs for the checked build.

```mermaid
flowchart LR
  bin[".wasm"] --> dec["decode + validate"]
  dec --> tr["translate<br/>(wasm IR, SSA)"]
  tr --> leg["mem.check legalization<br/>(checked build only)"]
  leg --> sel["select<br/>(tk.lower → x64 IR)"]
  sel --> split["split critical edges"]
  split --> ra["register allocation<br/>(iterated coalescing)"]
  ra --> emit["emit GNU as text"]
  emit --> cc["cc -shared<br/>+ libctkwasm.so"]
  cc --> so[".so: one instance"]
  so --> host["spec host / bench driver"]
  style tr fill:#eef
  style ra fill:#fee
  style so fill:#efe
```

`compileWasm` in `apps/wasm/src/backend/compile.ts` runs the stages up to the assembler text and returns a string. It uses no node APIs, so the compiler core can run elsewhere, as the RV32 plan needs; `src/native/build.ts` is the only part that starts `cc`.

## 2. One function through the pipeline

The benchmark `fib` consists of a recursive Fibonacci function and a driver loop around it. The driver is the simpler of the two and shows most of what the backend does. Its emitted code is:

```asm
__ctkw_f0:
  push rbx                       ; rbx and rbp are callee-saved: they hold values across the call
  push rbp
  sub rsp, 8                     ; keeps the stack 16-byte aligned at the call
.L__ctkw_f0_0:
  test edi, edi                  ; n == 0 ?
  jne .L__ctkw_f0_2
.L__ctkw_f0_1:
  xor eax, eax
  jmp .L__ctkw_f0_5
.L__ctkw_f0_2:
  xor ebx, ebx                   ; acc = 0
  mov rbp, rdi                   ; count = n
.L__ctkw_f0_3:                   ; the loop
  mov rax, rbx
  and eax, 1
  lea edi, [rax + 27]            ; argument = (acc & 1) + 27, computed directly into rdi
  call __ctkw_f1                 ; fib
  xor eax, ebx
  imul eax, eax, -1640531535     ; h = (fib(...) ^ acc) * 0x9E3779B1
  mov rbx, rax
  shr ebx, 16
  xor ebx, eax                   ; acc = h ^ (h >> 16)
  lea ebp, [rbp - 1]             ; count - 1
  test ebp, ebp
  jne .L__ctkw_f0_3
.L__ctkw_f0_4:
  mov rax, rbx
.L__ctkw_f0_5:
  add rsp, 8
  pop rbp
  pop rbx
  ret
```

Five decisions are visible in these twenty-five instructions, and each corresponds to a later section.

- **The accumulator and the counter live in `rbx` and `rbp`.** Both values are live across the call, and the call clobbers every caller-saved register. The allocator models the call as an instruction that overwrites those registers, so the only registers left for values that survive the call are callee-saved ones (section 5).
- **The add of 27 is a `lea`.** WebAssembly's `i32.add` wraps modulo 2³². A 32-bit `lea` computes the same sum, also modulo 2³², but writes a third register instead of overwriting an operand. Here it writes the argument register `rdi` directly (section 4).
- **The multiplication takes its constant as an immediate.** An i32 constant that is used as an operand is folded into the instruction instead of occupying a register.
- **The loop test is one fused compare-and-branch.** The comparison `count != 0` has no value of its own in the machine IR; the branch reads the flags the `test` sets. Flags never live across machine instructions (section 3).
- **The loop has no copies on its back edge.** In SSA the accumulator and the counter are block parameters of the loop header, and the values computed in the body are the arguments the back edge passes. The allocator coalesced each parameter with its argument, so the copies the edge would need disappeared (sections 5 and 6).

What the listing does not show is also characteristic: there are no bounds checks, because this function does not access memory, and there is no reload of the memory base, which stays pinned in `r15` for the whole module (section 7).

## 3. The machine IR

The backend's machine IR is a toolkit IR like the wasm IR it comes from. It is built from two toolkit fragments: `tk.frag.edges`, which gives blocks parameters and terminators that pass arguments to them, and `tk.frag.machine`, which gives values physical registers through the side table `tk.regs`. The IR remains in SSA form until emission. Each value is one virtual register of class `g` (a general-purpose register) or `x` (an XMM register), and register allocation assigns a physical register to every value that has a class.

The machine ops are a table in `src/backend/x64/ir.ts`. Each entry gives the operand count, the attributes, the result class, and the register constraints that section 5 consumes:

```ts
alu:    { args: 2, attrs: { w: 'int', o: 'str' }, cls: 'g', tied: 0, commutative: a => a.o !== 'sub' }, // add sub and or xor imul
alui:   { args: 1, attrs: { w: 'int', o: 'str', imm: 'int' }, cls: 'g', tied: 0 },
shift:  { args: 2, attrs: { w: 'int', o: 'str' }, cls: 'g', tied: 0 },   // shl shr sar rol ror, count in cl
shifti: { args: 1, attrs: { w: 'int', o: 'str', imm: 'int' }, cls: 'g', tied: 0 },
```

`tied: 0` states that the result must be in the same register as operand 0. This is how x86's two-address instructions enter the IR: `add eax, ecx` overwrites `eax`, so the IR value for the sum and its first operand must share a register. The attribute `w` is the operand width (32 or 64) and `o` the operation.

Two conventions keep the IR simple.

**Fixed registers are values that are precoloured.** A call's arguments must be in `rdi`, `rsi` and so on, its result arrives in `rax`, a shift count must be in `cl`, and a division uses `rax` and `rdx`. Selection represents each such requirement as a copy whose register is fixed before allocation, and immediately copies the value into a fresh, unconstrained value. A precoloured value therefore lives for one instruction, and the allocator can move everything else freely.

**Flags never live across machine instructions.** x86 comparisons set flags that a later branch, `setcc` or `cmov` reads. If a comparison and its use were separate IR values, the allocator would have to know that no instruction between them may change the flags, which the toolkit cannot express. Instead, a comparison used only by the branch or select immediately after it is fused with that use into a single op: compare-and-branch, compare-and-set, compare-and-move. A comparison used elsewhere produces a 0 or 1 in a register.

Compare-and-branch is a terminator with two operands of its own and two outgoing edges, each with arguments. The toolkit's `tk.frag.edges` could only build its own conditional branch `br`, which has one condition operand. Phase 2 added a builder method to the toolkit, `b.branch(kind, own, edges, attrs?)`, which builds a terminator of the IR's own with its own operands and its edges. The IR side already supported such terminators (the interpreter, `setEdge` and the use lists did); only a public way to build one was missing. It is the one change phase 2 made to the toolkit, in its own commit (11f48e3) with tests and a guide section. The RV32 backend needs it for `blt` and `bne` as well.

Two smaller frictions with the toolkit were worked around in the app. The toolkit reserves the names of a value's members (`op`, `kind`, `fn` and others) and refuses attributes with those names, with the error `op alu: attr 'op' would hide the value member 'op'`; the machine ops therefore name their attributes `o`, `ty`, `func` and `r`. And the toolkit's dead-code elimination removes an unused block parameter, which breaks a terminator's edge arguments because they are matched to parameters by position. The x64 IR declares its `arg` op with `effect: 'param'` so that dead-code elimination leaves parameters alone.

The machine ops have no `eval`. The wasm IR's ops do, and that made phase 1's interpreter and the spec suite on the IR possible. For the machine IR the oracle is the native spec runner instead: it tests selection, allocation and emission together, while `eval`s for ops with fixed registers and flags would duplicate the selector's work for little extra coverage.

## 4. Instruction selection

Selection uses the toolkit's `tk.lower`, which walks the source function's blocks in reverse postorder and calls one case per source op to build the replacement in the target IR. `src/backend/x64/select.ts` has one case for each op of the wasm IR, most of them generated by loops over the opcode tables. Most cases are one instruction; the interesting ones are where WebAssembly's semantics and x86's instructions meet. The integer add shows three of them:

```ts
case 'add': {
  if (kx !== null && ky === null) return addConst(b, v.arg(1), y, kx, w);
  if (ky !== null) return addConst(b, v.arg(0), x, ky, w);
  // x + (y << 1..3): a scaled index
  const sy = scaled(v.arg(1), y), sx = scaled(v.arg(0), x);
  if (sy) return b.lea(x, sy.args[0], { w, scale: 1 << sy.attrs.imm, disp: 0 });
  if (sx) return b.lea(y, sx.args[0], { w, scale: 1 << sx.attrs.imm, disp: 0 });
  return b.lea(x, y, { w, scale: 1, disp: 0 });
}
```

Every add becomes a `lea`. The reason is register pressure, not speed: `lea` has a separate destination, so neither operand is tied to the result, and the allocator does not need a copy when both operands are still live afterwards. The 32-bit form wraps exactly as `i32.add` does, which makes the transformation exact. Two folds follow from the same instruction. A left shift by 1, 2 or 3 whose only use is the add becomes the `lea`'s scale factor. A constant operand goes into the displacement, and when the operand is itself a single-use `lea`, the constant is added to that `lea`'s displacement instead. The fold was added in phase 2's tuning step after reading matmul's inner loop, where it turned

```asm
mov rcx, r14
shl ecx, 3
lea ecx, [r13 + rcx]
lea ecx, [rcx + 1049600]
```

into `lea ecx, [r13 + r14*8 + 1049600]`.

The other cases follow the same pattern of matching WebAssembly's exact meaning with the cheapest x86 form.

- **Loads and stores address `[r15 + index + offset]`.** `r15` holds the memory base, the index is the address operand zero-extended to 64 bits, and the wasm offset goes into the displacement. An offset of 2³¹ or more does not fit x86's signed 32-bit displacement, so it is added in 64 bits first.
- **Division has explicit checks.** x86's `idiv` raises the same hardware exception for a zero divisor and for `INT_MIN / -1`, but WebAssembly distinguishes them: the first traps with "integer divide by zero", the second with "integer overflow" for `div_s` and returns 0 for `rem_s`. The selected sequence is `test esi, esi; je trap2; cmp esi, -1; jne …; cmp eax, 0x80000000; je trap3`, and the division itself is an op whose `clobbers` and `early` constraints describe its use of `rax` and `rdx`.
- **Float operations with a constant operand read it from the constant pool,** as in `mulsd xmm1, QWORD PTR [rip + .LCf3]`, instead of loading it into a register on every loop iteration.
- **Calls copy their arguments into precoloured registers,** and a function with more than one result receives a hidden first argument, a pointer to 8-byte result slots.

After lowering, `finishFunction` adds the entry block's copies from the incoming argument registers or stack slots, and the return's copy of the result into `rax` or `xmm0`.

## 5. Register allocation

The toolkit provides analyses (dominators, loops, depth-first orders, a dataflow framework) but no liveness and no register allocator. Phase 2 wrote one in `src/backend/common/regalloc.ts`, 657 lines, target-independent. It implements iterated register coalescing as George and Appel published it in 1996 and as Appel's *Modern Compiler Implementation* presents it. Liveness gives, for every point of the program, the values that will still be read later; two values interfere when one is live where the other is defined, and interfering values need different registers. The algorithm builds the interference graph, then repeatedly simplify (remove a node with fewer neighbours than there are registers), coalesce (merge two nodes connected by a copy when that cannot make the graph uncolourable), freeze (give up on a copy) and spill (choose a node to store in memory), and finally assign colours in reverse order of removal.

The allocator colours **nodes**, not values. There is one node per physical register, which precoloured values and clobbered registers belong to. There is one node for each set of values that must share a register, such as a two-address result and its tied operand. Every other value is a node of its own.

The target describes itself through an interface of data and small functions, in `src/backend/common/target.ts`. The per-instruction part is:

```ts
export interface InstrInfo {
  tied?: number;                  // the operand whose register the result shares (two-address)
  clobbers?: readonly string[];   // registers the instruction overwrites besides its result (calls)
  early?: boolean;                // result and clobbers are written before every operand is read
  copy?: boolean;                 // a register-to-register copy: a coalescing candidate
  commutative?: boolean;          // the tied operand and the next one may be swapped
}
```

Each field turns into interference edges or coalescing candidates.

- **A tied operand gets a copy of its own** (`tieOperands`), and the copy and the result form one node. If the original operand dies at this instruction, the copy is coalesced away and costs nothing; if it is still live, the copy is real, because the instruction will overwrite it.
- **A commutative instruction may swap its operands first.** When the tied operand is read again later and the other is not, swapping avoids the copy. Matmul's inner loop had `movaps xmm1, xmm0; mulsd xmm1, xmm2` with the loop-invariant `a` tied and therefore copied on every iteration. After the swap the loop-invariant operand is the one that is not overwritten. A later refinement prefers to tie an operand that dies here and is not a block parameter, which removed a `movaps` and a `jmp` from jacobi2d's back edge.
- **A call's clobbers interfere with everything live across it.** Every value live across a call therefore ends up in a callee-saved register or in memory. This is why section 2's driver loop keeps its two values in `rbx` and `rbp`.
- **An `early` instruction's result interferes with its own operands.** Sequences that use fixed registers as temporaries need this, because they write a register before they have read all their inputs.

Block parameters enter the allocator as coalescing candidates. Every edge passes arguments to the parameters of its target block, and each (parameter, argument) pair is treated like a copy: if the two nodes do not interfere, they are merged and the edge needs no move for that pair. The copies that remain are made at the edge after allocation (section 6).

Spilling rewrites the machine IR and starts allocation again. A spilled value is stored to its stack slot after its definition and reloaded before each use, by new values marked so that they cannot be spilled again; their live ranges are short, so they find a register in the next round. This is the textbook scheme, and the benchmarks found its two weaknesses.

**A spilled block parameter must live in its slot.** chacha20 first failed to compile with `Error: bench_run: no register left for a value that cannot be spilled (%446)`. Its loop has more live block parameters than there are registers. Spilling a parameter's arguments reloaded each of them just before the jump, so at the back edge all of them had to be in registers at the same moment, which is impossible. The fix changes what spilling a parameter means. A spilled parameter now lives in its stack slot: each incoming edge stores its argument into the slot before the predecessor's terminator, and every use of the parameter reloads from the slot. An edge that permutes spilled parameters must still behave as a parallel copy, so the reloads for a parameter's uses are placed before the stores of the same edge; the diary records checking both spill orders by hand.

**A reload directly after the store to the same slot is redundant.** chacha20's code contained pairs like `mov [rsp+112], rcx; mov rcx, [rsp+112]`. Dropping such reloads took chacha20 from 857 ms to 652 ms between two benchmark tables. The spiller still stores and reloads around every use, though, and section 11 shows that this remains the largest gap on the two cryptographic benchmarks.

On x86-64, 13 general-purpose registers and 15 XMM registers are allocatable. `rsp` is the stack pointer, `r15` holds the memory base, and `r11` and `xmm15` are reserved as scratch registers for the emitter's sequences and for breaking cycles in parallel copies.

## 6. Copies on edges, and block layout

After allocation, each edge may still need moves: for every (parameter, argument) pair that was not coalesced, the argument's register must be copied into the parameter's register. All moves of one edge happen at once, semantically: if the edge passes `(b, a)` to parameters currently in the registers of `(a, b)`, the two values must be swapped, not copied one after the other.

The moves need a place in the code, and `src/backend/common/edges.ts` provides one in two steps. Before allocation, `splitCriticalEdges` gives every critical edge with arguments a block of its own. A critical edge leaves a block with several successors and enters a block with several predecessors. After allocation, `edgeCopyPlace` puts an edge's moves at the end of the predecessor if it has one successor, and otherwise at the start of the successor, which then has one predecessor. Liveness is computed with the same convention: an edge's arguments are read at the end of the predecessor, and the target's parameters are all written at the start of the successor.

`sequentialize` turns the parallel copy into a sequence of moves. It emits a move whenever its destination is not the source of another pending move. When only cycles remain, it breaks each one with the scratch register. The swap above becomes:

```asm
mov r11, rax     ; save one end of the cycle
mov rax, rcx
mov rcx, r11
```

The spec suite found a bug at this point. `br_if.wast` command 477 returned 2 where 5 was expected. Its function ended an inner block with a `br_table` that has no labels, which the translator keeps as a `switch` with only a default target. The emitter made edge moves only for `jump` terminators, so the switch's single edge lost its move. The fix makes every terminator with exactly one successor emit its edge's moves first.

Block layout is the last step before emission. `layoutBlocks` (`src/backend/common/layout.ts`) emits the blocks in reverse postorder, so a block follows its dominating predecessors and a loop body follows its header, and moves the cold blocks to the end; on x86-64 the cold blocks are those that only trap. The likely successor of a conditional branch is then usually the next block, and the emitter inverts a branch whose taken target is the next block and drops a jump to it. The emitter also removes blocks that contain only a jump and redirects branches to their target. This mattered for loops: splitting a critical back edge leaves an empty block whose moves were all coalesced away, and matmul's inner loop ended in `jne .L__ctkw_f1_17` followed by `.L__ctkw_f1_17: jmp .L__ctkw_f1_9`, an extra jump on every iteration until the emitter learned to forward it.

## 7. The runtime and its ABI

The runtime is `src/native/runtime.c`, 480 lines, built as the shared library `libctkwasm.so` that every compiled module links against. The contract between compiled code, the runtime and a host is written down in CTK-006's reference document `02-the-native-runtime-abi.md`, because the RV32 backend must keep the same objects and change only what is target-specific. Both sides carry an `ABI_VERSION`, and the runtime refuses a module with another version.

**One loaded shared object is one instance.** The instance's state lives in a static data object of the module, the *context*, in `.bss`, which compiled code addresses relative to the instruction pointer. To instantiate a module twice, a host loads a copy of the file; the spec runner does exactly that. The context begins with fixed slots, and the descriptor that the module exports tells the runtime the offsets of the rest:

| offset | slot | meaning |
|---|---|---|
| 0 | `membase` | base address of linear memory 0 (also kept in `r15`) |
| 8 | `memsize` | memory 0's current size in bytes |
| 16 | `memory` | the runtime's memory object |
| 24 | `instance` | the runtime's instance object; set means "already instantiated" |
| 64… | imports, tables, globals, type ids, function objects | offsets in the descriptor |

**Functions are called through function objects when the callee is not known statically.** A `ctkw_func` is 48 bytes: the code address, the memory base the callee expects in `r15`, its canonical type id, an array entry point, its instance and its type. Imported functions, table elements and `ref.func` values are pointers to such objects. An indirect call loads the callee's memory base into `r15` from the object, calls, and restores its own `r15` afterwards; a host function is a plain C function in such an object. Exports also get an array entry, `void f(uint64_t *slots)`, so a host can call any signature without generating code for it.

**Linear memory is an 8 GiB reservation.** The runtime reserves 8 GiB of address space with `PROT_NONE` and `MAP_NORESERVE` for each memory, makes the current size readable and writable, and implements `memory.grow` as an `mprotect` of the next pages. The size is chosen so that no in-range-looking instruction can reach outside the reservation. An address is a 32-bit value and an access adds a 32-bit offset and at most 8 bytes, so every effective address satisfies

$$\text{addr} + \text{offset} + \text{width} \le (2^{32}-1) + (2^{32}-1) + 8 < 2^{33}.$$

Every access the default build emits therefore lands either in the accessible part of memory or in the inaccessible rest of the reservation, where it faults. The default build has no bounds checks at all.

**A fault becomes a trap in the signal handler.** The runtime installs one handler for `SIGSEGV`, `SIGBUS` and `SIGFPE`, on an alternate stack because a stack overflow must also be handled. It classifies the fault and jumps back to the call that entered compiled code:

```c
if (current_jmp) {
  int code = 0;
  if (sig == SIGFPE) code = in_ranges(pc, ntexts, texts) ? CTKW_TRAP_DIV_BY_ZERO : 0;
  else if (in_ranges(addr, nreserved, reserved)) code = in_ranges(pc, ntexts, texts) ? CTKW_TRAP_MEMORY_OOB : 0;
  else if (addr + (1u << 20) > sp && addr < sp + (1u << 20)) code = CTKW_TRAP_STACK; // the stack's guard
  else if (in_ranges(pc, ntexts, texts)) code = CTKW_TRAP_MEMORY_OOB;
  if (code) siglongjmp(*current_jmp, code);
}
signal(sig, SIG_DFL);  // not ours: the default action
raise(sig);
```

A fault address inside a memory reservation, with the faulting instruction inside a compiled module's code, is an out-of-bounds access. A fault within 1 MiB of the stack pointer is stack exhaustion, which is how WebAssembly's "call stack exhausted" arises for runaway recursion. A fault anywhere else is not the module's and takes the default action. Traps that the code detects itself (division, `unreachable`, a failed indirect-call type check) call `ctkw_trap(code)` through a small per-function stub that aligns the stack first.

**The calling convention inside a module is SysV x86-64, the System V convention that C uses on Linux, with one addition:** `r15` holds the callee's memory base on entry and is preserved, and i32 values are kept zero-extended in 64-bit registers. The zero extension costs nothing on x86-64, because every 32-bit operation clears the upper half of its destination.

One linking error shaped the descriptor. The benchmark driver's `bench_init` loaded the descriptor's address with `lea rdi, [rip + ctkw_module_desc]`, and the link failed with `relocation R_X86_64_PC32 against symbol 'ctkw_module_desc' can not be used when making a shared object; recompile with -fPIC`. A global symbol with default visibility in a shared object can be interposed by another object, so a PC-relative reference to it is not allowed. The descriptor now also has a local label, and code refers to that.

## 8. The checked build

The default build relies entirely on the guard region. There are two reasons to build a second variant that checks every access explicitly. The first is fairness: wazero is written in pure Go, cannot install a signal handler for compiled code, and therefore checks every access explicitly. Comparing our guard-region build with wazero's checked code would credit the memory design to the code generator. The second is the next target: the ESP32-P4 has no virtual-memory guard region for WebAssembly's memory, so the RV32 backend must check accesses, and the checks must be as cheap as possible.

The check is an op of the wasm IR, not of the backend. `mem.check(p) {offset, bytes}` has no result, has `effect: 'trap'`, and its `eval` is the access's own bounds computation, so it traps with "out of bounds memory access" exactly when the access would. The legalization `boundsChecks` in `src/backend/legalize.ts` inserts one before every load and store. Because the op has an `eval`, the legalized IR runs on phase 1's interpreter, and the spec suite checks the pass before any machine code exists: `npm run spec -- --legalize bounds` gives the same counts as the unlegalized IR. The suite also catches a wrong check: legalizing with `bytes` one too large made four commands of `address.wast` and three of `memory_trap.wast` fail.

On x86-64 each check is three instructions and a memory read:

```asm
lea r11, [r8 + 8]                         ; end of the access: address + offset + width (64-bit, no wrap)
cmp r11, QWORD PTR [rip + __ctkw_ctx + 8] ; memsize
ja .L__ctkw_f0_trap5
movsd xmm1, QWORD PTR [r15 + r8]
```

The checked build costs 1.52 against 1.25 times native in the geometric mean, but the cost is concentrated in loops that access memory densely: matmul goes from 2.02 to 4.25 times native and jacobi2d from 3.02 to 4.87. Benchmarks that do not access memory compile to identical code in both builds; fib and mandelbrot do. Section 11 lists what the checks would need to become cheaper.

The op's name and semantics are a contract with the RV32 work. The legalization stream of CTK-007 leaves bounds checks to this pass and will list `mem.check` among the ops its RV32 IR accepts when the branches are merged.

## 9. Testing natively

The native spec runner reuses phase 1's runner and replaces the engine. For each `.wast` script, the runner compiles every module to a shared object and starts one host process, `src/native/host.c`, which receives all of the script's commands at once and answers each with one line. The protocol has four commands (`instantiate`, `register`, `invoke`, `get`), carries values as 64-bit patterns in hexadecimal, and encodes names in hexadecimal because an export's name may be the empty string. Running a whole script in one process makes cross-module linking natural: the instances live in one address space and import each other's function objects, tables, memories and globals by pointer. If the host crashes, the commands that are left fail.

The results equal the interpreter's in both builds:

| suite | build | passed | failed | skipped | passed with another message |
|---|---|---:|---:|---:|---:|
| v1 (WebAssembly 1.0) | plain | 18,830 | 0 | 430 | 1 |
| v1 | checked | 18,830 | 0 | 430 | 1 |
| v2 (2.0 without SIMD) | plain | 27,343 | 0 | 602 | 2 |
| v2 | checked | 27,343 | 0 | 602 | 2 |

The skipped commands belong to modules that exist only in the text format, which the front end does not parse; the 57 SIMD scripts of v2 are out of scope. Three commands trap correctly with a different message. `elem.wast` 353 and `bulk.wast` 221 expect "uninitialized element N", and a native trap carries a code but not the element's index. `select.wast` 324 is the mismatch phase 1 already had. The whole suite takes about 50 seconds for the plain build on eight cores; nine scripts also run natively inside `npm test`, in about 1.5 seconds.

The benchmarks found a bug that the spec suite had not. Compiling fannkuch stopped with `select-x64: jump (jump) in next22 uses %151 before it is lowered`, and `%151` was not defined anywhere in the wasm IR. A new ticket script, `05-verify-ssa.ts`, runs the toolkit's SSA verifier on any module and found uses of erased values in four benchmarks: fannkuch, matmul, nbody and sieve. The cause was in phase 1's translator, in its implementation of Braun et al.'s SSA construction. Removing a trivial block parameter `p` re-examines the users of `p`. One of those users can be the very value `p` was replaced with, which then turns out to be trivial and is removed as well. The recursive read returned that removed value, and the translator placed it on an edge, a fresh use of an erased value that no later replacement would fix. The interpreter had tolerated it. The fix resolves a recursive read through the same forwarding map that recorded definitions already went through. A regression test embeds a 742-byte sieve compiled by clang, the smallest program found that triggers the bug; a first attempt with only the marking loop did not.

The lesson is recorded as an open item: `compileWasm` does not run `tk.std.verifySSA` on the translated IR, and doing so in tests would have reported this bug immediately.

## 10. The benchmark results

The final table was measured at commit 4ea0d1f, from 22:20:47 to 22:30:08, with the load average at 1.55 at the start and 1.39 at the end. Each time is the median of nine calls of `bench_run(n)` after one warm-up call, in a fresh process per engine and benchmark, and every engine's checksum equals native's. The results file is `apps/wasm/bench/results/2026-12-05-f-4.md`.

| benchmark | native ms | native-novec | wazero | ours | ours-checked |
|---|---:|---:|---:|---:|---:|
| fib | 537 | 1.05 | 2.09 | 1.22 | 1.13 |
| sieve | 580 | 1.06 | 1.99 | 1.22 | 1.46 |
| matmul | 571 | 1.70 | 5.86 | 2.02 | 4.25 |
| nbody | 531 | 1.12 | 2.94 | 1.29 | 2.02 |
| mandelbrot | 517 | 1.01 | 1.21 | 1.04 | 1.05 |
| fannkuch | 449 | 1.11 | 1.66 | 0.92 | 1.23 |
| sha256 | 537 | 0.95 | 2.11 | 1.28 | 1.40 |
| chacha20 | 503 | 0.99 | 1.95 | 1.30 | 1.50 |
| crc32 | 495 | 1.01 | 1.38 | 1.24 | 1.25 |
| quicksort | 476 | 1.06 | 1.63 | 1.06 | 1.20 |
| xorshift64 | 452 | 1.00 | 1.00 | 0.94 | 0.94 |
| jacobi2d | 514 | 2.00 | 11.95 | 3.02 | 4.87 |
| binary_trees | 509 | 1.03 | 1.72 | 0.80 | 0.85 |
| **geometric mean** | | **1.13** | **2.19** | **1.25** | **1.52** |

All columns except the first are times relative to native clang `-O2`; lower is faster.

**The fairer native reference is the scalar build.** The benchmarks were compiled to WebAssembly without the SIMD proposal, so no WebAssembly engine can use vector instructions for them, while clang `-O2` vectorizes natively. `native-novec` is the same C compiled with vectorization disabled. Against it, the geometric means are 1.11 for ours, 1.34 for ours-checked and 1.94 for wazero. The two largest ratios against native are mostly vectorization: native jacobi2d takes 514 ms and scalar jacobi2d 1,028 ms, so of our 3.02 a factor of 2.00 is vectorization and 1.51 is our code. matmul's 2.02 splits into 1.70 and 1.19 in the same way.

**Single ratios carry noise of roughly ±10 %, occasionally more.** The clearest evidence is code that is identical in both builds. fib's plain and checked objects are the same instructions, yet they measured 653 ms and 608 ms, a 7 % difference. In the first table (f-3), mandelbrot measured 1.39 for ours and 1.02 for ours-checked, again on identical code; rerun by hand at low load, both took 526 to 540 ms, about 1.02 times native. Native sha256 took 774 ms in the first table, 537 ms in the final one and 582 ms in phase 0's baseline, while our sha256 stayed between 686 and 690 ms, so its ratio moved from 0.89 to 1.28 mostly through the denominator. Within one table, the spread between the fastest and slowest of nine calls reached 46 % of the median for ours on matmul and 62 % for native on jacobi2d. The machine runs the `powersave` governor with turbo, and other work shares it (section 12). Phase 0's rule therefore applies: compare geometric means, and treat single ratios that differ by less than about 10 % as equal.

**Three benchmarks run faster than native.** binary_trees at 0.80 has a structural explanation: in wasm32 a pointer is 4 bytes, so a tree node with two child pointers is 8 bytes, while the native build's nodes are 16 bytes, and the WebAssembly tree occupies half the memory. That this explains the whole difference was not measured separately. fannkuch at 0.92 and xorshift64 at 0.94 are within the noise just described and were not investigated further.

**Against wazero, every benchmark is faster in both builds.** The geometric mean is 0.57 for ours and 0.69 for ours-checked. Phase 0's analysis of wazero's amd64 code explains most of the plain build's advantage: wazero checks every access explicitly, reloads the memory base and length at every loop header and after every call, uses two context pointers, and performs no loop-invariant code motion, value numbering or constant folding. The plain build avoids the first two by design. The checked build still pays for its checks but keeps the memory base in a register and reads only `memsize` per access, which is why it remains clearly faster than wazero.

**An independent spot check.** After the backend agent reported, I rebuilt both builds from the branch head and timed five of the benchmarks again under the timing marker, from 22:34:25 to 22:39:42: the two largest ratios, the one most affected by spilling, and the two extremes. The load average was 6.54 at the start, mostly from the rebuild that had just finished, and 2.98 at the end.

| benchmark | ours (table) | ours (spot check) | ours-checked (table) | ours-checked (spot check) | wazero (table) | wazero (spot check) |
|---|---:|---:|---:|---:|---:|---:|
| fib | 1.22 | 1.04 | 1.13 | 0.95 | 2.09 | 2.04 |
| matmul | 2.02 | 1.98 | 4.25 | 4.15 | 5.86 | 5.81 |
| chacha20 | 1.30 | 1.33 | 1.50 | 1.42 | 1.95 | 1.91 |
| jacobi2d | 3.02 | 2.90 | 4.87 | 4.76 | 11.95 | 10.86 |
| binary_trees | 0.80 | 0.81 | 0.85 | 0.86 | 1.72 | 1.76 |

Four of the five agree within 5 %. fib differs by 15 %, in both builds at once and in the direction of our code being faster. The cause was not investigated; it is larger than the noise estimated above, so fib's single ratio is the least certain in the table. Over these five benchmarks the geometric mean of ours is 1.45 in the spot check against 1.51 in the table, and wazero's 3.37 against 3.45.

## 11. The three largest gaps

Phase 2 ended with the listings of the slowest benchmarks read instruction by instruction. Three causes account for most of the remaining distance to scalar native code, and each one names the phase 3 work it needs.

### 11.1 Spilling in long straight-line loops

chacha20 (1.30) and sha256 (1.28) keep many values live at once in long loop bodies. chacha20's double round is 157 instructions, of which 39 access the stack and 18 move between registers, for 32 `rol` instructions of actual work. The spiller stores after every definition and reloads before every use. Because a spilled loop parameter and the value its back edge passes are different values with different slots, every iteration ends by copying memory to memory:

```asm
.L__ctkw_f0_17:                 ; back edge, every iteration
  mov QWORD PTR [rsp + 0], rdx
  mov rcx, QWORD PTR [rsp + 24]
  mov rdx, QWORD PTR [rsp + 40]
  mov r13, QWORD PTR [rsp + 72]
  mov QWORD PTR [rsp + 80], rax
  mov rax, QWORD PTR [rsp + 88]
  …
  mov r13, QWORD PTR [rsp + 208]     ; the loop counter's next value
  mov QWORD PTR [rsp + 128], r13     ; copied into the parameter's slot
  jmp .L__ctkw_f0_7
```

The fixes are standard: give a parameter and its back-edge argument one slot, so the back edge needs no memory copy; split live ranges instead of spilling a value everywhere; and choose spill candidates by use density in loops.

### 11.2 Address arithmetic that is not folded

jacobi2d (1.51 against scalar native) and matmul (1.19) spend most of their inner loops computing addresses. jacobi2d's inner loop reads four neighbours and writes one point:

```asm
.L__ctkw_f0_8:
  lea r10d, [rcx + rsi]
  lea r9d, [r10 + 2102280]
  lea r8d, [r10 + 5120]
  movsd xmm1, QWORD PTR [r15 + r8]
  addsd xmm1, xmm0
  lea r8d, [r10 + 5136]
  movsd xmm0, QWORD PTR [r15 + r8]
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

Each neighbour costs a `lea`, a load and an add, where scalar native code uses one instruction, `addsd xmm1, QWORD PTR [base + idx*8 + K]`. The constants such as 5120 come from clang: the C code indexes an array, and clang emits the offset as an `i32.add` before the load instead of putting it into the load's offset field.

The fold is not free to do. `i32.add` wraps modulo 2³², and the 32-bit `lea` reproduces that. An x86 address `[r15 + r10 + 5120]` is computed in 64 bits and does not wrap. If `r10 + 5120` exceeded 2³² − 1, WebAssembly would access a low address, while the folded instruction would access an address above 4 GiB in the guard region and trap. The fold is correct only where the add provably does not wrap, which needs a range analysis of the index. Folding the load into the `addsd` is independent of that and only needs the selector to match a load with a single use. Hoisting the loop-invariant parts of the address computation out of the loop needs loop-invariant code motion, which the toolkit's loop analysis supports but phase 2 does not perform.

### 11.3 One bounds check per access

In the checked build, matmul (4.25) and jacobi2d (4.87) pay for a check on every access. jacobi2d's inner loop has five checks of addresses that differ only by constants:

```asm
  lea r8d, [r10 + 5120]
  lea r11, [r8 + 8]
  cmp r11, QWORD PTR [rip + __ctkw_ctx + 8]
  ja .L__ctkw_f0_trap5
  movsd xmm1, QWORD PTR [r15 + r8]
  addsd xmm1, xmm0
  lea r8d, [r10 + 5136]
  lea r11, [r8 + 8]
  cmp r11, QWORD PTR [rip + __ctkw_ctx + 8]
  ja .L__ctkw_f0_trap5
  …
```

Three improvements apply, in increasing order of difficulty. `memsize` can stay in a register, as `membase` does. The checks of one base with different constant offsets can be merged into one check of the largest offset; the RV32 design already specifies this merge. And a check of an address that is an induction variable can be hoisted out of the loop as a check of the loop's last iteration, with the loop versioned in case the check fails. On RV32 these are not optional, because there every access is checked.

## 12. Measuring on a shared machine

Phase 2 ran on the same machine as four other agents: three CTK-007 streams and an agent fixing review findings on three pull requests. Benchmarks measure milliseconds, so any heavy process during a timing run distorts it. The agents agreed to check for timing processes (`bench/run.ts`, `bench-native`, `bench-wazero`) before heavy work. The check failed twice.

The first time, the review agent ran `npm ci` and a full test suite from 22:02:36 to 22:04:08, overlapping a probe run that had started at the same second. The backend agent stopped the probe and discarded its numbers. The second time, my own verification of the RV32 package (an assembler comparison of about 10 seconds at 125 % CPU) overlapped a hand-run mandelbrot recheck from 22:18:31 to 22:18:50; that recheck was repeated. In both cases the check had looked for timing processes once, before starting, and found none: the backend agent was timing benchmarks as separate `bench-native` calls, and between two calls no timing process exists.

The fix is a marker file that covers a whole timing session: the timing agent writes `~/.cache/ctk-timing.active` at the start of a session and removes it at the end, and other agents wait while it exists and check again before each heavy step. The final table was measured under the marker. The diaries record both overlaps with their times, and no number in this report comes from a disturbed run.

## 13. What the RV32 backend inherits

The backend was built with the RV32 target in view, and the division of the code reflects that. `src/backend/common/` holds the register allocator, liveness, critical-edge splitting, parallel copies, block and frame layout, and the `Target` interface; the RV32 backend supplies another `Target` (register classes `x` and `f`, the RISC-V constraints) and reuses all of it. `src/backend/abi.ts` defines the context, the function object, the tables and the trap codes independently of the target. The `mem.check` legalization is an IR-to-IR pass that RV32 runs unconditionally. The runtime's instantiation logic and the host protocol carry over; only the register convention, the entry points and the trap mechanism differ.

Three CTK-007 streams ran in parallel with phase 2 and finished during it. One built `packages/rv32`: an RV32IMFC encoder byte-identical to GNU `as` and `ld` on a corpus of 705,948 instructions, a disassembler, an emulator with exact single-precision arithmetic, code images, and a port of gb-riscv32's calibrated ESP32-P4 cycle model. A second built the RV32 legalization of the wasm IR. It splits i64 values into pairs of i32, turns f64 arithmetic into calls of libgcc's software floating-point routines, and rewrites f32 operations and division into operations with RISC-V's semantics. The whole spec suite passes on the legalized IR with the interpreter's counts. A third is bringing up the ESP32-P4 with native, WAMR and wasm3 baselines. The legalization branch will be merged after phase 2, and its list of legal ops will gain `mem.check`.

## 14. The toolkit after phase 2

Phase 2 changed the toolkit once, adding `b.branch` (section 3), and worked around three of its properties in the app. Together with the legalization stream's findings, they form the toolkit's list of needs from this work:

- **Reserved member names as attribute names.** The refusal is correct, but the error does not say which names are reserved or why, and the workaround is renaming.
- **Dead-code elimination of block parameters.** Removing an unused parameter without removing the corresponding edge arguments breaks positional matching. Either `dce` should update the edges, or parameters should be kept by default.
- **A verifier in the pipeline.** `verifySSA` exists; making it part of every compiler's test configuration is cheap and would have found the translator bug at once.
- **Machinery for backends.** Liveness, a register allocator parametrized by the target, parallel copies and critical-edge splitting are now in `apps/wasm/src/backend/common/`. Once the RV32 backend uses them too, they are candidates for the toolkit itself.

The toolkit's TypeScript version 0.2.0 was published to npm while phase 2 ran, from the tag `v0.2.0`; `b.branch` is on the `ctk-006/wasm` branch and will be in the next release.

## Open questions

- How much of the remaining 1.11 times scalar native comes from each of the three gaps? Fixing them one at a time and measuring after each would show it.
- Is it worth folding `i32.add` into addresses with a range analysis, or does loop-invariant code motion plus load folding recover most of jacobi2d's gap without it?
- Should native traps carry the element index, so that the three message mismatches disappear?
- Compile time is about 20–70 ms per benchmark including `cc`, but it has not been measured systematically. The user's priority is the speed of the result, so this is deliberately second.

## Near-term next steps

- Merge the RV32 legalization branch onto `ctk-006/wasm` and add `mem.check` to its legal ops.
- Phase 3: the three gaps of section 11, in the order of their expected gain (spilling, address folding, check merging and hoisting), each measured on the full table under the timing marker.
- Run `verifySSA` in `compileWasm` under an option, and turn it on in the tests.
- Phase 4 starts from the common backend and the CTK-007 streams.

## Key points

- The spec suite passes natively with the interpreter's counts, in a build without bounds checks and in a build with one before every access.
- The default build relies on an 8 GiB guard region per memory and a signal handler that turns faults into traps; the checked build uses a `mem.check` op whose `eval` lets the interpreter verify the legalization.
- The register allocator is iterated register coalescing over nodes, with two-address ties, clobbers, early writes and commutativity given by the target as data, and block parameters treated as coalescing candidates.
- The generated code runs at 1.25 times native, 1.11 times scalar native and 0.57 times wazero; the checked build at 1.52, 1.34 and 0.69.
- The largest remaining costs are spill traffic in long loops, unfolded address arithmetic, and per-access checks; all three are understood at the level of the emitted instructions.
- Single benchmark ratios vary by about ±10 % on this machine, occasionally more, as identical code measured in the same table and an independent rerun show; conclusions rest on geometric means.

## Project files

- `apps/wasm/src/backend/compile.ts`: the pipeline from bytes to assembler text.
- `apps/wasm/src/backend/common/`: `target.ts` (the target interface), `regalloc.ts` (iterated register coalescing), `edges.ts` (critical edges, copy placement, parallel copies), `layout.ts`.
- `apps/wasm/src/backend/x64/`: `ir.ts` (machine ops and constraints), `select.ts` (one `tk.lower` case per wasm op), `emit.ts` (GNU as text), `module.ts` (entries, constant pool, descriptor), `target.ts`.
- `apps/wasm/src/backend/abi.ts` and `legalize.ts`: the context layout, trap codes and the `mem.check` legalization.
- `apps/wasm/src/native/`: `runtime.c`, `runtime.h`, `host.c` (the spec host), `build.ts`, `bench.ts`.
- `apps/wasm/bench/results/2026-12-05-f-4.{json,md}`: the final table; `2026-12-05-f-3` is the first.
- CTK-006 ticket: `design-doc/01-design-a-wasm-compiler-on-the-toolkit-x86-64-first.md`, `reference/02-the-native-runtime-abi.md`, `log/03-diary-x86-64-backend.md` (Steps 1–9), scripts `05-verify-ssa.ts` and `06-quick-checksums.sh`.
