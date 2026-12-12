---
title: "Interpreter specialization in mid, the spike, facts on SSA values and the QuickJS assessment: CTK-045"
aliases:
  - CTK-045 spike report
date: 2026-12-11
created: 2026-12-11
type: project
status: in-review
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/specialize
branch: ctk-045/specialize
pr: https://github.com/go-go-golems/compiler-toolkit/pull/80
tickets: [CTK-045, CTK-JS-020]
tags: [project, compiler-toolkit, mid, partial-evaluation, futamura, project-report]
---

# Interpreter specialization in mid: the spike, facts on SSA values, and the QuickJS assessment

This report follows [[PROJECT REPORT - CTK-045 Interpreter Specialization in mid - Design and Starting Point - A Technical Deep Dive]],
which described the plan. That plan is now code on branch `ctk-045/specialize` (pull request #80). `packages/mid` has a
pass, `specializeMid`, that compiles a program by specializing an interpreter on the program's bytecode. ctk-c has
three intrinsics that tell the pass which value is the program counter and which memory is constant or private. A
side table attaches facts to SSA values, and `simplify` uses those facts to delete checks. A checker compares every
emitted copy of a handler with the interpreter on concrete states.

The work stopped where the ticket said to stop: two toy interpreters, measured, plus a written assessment of
QuickJS's `JS_CallInternal`. The QuickJS work belongs to CTK-JS-020, which has already listed what it needs from the
pass (R0–R11). Three of those items blocked its phase B and were built into the toy here. Running the pass on QuickJS
then showed gaps the toys had not, which CTK-JS-020 fixed on its own branch; they are listed below.

> [!summary]
> - On the toy interpreter, the pass produces the SSA the explainer predicted: a loop with one compare, two adds and
>   two block parameters. It runs natively with the interpreter's outputs and executes **4.0 instructions per loop
>   iteration against 213.0** interpreted.
> - On a tagged toy (two-word values, integers that overflow into floats), facts on the loop counter remove its tag
>   test and its overflow test. The result is **19.0 instructions per iteration against 337.0**. Both facts were
>   validated on 4 154 samples.
> - Every emitted copy passes the per-copy check: 19 and 20 copies on the toy, 42 on the tagged toy. When the test
>   turns one add into a subtraction, the check names the copy that changed.
> - Assessment: **go for the integer subset of QuickJS**. The obstacles are known and listed. CTK-JS-020 has since
>   measured a first QuickJS program: 497.7 M instructions interpreted, 198.9 M specialized.

## Why this ticket exists

The user asked whether QuickJS's bytecode could be compiled to the toolkit's IR, and whether that has to go through
TypeScript. It does not. ctk-c already compiles QuickJS's C sources to mid, so QuickJS's opcode handlers are already in
the toolkit's IR. A pass that runs the interpreter loop over a constant bytecode array, folds everything that depends
only on the bytecode, and emits code for everything else turns that interpreter into a compiler. This is the first
Futamura projection. weval does the same on Wasm.

The approach has a property a hand-written translator does not have: the compiled code has QuickJS's semantics by
construction, because it is QuickJS's code with the parts that depend on the bytecode evaluated ahead of time. Its
risk is that the pass itself can be wrong, which is why every copy is checked against the interpreter.

## The contract

Interpreter authors write three annotations; nothing else in the interpreter changes.

| C (ctk-c, `<ctk/specialize.h>`) | mid op | meaning |
|---|---|---|
| `ctk_specialize_on(pc)` | `spec.key` | at this point, `pc` is the specialization key: one copy of the code that follows per value of `pc` |
| `ctk_assume_constant(code, size)` | `spec.const` | the bytes at `code` do not change while the interpreter runs, so loads from them fold |
| `ctk_assume_private(stack, size)` | `spec.private` | no other code reads or writes this memory, so its contents may be kept as values |

Under any other compiler the header defines the three macros as `((void)0)`. ctk-c runs `specializeMid` after
lowering and before `optimizeMid`. The pass removes the three ops whether or not it specializes anything, and
`-fno-specialize` turns it off. The entry point and its options (`data`, `enabled`, `maxCopies`, `split`, `on`,
`inline`, `log`) are documented in the design doc's §0, which CTK-JS-020 reads as its interface.

## Implementation details

### The abstract state

The pass evaluates the interpreter over abstract values. Each value has one of three forms:

- `const(c)`: a known constant. It may also be a `global.addr` plus an offset, so a pointer into the bytecode is a
  constant.
- `ptr(r, off)`: an address at a known offset inside a *private region*. A region is a frame slot whose address
  reaches only loads, stores, block parameters and calls, or memory that `spec.private` names.
- `dyn(x)`: a value known only at run time. `x` is the value already emitted for it.

The content of a region is a list of entries `(off, width, bytes or value)`. This is the step that turns the operand
stack into SSA values. A push stores `dyn(s)` at `ptr(stack, 4·sp)`. A pop loads it back. Because `sp` is a constant
at every pc, no memory is ever touched.

### Two phases

Phase 1 is a worklist over *nodes*. A node is the triple (interpreter block, key value, abstract state); dynamic
values are replaced by tokens. Evaluating a node's block folds what it can and finds the successor nodes: a branch
on a constant takes one edge, and a branch on a dynamic value takes both. When two paths reach the same block with
the same key and different constants, they become separate nodes. The pass allows at most `split` such nodes per
block (default 8); beyond that, the next path joins an existing node and the constants that differ become `dyn`.
Paths join at *leaders* only: key values that two or more key values reach, such as a loop header's pc. A first
probe run of phase 1 finds the leaders.

Phase 2 emits the code. Each node becomes a block. Each dynamic value in a node's entry state becomes a block
parameter, and slots holding the same value share one parameter. A node with exactly one incoming edge gets no
parameters: its predecessor dominates it, so it uses that edge's values directly. This rule matters for facts. A
comparison computed on the way into the node stays visible as the comparison, instead of disappearing behind a
parameter.

```mermaid
flowchart LR
  C["C interpreter + intrinsics"] -->|ctk-c lowers| M["mid: spec.key / spec.const / spec.private"]
  M --> I["inline small helpers<br/>into the interpreter (R0)"]
  I --> P1["phase 1: worklist of<br/>(block, key, state)"]
  P1 --> P2["phase 2: blocks, params,<br/>refines with facts"]
  P2 --> O["optimizeMid<br/>(simplify reads facts)"]
  O --> B["backends"]
  P2 -.->|"each copy"| K["checkCopies / checkFacts"]
  style K fill:#fde,stroke:#a36
```

### Why it terminates

The key is a value loaded from constant data (`pc`), so the set of key values is the set of instruction offsets in
the bytecode. Within one key value, a block has at most `split` nodes. Before the first key (the interpreter's
prologue) there is no key, and loops there with constant trip counts must unroll completely. For example, QuickJS
clears `var_buf` with such a loop. The prologue is therefore bounded only by `maxCopies`, and so is the whole run.
If a run exceeds `maxCopies`, the pass leaves the call alone and reports why.

### Branches refine the state

A branch teaches the pass something on each of its edges:

- On the zero edge, the condition becomes `const(0)`. On the other edge, the condition is marked *non-zero*.
- On the true edge of `x == c`, `x` becomes `c`.
- On an edge of an order comparison (`i < n`), phase 2 emits a `refine` of `i` and attaches a range fact to it.

The non-zero mark removes an infeasible path in the tagged toy. The integer path of the next handler can no longer
be taken after a slow path ran because a tag was not INT.

## Facts keyed to SSA values

A fact is a range in the `mid.value-facts` side table, keyed by an SSA value. Facts do not follow `replaceWith`: if
a pass replaces a value, the fact stays with the old value, so a fact never applies to a value nobody proved it for.
A fact proven only on one edge is attached to a `refine` value created on that edge. `refine` has the `trap` effect,
so licm cannot hoist it above the branch that proves the fact; legalization replaces it by its operand. `simplify`
folds a comparison or an overflow test only when `rangeOf` reads a fact that decides it, and it reports each such
fold through `onFact`. The test uses that report to check that the overflow test of `i + 1` really was removed by
the fact, and not by something else.

Here is the worked example from the tagged toy. On the edge where `i < n`, `i'` = `refine i` carries the fact
`[INT_MIN, INT_MAX − 1]`. In `ADD i + 1`, the handler computes the sum in 64 bits and tests whether it fits in 32.
With the fact, `rangeOf(extend_s(i') + 1)` is at most `INT_MAX`, so the test folds to "fits". What remains of
`i + 1` is an `i64.add` and a `wrap`.

## The per-copy check

For each key value, `checkCopies` builds concrete states and runs two things from them on mid's interpreter: the
interpreter, starting from that key's block, and the emitted copy, starting from its node's block. It then compares
the exit taken, every live slot, the globals, and the calls made. The states come from the product of boundary
values, followed by random states. They respect *non-zero* marks, because a copy is only valid on states its marks
allow. Where the interpreter's run is undefined (C's signed overflow, say), the copy may do anything; any other trap must
be the same on both sides. The check stops at a call of an import and at a `call_indirect`: what a copy does after one
is not compared. The toys have neither, QuickJS has both.

There is no SMT solver: the toolkit has no dependencies and runs under QuickJS on an ESP32-P4. `checkFacts` samples
the operands of every condition behind a fact and checks that the fact holds on each sample that takes its edge.

## What the spike showed

### Step 1: the toy

```text
fn sum(%0) {
  entry:
    %14 = i32.const 0
    jump run.loop4.k4.n34(%14, %14)
  run.loop4.k4.n34:                  ; pc 4: i, s
    %7 = arg
    %10 = arg
    %19 = i32.lt_s %7, %0
    br %19, run.case13.k7.n144.e1(), entry.spec()
  entry.spec:
    ret %10
  run.case13.k7.n144.e1:
    %20 = refine %7                  ; [MIN, MAX-1]
    %22 = i32.add %10, %20, nsw=true
    %23 = i32.const 1
    %24 = i32.add %20, %23, nsw=true
    jump run.loop4.k4.n34(%24, %22)
}
```

The run took 85 nodes and 19 key values, with one leader (pc 4). The fetch, the dispatch switch, the operand stack and
the locals array are all gone. A second program, `negsum`, runs the same loop and ends with an opcode whose handler
calls a runtime function with `&stack[sp-1]`. For that call alone, the pass writes the stack to a frame slot and reads
it back afterwards.

### Step 2: the tagged toy

Values are two words, a tag and a payload. ADD and LT test both tags; on the integer path they compute in 64 bits
and overflow into a float. With the facts, the loop body keeps the tag test of `i` (the loop header joins the
integer and float paths), `i < n`, the tag test of `s`, and `s + i` with its overflow test. `i + 1` has no test at
all. The outputs match the interpreter's, including after the sum overflows into a float:
`sum(65537) = 2147516416.0 (float)`.

### Counts

callgrind, native x86-64, hosted on wasi-libc. One iteration is one loop trip of `sum(60000)`, run 100 times, with
the count at N = 0 subtracted.

| | interpreted | specialized | ratio |
|---|---|---|---|
| toy | 213.0 | 4.0 | 53× |
| tagged toy | 337.0 | 19.0 | 17.7× |

These are instruction counts, not times, and they favour the pass: the toys' handlers are a few instructions each. Most of QuickJS's
handlers call its runtime, and a call costs the same in compiled code as in interpreted code.

## What went wrong on the way

The diary records every failure with its exact output. Four of them shaped the design:

- The probe run first joined paths at every block, which lost the constant `pc` that `JZ`'s two branches produce.
  Paths now split inside a key value and join only at leaders.
- Nodes made for an earlier state of a context used up the split budget. Interior nodes are now keyed by the
  version of their context's state.
- A local and its copy on the operand stack became two block parameters. That hid the comparison `i < n` behind a
  parameter, so no fact reached the add. The fix had three parts: tokens numbered by value, shared parameters, and
  direct single-edge nodes.
- The per-copy check failed twice where the check, not the pass, was wrong. Once it generated zero for a slot marked
  non-zero. Once it compared a region's address in the interpreter with the address of the frame slot the copy
  materialized. The check now compares the region's bytes around the call.

## QuickJS: the assessment

**Go, for the integer subset.** The mechanism works end to end on an interpreter compiled by ctk-c, terminates by
construction, and every copy passed the check. CTK-JS-020's §5.7 lists twelve requirements; the design doc's §9.6 maps each
one.

| status in this ticket's code | requirements |
|---|---|
| met, exercised by the toys | R1 intrinsics; R2 call site with a constant image; R3 loads through constant data; R5 regions materialized at calls; R11 prologue loops unrolled |
| met in part | R0 helpers inlined first (works on the toy, but a limit of 4 000 values per caller stops it on QuickJS); R9 budgets and report; R10 the check, up to the first import or `call_indirect` |
| not met | R4 `spec.private` over `alloca` memory: written, untested here, and broken when QuickJS used it |
| not built | R6 a store of a region's address (`sf->cur_sp = sp`); R7 tag facts on NaN-boxed `i64`; R8 `call_indirect` with a constant index |

CTK-JS-020 fixed R0 and R4 on its branch (commit 0253e0c), along with two more gaps: comparing two addresses in one
region, and loading as `i64` a value stored as `f64`. Its QuickJS patch avoids R6 by keeping the pointers out of the
frame record. Its commit 3c075bd reports `sum(1000000)` at 497.7 M instructions interpreted and 198.9 M specialized, a
factor of 2.5. The toys' ratios were no guide to that number, and their tests had not shown any of the four gaps.

The obstacles as assessed from the toys, before CTK-JS-020 had run the pass on QuickJS:

1. QuickJS builds bytecode on the heap at run time, so CTK-JS-020 needs a build-time snapshot that emits each
   function's bytecode as static data.
2. The store of `sp` into `sf` (R6).
3. NaN boxing (R7).
4. Computed gotos. These are easiest to avoid by starting with the switch build.
5. `goto exception`, which walks the stack and tests each slot's tag.
6. Copying `argc` arguments, a loop whose trip count is dynamic: key the stub on the arity.
7. Generators, which resume at a saved `pc`.
8. Calls between JavaScript functions. These need the constant-object facts of design §4.5, which exist only as a
   design.
9. Code size.

## Verification

The tests, run locally with `TK_CHECKS` off and on:

- `apps/c/test/specialize.test.ts`: 3 tests (the toy, the mutated copy, the tagged toy), about 20 s.
- `packages/mid/test/values.test.ts`: 5 tests.

The ticket's `scripts/04-native-and-callgrind.sh` builds both toys natively with and without the pass, compares
their outputs, and counts instructions.

The gate's verdict comes from one narrowed native checkpoint (`scripts/07-gate-checkpoint.sh` in the ticket). Because the change reaches
`packages/mid`, the real-world programs are included. It passed (r4512, 30.7 min): 2 939 required items, 2 812 passed and
127 known failures the suites allow. It covers `packages/mid` and `apps/c`, the spec suite and benchmark checksums on
x86-64 and AArch64, and on x86-64 the three C corpora, Doom, Lua, SQLite and zstd.

To keep testing minimal it leaves out suites the change does reach: the tests of `packages/backend`, `apps/wasm`,
`apps/js` and `apps/workbench`, and the JS ladder, benchmarks and GC stress. One general change can affect them:
`removeRedundantParams` now merges block parameters that every edge gives the same value, in every program.

## Important project docs

- Design: `ttmp/2026/12/11/CTK-045--interpreter-specialization-in-mid-first-futamura-projection-with-facts-keyed-to-ssa-values-and-a-per-copy-check/design-doc/01-specializing-an-interpreter-in-mid.md`
- Diary: the same ticket's `log/01-diary.md`
- Code: `packages/mid/src/spec/specialize.ts`, `packages/mid/src/spec/check.ts`, `packages/mid/src/values.ts`,
  `apps/c/include/ctk/specialize.h`, `apps/c/test/specialize/`
- CTK-JS-020's requirements: branch `ctk-js-020/quickjs-futamura`, its design doc §5.7

## Near-term next steps

- Bring CTK-JS-020's fixes to the pass (R0, R4 and the two others) to main with its branch.
- R6, when QuickJS needs it: give a region a home slot for the whole function when its address is stored, and write its entries back
  around every call.
- Known-bits facts for NaN-boxed tags (R7), and folding `call_indirect` with a constant index (R8).
- Constant-object facts, proven and guarded (design §4.5). CTK-JS-020's calls between functions depend on them.
