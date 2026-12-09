---
title: "ctk-js after milestone 1: cold blocks, overflow branches, seven packages that fail at once, and a plan to compile all of ign"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-038/js
pr: [37]
tickets: [CTK-038, CTK-039, CTK-040, CTK-041, CTK-042, CTK-043, CTK-044, CTK-045]
tags: [compiler-toolkit, javascript, v8, ignition, ssa, code-layout, overflow, x86-64, npm, baseline-compiler, project-report]
status: in-progress
---

# ctk-js after milestone 1

This note continues [[PROJECT REPORT - compiler-toolkit - ctk-js Milestone 1 - V8's Bytecode as an SSA IR, Integer Functions Compiled Through mid, and a Runtime Language With Its First Compiler - A Technical Deep Dive]]. That report ended with three items left undone because they changed the shared packages (`packages/mid`, `packages/backend`, `packages/toolkit`), which the handoff had kept out of scope. The user then allowed them ("You can do the packages canges, btw."). This note explains the three changes, what an experiment with real npm packages showed about the distance to running real programs, and how the next stage, compiling every function rather than only integer ones, was divided into seven tickets.

> [!summary]
> - **A front end that makes its own blocks** now hands them to mid's SSA builder through a public method, `SsaBuilder.adopt`, instead of writing the builder's private table from a subclass.
> - **Rarely run code is laid out last.** rtq's `deferred` marks blocks cold; the toolkit carries the mark through lowerings, the three native backends place cold blocks after the hot path, and mid's inliner does not count them.
> - **A checked int32 addition is `add` and `jo` on x86-64.** mid gained three overflow predicates; `sum`'s loop body went from seven instructions to four.
> - **Seven real packages, all failing for the same three reasons**, two of which are limits of node's listing format rather than of the translator. The plan to compile all of ign is CTK-039 to CTK-045, now in progress.

## 1. Blocks a front end makes itself

mid's `SsaBuilder` turns variable reads and writes into SSA values: when a block has several predecessors that disagree about a variable's value, the builder gives the block a parameter. To do that it must know every block's incoming edges, which it records in a table filled when blocks are made with `newBlock` and when edges are built.

Two front ends in apps/js make their blocks themselves. ign's translator makes blocks without parameter types, and rtq's library makes one block per label, often with typed parameters and a name of its own. Both had subclassed `SsaBuilder` and written its `incoming` table directly, a field the builder's contract does not name. The fix is one public method:

```ts
/** a block the front end made itself: its incoming edges are recorded from now on, as for one from newBlock */
adopt(blk: Block): void {
  this.incoming.set(blk, []);
}
```

`newBlock` calls it, and both subclasses' private writes are gone. The test builds the same counting loop twice, once from `newBlock` and once from blocks made by the plain builder and adopted, one of them with a parameter of its own, and checks that both give the same block parameters and results.

## 2. Cold blocks

### 2.1 What `deferred` promises

rtq, the runtime language, lets a builtin's author mark code that rarely runs:

```
builtin F(a: int32): int32 {
  try {
    if (a >= 0) { return a + 1; }
    goto Slow;
  } label Slow deferred {
    return a * 3;
  }
}
```

Two consequences were promised by the rtq design. The machine code for the deferred region should come after the hot path, so that the hot path is straight-line code and the branch into the slow path is the one usually not taken. And mid's inliner, which copies small callees into their callers, should judge a builtin by its fast path, not by the size of its slow path. Before this change, `deferred` parsed and did nothing.

### 2.2 Where the mark lives

A mark on a block has to survive from rtq's lowering, through mid's passes, through instruction selection into each backend's machine IR, to the code layout. The toolkit already has a mechanism for data beside the IR: a side table (`tk.attr(name)`), a weak map from IR objects to values. mid defines one:

```ts
export const COLD = tk.attr<true>('mid.cold');
```

The question was how the mark crosses instruction selection, which builds a new function in another IR. The first version of the design had each backend's selection copy it. The built version puts it in the toolkit: `tk.lower` already makes exactly one target block for each source block, so it copies each block's side-table entries to the new block. A value's entries do not cross, since a lowering makes values of a different IR, often several per source value. The toolkit's design document records this as a decision; its guide documents it.

With the mark in the machine IR, each backend's layout changed by one predicate: a block goes last when it ends in a trap (as before) or is marked cold. The result, from the x86-64 assembly of `F` above, with and without `deferred`:

```
without deferred:              with deferred:
  cmp edi, 0                     cmp edi, 0
  jge .L2                        jl  .L2
  imul eax, edi, 3               lea eax, [rdi + 1]
  ret                            ret
.L2:                           .L2:
  lea eax, [rdi + 1]             imul eax, edi, 3
  ret                            ret
```

Reverse postorder had placed the slow region first. Marked cold, it moves after the fast path's `ret` and the branch condition flips.

### 2.3 The inliner

The inliner refused callees above `maxCallee` values. It now measures a callee's **hot size**, the values of its blocks that are not cold, for that decision; the limits on how far a caller may grow still count every value, since a copied cold block is still code. The test is a callee whose slow block of 40 values puts it over the limit: unmarked it stays a call, marked cold it is inlined, and its copied slow block stays cold.

## 3. Overflow branches

### 3.1 The cost before

tjs, the typed IR between ign and mid, turns a JavaScript `s + i` on int32 values into an addition plus an overflow check that leaves compiled code when the result does not fit. mid has no overflow flag, because WebAssembly has none, so the check was the two's-complement sign test: the sum overflowed when both operands differ in sign from it, `((x ^ r) & (y ^ r)) < 0`. In `sum`'s loop that compiled to:

```
lea ecx, [rax + rdx]     ; the sum
xor eax, ecx
mov rsi, rdx
xor esi, ecx
and eax, esi
cmp eax, 0
jge .L1                  ; no overflow: continue the loop
```

x86-64 computes the overflow in the addition itself: `add` sets the OF flag and `jo` branches on it.

### 3.2 Predicates, not tuples

The tjs design proposed an op with two results, the wrapped sum and the overflow bit, read through mid's `proj`. In mid a tuple comes only from a call: the inliner rejects any other use of a tuple, the backends select `proj` as reading call results, and GVN and DCE would have to learn a tuple-valued arithmetic op. The built version uses three single-result predicates instead:

| op | value |
|---|---|
| `i32.add_overflow x, y` | 1 when the exact `x + y` is outside int32, else 0 |
| `i32.sub_overflow x, y` | the same for `x - y` |
| `i32.mul_overflow x, y` | the same for `x × y` |

The wrapped result is the ordinary `i32.add` beside the predicate. Every mid pass treats the predicate as one more pure i32 op.

`legalizeMid`, which every target runs before selection, expands the predicates into the old sign tests by default. One detail mattered: no GVN runs after legalization, so an expansion that built its own `i32.add` would compute the sum twice on WebAssembly. The expansion therefore reuses the plain op its block computed before the predicate, which is where a front end that makes both puts it. An option, `legalizeMidWith({ overflow: 'branches' })`, keeps the predicates whose only uses are branch conditions, and x86-64 asks for it.

### 3.3 Selection

x86-64 selects a predicate as a value op `ovf` and fuses any branch on it into a new terminator, `bro`, which emits the operation on the scratch register r11 and `jo`:

```
add:  mov r11d, x ; add  r11d, y ; jo then
sub:  cmp x, y                   ; jo then
mul:  mov r11d, x ; imul r11d, y ; jo then
```

A constant operand becomes an immediate (`add r11d, 1`, `imul r11d, x, 3`). `sum`'s loop body is now:

```
lea ecx, [rax + rdx]     ; the sum
mov r11d, eax
add r11d, edx            ; the same sum, for its flags
jno .L1
```

Four instructions where the expanded test took seven, and where an ideal `add; jo` would take two: the addition is computed twice because no x86-64 terminator defines a value, so the sum cannot come out of the branch.

### 3.4 How it was checked

A new corpus program, `overflow.js`, has a checked add, subtract and multiply in every operand form: two registers, a constant on the right, a constant on the left. The native test runs each function at the edges of int32 against the interpreter. Two planted faults show the test discriminates: inverting `bro`'s condition makes `sum(1)` trap, and an `imul r11d, x, 2` in place of the real constant lets `triple(715827883)` return a wrapped value instead of trapping. A timed comparison was set up on uu and then cancelled at the user's request ("we don't care about timing for any of this work, only once significantly bigger packages start working"); the instruction counts above are the result.

## 4. Seven packages, three causes

The user then asked whether real programs could run: capture their bytecode with node, translate it, and run or compile it. Seven packages were tried: ms, fast-deep-equal, cookie, semver, picomatch, acorn, and React 19's `renderToString`. Each was bundled by esbuild into one file with a small driver that prints deterministic results, then run on the ign interpreter with node's output as the reference.

| package | bundle | first failures |
|---|---:|---|
| ms | 4 KB | object literal, try/catch, `3.5` |
| fast-deep-equal | 2 KB | object literal, try/catch |
| cookie | 10 KB | object literal, try/catch |
| semver | 42 KB | object and array literals, try/catch |
| picomatch | 63 KB | object literals, try/catch |
| acorn | 250 KB | array and object literals |
| React `renderToString` | 346 KB | object literals, try/catch |

All seven fail before printing anything, for three reasons:

- **Literal boilerplates.** V8 creates an object literal from a precomputed template, its boilerplate. node's listing prints only the boilerplate's type and size, `<ObjectBoilerplateDescription[8]>`, not its contents.
- **Handler tables.** try/catch/finally regions are not translated yet. esbuild's own `__require` helper has one, so every bundle hits it in its first function.
- **Non-integral numbers.** The listing prints a double constant with six digits, `<HeapNumber 3.14159>`.

Two of the three are limits of the listing format, not of the translator. The listing does carry source positions for a literal's creation (`28 S> CreateObjectLiteral`), so the contents can be recovered from the program's own source, with the printed sizes as a check.

## 5. Compiling all of ign

Running a program on the ign interpreter and compiling it are different goals. Today only integer functions are compiled. The user's direction was explicit: "exactly, lower ign into mid and then generate native code / wasm". The obstacle is not the compiler. The tjs design already makes the baseline compiler a policy: with "speculate nothing", every ign op becomes a generic op that lowers to a call of a runtime builtin. The obstacle is the values. Native code runs with no JavaScript engine beside it, so every value a program touches must live in the toolkit's own heap and be implemented by its own runtime: strings, objects, functions, the library, regular expressions.

The work was divided by coverage, one pull request per ticket, each ending with more programs running:

| Ticket | Builds | Done when |
|---|---|---|
| CTK-039 | the package ladder and its gate suite; node 22.23.5 on the gate hosts; literals, numbers, try/catch, classes in the interpreter | the ladder through acorn runs on the interpreter with node's output |
| CTK-040 | tagged values in tjs, generic ops, the speculate-nothing policy, the calling convention | every function of numbers-only programs compiles, natively and to Wasm |
| CTK-041 | heap strings, closures and function values, host output, exceptions in compiled code | corpus programs with strings and closures compile completely |
| CTK-042 | maps, properties, prototypes, arrays, a first library | the whole corpus compiles; fast-deep-equal runs natively |
| CTK-043 | a precise collector | every program gives node's output with a collection at every allocation |
| CTK-044 | a regular-expression engine, RegExp, JSON, Map, Set, Symbol | ms, cookie, semver, picomatch, acorn run compiled |
| CTK-045 | what React still needs; the first inline caches | React `renderToString` runs natively with node's output |

The shared architecture is CTK-040's first design document. On 2026-12-08 three agents started: one building CTK-039, one building CTK-040, and one writing the designs of CTK-041 to CTK-045, which depend on CTK-040's decisions about values and calls.

## 6. Where things are

- PR #37 (`ctk-038/js`) holds milestone 1 and the three packages changes; its suites: toolkit 52, mid 67, backend 13, apps/js 156 on the gate hosts' node 24 (25 capture tests skipped there) and 181 on node 22.23.5; gate r1674 passed.
- The design of the packages changes is CTK-038's design-doc/01; the diary's Step 15 records the work.
- The tickets CTK-039 to CTK-045 are on the branch `ctk-js/plan`, with the architecture in CTK-040's design-doc/01.
