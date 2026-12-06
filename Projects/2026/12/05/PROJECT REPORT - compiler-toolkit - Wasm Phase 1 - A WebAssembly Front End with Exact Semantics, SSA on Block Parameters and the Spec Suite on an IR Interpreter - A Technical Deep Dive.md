---
title: "Wasm phase 1: a WebAssembly front end with exact semantics, SSA on block parameters, and the spec suite on an IR interpreter"
aliases:
  - CTK-006 phase 1
  - apps/wasm front end
  - Wasm front end on the compiler toolkit
tags: [project, compilers, webassembly, ssa, typescript]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-006/wasm
package: "@go-go-golems/ctk-wasm (private, apps/wasm)"
tickets: [CTK-006]
code_revisions: [7e9d8ef, 6cafcc1, 3941a30, 369ee17]
related:
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# Wasm phase 1: a WebAssembly front end with exact semantics

Ticket CTK-006 builds a compiler from WebAssembly to native code on `@go-go-golems/compiler-toolkit`, the TypeScript compiler library described in [[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive|the toolkit report]]. The first target is x86-64 on Linux and the second is RV32 on the ESP32-P4. The compiler is measured against wazero, a Go WebAssembly runtime with an optimizing compiler for amd64. The user set the priority when the project moved from RV32 to x86-64: "i don't care about compile time so much at first but about the speed of the result".

The design divides the work into five phases. Phase 0 builds the benchmarks and the baselines, phase 1 the front end, phase 2 a first x86-64 backend, phase 3 the optimizer and the backend's quality, and phase 4 the RV32 target. This report covers phase 1. It decodes and validates binary modules, translates them into an SSA intermediate representation, and gives every operation of that IR an executable meaning. Phase 0 ran in parallel and has its own report.

The central decision of phase 1 is that the front end is also the reference interpreter. Every op in the IR has an `eval` with the exact semantics of WebAssembly, so a translated module can be run before any machine code exists, and the official spec test suite can be run against the translation itself. Phase 1 passes that suite: all of WebAssembly 1.0 and all of 2.0 except SIMD, with 46,173 passing commands and none failing. Sections 1 and 2 introduce WebAssembly through a small example and explain why the interpreter comes first. Sections 3 to 7 cover the decoder, the validator, the translation into SSA, the IR and the representation of numbers. Sections 8 to 10 cover the runtime, the test runner and the results. Sections 11 to 13 explain what the interpreter is not, what the toolkit lacked, and what phase 2 will do with the IR.

> [!summary]
> - **The IR runs, and the spec suite is run on it.** One op per computing WebAssembly instruction, 194 ops in all, each with an `eval` that has the exact semantics of WebAssembly. v1 (WebAssembly 1.0): 18,830 commands pass and none fail. v2 (2.0 without SIMD): 27,343 pass and none fail. The skips are the 430 and 602 modules that exist only in the text format, which the front end does not parse.
> - **Locals become SSA during translation, with block parameters instead of phi nodes.** The translator follows Braun et al. (2013): blocks are sealed when all their predecessors are known, reads in unsealed blocks create incomplete parameters, and trivial parameters are removed. A loop header receives parameters only for the locals the loop changes.
> - **Numbers are represented so that the spec's bit-exact tests can pass.** i32 is a JavaScript number and i64 a BigInt. f32 and f64 are carried as their bit patterns, because a JavaScript number does not preserve a NaN's payload. Conversions from i64 to f32 round once, not twice.
> - **The runner is stricter than wazero's and was tested by breaking the semantics.** Error messages must match the expected ones, and specific NaNs must match bit for bit. Deliberately wrong `f32.neg`, `i32.add` and `select` were each detected.

## 1. The project and where phase 1 sits

The design measures the compiler by the speed of the code it produces, on the same `.wasm` files and the same machine as two references: wazero v1.9.0's optimizing compiler, and the benchmark's C source compiled natively by clang `-O2`. The goal of phase 3 is a geometric-mean run time at or below wazero's over the benchmark set, with every spec test passing. Correctness is checked before speed is measured, and phase 1 is where correctness gets a definition that every later phase can run.

```mermaid
flowchart LR
  bin[".wasm bytes"] --> dec["decode<br/>(binary.ts)"]
  dec --> val["validate<br/>(validate.ts)"]
  val --> tr["translate to SSA<br/>(translate.ts)"]
  tr --> ir["wasm IR<br/>every op has eval"]
  ir --> run["module.run:<br/>reference interpreter"]
  run --> spec["spec runner<br/>46,173 commands pass"]
  ir -. phase 3 .-> opt["optimizer"]
  ir -. phase 2 .-> x64["x86-64 backend"]
  style ir fill:#e8f0ff
  style spec fill:#e8ffe8
```

The application lives at `apps/wasm` in the compiler-toolkit monorepo (`/home/manuel/code/wesen/go-go-golems/compiler-toolkit`), on branch `ctk-006/wasm`. It is a private workspace package, `@go-go-golems/ctk-wasm`, of about 3,550 lines of TypeScript in `src/` and 450 lines of tests. It imports the toolkit by package name, as the monorepo's rules require of every application. The toolkit itself was not changed in this phase.

## 2. WebAssembly in one example

A WebAssembly module is a sequence of sections: types, imports, functions, tables, memory, globals, exports, a start function, element segments, code and data. A function's code is a sequence of instructions for a stack machine. An instruction pops its operands from an operand stack and pushes its results. A function also has **locals**, mutable variables addressed by index, whose first entries are the parameters.

Control flow in WebAssembly is structured. There is no arbitrary jump. `block`, `loop` and `if` open nested constructs that close with `end`, and each construct defines a **label**. A branch `br n` targets the label of the n-th enclosing construct, counting from the innermost as 0. Branching to a `block` or an `if` continues after its `end`. Branching to a `loop` continues at its start. `br_if n` branches if the popped value is not zero, and `br_table` branches to one of several labels by an index.

This C function serves as the example throughout the report:

```c
int sum(const int *a, int n) {
  int s = 0;
  for (int i = 0; i < n; i++) s += a[i];
  return s;
}
```

Compiled with `clang --target=wasm32 -O1 -fno-unroll-loops -fno-vectorize` and linked with rust-lld, it becomes this instruction sequence. The listing was produced by the ticket script `scripts/04-print-instructions.ts`, which prints the decoder's output indented by nesting depth.

```text
block                    ;; label 1 (outer)
  block                  ;; label 0 (inner)
    local.get 1
    i32.const 1
    i32.ge_s
    br_if 0              ;; n >= 1: continue after the inner block
    i32.const 0
    local.set 2          ;; result = 0
    br 1                 ;; continue after the outer block
  end
  local.get 0  local.set 0
  local.get 1  local.set 1
  i32.const 0  local.set 3          ;; s = 0
  loop                   ;; label 0 inside the loop
    local.get 0  local.tee 0  i32.load align=4
    local.get 3  i32.add  local.tee 3  local.set 2     ;; s += *p; result = s
    local.get 0  i32.const 4  i32.add  local.set 0     ;; p += 4
    local.get 1  i32.const -1  i32.add  local.tee 4  local.set 1   ;; n -= 1
    local.get 3  local.set 3
    local.get 4
    br_if 0              ;; n != 0: back to the loop's start
  end
end
local.get 2
```

The compiler turned the index loop into a pointer that advances by 4 and a counter that counts down. Local 0 is the pointer, local 1 the counter, local 2 the result, local 3 the sum and local 4 a temporary. There are also copies that do nothing, such as `local.get 0` followed by `local.set 0`. Section 5 shows how the translator removes the locals entirely.

A module must be **validated** before it runs. Validation checks that every instruction finds operands of the right types on the stack, that every branch targets an existing label with the right types, and that every index names something that exists. The specification defines an algorithm for this, which phase 1 implements.

## 3. Why the front end is an interpreter too

A compiler needs a definition of correct output. For WebAssembly, the definition is the specification, and its executable form is the spec test suite: scripts of modules and assertions, such as `assert_return` for a call's expected result, `assert_trap` for an expected trap, and `assert_invalid` and `assert_malformed` for modules that must be refused. wazero's maintainers ship the suite converted to JSON scripts and binary modules inside wazero's Go module, so it is available offline from the module cache: `$(go env GOMODCACHE)/github.com/tetratelabs/wazero@v1.9.0/internal/integration_test/spectest/{v1,v2}/testdata`.

The question is what to run the assertions against before the backend exists. One answer is a separate interpreter that executes the instruction sequence directly. That interpreter would test the decoder and the validator, but not the translation into SSA, which is where the compiler's own mistakes would be. It would also hold a second copy of the semantics, which the compiler's IR would have to agree with without any check that it does.

The design takes the other answer. Each op of the IR carries an `eval` lambda with the exact semantics of its WebAssembly instruction, and the toolkit's `module.run` executes the IR. The suite therefore tests decoding, validation and translation together, at the level that every later stage starts from. The same mechanism serves phase 3: each optimization pass can be checked by running the suite on its output. Phase 2 uses it as the reference for the native code.

This decision has a cost. Everything that the semantics depend on must be in the IR: traps, the exact bits of floating-point values, memory bounds and the depth of calls. Sections 6 to 8 show what that required.

## 4. Decoding and validation, calibrated by the suite's messages

The decoder (`src/binary.ts`, 576 lines) reads every section, including the eight forms of element segment in WebAssembly 2.0 and the instructions behind the `0xFC` prefix. The validator (`src/validate.ts`, 437 lines) is the specification's algorithm. It keeps an operand-type stack and a control stack of frames, one per open construct. Each frame records the construct's label types, the height of the operand stack at its start, and whether the code after a branch is unreachable. In unreachable code, popping from an empty stack yields an unknown type that matches any expected type. This is how the specification makes code after `br` or `unreachable` valid without being executed.

The suite expects specific messages for `assert_malformed` and `assert_invalid`, and the runner requires them to match (section 9). The first run of the decoder over every binary module of both suites showed where its structure differed from the reference interpreter's. The diary records each mismatch with its message. They are summarized here because each one corrected a rule, not just a message.

| What the run showed | Cause | The rule now |
|---|---|---|
| `expected ok got malformed: unexpected content after last section` for every module with data | The section order table placed data count (12) after data (11) | The order is 0–9, 12, 10, 11 |
| `expected malformed: unexpected end got … magic header not detected` | A file shorter than four bytes was checked for its magic first | A short file is "unexpected end" |
| `expected … integer representation too long got … unexpected end of section or function` | Reads were limited to the current section | The reference interpreter reads past the section's end and reports a size mismatch afterwards, so an overlong LEB128 is still "integer representation too long" |
| `expected invalid: type mismatch got ok` in `unreached-invalid` | In 1.0, all labels of a `br_table` must have the same types even in unreachable code | Enforced when reference types are off |
| `expected malformed: integer representation too long got … malformed function type` | Type codes were read as single bytes | Type codes are signed 7-bit LEB128 numbers, so `e0 7f` is too long |
| `expected invalid: unknown data segment got malformed: data count section required` | The data count section was required unconditionally | It is required only if a data section exists |

Several of these trace back to one fact. The reference interpreter's decoder is the practical specification of the messages, and two of its structural choices decide the messages of whole groups of tests: it does not limit reads to the current section, and it reads every integer as an `sN` or `uN` LEB128 with a bit count. The limits flag, for example, is read as a 1-bit unsigned LEB128 (`uN(1)`), and the LEB128 rules for that bit count give the message the suite expects for a malformed flag, "integer representation too long"; reading it as a plain byte gave "integer too large".

The two suites are also run with different features. The v1 suite is the 1.0 suite, and some of its modules are malformed or invalid only without the 2.0 features. The same bytes `0xFC 0x00` are malformed in 1.0 and a saturating conversion in 2.0. The decoder and the validator therefore take feature flags, and the runner sets them per suite.

## 5. From a stack machine to SSA on block parameters

The IR uses the toolkit's `tk.frag.edges` fragment, in which a block has **parameters** and every branch passes **arguments** to its target's parameters. This is the form wazero and Cranelift use. It expresses the same information as phi nodes, which choose a value according to the predecessor a block was entered from. A phi's operand for predecessor P becomes the argument that P's branch passes. The form suits a backend, because the arguments on an edge are exactly the copies that edge must perform.

### 5.1 Control

The translator maps WebAssembly's constructs onto blocks as follows.

- A `loop` starts a header block. Its parameters are the loop's parameters, and a branch to the loop jumps back to the header.
- A `block` or `if` gets an end block, whose parameters are the construct's results. The end block is created on the first branch to it, or at an `if` without `else`. A block that nothing branches to costs nothing: code continues in the current block.
- `br_if` becomes a conditional branch to the target and to a new block that holds the code after the `br_if`. `br_table` becomes a `switch`.
- A branch to the function's own label is a return.

Values on the operand stack never need block parameters. A value pushed before a construct is defined in a block that dominates every block of the construct, so every use inside the construct can refer to it directly. Only the results of constructs and the locals need parameters.

### 5.2 Locals with Braun et al.

Locals are the hard part. A local is a mutable variable, and SSA requires every value to have one definition. The translator uses the algorithm of Braun, Buchwald, Hack, Leißa, Mallon and Zwinkau, "Simple and Efficient Construction of SSA Form" (CC 2013), which builds SSA during translation without computing dominance frontiers first. The algorithm keeps, per block, the current value of each local the block has written. Reading a local in a block that has not written it asks the block's predecessors:

- If the block has one predecessor, the value is that predecessor's current value of the local.
- If it has several, the block gets a new parameter for the local, and each predecessor's current value becomes an operand of the parameter.
- If the block is not yet **sealed** — some of its predecessors are not yet known — the parameter is created without operands and recorded as **incomplete**. Its operands are added when the block is sealed. A loop header is unsealed until the loop's back edges have been translated, and an end block is unsealed until its `end`.

A parameter whose operands are all the same value, or the parameter itself, is **trivial**: it carries no information, so it is replaced by that value and removed. Removing it can make other parameters trivial, namely those that had it as an operand, so the removal recurses into them.

With block parameters instead of phis, the operands of a parameter live on the incoming edges, not in the parameter. The translator therefore keeps a registry of each block's incoming edges, as pairs of a terminator and an edge index. This is the core of the implementation, in `src/translate.ts`:

```ts
readVarRec(x: number, blk: Block): Value {
  let v: Value;
  if (!this.sealed.has(blk)) {
    v = this.newVarParam(blk, x);                 // incomplete: operands added at seal()
    this.incompleteOf(blk).set(x, v);
    this.incompleteSet.add(v);
  } else if (blk === this.entry) {
    v = this.zeroOf(x);                            // a declared local starts at zero
  } else {
    const preds = new Set(this.incoming.get(blk)!.map(e => e.t.block as Block));
    if (preds.size === 1) v = this.readVar(x, [...preds][0]);
    else {
      v = this.newVarParam(blk, x);
      this.writeVar(x, blk, v);                    // breaks cycles through loops
      v = this.addOperands(x, v);
    }
  }
  this.writeVar(x, blk, v);
  return v;
}

addOperands(x: number, p: Value): Value {
  const blk = p.block as Block;
  this.incompleteSet.add(p);                       // not re-examined while half-filled
  for (const e of this.incoming.get(blk)!) {
    const v = this.readVar(x, e.t.block as Block);
    const edge = e.t.edges[e.k];
    e.t.setEdge(e.k, blk.to(...edge.args, v));     // the operand is a new argument on the edge
  }
  this.incompleteSet.delete(p);
  return this.tryRemoveTrivial(p);
}
```

(The listing abbreviates the code for the map of incomplete parameters.) Removing a trivial parameter j has to edit every incoming edge, removing argument j, before the parameter's uses are replaced and the parameter is erased. One subtlety cost a debugging round. While a parameter's operands are being added one edge at a time, the parameter must not be examined as the user of another parameter that is being removed. Otherwise it is found trivial on the edges filled so far and removed while edges remain to be filled. The `incompleteSet` excludes such parameters from the recursive check.

### 5.3 The example, translated

`npm run wasm -- ir sum.wasm sum` prints the IR of the example:

```text
fn sum(%0, %1) {
  entry:
    %2 = i32.const 1
    %3 = i32.ge_s %1, %2
    br %3, end2(), next1()
  next1:
    %4 = i32.const 0
    jump end3(%4)
  end2:
    %5 = i32.const 0
    jump loop4(%0, %5, %1)
  end3:
    %15 = arg
    ret %15
  loop4:
    %6 = arg
    %8 = arg
    %12 = arg
    %7 = i32.load %6 align=4
    %9 = i32.add %7, %8
    %10 = i32.const 4
    %11 = i32.add %6, %10
    %13 = i32.const -1
    %14 = i32.add %12, %13
    br %14, loop4(%11, %9, %14), next5()
  next5:
    jump end3(%9)
}
```

```mermaid
flowchart TD
  entry["entry<br/>%3 = n >= 1"] -->|true| end2["end2<br/>%5 = 0"]
  entry -->|false| next1["next1<br/>%4 = 0"]
  end2 -->|"(%0, %5, %1)"| loop4["loop4(%6 p, %8 s, %12 n)<br/>%9 = s + load(p)<br/>%11 = p + 4<br/>%14 = n - 1"]
  loop4 -->|"%14 ≠ 0: (%11, %9, %14)"| loop4
  loop4 -->|"%14 = 0"| next5["next5"]
  next1 -->|"(%4)"| end3["end3(%15)<br/>ret %15"]
  next5 -->|"(%9)"| end3
  style loop4 fill:#e8f0ff
```

The function had five locals. The loop header `loop4` has three parameters: the pointer (%6, local 0), the sum (%8, local 3) and the counter (%12, local 1). Local 4 is written before it is read in each iteration, so its read finds the value in the same block and needs no parameter. Local 2, the result, is written in the loop but read only after it. Its read happens in `end3`, which has two predecessors, so `end3` receives the one parameter %15, with the argument 0 from `next1` and %9 from `next5`. The copies `local.get 0; local.set 0` and `local.get 3; local.set 3` left no trace, because a `local.set` of the value the local already holds only records the same value again.

The IR still has an `end2` block that only jumps on. It comes from the inner `block`'s end, and merging it with `entry` is a job for the CFG simplification of phase 3.

### 5.4 Several results

WebAssembly 2.0 allows functions and blocks with several results. A block's results become several parameters of its end block. A call with several results is one value of type `tuple`, and `proj` values with an index select its parts. The toolkit's `ret` returns only its first argument when the IR is run, so the IR extends `ret` to return all its operands (section 12).

## 6. The IR

The IR is defined in `src/ir.ts`. It has 194 ops: the edges fragment's control ops (`param`, `arg`, `jump`, `br`, `switch`, `ret`, `trap`), one op per WebAssembly instruction that computes a value or has an effect, and `select`, `call`, `call_indirect`, `proj` and `unreachable`. The ops are named as WebAssembly names its instructions: `i32.add`, `f64.convert_i64_u`, `i64.load32_u`, `memory.copy`, `table.grow`.

A naming question had to be settled first. One op per instruction makes selection easy, because the backend can tell `i32.add` from `i64.add` by the op's name without inspecting types. It also produces far more ops than one TypeScript `.op()` chain can hold. A sibling port had found that TypeScript's type-depth limit allows about 45 ops per chain. The front end follows that port's solution: each family of ops is a fragment defined with `define<…>`, whose type is a mapped type over the family's names, so a whole family costs one step of type depth. The numeric family is built from the tables of `numeric.ts`:

```ts
const numeric = tk.fragment('wasm-numeric').define<Ops<Unary, 1> & Ops<Binary, 2>>(ir => {
  for (const [name, fn] of Object.entries(BINARY)) {
    const f = fn as (a: unknown, b: unknown) => unknown;
    ir.op(name, {
      args: 2,
      eval: ([a, b]) => f(a, b),
      type: SIGS.get(name)!.results[0],
      ...(TRAPPING.has(name) ? { effect: 'trap' } : {}),
    });
  }
  // …and the same loop over UNARY
});

export const Wasm = tk
  .ir('wasm')
  .use(tk.frag.edges, typeMember, numeric, memory, tables)
  .op('i32.const', { attrs: { value: 'i32' }, type: 'i32', eval: (_, { value }) => value })
  // …constants, select, globals, calls, proj, unreachable
  .extend('ret', { control: (a: unknown[]) => ({ ret: a }) });
```

The IR is designed for the backend. Its properties are listed here because phase 2's instruction selection depends on each of them.

| Property | How it is represented |
|---|---|
| The operation and the operand type | The op's name, e.g. `i32.add` or `i64.add` |
| Every value's type | A `type` member: `i32`, `i64`, `f32`, `f64`, `funcref`, `externref`, or `tuple` for a call with several results. Block parameters get theirs from a side table, `ARG_TYPE`, because the toolkit's `arg` op has no attribute. New parameters are created with `typedParams()` so that no value is untyped. |
| Constants | `value` on `i32.const` (a number) and `i64.const` (a BigInt); `bits` on `f32.const` and `f64.const` |
| Memory accesses | `offset` and `align` attributes, which become an addressing mode's displacement |
| Operations that can trap | An `effect`: `trap` on the numeric ones (division, remainder, truncation), `read`/`write` on memory and globals, `call` on calls. Dead-code elimination keeps them and code motion leaves them in place. |

## 7. Numbers

The `eval` lambdas compute in JavaScript, which has one numeric type, the IEEE double, and arbitrary-precision BigInts. The spec suite tests the exact results of every numeric instruction, including bit patterns. The representation of each WebAssembly type was therefore chosen before any `eval` was written.

| Wasm type | Representation in `eval` | Reason |
|---|---|---|
| i32 | A JavaScript number, signed; every result goes through `\| 0` | A double holds every 32-bit integer exactly, and the bitwise operators work on 32 bits |
| i64 | A BigInt, signed; every result goes through `BigInt.asIntN(64, …)` | A double cannot hold 64 bits. A pair of numbers would put carry logic in every `eval`, while BigInt code reads like the specification. |
| f32 | Its bit pattern, an unsigned 32-bit number | A JavaScript number does not preserve a NaN's payload |
| f64 | Its bit pattern, an unsigned 64-bit BigInt | The same |

### 7.1 NaN payloads

An IEEE NaN has a sign and a payload, and WebAssembly specifies them for the operations that do not compute: `neg` flips the sign bit, `abs` clears it, `copysign` combines two values' bits, and `reinterpret`, loads, stores, `select` and calls move bits unchanged. The suite tests this exactly. JavaScript engines do not guarantee that a NaN keeps its bits when it passes through a number. In practice, negating a NaN as a number can produce the NaN unchanged, with its sign bit not flipped.

The front end therefore never turns a float into a number for these operations. They are integer operations on the bits:

```ts
'f32.copysign': (a: number, b: number) => ((a & 0x7fffffff) | (b & 0x80000000)) >>> 0,
'f64.copysign': (a: bigint, b: bigint) => (a & F64_MAG) | (b & F64_SIGN),
```

Arithmetic converts the bits to a number through a shared `ArrayBuffer`, computes, rounds to f32 with `Math.fround` where needed, and converts back. If the result is a NaN, the conversion back produces the **canonical** NaN, `0x7fc00000` for f32. The specification allows any arithmetic NaN as the result of an arithmetic operation, and a canonical NaN is an arithmetic NaN (spec section 4.3.3), so this one result satisfies both the `nan:canonical` and the `nan:arithmetic` assertions of the suite.

The mutation test in section 9 confirmed that the problem is real. With `f32.neg` computed through a number, the suite reported `f32_bitwise:369 assert_return: neg(2143289344) = [2143289344], expected [4290772992]`. In hexadecimal, the negation of `0x7fc00000` returned `0x7fc00000` and not `0xffc00000`.

### 7.2 Rounding once

Converting an i64 to f32 has a trap of its own. The obvious code is `Math.fround(Number(v))`, but that rounds twice: once from 64 bits to the 53-bit significand of a double, and again to the 24-bit significand of an f32. WebAssembly requires one rounding, from the exact integer to the nearest f32. The two give different results when the first rounding moves a value onto the midpoint between two f32 values, where the second rounding then goes to the even one. A verified instance:

```text
v                    = 2^60 + 2^36 + 1  = 1152921573326323713
Number(v)            = 2^60 + 2^36            (the +1 is lost; now exactly halfway between two f32s)
fround(Number(v))    = 2^60                   (ties to even: rounds down)
f32.convert_i64_s(v) = 2^60 + 2^37            (rounded once: the remainder 2^36 + 1 is above half, so it rounds up)
```

`bigToF32` in `src/numeric.ts` therefore rounds the BigInt itself to 24 significant bits, with round-to-nearest-even on the exact remainder, and hands `Math.fround` a value it represents exactly. Values below 2^53 are exact as doubles and take the simple path.

### 7.3 The other corners

Some instructions have no direct JavaScript counterpart. `nearest` rounds half to even and keeps the sign of zero, where `Math.round` rounds half toward +∞: `Math.round(2.5)` is 3, and `f64.nearest` of 2.5 is 2. WebAssembly's `min` and `max` return a NaN if either operand is one and order −0 below +0; `Math.min` and `Math.max` behave the same way on numbers; `fmin` and `fmax` still test for NaN explicitly before calling them, and the conversion back to bits makes the NaN canonical. The trapping conversions from float to integer distinguish NaN, which is "invalid conversion to integer", from values out of range, which are "integer overflow", and the saturating 2.0 conversions clamp instead of trapping.

## 8. The runtime, traps and the depth of the JavaScript stack

`src/runtime.ts` holds instances. An instance contains linear memory, tables, globals, data and element segments, imports and exports. It also implements linking: imports are resolved against registered modules and checked for type, which the suite tests with `assert_unlinkable`. A load's `eval` computes its effective address and traps if the access does not fit in memory:

```ts
function ea(ctx: Instance, p: number, offset: number, n: number): number {
  const a = (p >>> 0) + offset;
  if (a + n > ctx.mem0().size) trap('out of bounds memory access');
  return a;
}
```

This check is the interpreter's. Native code on x86-64 will not perform it: the design reserves 8 GiB of address space per memory, so every address a 32-bit index plus a 32-bit offset can form lies inside the reservation, and an access beyond the current size faults on an unmapped page. The interpreter cannot do that, so it checks explicitly.

A trap is a thrown `Trap` error whose message is the specification's, such as "integer divide by zero" or "out of bounds memory access". The runner matches it against `assert_trap`.

Call depth produced the most unusual bug of the phase. The suite's `assert_exhaustion` commands expect unbounded recursion to trap with "call stack exhausted". The interpreter counts call depth against a limit, but the JavaScript stack ran out first. The first run reported this:

```text
call:273 assert_exhaustion: mutual-runaway threw SyntaxError: Invalid regular expression: /call stack/i: Maximum call stack size exceeded
```

The stack overflow was caught correctly. The handler then tested the `RangeError`'s message with a regular expression, and compiling the expression needed stack too. The handler now tests the message with `includes`. If that also overflows, the new error is again a stack overflow, and an outer `invoke` turns it into the trap. Other `RangeError`s pass through as bugs. A bisection over `fac-rec`'s argument measured the real limit: 1,536 WebAssembly frames at node's default stack size, and 8,192 with `--stack-size=4000`, which `npm run spec` passes. The interpreter also caps memories at 16,384 pages (1 GiB). `memory.grow` beyond that returns −1, which the specification allows.

## 9. The spec runner

`src/spec/runner.ts` executes wazero's JSON scripts in place. It supports `module`, `register`, `action` (invoke and get), `assert_return` with the NaN classes, `assert_trap`, `assert_exhaustion`, `assert_invalid`, `assert_malformed`, `assert_unlinkable` and `assert_uninstantiable`. It provides the `spectest` host module, as wazero's `spectest.wat` defines it: globals of value 666 or 666.6 in each type, a table of 10 to 20 entries, a memory of one to two pages, and print functions that discard their arguments.

The runner is stricter than the one wazero runs on the same data. wazero's runner checks only that a malformed or invalid module is refused, and accepts any NaN where a specific NaN is expected. Ours requires the refusal's message to match and compares specific NaNs bit for bit. Message matching has one policy function:

```ts
export function messageMatches(actual: string, expected: string): boolean {
  const e = ALIASES[expected] ?? expected;
  if (actual.startsWith(e)) return true;
  return TRUNCATED.includes(e) && TRUNCATED.some(t => actual.startsWith(t));
}
```

`ALIASES` maps the names that changed between the v1 and v2 suites, such as "invalid UTF-8 encoding" and "malformed UTF-8 encoding". `TRUNCATED` is a class of messages that all say the input ended too early. Five binary modules are refused with "length out of bounds" where the script expects "unexpected end of section or function": a vector's or name's length is larger than what remains. Which message the reference interpreter gives depends on when it checks, so the runner accepts either.

A runner that reports no failures could be checking nothing. When the whole v1 suite passed on its first full run, the front-end agent broke the semantics deliberately to see the runner fail. The changes were restored from copies afterwards.

- `f32.neg` computed through a JavaScript number failed `f32_bitwise`, with the message quoted in section 7.1.
- `i32.add` returning a wrong result when its second operand is 1, together with `select`'s operands swapped in the translator, gave `v1: 563 passed, 77 failed` over the scripts `i32 select loop fac`. One of the failures was `select:180 assert_return: select_i32(1, 2, 1) = [2], expected [1]`.
- A first `i32.add` mutation, wrong only when an operand is 7, was not detected, because no `i32` test adds 7. The suite is thorough but not exhaustive.

Every translated module is also checked with the toolkit's `tk.std.verifySSA`, which verifies that every block ends in exactly one terminator, that every value's argument appears in its use list, and that every definition dominates its uses. Both suites pass with the toolkit's runtime checks on as well (`TK_CHECKS=1`), which wrap values in proxies that refuse invalid accesses.

## 10. Results

The final run on the committed state:

| Suite | Features | Passed | Failed | Skipped | Refused with another message |
|---|---|---:|---:|---:|---:|
| v1 | WebAssembly 1.0 | 18,830 | 0 | 430 | 0 |
| v2 | 2.0: sign extension, saturating conversions, multi-value, bulk memory, reference types | 27,343 | 0 | 602 | 1 |

Every skip is a module given in the text format (`"module_type": "text"`): an `assert_malformed` or `assert_invalid` case that only exists as text. The skip counts equal the counts of such commands in the scripts exactly, so no binary module and no value was skipped. The one refusal with another message is `select.json:324`. Its source text was `(select (result))`, an explicit empty result list, but the converter encoded it as the untyped `select` instruction, `0x1b`, for which "type mismatch" is the correct error. No binary decoder can recover the difference. The 57 `simd_*` scripts of v2 are out of scope and listed by name in the output.

The whole suite runs in about 5 to 6 seconds: 5.0 s in the agent's measurement with `verifySSA`, and 6.35 s of wall time in the main agent's rerun. With `TK_CHECKS=1` it takes 16.3 s. The slowest scripts are those that move memory: `memory_grow` 758 ms, `memory_copy` 420 ms and `memory_fill` 411 ms. `npm test` runs 42 representative scripts and the unit tests, 58 tests in all, once normally and once with `TK_CHECKS=1`. That takes about 3 seconds and runs from the repository root as part of the monorepo's tests.

## 11. What the interpreter is not

The interpreter is an oracle, not a runtime. The test case is `fib`, the recursive Fibonacci function, compiled from C with `-O2`. Its IR shows that clang turned the second recursive call into a loop: `loop3` calls `fib(n-1)`, adds the result to an accumulator, and continues with `n-2`. In that form `fib(25)` makes 121,393 calls and `fib(35)` makes 14,930,352, which a JavaScript model of the loop confirms. The interpreter takes 465 ms for `fib(25)`, about 3.8 µs per call with its loop iteration. A probe on the same machine before phase 0 timed wazero's compiled code at 33 ms for `fib(35)`, about 2.2 ns per call. The interpreter is therefore roughly 1,700 times slower than wazero. That figure comes from one measurement of each and gives an order of magnitude, not a benchmark result. Phase 0's harness produces the proper baselines.

The speed of the interpreter does not matter for its purpose. The suite's largest scripts finish in under a second, and the benchmarks will be checked against native code and wazero by their checksums, not against the interpreter.

## 12. What the toolkit lacked

Phase 1 did not change the toolkit. Four gaps were worked around in the application and recorded for a later toolkit change.

1. **`ret` returns one value.** `tk.frag.edges` defines `ret`'s run-time behaviour as `control: a => ({ ret: a[0] })`. Multi-value needs all operands. `IR.extend` replaces the behaviour for this IR alone, but a multi-value `ret` in the fragment would serve every IR.
2. **Block parameters have no attribute.** The `arg` op cannot carry a type, so types live in the `ARG_TYPE` side table, and a parameter created without `typedParams()` is untyped. A typed parameter in the fragment would remove that possibility.
3. **`tk.std.fold` knows one constant op with one attribute.** WebAssembly has four constant ops (`i32.const`, `i64.const`, `f32.const`, `f64.const`) with two attribute names, so the toolkit's constant folding cannot fold this IR. Phase 3 needs either a multi-constant fold in the toolkit or a fold of its own.
4. **A block's parameter list is typed too precisely.** `BlockOf<WasmIR>['params']` is an array of the IR's precise value type, so `indexOf` with an `AnyValue` does not type-check. The translator uses `Block<any>`.

None of the changes in the three open toolkit pull requests (#2 to #4) was needed.

## 13. What phase 2 will do with this IR

Phase 2 compiles the IR to x86-64. The example's loop shows what the backend has to recognize. The following is the code a good selector should produce for `loop4`, written by hand as a target and not compiled output. `r15` holds the base address of linear memory.

```asm
loop4:                              ; p in esi, s in eax, n in ecx
    add   eax, [r15 + rsi]          ; i32.load folded into the add, base + index addressing
    add   esi, 4                    ; p + 4
    dec   ecx                       ; n - 1, and the flags for the branch
    jnz   loop4                     ; br %14, loop4(%11, %9, %14): arguments already in place
```

Four properties of the IR make this reachable. The load's address is a 32-bit value used as an index from a pinned base, with the `offset` attribute as the displacement, and writing a 32-bit register on x86-64 zero-extends it. The guard region makes the bounds check unnecessary. The branch's condition is the result of the add, so the selector can reuse the flags the `dec` sets. The edge arguments `(%11, %9, %14)` are the copies the back edge must perform, and if the register allocator assigns each argument the register of its parameter, the copies vanish.

A backend that does less than this still has the interpreter to be checked against. Phase 2's exit criterion is that the spec suite passes on native code and every benchmark's checksum is correct. Phase 3 then makes the code fast, measuring each change against wazero.

## Open questions

- The text format is not parsed, so 1,032 text-only commands are skipped. A text parser would cover them, but none of them tests the compiler's output.
- Five binary refusals pass through the truncation class of messages instead of their exact message (section 9).
- The interpreter's depth limit is the JavaScript stack's, not its own `maxDepth`. This is enough for the suite, which needs only that unbounded recursion traps.
- The four toolkit gaps of section 12 should become one toolkit change, probably before phase 3 needs constant folding.

## Near-term next steps

- Phase 0's results (native, scalar native, wazero's compiler and interpreter on thirteen benchmarks) and its reading of wazero's amd64 code, in their own report.
- Phase 2: the x86-64 machine IR, selection with `tk.lower`, a register allocator that handles x86-64's two-address instructions and fixed registers, the C runtime with the guard region and trap handling, and the spec suite run natively.

## Key points

- The front end's IR is executable, so correctness has a definition before any machine code exists: the spec suite passes on the translation itself, and every later stage is checked against the same IR.
- Block parameters replace phi nodes, and Braun et al.'s algorithm builds them during translation. The operands of a parameter are arguments on incoming edges, so the translator needs a registry of incoming edges and must protect half-filled parameters from removal.
- Exactness required specific representations: floats as bits to keep NaN payloads, i64 as BigInt, one rounding from i64 to f32, and an explicit `nearest`, `min` and `max`.
- Every failure the suite reported changed a rule, not just a message. Most came from the reference interpreter's structure: reads past section ends, LEB128 bit counts, and the differences between 1.0 and 2.0.
- The runner was shown to detect wrong semantics, and its strictness about messages and NaN bits exceeds that of wazero's own runner on the same data.

## Project files

- `apps/wasm/src/binary.ts`, `validate.ts`: the decoder and the validator.
- `apps/wasm/src/translate.ts`: control flow to blocks with parameters, and locals to SSA.
- `apps/wasm/src/ir.ts`, `numeric.ts`: the IR and the semantics of numbers.
- `apps/wasm/src/runtime.ts`: instances, linking, memory, tables and calls.
- `apps/wasm/src/spec/runner.ts`, `main.ts`: the spec runner.
- `apps/wasm/src/cli.ts`: `decode`, `validate`, `ir` and `run`.
- Ticket: `ttmp/2026/12/05/CTK-006--apps-wasm-a-webassembly-compiler-on-the-toolkit-x86-64-first-measured-against-wazero/`. It contains the design doc `design-doc/01-…`, the front-end diary `log/02-diary-front-end.md` and the script `scripts/04-print-instructions.ts`.
