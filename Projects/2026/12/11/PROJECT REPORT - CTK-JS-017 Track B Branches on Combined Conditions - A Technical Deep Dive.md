---
title: "Branches on combined conditions: and, or and select of compares split into branch chains before native selection, and AArch64's compare redo"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-017b
branch: ctk-js-017/track-b
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/62
tickets: [CTK-JS-017]
tags: [compiler-toolkit, backend, instruction-selection, control-flow, x86-64, aarch64, rv32, project-report]
status: open
---

# Branches on combined conditions

The toolkit's native backends (x86-64, AArch64, RV32) select machine code from mid, the SSA IR every front end of
the toolkit lowers into. Each selector *fuses* a conditional branch with the one compare that computes its condition:
`if (a < b)` becomes a `cmp` and a conditional jump, and the compare's 0/1 value is never materialized. A condition
built from several compares, `a < b && c > d`, was not fused. Each compare was materialized into a register (`setcc`
on x86-64, `cset` on AArch64), the results were combined with `and`, and the branch tested the combination. CTK-JS-017
Track B adds a pass that rewrites such branches into chains of branches on single compares before selection, so that
every compare is fused again. It also gives AArch64 the rule x86-64 already had for a compare whose value is used by
something else besides the branch.

This report is the third of the CTK-JS-015/016/017 line. CTK-JS-015
([[PROJECT REPORT - compiler-toolkit - ctk-js Unboxed Doubles and String Fast Paths - Boxes Owned by Their Fields, Elements That Hold float64, Built-ins Called Behind a Compare, and No Division in Number to String - A Technical Deep Dive]])
found the gap while reading nbody's machine code: after that ticket, nbody's profiled native build ran 13.5 times
node's time on uu while its Wasm build, from the same mid, ran 6.9 times. The design estimated that splitting these
branches would bring the native build to 8–10 times; it measured 9.14 (from 12.41 in this round's baseline). CTK-JS-016
([[PROJECT REPORT - CTK-JS-016 Real Programs and a Native Compile Linear in Function Size - A Technical Deep Dive]])
made the native compile linear in function size, which is what keeps the extra blocks of this pass cheap to compile.

> [!summary]
> - **Performance (uu, one timing CPU, before → after):** nbody's profiled build 12.41 → 9.14 times node's run time
>   (−26 %); the JS kernels' geometric mean 0.942 (profiled) and 0.983 (unprofiled) of their earlier times, Octane's
>   0.979 and 0.952; the C benchmarks unchanged in the mean (0.996 for clang's Wasm through our backend, 1.003 for
>   ctk-c). On bling (AArch64) the JS mean is 0.983 profiled, nbody does not move (8.94 → 8.90), and the C
>   kernels' means are 1.000 and 0.993.
> - **The code it changes:** in nbody's profiled program, x86-64's `setcc` instructions fall from 2 485 to 671 and its
>   instructions from 109 925 to 105 141 (−4.4 %); AArch64's `cset` fall from 2 483 to 677.
> - **The pass:** `packages/backend/src/common/branches.ts` (`splitBranches`), the last mid pass of every native
>   pipeline. Four rules (and, or, select, a negated combination), applied until no branch is on a combination.
> - **Gates:** checkpoint r3585 passed every suite but one: 3 502 items passed, 127 known failures. The one
>   failure, bench-js-programs, fails the same way on origin/main (r3628): its build of every real program in one node
>   process runs out of heap.

## 1. Vocabulary

- **mid** is the toolkit's SSA IR on blocks with parameters (`packages/mid`). A block ends in a terminator; `br c,
  T(args), F(args)` goes to T when c is not zero and to F otherwise, passing *edge arguments* to the target's
  parameters. Every compare in mid (`i32.lt_s`, `f64.gt`, `i32.eqz`, …) produces an i32 that is 0 or 1.
- **Selection** turns mid into a target's machine IR, one case per mid op (`x64/select.ts`, `a64/select.ts`,
  `rv32/select.ts`). A compare is selected as `setcc` (x86-64), `cset` (AArch64) or `slt` and friends (RV32): an
  instruction that writes the 0/1 result into a register.
- **Fusing** is the selector's rule for `br` on a compare: instead of the compare's register, the branch takes the
  compare's operands and emits `cmp` and a conditional jump (`jl`, `b.lt`, `blt`). The compare's own `setcc` is then
  unused and removed by dead-code elimination.
- **Cold** blocks are marked by mid's `COLD` side table (from a front end's profile or rtq's `deferred`); the layout
  puts them after the hot blocks.

## 2. The gap

The x86-64 selector's `br` case before this change (`packages/backend/src/x64/select.ts`):

```ts
const fuse = (c.uses.length === 1 && c.block === v.block) || REDO.has(lc.kind);
if (fuse && lc.kind === 'setcc') b.branch('brc', [...lc.args], [t, e], { w: lc.attrs.w, cc: lc.attrs.cc });
// … one line per compare form …
else b.branch('brt', [lc], [t, e], { w: 32, cc: 'ne' });   // test the register, jne
```

The condition `lc` is the *lowered* value the branch reads. When mid's condition is `i32.and(lt, gt)`, `lc` is an
`and` of two `setcc`s, none of the fused forms match, and the branch falls to the last line. For
`f(a, b) = (a < 5 && b > 7) ? 1 : 2` (`sources/07-and-asm.txt`):

```text
cmp edi, 5            ; a < 5
setl al
movzx eax, al
cmp esi, 7            ; b > 7
setg cl
movzx ecx, cl
and eax, ecx
test eax, eax
jne .L__ctkw_f0_3
```

Nine instructions, a data dependence from both compares to the branch, and `b > 7` evaluated even when `a < 5` is
false. AArch64 had the same shape (`cmp; cset; cmp; cset; and; cbnz`).

How common is it? CTK-JS-017's design census (`scripts/04-branch-and-division-counts.ts`) counted nbody's profiled
program after mid's optimizer: 5 454 branches on one fused compare, 344 on an `and` of two compares, 283 on an `or`,
42 on or-chains and 306 on a `select`. Apps/js's inline caches are the main source: an IC entry's guard is "map equals
M and the field's Double bit is clear", and every property access in hot code has one.

## 3. The pass

### 3.1 The rules

The design (D10) chose to rewrite these branches in mid, once, rather than teach three selectors a fused form for
`and`. For a branch whose condition has no other use:

| condition | becomes |
|---|---|
| `br (i32.and c1 c2) T F` | `br c1 B F`; `B: br c2 T F` |
| `br (i32.or c1 c2) T F` | `br c1 T B`; `B: br c2 T F` |
| `br (select a b c) T F` | `br c A' B'`; `A': br a T F`; `B': br b T F` (a constant arm goes straight to T or F) |
| `br (i32.eqz x) T F`, x one of the above | `br x F T` |

The pass keeps a worklist of every `br` and pushes the branches each rewrite makes, so `(a && b) || (c && d)` splits
into four branches, one per compare. The same function after the pass:

```text
cmp edi, 5
jge .L__ctkw_f0_2     ; a < 5 false: the else value
cmp esi, 7
jg .L__ctkw_f0_4      ; both true
.L__ctkw_f0_2:
mov eax, 2
```

On AArch64 it is `cmp w0, #5; b.ge; cmp w1, #7; b.gt`.

### 3.2 When a combination is a logical one

`i32.and x y` is a logical and only when x and y are 0 or 1: `2 & 1` is 0, but `2 && 1` is true. The pass therefore
splits an `and` or `or` only when both operands are *0/1 values*:

```ts
function bool(v: V, depth = 0): boolean {
  if (PREDICATES.has(v.kind)) return true;          // compares, eqz, ref.is_null, the overflow predicates
  if (isConst(v)) return v.attrs.value === 0 || v.attrs.value === 1;
  if (depth >= DEPTH) return false;
  if (v.kind === 'i32.and' || v.kind === 'i32.or' || (v.kind === 'select' && v.type === 'i32'))
    return bool(v.args[0] as V, depth + 1) && bool(v.args[1] as V, depth + 1);
  return false;
}
```

`or` would be correct for any operands (`x | y` is non-zero exactly when one of them is), but splitting a branch on
arbitrary values only turns one `test` into two, so the rule is the same for both. The select rule is correct for any
arms (`select a b c` is non-zero exactly when the chosen arm is); it requires each arm to be a 0/1 value or a constant,
since a branch on an arbitrary value is again a `test`.

### 3.3 What moves, and why that is safe

The compare that used to be evaluated unconditionally (c2) is evaluated in B only when c1 does not decide. Moving it is
safe because it is a pure value: a compare neither traps nor has an effect, and its operands are already computed in
the branch's block, which is B's only predecessor and therefore dominates it. The pass moves only the condition tree:

```ts
function sink(v: V, from: AnyBlock, user: V): void {
  if (v.block !== from || !v.pure || v.uses.length !== 1 || v.uses[0] !== user) return;
  if (!PREDICATES.has(v.kind) && !isConst(v) && !(v.kind === 'i32.and' || v.kind === 'i32.or' || v.kind === 'select')) return;
  v.moveTo(user.block as AnyBlock, { before: user });
  if (!PREDICATES.has(v.kind)) for (const a of [...(v.args as V[])]) sink(a, from, v);
}
```

A compare's operands never move (a load stays where the program ordered it). A condition with another use stays where
it is, and so does one defined in another block (moving it into B could move it into a loop). The selectors handle the
second case by *redoing* the compare at the branch (§4).

Three smaller rules complete the pass:

- **Edge arguments** of T and F are copied to every new edge that reaches them; the backend's critical-edge splitting,
  which runs after selection, gives each its own copy block when needed.
- **Cold marks:** a new block inherits its predecessor's `COLD` mark, so a split cold branch stays out of the hot
  layout and a split hot branch stays in it.
- **Hints:** a branch with a `hint` attribute is left alone, because the hint describes the combined condition.
  Nothing sets one today; mid's simplify treats hinted branches the same way.

### 3.4 Where it runs

`splitBranches` is the last mid pass before selection: in `compileMid` (x86-64, AArch64) after the bounds checks and
their optimization, and at the end of `prepareRv32` (RV32). RV32's legalization engine in apps/wasm shares
`prepareRv32`, so `npm run spec:rv32` interprets the split IR, the same IR RV32's selector reads. Running it right after
legalize-mid, where the design first put it, would hand the vectorizer and the unroller loop headers split in two
blocks. The Wasm emitter never sees it: `br_if` on an `and` is shorter in Wasm, and the engine selects.

The option `splitBranches` (in `CompileOptions` and RV32's `PrepareOptions`, default on with `opt`) turns it off. The
tests use it to show that what they look for is there without the pass; it is also the switch for a per-benchmark
comparison if a slowdown needs one.

## 4. AArch64 redoes a compare at its branch

x86-64's selector already fused a compare into a branch in two more cases: when the compare's value has other uses,
and when it is defined in another block. The branch redoes the compare (its operands dominate the branch, so they are
available), and the `setcc` stays only for the other uses. AArch64 fused only a single-use compare of the same block.
For `t = x < 5; r = t ? 10 : 20; return r + t`, AArch64 emitted `cset w1, lt; cbnz w1`; it now emits

```text
cmp w0, #5
cset w1, lt          ; t, for the add
cmp w0, #5
b.lt .L__ctkw_f0_2
```

The set of redone forms is x86-64's without its overflow form (`ovf`), which AArch64 expands: `setcc`, `setcci`
(compare with an immediate) and `settst` (a bit test). Float compares are redone on neither target. With the split,
this matters more: a compare that stays in the branch's block because it has another use is now read by a branch in a
different block.

## 5. Failures on the way

Three failures shaped the final pass; each is in the build diary (`log/03-track-b-diary.md`, step 2).

1. **The builder returns itself.** The first unit test run died with `TypeError: Cannot read properties of undefined
   (reading '0')` in `split`. The toolkit's `b.br(...)` is chainable: it returns the builder, not the new terminator. The
   pass reads the new branches back as `block.terminator`.
2. **`while (a && b)` exits on an `eqz`.** apps/wasm's selection test still found `setl … sete … and … test … jne` in
   a loop: Wasm code exits a loop with `br_if` on `i32.eqz` of the condition, and apps/wasm runs no mid simplify that
   would turn `br (eqz c) T F` into `br c F T`. The fourth rule does that swap when c is a combination.
3. **An unreachable block.** apps/wasm's AArch64 assembler test reported `verify-ssa: f18: 1 problem / jump (jump) in
   next1 uses %1, which does not dominate it`. The Wasm specification module `select.0` has a function whose branch is
   `br (select 2 3 %0) end2(%1), next1()`. Both arms are non-zero constants, so both new edges go to end2, and next1
   loses its only predecessor. The verifier rejects uses in a block nothing reaches. When a constant arm replaces an
   edge, the pass now removes the blocks that are no longer reachable. After the fix, every v1 and v2 specification
   module compiles with `verify` on both targets with the split exactly where it compiles without it.

## 6. Measurements

### 6.1 What the split does to nbody's code

`scripts/05-split-census.ts` compiles nbody whole with a training profile, runs mid's optimizer, and compares the
backend's output with the split off and on (laptop; counts, not times; `sources/05-split-census-nbody.txt`):

| mid branches | total | on a compare of their own block | on `i32.and` | on `i32.or` | on `select` |
|---|---:|---:|---:|---:|---:|
| before the split | 7 537 | 5 461 | 836 | 326 | 306 |
| after the split | 8 674 | 7 518 | 507 | 0 | 12 |

The 507 `and`s left are bit tests (`and` of a value and a constant), which the selectors already fuse into `test`
and `tst`/`tbz`.

| target | setcc / cset | conditional branches | instructions |
|---|---:|---:|---:|
| x86-64, split off | 2 485 | 8 624 | 109 925 |
| x86-64, split on | 671 | 9 771 | 105 141 |
| AArch64, split off | 2 483 | 7 770 | 110 441 |
| AArch64, split on | 677 | 8 907 | 107 976 |

### 6.2 Run time

All timed runs are gated `timing` requests on uu's reserved CPU (`tools/bench-js/uu.sh`, `tools/bench/uu.sh`) or
the CTK-012 protocol on bling (one Cortex-X925, a timing lock, started below load 1.5). "Before" is origin/main's
code (80a7cd2), measured by tracks A and C of the same ticket with the same options; this track did not queue
duplicates of them. The run time is a build's time less its empty program's (`js/startup`).

**JS on uu** (bench-js, 5 rounds; run time ÷ node's, lower is faster):

| workload | ours | ours-pgo |
|---|---|---|
| nbody | 32.71 → 31.35 | **12.41 → 9.14** |
| props | 26.41 → 27.27 | 27.12 → 22.97 |
| sched | 25.94 → 25.13 | 18.35 → 17.29 |
| closures | 6.04 → 5.72 | 4.30 → 3.41 |
| arrays | 6.63 → 6.14 | 2.64 → 2.75 |
| strbuild | 6.48 → 6.15 | 5.01 → 4.59 |
| numstr | 1.61 → 1.56 | 1.38 → 1.21 |
| fib | 0.51 → 0.59 | 0.52 → 0.52 |
| crypto | 8.43 → 7.86 | 3.24 → 2.95 |
| richards | 11.81 → 10.90 | 9.37 → 8.96 |
| deltablue | 20.76 → 19.64 | 16.68 → 16.83 |
| navier-stokes | 8.71 → 8.24 | 2.24 → 2.22 |
| splay | 2.17 → 2.14 | 2.02 → 2.04 |

Geometric means of after ÷ before: the sixteen kernels 0.983 (ours) and 0.942 (ours-pgo); the five Octane programs
0.952 and 0.979. The profiled builds gain most because profiling makes the inline caches' guards, `and`s of map and
representation compares, the bulk of hot code.

**fib, +17 % unprofiled.** fib's functions are byte-for-byte the same before and after (`npm run js -- asm …
'fib#direct' --whole -O` on both trees, also `fib#call` and `run#direct`). Assembled, the module's text shrank from
314 535 to 306 439 bytes, and `fib#direct` moved from 0x4b650 to 0x496b0: from 16 to 48 bytes into a 64-byte line.
The kernel is a recursive call of a 176-byte function, so its time follows where its entry and its early return
fall. CTK-015 measured the same effect on sieve (1.43× from moving it by one function); ours-pgo's fib, at another
address, did not move (175 → 176 ms).

**C on uu** (tools/bench, kernels and real programs, 3 rounds; ratio to clang -O2): the geometric mean over 40
workloads of after ÷ before is 0.996 for `ours` (clang's Wasm through our backend) and 1.003 for `ctkc` (ctk-c's mid
through our backend). Faster: coremark 1.029 → 0.964 (ours), slre 1.264 → 1.125 (ctkc), micropython-nothrow 1.270 →
1.193 (ours). The largest slowdown, matmul ctkc 1.014 → 1.077, has the same assembler before and after
(`bench.ts build --workloads matmul,fib` on both trees, `diff` empty; matmul has no setcc to split), so it is the
variation between two runs of identical code, and it bounds how far the other small changes in that table can be
read.

**JS on bling** (AArch64, 3 rounds, kernels and Octane): geometric means 1.010 (ours) and 0.983 (ours-pgo). richards
7.78 → 6.88, sched 12.38 → 11.30, deltablue 12.08 → 11.12, crypto 2.98 → 2.75 (profiled). nbody: 25.90 → 24.72
unprofiled, 8.94 → 8.90 profiled.

**C kernels on bling** (13 kernels, 3 rounds, before and after both run by this track): the geometric mean of after
÷ before is 1.000 for `ours` and 0.993 for `ctkc`; jacobi2d's ctk-c build went from 1.204 to 1.097 times clang's
time, and every other kernel stayed within 2.5 %. The runs with the real C programs died on both tracks' bling builds
when two of them downloaded freedoom into the same partial file at once.

**Why nbody gains 26 % on uu and nothing on bling** is not resolved. The hot function changes alike on both targets:

| `advance#direct`, profiled | instructions | setcc / cset | conditional branches |
|---|---:|---:|---:|
| x86-64, before → after | 18 450 → 16 915 | 698 → 52 | 1 682 → 2 005 |
| AArch64, before → after | 15 866 → 15 040 | 698 → 52 | 1 230 → 1 553 |

Two explanations fit and neither is measured: the X925 executes `cmp; cset; cmp; cset; and; cbnz` at little more
cost than the branch chain, while x86-64's `setcc; movzx` pairs cost more on uu's core; or part of uu's gain is
placement, as fib's loss is.

## 7. Gates

The user's rule for this round of work was "minimize test burden … things will be tested in full at integration
time, and tests really should be focused on the work at hand". While building, only the focused tests ran: the two
new test files in both checks modes, packages/backend's 23 tests, a handful of apps/wasm's native and AArch64 tests,
five JS kernels natively against node, every Wasm specification module compiled with `verify` on both targets with the
split on and off, and a C program of `&&`, `||` and `?:` (`scripts/06-short-circuit.c`) that prints
11845927515923351283 under `cc -O2`, natively and on the interpreter.

The verdict is one narrowed checkpoint on the final code:

```text
npm run gate -- checkpoint --base origin/main \
  --suites 'test/*,typecheck/*,ladder/js,spec/native,bench,bench-js,bench-js-programs,stress/js-gc,realworld/lua/native,realworld/sqlite/native' \
  --also corpus/torture/native,corpus/c-testsuite/native
```

The real-world C suites were cut to lua and sqlite (doom and zstd are left to the coordinator's integration run), and
the two C corpora were added: a rewrite of branches is what gcc's torture tests catch. `--arch` does not narrow a
verdict event, so every suite with an AArch64 host ran on bling too, which covers the redo.

**r3585: FAIL after 82.7 min, on one suite that fails on origin/main as well.** 3 805 items: 3 502 passed, 127 known
failures (torture 126, c-testsuite 1), 176 errors, all of them bench-js-programs:

| suite | x86-64 (uu) | AArch64 (bling) |
|---|---|---|
| test/packages/backend, test/apps/c, test/apps/workbench, test/tools/* | pass | — |
| test/apps/wasm | pass, 283 per mode | pass, 285 per mode |
| test/apps/js | pass, 523 + 626 | pass |
| typecheck, 7 workspaces | pass | — |
| spec/native | pass: v1 18 830, v2 52 811, eh 205 | pass |
| bench (13 builds × 13 kernels), bench-js (8 × 17), ladder/js, stress/js-gc | pass | pass |
| realworld lua, sqlite (native) | pass | — |
| corpus/torture, corpus/c-testsuite (native) | pass, with their known failures | — |
| bench-js-programs | killed: JavaScript heap out of memory | the same |

bench-js-programs builds all eleven real programs in one node process. The build reached node's 4 GB heap while
compiling acorn-parse, the seventh. The same suite on origin/main's tree (r3628, sent from a worktree of 80a7cd2)
fails identically, and so did both other tracks' timing runs of the real programs, which they split into groups. The
programs that suite would have checked were partly checked anyway: the timing runner checks each cell's output, and
richards, deltablue, navier-stokes, splay and crypto ran on both builds on uu and bling.

GitHub Actions on the pull request: `test` (every workspace's tests, the toolkit's type check, checks off and on) and
`gb-firmware` passed on 1ad7b76, and on dce6ddb before it; the commits between those and the checkpoint's tree
change only the ticket's `ttmp/` folder.

## 8. Compatibility breaks

The user's rule for this ticket: "we can break any backwards compatibility that would make the design more elegant /
streamlined / composable / consistent". The breaks:

- `CompileOptions` and RV32's `PrepareOptions` gain `splitBranches` (default: `opt`).
- The machine code of every native program changes: more blocks, fewer `setcc`/`cset`. Gated on correctness, not on
  bytes.
- `compileMid`'s `times` gains a `branches` stage.
- AArch64 redoes an integer compare at a branch in another block or beside other uses, as x86-64 does.

## 9. What is open

- **bench-js-programs on main.** The suite cannot pass on any tree until its build stops holding every program's
  compile in one process (or gets a larger heap). It is main's problem, not this track's, but every verdict will show
  it until it is fixed.
- **nbody on AArch64.** The same code change gains 26 % on uu and nothing on bling (§6.2). A timed comparison with
  `splitBranches: false` on bling, on the same build, would say whether the X925 simply does not care.
- **Placement.** fib's 17 % from a 32-byte move says that the native timings of small kernels mostly measure where a
  function lands. Aligning hot functions (or their loop heads, which the layout already does) to 64 bytes would make
  the tables say more about code.
- **The design's R4** (a split that slows an unpredictable `&&`): no benchmark showed it. The largest C slowdowns are
  either identical code (matmul) or marked noisy (chibicc, wikisort).
- **Untimed here:** acorn-parse, semver, picomatch, cookie and react-ssr (the heap problem above), and the C real
  programs on AArch64 (a concurrent download of freedoom broke both tracks' bling builds).

## 10. Where to look

- The pass: `packages/backend/src/common/branches.ts`; its wiring: `packages/backend/src/compile.ts`,
  `packages/backend/src/rv32/legal/prepare.ts`; AArch64's redo: `packages/backend/src/a64/select.ts` (`br`).
- Tests: `packages/backend/test/branches.test.ts` (each rule on the interpreter, before and after),
  `apps/wasm/test/branches.test.ts` (x86-64 and AArch64 text, RV32's selected IR and emulator, native runs).
- The ticket: `ttmp/2026/12/10/CTK-JS-017--…/`: design-doc/01 §6 (D10) and §10; `log/03-track-b-diary.md`; scripts
  05 (census), 06 (a C program of `&&`, `||` and `?:`), 07 (the assembler of §2); `sources/timing-b/`.
