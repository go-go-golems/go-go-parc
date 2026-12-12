---
title: "Interpreter specialization in mid, design and starting point: CTK-045"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/specialize
branch: ctk-045/specialize
tickets: [CTK-045, CTK-JS-020]
tags: [compiler-toolkit, mid, partial-evaluation, futamura, quickjs, project-report]
status: in-progress
---

# Interpreter specialization in mid: design and starting point

CTK-045 builds a pass in `packages/mid` that turns an interpreter into a compiler. Given an interpreter that is already
in mid, and a program for it as constant data, the pass emits the compiled program: the interpreter's work that depends
only on the program is done by the pass and disappears, and the work that depends on run-time values is emitted as
code. This is the first Futamura projection (Yoshihiko Futamura, 1971). The pass is generic: CTK-JS-020 applies it to
QuickJS to get a JavaScript compiler, and the same pass can later serve Lua and MicroPython, both already compiled by
ctk-c as real-world suites.

> [!summary]
> - ctk-c already compiles QuickJS to mid, so QuickJS's opcode handlers are in our IR. Specializing its interpreter
>   loop on a function's bytecode compiles that function, with QuickJS's own semantics and no hand-written translator.
> - The pass keys emitted code on the program counter (one block per pc), folds fetch, dispatch and stack arithmetic,
>   and turns the operand stack into SSA values.
> - Facts keyed to SSA values (tag, range, constant object) let mid remove type and overflow checks and fold calls to
>   known functions; a per-copy check compares each emitted copy with the interpreter's own handler.
> - Status on 2026-12-11: the agent has read mid and ctk-c and confirmed the toy interpreter compiles and runs
>   natively through ctk-c. The design document and the spike are in progress; nothing is committed yet. This report
>   records the design and the starting point; the agent's own report follows at its pull request.

## Why this ticket exists

The question came from the user: could QuickJS's bytecode be compiled into our IR, closing a loop in which the toolkit
compiles QuickJS and QuickJS runs the toolkit? There are two ways to do it.

The direct way is a translator: a new front end that reads QuickJS bytecode and emits mid, one rule per opcode. QuickJS
has about 250 opcodes, and each rule restates what that opcode's C handler already says: pop two values, test their
tags, add, check overflow, call the slow path. The translator is a second copy of QuickJS's semantics, maintained by
hand and drifting with every QuickJS release.

The second way uses the copy we already have. QuickJS is one of the real-world C suites in the gate
(`.gate.d/36-suites-realworld.ts`, 8 of 8 on native, mid's interpreter and RV32), so its interpreter function
`JS_CallInternal` already exists as a mid function. If one JavaScript function's bytecode is held constant, most of what
that interpreter does is computable at compile time: which opcode sits at each pc, its operands, the stack depth, which
handler runs. A pass that performs that computation and keeps only the rest produces the compiled function. The
semantics come from QuickJS's own handlers, so they cannot drift, and a new QuickJS release is a recompile.

| | Hand-written translator | Specializing the interpreter |
|---|---|---|
| Source of semantics | ~250 rules of ours | QuickJS's C handlers |
| New QuickJS release | Rules updated by hand | Recompile `quickjs.c` |
| Lua, MicroPython | A translator each | Same pass, new annotations |
| Where it lives | A front end for one language | A mid pass in the toolkit |
| Hard part | Volume and drift | Specialization control, memory traffic |

Precedent on a production engine: weval (Chris Fallin) partially evaluates a WebAssembly build of SpiderMonkey's
portable interpreter on JavaScript bytecode, ahead of time, guided by annotations in the interpreter.

## The mechanism

### The pass's state and its two kinds of work

The pass walks the bytecode, not the C. At each step it holds an abstract state:

- the program counter, always a known constant;
- the operand stack, whose depth is known and whose slots hold symbolic values;
- the locals, also symbolic.

A symbolic value is either a constant or the name of an SSA value the emitted code computes. With that state, each part
of a handler falls into one of two groups.

- **Static work is done by the pass and emits nothing.** The fetch `code[pc]` reads constant memory at a constant
  address and folds to a known instruction. The `switch` on a known opcode folds to one handler. `pc++`, `sp++` and
  `sp--` are arithmetic on constants. A push of a constant or of a local moves a name in the abstract state.
- **Dynamic work is emitted.** An add of values that are not both constants emits an add. A compare emits a compare. A
  conditional jump on a run-time value emits a conditional branch to both successor pcs.

### The specialization key, and why loops terminate

A pass that only followed control flow would never stop on a loop: a back jump returns to the loop head, which would be
specialized again, forever. The rule that prevents it is that the program counter is the specialization key: one
emitted block per pc (per leader of a bytecode basic block). When the walk reaches a pc that already has a block, it
emits a branch to it. The bytecode is finite, so the number of blocks is finite.

A block reached from two predecessors gets a phi for each local whose incoming values can differ. A phi whose operands
are all itself or one other value is that value and is removed (Braun et al., 2013). The interpreter's own dispatch loop
disappears entirely, because each of its iterations is one bytecode instruction and the walk visits each instruction
once; the program's loops remain loops.

```text
specialize(interp, code):
  work = [ (pc 0, entry state) ]
  while work not empty:
    (pc, state) = pop(work)
    if block[pc] exists: add state's values as incoming phi operands of block[pc]; continue
    block[pc] = new block with phis for state
    loop:
      ins = code[pc]                       # constant fetch
      run handler(ins.op) abstractly:      # static parts update state; dynamic parts emit
      if ins ends the basic block:
        for each successor pc': push (pc', state at that edge)
        break
      pc = next pc
  remove trivial phis
```

### Worked example: the toy interpreter

The explainer for this ticket uses an eight-opcode C interpreter (`CONST`, `LOADL`, `STOREL`, `ADD`, `LT`, `JZ`, `JMP`,
`RET`) with an operand stack `stack[16]` and three locals, and the bytecode of

```c
int sum(int n) { int s = 0, i = 0; while (i < n) { s = s + i; i = i + 1; } return s; }
```

Specialized, the 19 bytecode instructions produce this SSA (the explainer's step-through computes it; it was run once to
check the result):

```text
B0:
  br B4
B4:
  s4 = phi [B0: 0], [B8: s1]
  i4 = phi [B0: 0], [B8: i1]
  v1 = lt_s i4, n
  br_if v1, B8, B17
B8:
  s1 = add s4, i4
  i1 = add i4, 1
  br B4
B17:
  ret s4
```

Per loop iteration the interpreter executes 13 bytecode instructions, each with a fetch, a dispatch, stack traffic and a
pc update; the specialized loop executes a compare, a branch, two adds and a back branch. The pass also created a phi
for `n` at B4 and removed it, because both its operands are `n`.

### The operand stack becomes SSA values

Kept in memory, the operand stack would leave a store at every push and a load at every pop. What makes it disappear is
that **the stack depth at each pc is a constant**: every stack address is then a constant offset into memory that does
not escape the function, which is what scalar replacement needs. QuickJS's compiler computes the stack depth for every
instruction of a function, so the assumption holds there. Locals and arguments (`var_buf`, `arg_buf` in QuickJS) follow
the same rule; variables captured by closures live in heap cells and stay memory operations.

The specializer keeps the stack abstract from the start rather than emitting stores and relying on a later pass. That
choice is forced by what the agent found in mid (below): mid has no pass that scalar-replaces frame slots into SSA.

### What the interpreter must declare

A general partial evaluator cannot guess which variable is the program counter, which memory is constant, or which
memory is private. Guessing wrong either fails to terminate or miscompiles. The interpreter states these facts with
intrinsics that compile to nothing in a normal build (names provisional, as proposed in the explainer):

```c
for (;;) {
    ctk_specialize_on(pc);                                    /* the key: one block per pc  */
    ctk_assume_constant(b->byte_code_buf, b->byte_code_len);  /* the bytecode is read-only  */
    ctk_assume_private(stack_buf, stack_size);                /* the stack does not escape  */
    switch (*pc++) { ... }
}
```

Under ctk-c these become markers in mid that only the specialization pass reads.

## Facts keyed to SSA values

Plain specialization removes the interpreter's overhead but not QuickJS's runtime checks: every add still tests both
operands' tags, because nothing tells the pass what they are. Some of that knowledge exists. The bytecode states it
(`push_i32 1` pushes an integer), the specializer derives it (stack depth), and a taken branch proves it (the int-int
path of `OP_lt` runs only when both operands are integers). A **fact** records such a property beside the IR, attached
to one SSA value: its tag, its range, or that it is a particular constant object.

Facts are keyed to SSA values rather than to instruction positions because passes move, merge and delete instructions.
A fact recorded against "instruction 37" describes something else after a pass reorders the block; a fact attached to
value `i5` travels with `i5`. When `i5` is deleted, its facts are dropped and never moved to a neighbour, so a stale fact
cannot justify removing a check. A fact that holds only on one edge gets a value of its own on that edge: `refine`
defines a copy of a value on a path, emits no code, and carries the path's facts.

Worked example, `i = i + 1` in `while (i < n)` specialized from QuickJS:

```text
B4:  c  = both_int i4, n             ; OP_lt, specialized
     br_if c, B4int, B4slow
B4int:
     lt = lt_s int(i4), int(n)
     br_if lt, B8, B17
B8:  i5 = refine i4                  ; tag int, range [INT32_MIN, INT32_MAX - 1]
     one = make_int 1                ; tag int, range [1, 1]
     ok = both_int i5, one           ; folds to true
     r  = add_i64 int(i5), int(one)
     br_if overflows_i32(r), Bslow, Bdone   ; r <= INT32_MAX, the overflow branch folds away
```

The tag facts make `both_int` true; the range of `i5` follows from `i5 < n` with `n` at most `INT32_MAX`, so the
overflow branch is dead. One 32-bit add remains, without profiles, guards or bailouts.

**Constant-object facts** were added at the user's prompt ("functions who exist at build time can also be folded as
constants"). A value can be known to be a particular object, by proof (constant memory, a `const` binding, a scan that
finds no store to a module binding) or by a guard (an identity check with a fallback edge; the fact sits on the refined
value on the success edge). The consumer is the interpreter's call handler: with a known callee its dispatch folds to a
direct call to that callee's specialized code, which mid's inliner can then inline. In CTK-JS-020 this extends to a heap
snapshot taken after top-level initialization at build time, in the manner of Wizer and of StarlingMonkey's Wizer plus
weval. Only functions created at run time (`eval` or `new Function` on computed strings, dynamically loaded modules)
fall back to QuickJS's interpreter.

## The per-copy check

The gate checks program output, so a wrong specialization shows up as a wrong result somewhere in a suite. That locates
the bug in a program, not in the pass. A specializer offers a sharper check because every piece of emitted code has an
exact reference: the copy for pc *p* must behave as the interpreter's handler does with `pc = p`, the given bytecode,
and the known stack depth.

- For integer and control-flow handlers the comparison can be exhaustive over bit-vectors, or by an SMT solver. The
  toolkit has no runtime dependencies, so the design must decide whether a solver is a test-only dependency or whether
  an exhaustive or random check in TypeScript is enough for the toy.
- For handlers that call the runtime, the check is differential on generated states, including slow-path tags.
- Every fact used to delete a check is validated where it is produced.

The idea of facts keyed to SSA value ids and of re-proving every translation came partly from Ralf Anton Beier's talk
"Change the Tires, Not the Car" at Wasm Research Day 2026 (pulseengine.eu), which carries value-range facts between
tools in a Wasm custom section, keyed to SSA value ids and dropped with their value, and re-proves each translation
with SMT. That work fuses Wasm components rather than specializing an interpreter.

## What the agent found in mid and ctk-c

The agent read `packages/mid/src/{ir,facts,ssa,legalize}.ts`, the optimizer passes
(`opt/{pipeline,simplify,util,alias,inline,licm,gvn,ranges}.ts`), the toolkit guide's sections on block parameters, side
tables and the interpreter, and ctk-c's entry and builtins (`apps/c/src/index.ts`, `sema/builtins.ts`,
`lower/builtins.ts`). Four findings shape the design.

- **mid's existing facts are attributes of operations, not of values.** Flags such as `nsw`, `nuw`, `exact` and
  `inbounds` sit on the op and are checked by mid's interpreter as poison. Nothing attaches a property to an SSA value
  independently of the op that made it.
- **`tk.attr(name)` is the storage the facts design wants.** It is a side table keyed by value and held weakly. Without
  `follows: 'replace'`, an entry does not move to a replacement value, and clones copy their entries. That is the
  "dropped with the value, never moved" rule, already implemented.
- **mid has no scalar replacement of frame slots.** `gvn` forwards stores to loads within its scope and `deadSlots`
  removes write-only slots, but no pass promotes `stack.slot` memory to SSA values. The specializer therefore keeps the
  interpreter's private memory abstract itself.
- **ctk-c compiles the toy as expected.** `pc` and `sp` are SSA values (parameters of the loop block); `stack[16]`,
  `locals[3]` and the fetched `Ins` are `stack.slot`s; and the fetch `Ins in = code[pc]` is a 2-byte `memory.copy` into
  a slot followed by a byte load. The specializer has to see through that copy from constant memory to fold the fetch.

```text
$ node apps/c/bin/ctk-c.mjs toy.c -nostdlib --mid -O0     (abridged)
fn run(%0, %1) {
  entry:
    %3 = frame.enter
    %5 = stack.slot %3, size=64, align=4
    %6 = stack.slot %3, size=12, align=4
    %7 = stack.slot %3, size=2, align=1
    ...
    jump loop1(%11, %10)
  loop1:
    %13 = arg
    %116 = arg
    ...
    memory.copy %7, %16, %17
    %18 = i32.load8_u %7 align=1
    switch %18 [0 -> case5(), ..., 7 -> case12()], swexit4(%13, %116)
```

The hosted toy already runs natively through ctk-c, printing `sum(0..4)` and `sum(1000)`:

```text
$ node apps/c/bin/ctk-c.mjs toy-main.c --run --engine native
0
0
1
3
6
499500
```

## Scope and plan

CTK-045 is a design and two spike steps, on the toy only.

1. **Design document**, recording the pass's API early (intrinsics, the `specializeMid` entry point, value facts,
   `refine`), the algorithm and its termination argument, how the private memory stays abstract, the facts
   representation on `tk.attr`, the per-copy check, and the constant-object fact kind.
2. **Spike step 1**: the toy compiled by ctk-c, specialized on the `sum(n)` bytecode, cleaned up by mid's optimizer. The
   result must match the SSA above in shape, give the interpreter's outputs natively, and pass the per-copy check.
3. **Spike step 2**: facts on a tagged variant of the toy, removing the loop counter's tag and overflow checks, with
   each fact validated.
4. **Stop**, and report instruction counts (interpreted against specialized) and a go/no-go assessment for QuickJS,
   listing what `JS_CallInternal` will need: switch dispatch instead of computed gotos, `goto exception` and catch
   markers on the stack, `sp` passed into runtime calls such as `js_add_slow(ctx, sp)`, and generator frames.

Testing follows the user's rule for this phase of the project: targeted local tests while building, one narrowed
native checkpoint at the end. Because the pass changes `packages/mid`, that checkpoint must include the real-world C
suites.

```mermaid
flowchart LR
  C[interpreter in C] -->|ctk-c| M[mid: interpreter function]
  B[bytecode, constant] --> S
  M --> S[CTK-045: specialize on pc]
  S --> F[facts on SSA values]
  F --> O[mid optimizer]
  O --> N[native / Wasm]
  S -.-> K[per-copy check]
  style S fill:#ffd84a,color:#101418
```

## Relation to other tickets

- **CTK-JS-020** owns QuickJS: switch dispatch and annotations patched into `quickjs.c`, the bytecode dump at build
  time, binding each function's bytecode to its specialized code with the interpreter as fallback, callee folding and
  the build-time heap snapshot, a new private app, and a test262 baseline. It merges CTK-045's branch once the pass
  works on the toy and records its requirements on the pass in its own design.
- **CTK-JS-019** builds apps/js's own front end and test262 baseline; CTK-JS-020 reuses its test262 runner where it
  fits, so the two engines get comparable coverage numbers.
- The two JavaScript engines have different jobs. The QuickJS route runs all of JavaScript at once with QuickJS's
  semantics, and its speed is bounded by QuickJS's runtime (tag tests where facts do not reach, shape lookups,
  reference counting). apps/js remains the fast, V8-shaped engine with profiles and inline caches
  ([[PROJECT REPORT - CTK-JS-018 Integrated - Property Access as TurboFan Does It, Merged, Verified and Measured - A Technical Deep Dive]]).
  Together with node, each is a differential oracle for the other.

## Risks

- **Code size**: each bytecode instruction becomes a copy of its handler's specialized body. QuickJS's slow paths are
  calls, which limits the growth.
- **Compile time** grows with the interpreter function's size times the bytecode length; `JS_CallInternal` is very
  large.
- **Escaping stack pointers**: any runtime call that receives a pointer into the operand stack forces those slots into
  memory at that call. The spike should report how many slots stay in memory and why.
- **Termination on real interpreters** depends on the stack depth being a function of the pc; an interpreter that
  violates it needs a key of `(pc, depth)` or must be refused.

## Related

- Explainer: "Compiling by specializing an interpreter" (claude.ai artifact, private), a copy in the ticket's
  `sources/`.
- [[PROJECT REPORT - CTK-JS-019 Our Own Front End and a test262 Baseline - A Technical Deep Dive]]
- [[PROJECT REPORT - CTK-JS-017 V8 against ours on sched, props and nbody - A Technical Deep Dive]]
- Ticket: `ttmp/2026/12/11/CTK-045--interpreter-specialization-in-mid-first-futamura-projection-with-facts-keyed-to-ssa-values-and-a-per-copy-check/`
  in the worktree above.
