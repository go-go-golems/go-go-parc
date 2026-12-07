---
title: "One IR under C: gotos as edges, a Wasm structurizer, one optimizer, kernels at main's 1.181, programs at 1.526 against 1.922, and luaV_execute a third the size"
aliases:
  - CTK-015 phases 2, 3 and 4a
  - PR #16 compiler-toolkit
  - The mid IR, phases 2 to 4a
  - ctk-c on mid
tags: [project, compilers, ssa, intermediate-representation, webassembly, optimizer, undefined-behaviour, risc-v, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-015/p4a-passes (f82cfaf gated; 3a300aa after the review), against main 6ebc821
pull_requests: ["#16 (CTK-015 phases 2, 3 and 4a; open)"]
tickets: [CTK-015, CTK-016, CTK-017]
code_revisions: [fb54f9c, b15374b, fd0cd2a, b4378dd, db903c9, c8e22b1, 53ba274, 7c559fe, 22064ef, db09b12, 843edd1, 24ae925, 4268c9f, b8fa23f, ccfc3e7, 360f008, 512c33e, 4fc1303, 1f2ac98, daa8e7d, b78acc7, 7fae091, 8f9239e, e3ab251, 3e6de43, f82cfaf, 3a300aa]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Where the Time Goes - Three Gaps With LLVM at 1.52, 1.13 and 0.918, 73 Live Values Against Clang's 4, and One Shared SSA IR to Win Them Back - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One Gate for Three Machines - Missing Results Fail, 26 of 26 Counts Equal, 14 Faults Caught, the Real-World Ladder as 28 Records and Full Checks in 10 to 15 Minutes - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 2 - C on RV32 and the ESP32-P4, Passes Written for the Backend, and 1.027 Times Clang's Cycles - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
---

# One IR under C

The [[PROJECT REPORT - compiler-toolkit - Where the Time Goes - Three Gaps With LLVM at 1.52, 1.13 and 0.918, 73 Live Values Against Clang's 4, and One Shared SSA IR to Win Them Back - A Technical Deep Dive|previous report]] ended with a diagnosis and a plan. The diagnosis: ctk-c, the toolkit's C compiler, compiled every function containing a `goto` into one loop around a `br_table`, and at the head of that loop the register allocator saw 69 values live in Lua's `luaV_execute` where clang's code had 4. The plan: one shared SSA intermediate representation, `mid`, into which front ends lower directly, so that a `goto` is an ordinary edge of a control-flow graph; one optimizer on that IR; and two ways out of it, the native backends and a structurizer that turns mid back into WebAssembly. Phase 1, the extraction of the IR into `packages/mid`, had landed as PR #14.

This report covers **PR #16**, which carries the next three phases as one pull request (the user's decision: "hold for 4a"). **Phase 2** gave mid the operations and facts a C front end needs and built the structurizer. **Phase 3** made ctk-c lower C straight to mid and deleted its old tree code generator and tree passes. **Phase 4a** wrote an optimizer on mid, because phase 3 had left ctk-c with none, and brought ctk-c back to main's speed on the kernels and well past it on real programs. The same branch also carries the gate's switch to "native only by default".

> [!summary]
> - **Performance.** ctk-c's time over clang -O2 native, geometric means on uu's reserved CPU: the 13 kernels went from **1.613** after phase 3 to **1.181**, and main's ctk-c measured **1.181** in the same run. The 21 real-world programs (CoreMark, 19 Embench programs, zlib's zbench) went from **2.051** to **1.526**, against main's **1.922**. wikisort is at 3.98 against main's 12.01, nsichneu at 1.86 against 4.84, cubic at 2.76 against 5.51. No workload is more than 10 % behind main.
> - **The cause CTK-014 found is gone.** With `goto` as an edge, `luaV_execute` on RV32 shrank from 81,900 bytes to 28,444 (clang 41,812) and its spills and reloads from 806 / 4,411 to 56 / 174; `sqlite3VdbeExec` from 200,228 bytes to 76,480 (clang 129,780).
> - **Correctness.** The full gate on the PR's head passed: 35 jobs on uu and bling, 433,869 passed, 9,314 skipped, 5 min 16 s. Csmith found 0 differences against gcc in 1,900 generated programs during phase 4a (343 agreed on the final tree), after 536 agreed in phase 3. The facts the front end asserts are checked by mid's interpreter, which turned up undefined behaviour in 7 GCC torture tests, in CoreMark and in Embench; the PR adds `-fwrapv-pointer` and a known-UB list for them.
> - **What it cost to get there.** The optimizer miscompiled QuickJS through GVN merging two reads of the stack pointer, which only the new native-only real-world ladder caught; the inliner laid out copied blocks in an order that broke a later copy; and the last 1.43× of sieve's gap was not in its code at all but in where the emitter placed it.

Section 1 gives the results: speed, code size, coverage and the gates. Section 2 describes the pipeline after the PR and the concepts it rests on. Sections 3 and 4 cover phase 2, sections 5 and 6 phase 3, sections 7 and 8 phase 4a. Section 9 collects the failures and how each was found, section 10 the gate change. The report ends with open questions, next steps and the inconsistencies found in the sources.

## 1. The results

All timings in this section are from `tools/bench` on uu, the repository's timing machine (a Ryzen 9 3950X), on reserved CPU 15 under `tools/uu/timed.sh`, with clock frequency and the load on the other reserved CPUs recorded per round. A ratio is a workload's median time divided by clang -O2's native median in the same run; lower is faster, and a geometric mean summarizes a set. "ctk-c" in the PR means C → mid → our x86-64 backend; on main it meant C → Wasm → our backend.

### 1.1 The kernels

The 13 kernels are the small C programs every earlier phase was tuned on (`apps/wasm/bench/src`). Each timed run builds main's ctk-c as an extra column (`ctkc-main`), so the comparison with main is made within one run.

| run (commit) | what changed | ctk-c | main's ctk-c, same run | clang's Wasm on our backend |
|---|---|--:|--:|--:|
| mid3-final (843edd1) | phase 3: C → mid, no optimizer | 1.613 | 1.174 | 1.126 |
| mid4-k1 (ccfc3e7) | simplify, inline, tre, gvn, licm | 1.279 | 1.209 | 1.163 |
| mid4-k2 (4fc1303) | TRE peeling, selects, static offsets, the GVN fix | 1.198 | 1.182 | 1.139 |
| mid4-k3 (b78acc7) | sr, GVN by alias, loop-carried selects stay branches | 1.185 | 1.188 | 1.147 |
| mid4-k4 (7fae091) | small copies as loads and stores | 1.192 | 1.174 | 1.133 |
| **mid4-k6 (e3ab251)** | **unreachable functions removed (final)** | **1.181** | **1.181** | **1.131** |

![ctk-c's geometric mean over clang through the pull request: kernels from 1.613 to 1.181 with main's ctk-c at 1.181 in the same run; programs from 2.051 to 1.526 against main's 1.922](_assets/ctk-mid-geomeans.png)

The column for main deserves a look before the PR's column. Main's ctk-c is the same compiler in every run, yet its geometric mean moved between 1.174 and 1.209. That 3 % is the run-to-run variation of the protocol, and it is why every comparison with main in this report uses the same run. In the final run the two compilers are equal at 1.181.

Per kernel, the final run against phase 3 and main:

| kernel | phase 3 | this PR | main | | kernel | phase 3 | this PR | main |
|---|--:|--:|--:|---|---|--:|--:|--:|
| fib | 1.83 | 1.24 | 1.17 | | sha256 | 3.02 | 1.13 | 1.13 |
| sieve | 1.99 | 1.57 | 1.58 | | chacha20 | 4.54 | 1.30 | 1.33 |
| matmul | 1.80 | 1.46 | 1.45 | | crc32 | 1.00 | 1.00 | 1.00 |
| nbody | 1.29 | 1.20 | 1.20 | | quicksort | 1.14 | 1.07 | 0.98 |
| mandelbrot | 1.06 | 1.06 | 1.06 | | xorshift64 | 1.02 | 1.00 | 1.00 |
| fannkuch | 1.13 | 1.04 | 1.09 | | jacobi2d | 2.73 | 1.48 | 1.57 |
| binary_trees | 1.13 | 0.99 | 1.00 | | | | | |

![Per kernel: ctk-c on mid (this PR), main's ctk-c and phase 3, sorted by this PR over main](_assets/ctk-mid-kernels.png)

Four kernels are behind main at all: quicksort by 8.5 %, fib by 5.5 %, matmul and nbody by less than 0.5 %. Section 8.3 gives the causes of the first two.

### 1.2 The real-world programs

The real-world timing set is every program of the real-world ladder whose manifest has a `workload`: CoreMark, the 19 Embench programs and zlib's zbench. The large interpreters (Lua, SQLite, QuickJS) are on the correctness ladder, not in this timed set.

| | phase 3 (2150868) | mid4-p1 (1f2ac98) | **this PR (e3ab251)** | main (6ebc821) |
|---|--:|--:|--:|--:|
| geometric mean, 21 programs | 2.051 | 1.728 | **1.526** | 1.922 |

The largest differences from main, per program, and the two programs behind it:

| program | phase 3 | this PR | main | this PR / main |
|---|--:|--:|--:|--:|
| wikisort | 11.62 | 3.98 | 12.01 | 0.33 |
| nsichneu | 1.93 | 1.86 | 4.84 | 0.38 |
| cubic | 5.71 | 2.76 | 5.51 | 0.50 |
| slre | 1.84 | 1.26 | 1.65 | 0.76 |
| huffbench | 1.96 | 1.49 | 1.87 | 0.80 |
| picojpeg | 2.71 | 2.11 | 2.64 | 0.80 |
| aha-mont64 | 0.64 | 0.60 | 0.73 | 0.82 |
| statemate | 1.52 | 1.30 | 1.58 | 0.82 |
| … | | | | |
| matmult-int | 5.74 | 2.94 | 2.91 | 1.01 |
| ud | 1.42 | 1.15 | 1.10 | 1.05 |

![Per program: ctk-c on mid (this PR), main's ctk-c and phase 3, on a log scale, sorted by this PR over main](_assets/ctk-mid-programs.png)

Two programs are behind main, ud by 5 % and matmult-int by 1 %. nsichneu shows something the kernels cannot: it was already ahead of main at phase 3, with no optimizer at all (1.93 against 4.84), so its gain comes from the lowering to mid itself.

### 1.3 The code: two interpreter loops on RV32

CTK-014 measured the dispatch's cost in the RV32 backend's machine IR: bytes, values live at loop heads, spill and reload values. Phase 3 measured the same functions with the same method (script 15, validated by reproducing CTK-014's figures on main's build):

| function | measure | main's ctk-c | ctk-c on mid | clang -O2 → Wasm → our backend |
|---|---|--:|--:|--:|
| luaV_execute | RV32 bytes | 81,900 | 28,444 | 41,812 |
| | spill / reload values | 806 / 4,411 | 56 / 174 | 116 / 261 |
| | parameters at a loop head, largest | 73 (69 at the opcode loop's head) | 2 | 4 |
| sqlite3VdbeExec | RV32 bytes | 200,228 | 76,480 | 129,780 |
| | spill / reload values | 2,506 / 9,195 | 280 / 2,006 | 110 / 3,852 |
| | parameters at a loop head, largest | 102 (98 at the opcode loop's head) | 9 | 8 |

![luaV_execute and sqlite3VdbeExec on RV32: code bytes, spill values and reload values for main's ctk-c, ctk-c on mid and clang's Wasm through our backend](_assets/ctk-mid-rv32-functions.png)

Both functions are now smaller than clang's code through the same backend. CTK-014 had expected item 2 of its ranking (structured lowering of gotos) to take "sqlite3VdbeExec on RV32 −40 KB"; the measured change is −123,748 bytes. Section 6.4 explains why `luaV_execute` needed one more fix in the lowering before it got there.

### 1.4 Coverage and correctness

The user measures progress in performance and in coverage, meaning the size of the codebases the toolkit can build and run correctly. This PR replaced the whole C code generator, so its coverage claim is first that nothing was lost:

| check | result on this PR |
|---|---|
| full gate on the head (f82cfaf), native only | `gate full: PASS: 35 jobs on uu, bling, 85 records, 433869 passed, 9314 skipped; 5 min 16 s; tree 2799bb298250 (HEAD f82cfaf)` |
| spec suites v1 / v2, x86-64 and AArch64, plain, checked and round-tripped through mid | 18,830 / 52,811 on each |
| c-testsuite, native | 218 (2 known failures) |
| GCC torture, native | 1,455 (189 known failures) |
| real-world ladder, native, as built and with the Wasm round trip | CoreMark 5/5, Embench 19/19, cJSON 22/22, zlib 7/7, SQLite 4/4, Lua 8/8, QuickJS 8/8 |
| benchmark checksums | 13 builds × 13 kernels on uu and on bling |
| Csmith against gcc (phase 4a, native) | 1,900 generated, 1,596 agreed, 0 differed; on the final tree 400 generated, 343 agreed |
| Csmith against gcc (phase 3, interpreter and native) | 650 generated, 536 agreed, 0 differed, 0 `UBError` |

The rest of the coverage change is new ground. `goto` and labels inside statement expressions now compile, which the old README listed as refused. `#pragma pack` is honored (a Csmith program found it ignored, on main too). ctk-c gained `-fwrapv` and `-fwrapv-pointer`. And ctk-c still writes WebAssembly, now through the structurizer: every program of apps/c's program tests runs on Node's WebAssembly with the same output, and the `ctkc-rt` benchmark build runs ctk-c's Wasm output on every kernel, on x86-64 and on AArch64.

### 1.5 What the numbers do not say

Four limits apply to the figures above.

- **Main's program figure is from a separate run.** The kernel comparison is within one run; the program comparison is not (main at 05:09 UTC, this PR at 07:24 UTC, both two rounds with interference at most 3.8 %). The kernel runs show main's own figure moving by up to 3 % between runs.
- **The RV32 figure for `luaV_execute` on mid (28,444 bytes) was measured on the laptop** after the declaration fix of section 6.4. On uu, before that fix, it was 33,580. `sqlite3VdbeExec`'s 76,480 is from uu and did not change with the fix.
- **The timed set has no interpreter.** Lua, SQLite and QuickJS are where the dispatch cost most, and section 1.3 measures their code, but no timing of them on this PR is recorded. Phase 2's experiment (section 4.6) timed Lua with the dispatch threaded away.
- **No run isolates each commit's effect on the programs.** Only two program timings were taken during phase 4a (1f2ac98 and the final tree), so a program's gain between them cannot be assigned to one pass.

## 2. The pipeline after the PR

### 2.1 Before and after

Before this PR, ctk-c compiled C to its own tree IR, `wtree` (WebAssembly expressed as trees), optimized it with tree passes, and wrote a Wasm binary; the native backends then decoded that binary into apps/wasm's SSA IR. After it, ctk-c lowers C to mid, mid's optimizer runs once, and two consumers read the result.

```mermaid
flowchart LR
  subgraph before["main (6ebc821)"]
    C1["C: typed AST"] --> WT["wtree<br/>fold · peep · cse · licm · sr · tre · inline<br/>goto: one dispatch loop"] --> WB["Wasm binary"] --> TR["decode · translate"] --> B1["x86-64 · AArch64 · RV32"]
  end
  subgraph after["PR #16"]
    C2["C: typed AST"] -->|"lower.ts<br/>SsaBuilder, facts"| M["mid<br/>goto = edge"]
    M -->|"optimizeMid<br/>simplify · inline · tre · gvn · licm · sr"| MO["optimized mid"]
    MO -->|"removeDeadFunctions"| MD["mid module"]
    MD -->|"legalizeMid"| B2["x86-64 · AArch64 · RV32"]
    MD -->|"structurizer"| W2["Wasm binary"]
  end
  style M fill:#eef
  style W2 fill:#efe
```

The C → Wasm → native round trip is gone from the native path: phase 3 hands the mid module to the backends directly (`compileMid`, `compileRv32Mid`). Wasm is now one more target, produced from mid by the structurizer of section 4.

### 2.2 The concepts, in dependency order

**SSA on blocks with parameters.** A function is a control-flow graph (CFG) of blocks. Each value is defined once. Where control merges, a block takes **parameters**, and every jump to it passes **arguments**; a block parameter is the toolkit's form of a phi. A variable that is live into a loop header and changed in the loop becomes a parameter of that header, so a header's parameters are the loop's carried state.

**mid.** The toolkit IR that apps/wasm used for Wasm, extracted into `packages/mid` in phase 1 and extended in phase 2. Every Wasm operation keeps its name and its exact evaluation function (`eval`), so the toolkit's interpreter can run any stage of the pipeline.

**Facts.** Optional attributes a front end asserts on operations: `nsw` (no signed wrap), `inbounds` (a pointer sum stays in its object), and others. The optimizer may rely on them. Dropping one is always correct, only slower.

**Poison and `UBError`.** mid's interpreter checks facts. An operation whose fact is violated evaluates to the sentinel POISON. When POISON reaches anything observable (an address, a stored value, a branch, a call, a return), the interpreter throws `UBError`. This is how undefined behaviour becomes visible (section 6).

**Legalization.** `legalizeMid` rewrites mid's own operations into the Wasm subset the backends select from: pointers become `i32`, frames become arithmetic on `__stack_pointer`, facts are dropped. The backends' pipelines after it are unchanged.

**The structurizer.** Wasm has no `goto`; its control flow is nested `block`, `loop` and `if` with branches to enclosing labels. The structurizer recovers that nesting from a CFG.

## 3. Phase 2a: mid's own operations and facts

Phase 2's first commit (fb54f9c, "mid 2a: …") was the one phase 3 was waiting for, so it came first and alone. It renamed the IR from `wasm` to `mid` (`Wasm` → `Mid`, `WasmIR` → `MidIR`), added a `ptr` type and the operations a C front end needs and Wasm cannot express, attached facts, and defined what a wrong fact does.

| operation | meaning |
|---|---|
| `ptr.add p, off {inbounds?, nuw?}` | address arithmetic; the base operand is known |
| `ptr.fromint`, `ptr.toint` | conversions; the identity at run time |
| `global.addr {sym, addr, size}` | a static object's address, with its size (for `inbounds` and alias analysis) |
| `func.addr {func, index}` | a function's identity and its table slot |
| `frame.enter`, `stack.slot fp {size, align}`, `frame.leave fp` | a function's frame on the shadow stack and the objects in it |

A `ptr` is the same JavaScript number as an `i32` at run time, so nothing that reads memory changed. It exists so that the type checker, alias analysis and `inbounds` can tell a base from an offset.

The poison rule had to hold for every operation, including those added later. Phase 2 did not edit each operation; after the IR is defined, one loop wraps every evaluation function and every terminator:

```ts
// packages/mid/src/ir.ts
// Poison (facts.ts) for every op: an op without an effect propagates it, an op with one throws UBError on it, and so
// does a terminator on its own operands (a branch condition, a switch value, a returned value). Edge arguments pass
// through: they are block parameters' operands, phis.
for (const [name, op] of Mid.ops) {
  const spec = op.spec as { eval?: any; control?: any; effect?: unknown; terminator?: boolean };
  if (spec.terminator && spec.control) {
    const c = spec.control;
    Mid.extend(name as any, {
      control: (own: unknown[], targets: unknown, ctx: unknown, v: unknown) => {
        for (let i = 0; i < own.length; i++) if (own[i] === POISON) ub(`${name}: operand ${i} is poison`);
        return c(own, targets, ctx, v);
      },
    });
  } else if (spec.eval && name !== 'select') Mid.extend(name as any, { eval: spec.effect ? strict(name, spec.eval) : propagating(spec.eval) });
}
```

The terminator wrapper exists for a specific reason, which the diary records: the toolkit's `br` treats any truthy value as true, so a POISON symbol reaching a branch condition would have branched silently.

`inbounds` needs to know which object an address points into, and pointers are plain numbers. The interpreter therefore keeps a table of the objects the program has made known: every `global.addr` (a static object, with the size the operation now carries) and every live `stack.slot`. A `ptr.add {inbounds}` whose base lies in a known object must produce an address in the same object or one past its end; a base in no known object, such as heap memory, is not checked. This table is the weak point of the scheme, and phase 3 found three ways it could be wrong (section 6.1).

The rest of 2a: `verifyMid` checks operand types, frame operations and parameter facts; `legalizeMid` lays out each frame once (slots by falling alignment, the size rounded to 16) and rewrites the mid-only operations; and the backends gained entry points that take a mid module instead of Wasm bytes. The spec suites, run on the interpreter with `verifyMid` on every module, passed at their full counts (v1 18,830, v2 52,811) in 5 seconds.

## 4. Phase 2b: the structurizer

### 4.1 The pipeline

The structurizer is a target of mid beside x86-64, AArch64 and RV32, in `apps/wasm/src/backend/wasm/`, one file per stage:

```
mid ──legalizeMid──► the Wasm subset ──prepare──► one entry, no unreachable blocks, results beside their call
    ──makeReducible──► splitCriticalEdges ──stackify──► the stack and tee values
    ──assignLocals──► locals, coalesced ──structure──► wtree ──emitTree──► instructions ──encode──► the binary
```

ctk-c's tree types (`wir.ts`, now `wtree.ts`), its tree emitter and its encoder moved into apps/wasm with `git mv`, because apps/wasm cannot import from apps/c. The encoder learned all of Wasm 2.0 (SIMD, every segment form) so that the spec suites could be round-tripped; its test checks `decode(encode(m)) = m` for all 877 v1 and 1,758 v2 spec modules the validator accepts.

### 4.2 Reducibility

A CFG is **reducible** when every cycle has a single entry, the loop header. Ramsey's algorithm (section 4.4) requires it. `makeReducible` finds irreducible regions by nested strongly connected components and repairs each in one of two ways. **Node splitting** copies the blocks one extra entry reaches before the kept entry, so each copy has one entry. A **regional dispatch** adds a new header that switches on a label to the original entries, which is the old scheme confined to one region. Both repair SSA with mid's `SsaBuilder` in an updater mode: every value the change defines twice, or that no longer dominates a use, is read again at its uses. The budget is 64 blocks and 2,000 values per split.

Wasm is always reducible, so the spec round trip never exercises this code. A random-CFG test does: it builds functions with 3 to 10 blocks of computation and decision blocks that jump to any block, runs them on mid's interpreter, emits, encodes, decodes and translates them, and runs them again. With 5,000 graphs: 3,369 reducible, 1,062 made reducible by splitting and 569 by dispatch, all computing the same results.

### 4.3 Stackify and the locals

Wasm is a stack machine. A value used once, right after its definition, can stay on the operand stack and needs no local. `stackify` implements LLVM's RegStackify walk: per block from the last value upward, a value with one use in the same block joins its user's expression tree if it can move down to the tree's start (pure values past anything, effectful values only past pure ones). It later gained LLVM's tee stackification: a value with several uses is computed inside the tree as `local.tee`, and its other uses read the local.

Every remaining value needs a local. Leaving SSA means each block parameter becomes a local and each edge with arguments a parallel copy. The design proposed reusing the backends' iterated register coalescing allocator (IRC, `backend/common/regalloc.ts`) with one register class per Wasm type and an unlimited number of colors, so that every copy whose two sides do not interfere is coalesced away. As written, a class's colors were its physical registers and the allocator built `new Set(cls.regs)` per node, which cannot express "unlimited". Phase 2 added `RegClass.unlimited`: K = ∞, so Briggs' and George's coalescing tests always pass, and colors are made on demand. A parallel copy goes through the stack: every source pushed, then every destination set, last first, which needs no scratch local.

### 4.4 Ramsey's structuring

Norman Ramsey's "Beyond Relooper" (ICFP 2022) structures a reducible CFG from its dominator tree and a reverse postorder. A block is a **merge node** if it has two or more forward incoming edges; a merge node gets a Wasm `block` that closes just before it, so forward branches to it are `br` outward. A loop header gets a `loop`, and its back edges are `br` to it. Any other block has one predecessor and is written in place. The implementation is three mutually recursive functions, two of which are short enough to show:

```ts
// apps/wasm/src/backend/wasm/structure.ts
const doTree = (x: AnyBlock, next: AnyBlock | null): Node[] => {
  const ys = labeledChildren(x);
  if (!headers.has(x)) return nodeWithin(x, ys, next);
  const l = nextLabel++;
  loopLabel.set(x, l);
  return [b.loop(...nodeWithin(x, ys, next), { label: l, type: '' })];
};
const nodeWithin = (x: AnyBlock, ys: AnyBlock[], next: AnyBlock | null): Node[] => {
  if (!ys.length) return [...code(x), ...terminator(x, next)];
  const [y, ...rest] = ys;
  const l = nextLabel++;
  blockLabel.set(y, l);
  return [b.blk(...nodeWithin(x, rest, y), { label: l, type: '' }), ...doTree(y, next)];
};
```

`labeledChildren(x)` are x's children in the dominator tree that need a label, sorted by reverse-postorder number, highest first, so that the `block` of the latest merge node is innermost. `terminator` is the third function, Ramsey's `doBranch`: a branch to a loop header or a merge node becomes a `br` to its label, a branch to any other block writes that block in place with `doTree`. `next` is the block the code falls into, which lets a forward `br` to it be left out. On a reducible CFG this copies no code and needs no label variable.

### 4.5 What the round trip broke, and the fixes

The round trip Wasm → mid → Wasm is the structurizer's gate: every module of the spec suites, every benchmark and every real-world program, re-run after the trip. The first run and the first timings found five problems.

- **47 failing v1 assertions** in `br_if`, `br_table` and `unwind`, such as `br_table:1264 assert_return: empty-value(0) = [0], expected [33]`. A `switch` with a single target (a `br_table` with no labels, passing a value) had its copies at the jump's end in the allocator's model, while the structurer wrote copies only for jumps and at the start of multi-target terminators' targets. Fixed by treating a one-target switch as a jump.
- **jacobi2d took 1,435 ms instead of 644 after the trip** (one untimed call on the laptop, a hint rather than a timing). Every loop's back edge came out as `if (cond) { br 1 } end`: the latch's edge passed loop-carried values, so critical-edge splitting gave it a block of its own; coalescing removed its copies, but Ramsey's algorithm still wrote the empty block in place inside an `if`. Re-translated, that block became the loop's latch, and the loop passes downstream (the unroller, the vectorizer) no longer recognized the loop. Fix: a **trampoline**, a block holding only a jump whose copies all coalesced away, is never written; a branch to it branches to its target's label.
- **The stencil's loads came out in locals**, because stackify let an effectful value move only past pure ones, so one load could not move past another. Loads may now pass each other when their traps are alike.
- **QuickJS could not be round-tripped at all**: `RangeError: Set maximum size exceeded` at `Round.addEdge` ← `combine` ← `coalesce`. IRC's `combine` keeps the merged node's edges; with unlimited classes every non-interfering move coalesces, and tens of thousands of merges grew the adjacency set past JavaScript's limit. The fix drops a merged node's adjacency entries and, for unlimited classes, keeps the node with more neighbours. After the first change alone `JS_CallInternal` took 93 s and 4 GB; after both, 9.4 s.
- **Two tee bugs**, found by the random-CFG test: every use of a tee value was first written as `local.tee(tree)`, recomputing it; then a use in an earlier operand of an ancestor in the tree was read before the tee had set the local (`seed 679`: `local.get 7 … local.tee 7`). The walk now passes the path from the tree's root.

After the fixes, jacobi2d's `bench_run` has 375 Wasm instructions against clang's 373, every back edge a `br_if`. On uu, clang's 13 kernels through our backend ran at a geometric mean of 1.142 as built and 1.131 round-tripped. Across all 57 real-world programs, the trip changed module size from 4,315,993 to 4,265,304 bytes, and it cut ctk-c's QuickJS locals from 13,199 to 5,384.

### 4.6 What phase 2 learned about the dispatch before phase 3 existed

Phase 2 also answered a question phase 3 depended on: would removing the dispatch actually remove the spills, or would the structurizer or the backend lose the gain? It could not yet compile C to mid, so it simulated phase 3's output. In ctk-c's module, the dispatch is a state variable set to a constant before each jump to the loop head. The **thread** variant takes the round trip and redirects every edge that sets the state to a constant straight to the case that constant selects, which is what lowering `goto` to an edge produces.

| function | variant | live at a loop header (max) | RV32 bytes | RV32 spilled values |
|---|---|--:|--:|--:|
| luaV_execute | ctk-c (main) | 53 | 80,836 | 908 |
| | round trip, dispatch kept | 47 | 80,832 | 929 |
| | **thread** | **42** | **34,244** | **433** |
| | clang | 14 | 41,812 | 88 |
| sqlite3VdbeExec | ctk-c (main) | 106 | 200,228 | 3,447 |
| | round trip, dispatch kept | 98 | 199,704 | 3,439 |
| | **thread** | **26** | **83,144** | **321** |
| | clang | 36 | 129,780 | 79 |

The round trip alone changes nothing, because the dispatch is in the CFG; threading it away halves the code. Timed on uu, the threaded Lua was faster than ctk-c's on three of four scripts (fib.lua 0.347 s against 0.379, spectral.lua 0.472 against 0.501, strings.lua 0.226 against 0.249) and equal on tables.lua. The 42 values still live in `luaV_execute` were explained only in phase 3 (section 6.4).

## 5. Phase 3: C straight to mid

### 5.1 The lowering

`apps/c/src/lower.ts` (2,326 lines) lowers ctk-c's typed AST to mid through phase 1's `SsaBuilder`, Braun et al.'s SSA construction: the front end numbers its variables, writes and reads them per block, and receives SSA values and block parameters without ever building a phi. Storage follows one rule. A scalar local whose address is never taken, and that is not volatile, is an SSA variable. Everything else (address-taken locals, structs, arrays, compound literals, copies the ABI makes) is a `stack.slot` in the function's frame.

Control flow is blocks. A label is a block, so the whole lowering of `goto` is one line:

```ts
// apps/c/src/lower.ts, FuncLower.stmt
case 'goto':
  if (this.open) this.jump(this.labelBlock(s.name));
  return;
```

Loops are rotated (the test at the bottom, a copy guarding the entry), a dense `switch` is one mid `switch`, and `&&`, `||` and `?:` produce a block whose parameter is the value. setjmp and longjmp keep CTK-011's scheme of unwinding by returning ([[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive|C part 3]]), written in ordinary mid operations: an activation token, a test of a global after every call that may unwind, and a landing pad that switches to the setjmp site's continuation. Nothing in mid needs to know that a call may unwind.

The facts follow C's rules: `nsw` on signed `+`, `-`, `*`, unary minus and `++`/`--` unless `-fwrapv`; not on `<<`, because GCC, the reference of every gate, defines signed left shifts beyond what C does; `inbounds` on pointer arithmetic and member or element addresses unless `-fwrapv-pointer`; `exact` on the division of a pointer difference by the element size; `volatile` on every access to a volatile object; `noalias` on a `restrict` parameter. Semantic analysis had dropped qualifiers until then; phase 3 made `volatile` and `restrict` part of `CType` as interned copies, so every identity test on unqualified types still works.

### 5.2 The engines, and the deletion

apps/wasm's interpreter already was "mid's own eval": `instantiate({ module, ir, features })` builds a runtime from a module description and a mid module. ctk-c's three engines therefore run the lowered program directly: the interpreter instantiates it, the native engine hands it to `compileMid`, the RV32 emulator to `compileRv32Mid`. For the real-world harness, which interprets in child processes, packages/mid gained a text format (`ctk-mid/1`): 6 ms to write and 20 ms to read for a hosted program, against 226 ms to compile it.

Then the old path went, with no flag keeping it alive (the user's end-results rule: "we care about end results, not correctness or performance at each step"). Deleted outright: `codegen.ts` (2,176 lines, with the basic-block scheme), the tree passes `opt.ts`, `cse.ts`, `licm.ts`, `sr.ts`, `tre.ts`, `inline.ts`, the tree emitter's remnant and `wat.ts`, and the rule checker and its tests: 5,268 lines. apps/c's 167 tests passed on the first full run in both modes; tests that inspected the tree IR were rewritten to read mid, and the diary notes that no expected program output had to change.

### 5.3 The shapes the backends expect

The AArch64 suite's benchmark check, not a timing but a run of every build, showed ctk-c's kernels far behind clang's modules through the same backend: matmul 3,020 ms against 777, jacobi2d 4,833 against 867. Two causes were the lowering's output shape, not missing optimizations. Constant expressions were computed at run time (`i32.sub 512, 1, nsw=true` before every inner loop), because the tree path's folding had gone with it. And every loop was two blocks, a body that jumped to a step-and-test block, while packages/mid's unroller and vectorizer take only counted loops of one block, the shape Wasm's translation produces. The lowering now folds arithmetic constant expressions and merges a block into its single predecessor.

Folding moved semantics into the front end, and two disagreements followed, both found by checking constant evaluation against the code: `(int)2147483648.0f` must saturate to 2147483647 as the code's `trunc_sat` does, where sema's constant evaluation had wrapped it (torture's 20031003-1 aborted on all three engines); and a 64-bit integer constant converted to `float` went through a `double`, rounding twice (2^60 + 2^36 + 1 became 2^60 instead of gcc's 2^60 + 2^37). The diary's lesson is general: once a front end folds constants, a differential test of a constant against a volatile operand finds where the two evaluators differ.

## 6. Phase 3: what the facts found

### 6.1 False alarms first

The first run after lowering to mid's own operations with facts: 168 tests, 159 passed, 9 failed. One was a test of wrapping (`int a = 2147483647; a + 1 < 0`) that now stopped with `UBError: ret: operand 0 is poison`, which is correct: it is undefined behaviour in C. The other eight were false alarms in programs without undefined behaviour, and a throwaway wrapper around `ptr.add`'s evaluation that logged where POISON was made found three causes, all in the object table of section 3.

1. **Adjacent static objects.** `POISON from ptr.add p=1040 off=1`: `p` was one past the end of a known object and also the start of a string the function had never named with `global.addr`. Without provenance an address at a boundary is ambiguous. Fix: one byte between static objects.
2. **A stale stack slot.** `POISON from ptr.add p=68720 off=17 … printf.c:36:7 o->b[o->n++] = c;`: the slots of a returned frame (`expm1`'s) were still in the table when `__ctk_format` took 144 bytes over them; the table stopped being sorted, and the binary search found the stale slot. Fix in `facts.ts`: prune every object starting below the new slot's end, not its start.
3. **alloca.** Its block started where the callee's slots end. Fix: 16 bytes of distance on both sides.

### 6.2 Real undefined behaviour

With the false alarms gone, GCC's torture suite on the interpreter dropped from 1,455 to 1,448: seven tests raise `UBError`. The phase 3 agent confirmed each against gcc's UndefinedBehaviorSanitizer where it can see the problem:

| test | what the interpreter reports | independent evidence |
|---|---|---|
| arith-rand, arith-rand-ll | `i32.sub 0, -2147483648 nsw` | UBSan: "negation of -2147483648 cannot be represented in type 'int'" (line 86) |
| loop-3b | `i32.mul 1073741820, 4 nsw` | UBSan: "signed integer overflow: 1073741820 * 4 cannot be represented in type 'int'" |
| 20030316-1 | `i32.add 1073741824, 1073741824 nsw` | `long` is 32 bits on wasm32; the same sum in 32 bits under UBSan overflows |
| 920922-1 | `ptr.add` 512 bytes past `&x + 1` | C11 6.5.6p8; UBSan does not check object bounds |
| ptr-arith-1 | `ptr.add 1101, 14` (`&s[14]` of a 13-byte literal) | C11 6.5.6p8 |
| return-addr | `ptr.add …, -1` | the test's own comment: "The expressions are undefined" |

The agent tried to lower the gate's threshold to 1,447 with these reasons in a comment; the permission classifier refused it as "Undermining Oversight", and the diary agrees: a gate's threshold is the coordinator's decision. The user decided on a **known-UB list**: each listed test, with its evidence, counts on the interpreter only when it raises `UBError`; an entry that stops raising it is reported as stale and fails the gate. The counts stay at 1,455 on every engine.

The real-world ladder on the interpreter found the same class of problem in two benchmark suites. CoreMark's `core_state.c:73` steps a pointer past the end of its 2,000-byte block (`p+=step` with `while (p < (memblock+blksize))`), and Embench's random-number helper (`support/beebsc.c:43`) overflows `long` arithmetic, which is 32 bits on wasm32. The user's decision: **the ladder compiles the programs as their authors intend.** Embench is compiled with `-fwrapv`. CoreMark gets a new flag, `-fwrapv-pointer`, gcc's option for wrapping pointer arithmetic, under which ctk-c emits no `inbounds` (clang-18 rejects the flag, `error: unknown argument: '-fwrapv-pointer'`, so it maps to nothing for the reference build). huffbench needed `-fwrapv-pointer` too: its `heap_adjust` points 4 bytes before `size_t heap[256]`. That last case is a deviation from the decision's letter ("Embench: -fwrapv"), which the diary flags for the coordinator.

The point of all this is not the seven tests. A front end that asserts facts gives an optimizer licence to exploit them, and before phase 4a no pass did. The interpreter's check turned that future risk into a list of programs with evidence, before the first optimization ran.

### 6.3 Csmith, and `#pragma pack`

Csmith generates random C programs free of undefined behaviour by construction; the campaign compares ctk-c's output with gcc's. A `UBError` on a Csmith program would expose a wrong fact in the lowering. Phase 3's first 208 verdicts had one difference, seed 30131, and it was not a fact: ctk-c ignored `#pragma pack`, and main's ctk-c had the same bug. Reduced by hand to `#pragma pack(1) struct S2 { int16_t f0; volatile int64_t f1; };`, where gcc lays out `sizeof 10, offsetof(f1) 2` and ctk-c laid out `16 8`. The preprocessor now tracks pack state and stamps every token with it. After the fix: 650 generated, 536 agreed, 0 differed, 0 `UBError`.

### 6.4 The declaration that carried values around loops

At db09b12, before the fix this section describes, `luaV_execute` on RV32 was 33,580 bytes, already smaller than clang's, but its outer loop head still had 59 live parameters against clang's 4. At mid level that head had 30 parameters, none redundant, fed by `f64.load`, `f64.convert_i64_s` and `f64.const`, 29 of each. The source was Lua's arithmetic macros, which declare variables in the loop body and assign them on one path only:

```c
lua_Number n1; lua_Number n2;
if (tonumberns(v1, n1) && tonumberns(v2, n2)) { … }
```

The lowering wrote nothing at a declaration without an initializer. On the path that did not assign `n1`, the SSA builder's lookup therefore went back through the loop head and found the previous iteration's value, and every such variable became a parameter of the loop head. C11 6.2.4p6 says the value "becomes indeterminate each time the declaration is reached", so the lowering may define it, and now does:

```ts
// apps/c/src/lower.ts, FuncLower.decl
if (!s.init) {
  // C11 6.2.4p6: without an initializer the value "becomes indeterminate each time the declaration is reached". A
  // variable in SSA gets a zero there; otherwise a read on a path that never assigned it would find the value of
  // the loop's previous iteration, and the variable would become a parameter of every loop head around it
  if (st?.k === 'var') {
    this.ensureOpen();
    this.writeVar(st.x, this.zero(wt(sym.type)));
  }
  return;
}
```

Ten lines. The biggest loop head went from 32 parameters to 3, `luaV_execute` from 33,580 bytes to 28,444, and its spills and reloads from 547 / 1,253 to 56 / 174. The diary adds that main's tree code generator had the same shape, since a Wasm local also keeps its value around a loop: CTK-014's 73 parameters at `luaV_execute`'s head had this as one cause, next to the dispatch.

### 6.5 Why phase 3 alone was slower

Phase 3 ended with the kernels at 1.613 and the programs at 2.051. Phase 4a's first step found the reason: ctk-c's pipeline after phase 3 was "`lower` and nothing after it". The x86-64 and AArch64 pipelines (`compileMid`: legalize, hoist, vectorize, unroll, select) had no inliner, no folding, no common-subexpression elimination and no loop-invariant code motion. mid's inliner existed but ran only in the RV32 pipeline. chacha20's inner function called `rotl` 32 times (4.54× clang); sha256 was at 3.02×. Every pass of phase 4a was therefore new work, and the cheapest large win was to run an inliner and a simplifier in ctk-c's own pipeline, where they serve every target and the Wasm output.

## 7. Phase 4a: an optimizer on mid

### 7.1 The pipeline

`optimizeMid` runs once per program, after lowering and before any target:

```ts
// packages/mid/src/opt/pipeline.ts
export function optimizeMid(ir: ModuleOf<MidIR>, opts: OptOptions = {}): void {
  const skip = new Set(opts.skip ?? []);
  const [lo, hi] = opts.functions ?? [0, Infinity];
  const simplify = (f: AnyFn) => !skip.has('simplify') && simplifyFunction(f, opts);
  const after = (f: AnyFn) => {
    simplify(f);
    if (!skip.has('tre') && treFunction(f)) simplify(f);
  };
  if (skip.has('inline')) for (const f of ir.fns as AnyFn[]) after(f);
  else inlineCalls(ir, { selfLevels: 0, maxCallee: OPT_MAX_CALLEE, after: f => after(f as AnyFn) });
  (ir.fns as AnyFn[]).forEach((f, i) => {
    if (i < lo || i >= hi) return;
    if (!skip.has('gvn')) gvnFunction(f);
    if (!skip.has('licm') && licmFunction(f, opts) && !skip.has('gvn')) gvnFunction(f);
    if (!skip.has('sr') && srFunction(f, opts) && !skip.has('gvn')) gvnFunction(f);
    simplify(f);
  });
}
```

The inliner visits functions callees first, over the strongly connected components of the call graph, and runs `after` (simplification, then tail-recursion elimination) on each function once its calls are inlined, before its size is measured for its own callers. A callee is inlined when it has at most 40 values after simplification. `skip` and `functions` are bisection switches; section 9.1 shows why they exist.

| pass | file | what it does |
|---|---|---|
| simplify | `simplify.ts` (584 lines) | folding by each op's `eval` (POISON and traps left for run time), identities, reassociation, rotates, `ptr.add` constants into access offsets, four byte loads as one word load, small constant-size copies as loads and stores, branches on constants, diamonds of at most 4 pure values a side as `select`, CFG cleanup, dead code |
| inline | `inline.ts` | small non-recursive callees, callees first |
| tre | `tre.ts` | self tail calls, and `X + f(args)` with an accumulator, as loops; the first iteration peeled for functions of at most 48 values |
| gvn | `gvn.ts` | dominator-scoped value numbering; loads by address, checked against alias analysis; store-to-load forwarding, narrow stores included; global reads by generation |
| licm | `licm.ts`, `alias.ts` | pure values and safe loads to loop preheaders |
| sr | `sr.ts` | an address `X + (i << k)` of an induction variable walked as a pointer, only where the loop reads `i` nowhere else |
| dead functions | `dead.ts` | functions nothing reaches after inlining, removed and everything renumbered |

Facts constrain the passes as well as helping them. A value a rule creates carries a fact only where the rule shows it holds. When GVN replaces one value by an equal one, the survivor keeps only the facts both had (LLVM's `andIRFlags`), because an `nsw` add standing in for a plain one would extend the assertion to uses that never made it. Unused loads are removed only under `OptOptions.memoryUB`, which ctk-c sets and a Wasm front end must not: in Wasm an out-of-bounds load is a defined trap, while in C it is undefined.

### 7.2 Tuning against main, instruction by instruction

After the first timing (k1: 1.279 against main's 1.209), the agent compared ctk-c's x86-64 code with main's kernel by kernel (`scripts/17-ctkc-asm.ts FILE NAME` prints one function). Each remaining gap had a specific instruction-level cause:

| kernel | ctk-c on mid | main | change |
|---|---|---|---|
| fib | the same loop | main's tree TRE ran the first iteration before the loop | TRE peels the first iteration (360f008) |
| sieve | `lea ecx, [rax + 1024]` then `[r15 + rcx]` | `mov BYTE PTR [r15 + rax + 1024]` | `legalizeMid` puts a static object's address into the access offset: `inbounds` keeps x in 0..size, so x + addr cannot wrap |
| sha256 | `rdi + (4i − 60)` computed per access | `(rdi + 4i) − 60` once for four accesses | simplify splits a constant off an index; the outer sum is `nuw` when the original was `inbounds` and 0 < c ≤ 1024 (no object lies below `DATA_BASE`) |
| quicksort | median of three as six branches | five `cmov` | if-conversion of small diamonds; strength reduction of the partition scans (1f2ac98) |
| matmul | 10 instructions per element | 9 | `legalizeMid` shares a folded address sum per block (8f9239e), so `C[i][j] +=` computes the address once |

The sha256 change shows how a fact pays for itself. The address `p + (x + c)` cannot simply become `(p + x) + c` with `c` folded into the access's offset, because a load's offset is added without wrapping and the intermediate sum `p + x` might lie below zero. `inbounds` on the original says the final address is inside an object, and the layout says every object lies at 1024 or above, so `p + x`, which is the final address minus a `c` of at most 1024, cannot wrap. After the change, sha256's schedule loop is main's instruction for instruction.

### 7.3 Two passes that made programs slower

The first real-world timing (p1, 1f2ac98) gave 1.728, already ahead of main's 1.922, but two programs were more than 10 % behind main, and both were caused by this phase's own passes.

**aha-mont64** went to 1.23 against main's 0.73. Its `modul64` contains `if ((x | t) >= z) { x -= z; y++; }` inside a loop. If-conversion had turned it into two `cmov` instructions on a `setcc`: a chain of data dependences through every iteration, in place of a branch the processor predicts. simplify no longer if-converts where the selected value goes back round a loop:

```ts
// packages/mid/src/opt/simplify.ts
/**
 * Whether a join's parameters that would be selects (`which`) go round a loop: J passes one on an edge back to a block
 * laid out before it (the CFG cleanup lays blocks out in reverse postorder, so that is a back edge). A select there is
 * on the loop's chain of dependences, where a branch the processor predicts costs nothing (aha-mont64's modul64,
 * `if ((x | t) >= z) { x -= z; y++; }`, ran 1.9 times slower as cmov); LLVM's x86 backend turns such cmovs back into
 * branches for the same reason.
 */
function carried(J: AnyBlock, which: boolean[]): boolean {
  const ps = (J.params as V[]).filter((_, i) => which[i]);
  if (!ps.length) return false;
  const blocks = J.fn.blocks as AnyBlock[];
  const at = blocks.indexOf(J);
  return edgesOf(J.terminator as V).some(e => blocks.indexOf(e.block) <= at && e.args.some(x => ps.includes(x)));
}
```

aha-mont64 ended at 0.60, faster than clang's native code. The rule has a cost the diary names: huffbench went from 1.24 at 1f2ac98 to 1.49 at the final tree, still ahead of main's 1.87, and the loop-carried rule is the likeliest cause. It was not chased.

**statemate** went to 2.02 against 1.58: its `FH_DU` loaded each global's address into a register per access (`mov eax, 1360` then `[r15 + rax]`) and spilled. `legalizeMid` now gives an access at a static address the address 0 (one per block) and the object's address in its offset, and GVN keys loads by address alone and checks the writes since against alias analysis, so a load survives stores to other objects. Narrow stores forward their value too (statemate stores a flag byte and tests it at once). Stack accesses in statemate's assembly went from 164 to 41, and the program ended at 1.30.

## 8. Phase 4a: the last gap was an address

### 8.1 The experiment

At k3 (b78acc7) ctk-c reached main's geometric mean for the first time, 1.185 against 1.188, but sieve stayed at 2.30 against main's 1.61. Comparing the two `.s` files showed the same instructions: the only difference was layout. In ctk-c's output, `mix32`, a static helper every call of which had been inlined, still came first, and the kernel after it. The agent built three variants and timed them together on uu: main's `sieve.so`, ctk-c's, and ctk-c's assembly with the sieve function moved first (`various/mid4-experiments/sieve-ctkc-reordered.s`), all assembled and linked the way `tools/bench` does.

![sieve: clang 268 ms, main's ctk-c 411 ms, ctk-c before e3ab251 590 ms, and the same assembly with the kernel moved first 412 ms](_assets/ctk-mid-sieve-layout.png)

The same instructions ran in 590 ms at one address and 412 ms at another, a factor of 1.43. The diary's conclusion is that the x86-64 emitter aligns functions but not loop headers, so a loop's position relative to the processor's fetch boundaries depends on whatever precedes it.

### 8.2 The fix that belonged to 4a

Aligning loop headers is the backend's job, phase 4b. But a function that nothing calls should not be emitted at all, and main never emitted one: its tree inliner ran before lowering decided which functions to emit. On mid the inliner runs after lowering, which had already emitted them. `removeDeadFunctions` restores main's behaviour:

```ts
// packages/mid/src/opt/dead.ts (abridged)
const work: number[] = [
  ...module.exports.filter(e => e.kind === 'func').map(e => e.index),
  ...exprs.flatMap(x => x.filter(i => i.op === 'ref.func').map(i => i.x!)),
  ...(module.start !== null ? [module.start] : []),
];
const live = new Set<number>();
while (work.length) {
  const i = work.pop()!;
  if (live.has(i)) continue;
  live.add(i);
  for (const v of (fns.get(i)?.values() ?? []) as Iterable<V>) if (REFS.has(v.kind)) work.push(v.attrs.func);
}
```

The roots are the exported functions, the functions named by `ref.func` in table segments and constant expressions, and the start function; a function is live when a root or a live function calls it or takes its address. The tricky part is not the marking but the renumbering: function indices live in five places outside the IR's calls (the module description, the IR's metadata, each function's `meta.index`, which the x86-64 backend matches on, `func.addr`'s attributes, and the name section).

sieve went from 2.15 (k4) to 1.57 (k6) with no change to its code, and the geometric mean met main's: 1.181 and 1.181.

### 8.3 What the PR leaves for 4b

Two kernels remain behind main, and the diary names the cause of each. quicksort (1.07 against 0.98): `(j - 1) + 1` folds to the loop's previous `j`, so both are live at the exit and the back edge copies; and main walked the partition's pointers across the outer loop. fib (1.24 against 1.17): the prologue runs on the leaf path. Both, and loop alignment, are listed as phase 4b, together with a register allocator that coalesces a loop parameter with its next value.

## 9. What failed, and how each was found

### 9.1 GVN merged two reads of the stack pointer (QuickJS)

The coordinator's validation run of the native-only gate (section 10) found QuickJS natively at 3 of 8 on both ladders: `hello`, `test_language`, `test_builtin` and `test_std_wasi` ended in `wasm trap: out of bounds memory access`, `test_bigint` in an assert with a wrong value. The reference build passed 8 of 8, and phase 3's ladder had passed natively too, so the cause was phase 4a's optimizer, whose native ladder had not been run.

The bisection went first by pass (without GVN and LICM 8/8; without LICM 3/8; without GVN 8/8), then by function, with GVN enabled only on a prefix of the module's functions (script 19):

```
0-2000: | QuickJS | 2026-06-04 | 1 | 3/8 (4 trap, 1 engine error) |
0-1000: | QuickJS | 2026-06-04 | 1 | 3/8 (4 trap, 1 engine error) |
0-500: | QuickJS | 2026-06-04 | 1 | 8/8 |
…
0-652: | QuickJS | 2026-06-04 | 1 | 8/8 |
0-654: | QuickJS | 2026-06-04 | 1 | 3/8 (4 trap, 1 engine error) |
0-653: | QuickJS | 2026-06-04 | 1 | 3/8 (4 trap, 1 engine error) |
first failing prefix: 0-653 (function index 652)
only 652: | QuickJS | 2026-06-04 | 1 | 3/8 (4 trap, 1 engine error) |
```

Function 652 is `js_call_c_function`: 280 values, 12 slots, and an `alloca` at quickjs.c:17620. ctk-c's lowering reads the stack pointer (`global.get 0`) at the entry, to restore it after `alloca`, and again for `alloca` itself, after the frame's slots. GVN numbered `global.get` by a generation that only `global.set` and calls advanced. But `stack.slot` moves the stack pointer: mid's interpreter allocates below it, and `legalizeMid`'s frame does the same. GVN merged the two reads, and `alloca`'s block landed on the frame's own slots. The fix (4fc1303) is one predicate:

```ts
// packages/mid/src/opt/gvn.ts
/** whether v may write a global (and so starts a new generation of global reads): the frame's ops move the stack pointer */
const writesGlobal = (v: V): boolean =>
  v.kind === 'global.set' || v.spec.effect === 'call' || v.kind === 'stack.slot' || v.kind === 'frame.enter' || v.kind === 'frame.leave';
```

The reduced test reads the stack pointer before the frame, after a slot, and after `frame.leave`, and requires three `global.get`s to survive; before the fix it failed with `actual: [ 0 ], expected: [ 16 ]`. Csmith had not caught the bug because Csmith programs never call `alloca`. The diary's lesson is about the IR, not the pass: in mid, the frame's operations change a global without saying so in their effect, so any pass that reasons about global reads must treat them as writes. The bisection switches became permanent options (`OptOptions.skip`, `OptOptions.functions`). ctk-c first read them from the environment variables `CTK_OPT_SKIP` and `CTK_OPT_FUNCS` inside the compiler; since the review commit of section 9.6 they are compile options, and only the node entry points (the CLI, the real-world harness, the corpus runner) turn the variables into them.

### 9.2 The inliner laid out blocks in an order a later copy could not follow

The first native-only baseline gate (4fc1303) failed on one apps/wasm test, on uu and on bling: `spec through rv32 legalization: v1 endianness`, with `%3 (i32.add) belongs to another function, i32_store_little`. The rewrite of `inline.ts` in ccfc3e7 made every copy of a function's calls before wiring any, each placed after its call's block, so the second call's copy ended up before the first call's continuation, which defines the second call's argument. The result was valid SSA. But copying that function again, into a third function, walked `fn.blocks` in layout order and took the argument before its definition. Main had always copied from the translator's original bodies, which were in dominance order. The fix snapshots a function's reachable blocks in reverse postorder and lays out an inlined function the same way:

```ts
// packages/mid/src/opt/inline.ts
const snapshot = (f: Fn<any>): Body => {
  const blocks = tk.std.depthFirst(f).rpo as AnyBlock[];
  return { blocks, values: new Map(blocks.map(b => [b, [...(b.values() as V[])]])) };
};
```

Phase 3 had met the same assumption from the other side: the RV32 inliner crashed with `TkError: %15 (i32.add) belongs to another function, main` because the lowering emitted blocks in creation order, and the lowering now orders every function's blocks in reverse postorder. Every copy in the optimizer (inlining, TRE's peel) now walks reverse postorder.

### 9.3 TRE added the first argument on every iteration

apps/c's `passes.c` program printed `tri(1000) = 1000000`, expected 500500. TRE turns `return n + tri(n - 1)` into a loop with an accumulator. Its term X of `X + f(args)` was the function's parameter itself; replacing the parameters' uses by the loop header's parameters did not update the JavaScript reference the call site held, so every iteration added the first `n`. Fixed in 360f008, and the TRE test gained `tri`; the diary records checking that the test fails without the fix.

### 9.4 Tests that fail when the pass is broken

Each of packages/mid's optimizer tests (41 tests in the package at the end) checks that the transformation happens, that it does not happen where it would be wrong, and that the interpreter computes the same outcomes before and after. 150 random functions go through the whole of `optimizeMid` with a `UBError` check. The agent then broke passes on purpose to see the tests fail: rotates made `rotr` failed 2 tests; GVN's loads keyed without their generation at first failed **none**, so the GVN test now stores to the address it loads and the random functions store between two loads of a cell, after which 2 fail.

### 9.5 Smaller failures

- **A gate that ran only the tests.** The first gate on e3ab251 failed in 4 s: `test/compile.test.ts(331,53): error TS2345: Argument of type 'string' is not assignable to parameter of type 'OpNames<…>'`. The agent had run the tests, not the type checker. Fixed in 3e6de43, the run kept as `gate-e3ab251-fail.out`.
- **A gate count that had to go down.** The baseline gate failed `test/apps/c/checks-off on uu: 173 passed, expected at least 248`: phase 3 deleted `rules.test.ts` (75 tests of the tree passes' rewrite rules) with the code it tested. The minimum is now 173.
- **A crash of the coordinator's session** stopped both phase agents mid-run on 6 December. The uu jobs survived, but the ones that streamed output through ssh lost their logs, and a Csmith job died with its connection after 225 verdicts. Every long job since runs detached (`setsid nohup`, output to files), which AGENTS.md now requires.
- **A process that killed itself.** `pkill -u $USER -f "mid-p3.*--test-concurrency=4"`, run inside a command whose own command line matched the pattern, killed that command (`failed with exit code 144`).

### 9.6 After the gated head: the review's findings (3a300aa)

The automated review of PR #16 found three more problems after the gate had passed on f82cfaf. The fix commit, 3a300aa, adds a test for each that failed before it.

- **GVN merged a signed and an unsigned SIMD load of one address.** The key of a load was its kind, address and offset; two `v128.load_extend` loads (i16x8) that differ only in signedness were one value, so lane 0 of a 0xff byte read −1 for both instead of −1 and 255. A load's key now includes every attribute that changes what it reads.
- **simplify shifted a constant the wrong way for a negative count.** `(x + a) << k` moved the constant outward as `a << (k % bits)`, and BigInt's remainder of a negative `k` is negative. The count is now `k & (bits − 1)`, as Wasm masks it.
- **The compiler read `process.env`**, so the node-free API threw "process is not defined" in a browser. The bisection settings became compile options (section 9.1).

packages/mid's test minimum rose from 41 to 43 and apps/c's from 173 to 174. The commit postdates the full gate run quoted in section 1.4. It was gated on its own with the affected tier, which here reaches every workspace but apps/typed, apps/query and apps/tensor: `gate affected --base f82cfaf: PASS: 30 jobs on uu, bling, 78 records, 433654 passed, 9314 skipped; 5 min 12 s; tree cc6e3bcd1a52 (HEAD 3a300aa)`.

## 10. The gate: native only by default

While phase 4a was running, the user asked why a full gate's real-world ladders took 35 minutes, and decided: "skip the rv32 emulator and interpreter unless explicitly requested", then "native only by default". The coordinator made the change in 512c33e, which this PR carries. Every gate suite now names its engine; suites on the interpreter or the RV32 emulator run only with `--engines interp,rv32emu` or their exact name; the real-world ladders are split into one suite per project and engine. The interpreter's and the emulator's runs had been 35 of a full gate's roughly 45 minutes. The native ladders took 3 min 39 s in the validation run, and that same run found the QuickJS miscompile of section 9.1.

The change has a cost the coordinator's diary names: undefined behaviour is no longer detected by default, because `UBError` exists only on the interpreter, and RV32 code is no longer run before it reaches the board. The torture known-UB list and the real-world UB classification remain, but they run only when asked for.

Phase 4a's first act was porting phases 2 and 3's gate additions into `tools/gate/suites.ts`, the TypeScript gate runner that had merged as PR #15 ([[PROJECT REPORT - compiler-toolkit - One Gate for Three Machines - Missing Results Fail, 26 of 26 Counts Equal, 14 Faults Caught, the Real-World Ladder as 28 Records and Full Checks in 10 to 15 Minutes - A Technical Deep Dive|the gate report]]): the round-trip spec engines (`spec/rt-native` on x86-64 and AArch64), the `-rt` benchmark builds, the round-tripped real-world ladder, torture's known-UB counting and c-testsuite's raised minimums (217 / 218 / 218). The full native gate passed on 1f2ac98, b78acc7, 7fae091, 8f9239e, 3e6de43 and the PR's head, in 5 to 9 minutes each; it failed once, on e3ab251, for a type error (section 9.5).

## Open questions

- **Should the default gate include one interpreter leg?** Native only made the gate several times faster, but the interpreter is the only engine that checks facts, and phase 4a's optimizer is the first code that exploits them.
- **How much of the program gain is which pass?** Only two program timings bracket the optimizer's commits; wikisort's drop from 11.68 to 3.98 between them coincides with copy expansion (7fae091), which CTK-014 measured as wikisort's main cost, but no run isolates it.
- **Is the loop-carried select rule right?** It fixed aha-mont64 and may have cost huffbench 20 %.
- **Does the object table need provenance?** Adjacency between objects caused the first false `UBError`; the diary suggests a symbol table in `ModuleMeta` so the interpreter knows every static object, not only those a `global.addr` named.

## Near-term next steps

- **Phase 4b, the backends:** loop-header alignment in the x86-64 emitter (sieve's 1.43×), cmov conditions, spills in large inlined functions, shrink-wrapping (fib's prologue on the leaf path), coalescing a loop parameter with its next value (quicksort's back-edge copy), rematerializing frame-slot addresses (67 of the 89 values live through `sqlite3VdbeExec`'s busiest head are such addresses), and moving the backends to `packages/backend`.
- **The next PR:** CTK-018 (ctk-c compiles wasi-libc and musl) and CTK-019 (Doom, playable in the browser, natively and on the PicoCalc), finished on branches built on this one.
- **Phase 6:** Typed onto mid, deleting its own RV32 backend.

## Key points

- Lowering `goto` to an edge, the change CTK-014's measurements called for, made `luaV_execute` and `sqlite3VdbeExec` smaller on RV32 than clang's code through the same backend; it needed one more fix in the lowering (a declaration defines its variable) to remove the last carried values.
- A shared IR without an optimizer is slower than a specialized compiler with one: phase 3 alone made ctk-c 37 % slower than main on the kernels. Phase 4a's passes, written once on mid, brought the kernels level with main and the programs to 1.526 against main's 1.922.
- Facts checked by an interpreter turned undefined behaviour in GCC's torture suite, CoreMark and Embench into evidence and decisions before any optimizer could miscompile it.
- The two hardest bugs of phase 4a were assumptions about the IR, not about a pass: the frame's operations write the stack pointer without saying so, and block layout is not dominance order.
- The same instructions ran 1.43 times slower at a different address; the last gap in sieve was fixed by not emitting a dead function, and can be fixed generally only in the backend.
- The native-only gate found the QuickJS miscompile minutes after it was introduced, and it is also what stopped checking facts by default.

## Inconsistencies in the sources

- **sieve's layout factor.** The diary (Step 6), `dead.ts`'s header and the PR body say 1.45×. The experiment's record (`various/mid4-experiments/sieve-layout.md`) gives 590 ms against 412 ms, which is 1.43×; against main's 411 ms, 1.44×. This report uses the record.
- **main's program figure.** Phase 3's diary (Step 13) and phase 4a's brief give main as 1.912; the only record of main's programs in the ticket (`various/mid4-baselines/mid4-main-programs.md`, 6ebc821) gives 1.922, which this report uses.
- **Lines deleted.** The PR body says the deletion is "5,663 lines in all". The files deleted outright total 5,268 lines; the difference is `wir.ts` and `encode.ts` (395 lines), which phase 2 moved into apps/wasm rather than deleted.
- **The RV32 size of `luaV_execute` on mid.** 28,444 bytes was measured on the laptop after the declaration fix; the uu measurement, before it, was 33,580. Both are in phase 3's diary (Step 12).

## Project files

- Ticket: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/06/CTK-015--a-shared-mid-level-ir-front-ends-lower-to-ssa-one-optimizer-wasm-and-native-code-as-targets/` (on `ctk-015/p4a-passes`): `design-doc/01-the-mid-ir-…md`; diaries `log/03-diary-phase2-structurizer.md`, `log/04-diary-phase3-c-to-mid.md`, `log/06-diary-phase4a-passes.md`; records `various/mid3-final-timing/`, `various/mid4-timing/`, `various/mid4-baselines/`, `various/mid4-csmith/`, `various/mid4-experiments/`.
- mid: `packages/mid/src/ir.ts`, `facts.ts`, `verify.ts`, `legalize.ts`, `serial.ts`; the optimizer `packages/mid/src/opt/{pipeline,simplify,inline,tre,gvn,alias,licm,sr,dead,util}.ts`; tests `packages/mid/test/{mid,opt,frames,serial,ssa}.test.ts`.
- The structurizer: `apps/wasm/src/backend/wasm/{pipeline,reducible,stackify,locals,structure,emit,wtree}.ts`, `apps/wasm/src/encode.ts`, `apps/wasm/test/{structurize.test.ts,random-cfg.ts}`.
- The C front end: `apps/c/src/lower.ts`, `apps/c/src/midfile.ts`, `apps/c/corpus/gcc-torture.ts` (`KNOWN_UB`), `apps/c/realworld/embench/manifest.json` and CoreMark's manifest (the flags).
- The gate: `tools/gate/suites.ts`, `tools/gate/select.ts`; the PR head's run `tools/gate/out/pr16-full.log` in the worktree `compiler-toolkit-wt/mid-p4a`.
- Figures: `_assets/ctk-mid-*.png`, made by `ttmp/2026/12/06/CTK-015--…/scripts/20-vault-report-mid-figures.py` (on `ctk-docs/coordinator`) from the records above.
