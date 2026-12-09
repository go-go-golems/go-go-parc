---
title: "ctk-js milestone 1: V8's bytecode as an SSA IR, integer functions compiled through mid, and a runtime language with its first compiler"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-038/js
pr: [37]
tickets: [CTK-038]
tags: [compiler-toolkit, javascript, v8, ignition, bytecode, ssa, jit, deoptimization, runtime, torque, dsl, project-report]
status: in-progress
---

# ctk-js milestone 1

CTK-038 adds `apps/js` to the compiler toolkit: the beginning of a JavaScript engine built after V8's design, piece by piece. It does not parse JavaScript yet. It takes the bytecode that V8 generates for a program, which node prints on request, turns each function into an SSA intermediate representation called **ign**, and interprets that representation with the values of the process running the toolkit. Functions that compute only with 32-bit integers are typed into a second IR, **tjs**, where every operation that can leave the integer range carries an explicit check; the checks that dominating branches make impossible are removed, and what remains is lowered to the toolkit's mid IR and compiled to WebAssembly or native code. When a check fails at run time, the compiled code traps and the interpreter runs the call again. Beside this pipeline, the ticket starts the engine's runtime: an object model of Smis and HeapNumbers in linear memory, a library that builds mid for it, and **rtq**, a small language in the shape of V8's Torque in which runtime functions are written, with a parser, a checker and a lowering to that library.

The work arrived as a handoff: a patch with a working spike (49 tests), three design documents, and a work order in two phases. Phase A finishes milestone 1 as the first document's task list describes it; Phase B takes rtq from a hand-written prototype to a compiled first builtin. This report explains what each part does and why it is built that way, follows one function through every stage, and records the measurements, the failures and the decisions the documents left open. The branch is `ctk-038/js`, 29 commits on `origin/main` 7f56903, in pull request [#37](https://github.com/go-go-golems/compiler-toolkit/pull/37); its last `checkpoint` gate (r1667) passed on uu and bling.

**Headline numbers:**

| | |
|---|---|
| bytecodes translated | 154 of the 191 V8 12.4 can emit (the spike: 113), each executed by a corpus program |
| corpus | 24 programs, each printing what node printed, interpreted and with its integer functions compiled (the spike: 7) |
| importer checks | every jump target compared with the one V8 printed; registers, constant indices, handler ranges; 301 functions and 28,225 instructions of fresh captures pass |
| a bug the checks found | jumps with a `Wide` prefix landed one byte short (the spike's `offset + operand`; V8 adds the prefix's byte) |
| check elimination, predicted before running | `abs`: 2 checks → 1; `ifFalse`: 120 → 71, op for op as predicted |
| random differential test | 26 integer functions × 300 argument lists through four evaluators: 7,390 ran, no disagreement |
| the width of a tagged value, measured on uu | i64 with 32-bit Smis: int32 pairs 6.57 ns an addition, 498,935 values boxed in 2,000,000; i32 with 31-bit Smis: 10.51 ns, 3,622,552 boxed |
| rtq's Number builtins against the host | 12 builtins, 26,477 (i32) and 31,803 (i64) checks per engine, on mid's interpreter, WebAssembly and native code |
| rtq compiler | 1,992 lines (parser, checker, lowering, externs, CLI); `number.rtq`'s nine builtins compile to the mid that the library builds by hand, block for block |
| tests | node 22.23.5: 174 pass in each mode; node 24.18.0: 150 pass, 24 skipped (the captures need node 22's V8) |
| gate | `checkpoint` r1667 on the final tree: PASS, 17 items, apps/js 150 per mode on uu (x86-64) and bling (AArch64); earlier `test` r1564, r1657 and `checkpoint` r1568 |

> [!summary]
> - **ign is V8's bytecode in SSA form, checked against V8's own text.** The importer reads both the bytes and the disassembly node prints, decodes the bytes, and refuses a function where its decoding and V8's text disagree. Accumulator, registers and context become SSA variables; every bytecode is one row of a translation table, and a test requires every row to be executed by a corpus program.
> - **Compiled code speculates and gives up cleanly.** tjs types a function's values as int32 and attaches checks where JavaScript would leave int32; a failed check traps, and the interpreter runs the call again from the start. After three bailouts a function is no longer tried compiled.
> - **The tagged value is an i64, by measurement.** Both layouts were built from one source and timed on uu's reserved CPU. The 64-bit layout boxes 7.3 times fewer values in integer code and is 1.6 times faster there; it costs 2 % on Smi-only additions.
> - **rtq compiles to exactly what the library builds by hand.** Because the library is the contract between the compiler and mid, the compiler's output can be compared with hand-written code block for block, and a change that keeps every value right but changes the code is still caught.

The previous report in this series covers the gate's scheduler: [[PROJECT REPORT - compiler-toolkit - gated Overcommit - Jobs Charged Their Measured Bursts, Memory Planned, and Quiet Timing That Follows the Measurement - A Technical Deep Dive]]. The toolkit's other front ends and backends, which ctk-js builds on, are described in [[PROJECT REPORT - compiler-toolkit - Wasm Exception Handling Lands - Final and Legacy Forms on Three Engines, Exception Records Reclaimed Mid-Call, and a Poll Cost Still to Pay - A Technical Deep Dive]].

## 1. The vocabulary

The rest of the report depends on these terms, defined in the order the sections use them.

- **Ignition** is V8's interpreter. V8 compiles each JavaScript function to **bytecode** for Ignition before anything else runs it. The bytecode is for a register machine with one special register, the **accumulator**: most instructions read the accumulator and one other operand and leave their result in the accumulator. `Ldar r1` loads register `r1` into the accumulator, `Star0` stores the accumulator into `r0`, `Add r0, [1]` adds `r0` to the accumulator.
- A **register** (`r0`, `r1`, …) is a slot in the function's frame. Parameters are registers too (`a0` is the first argument). The **context** is the frame's pointer to the chain of scopes that closures share; `LdaContextSlot` reads from it.
- The **constant pool** holds the values an instruction names by index: strings, numbers that do not fit an operand, nested functions, and the distances of long jumps. A **feedback slot** (`[1]` in `Add r0, [1]`) is where V8 records the types it saw at that instruction; ctk-js keeps the index and does not use the feedback yet.
- **ign** is ctk-js's IR for a bytecode function: SSA on blocks with parameters (a block parameter takes the place of a φ), one operation per bytecode operation, with an evaluation function for each operation over the host process's JavaScript values.
- An **integer function** is a function whose every operation tjs can express on int32 values. **tjs** is the typed IR of integer functions: `int32_add` and the other plain operations, and **checked** operations such as `checked_int32_add`, which carry the conditions under which JavaScript's result would not be the int32 one (`overflow`, `minus_zero`, `division_by_zero`).
- A **frame state** records how to resume a function in the interpreter. ctk-js's only frame state today is `restart`: run the call again from its first instruction with its arguments.
- A **bailout** happens when a check fails in compiled code. The code traps, the trap unwinds to the runtime, and the call is interpreted instead.
- **mid** is the toolkit's typed, machine-level IR (i32, i64, f64, linear memory). The toolkit compiles mid to WebAssembly and to native x86-64 and AArch64 code.
- A **tagged value** is a machine word that encodes a JavaScript value. A **Smi** (small integer) is a tagged value whose low tag bit is 0 and whose other bits hold an integer. Anything else is a pointer, with the tag bit set, to a **heap object**: a **HeapNumber** holds a double, an **Oddball** is `undefined`, `null`, `true` or `false`. Every heap object begins with a **map**, a pointer to the object that describes its layout.
- **rtq** is ctk-js's runtime language, after V8's **Torque**. A **builtin** is a runtime function compiled to one mid function. A **macro** is copied into each caller. An **extern macro** is declared in rtq and implemented in TypeScript against the library. A **label** is a named exit with typed parameters: `TrySmiAdd(a, b) otherwise goto Float64s(x, y)` says where control goes when the Smi addition overflows.

## 2. The plan and the handoff

The engine is built in V8's shape on purpose: the same bytecode, the same split between interpreter and optimizing compiler, the same runtime written in a typed language that compiles to the engine's own IR. Milestone 1 borrows everything it does not build yet. The parser and the bytecode generator are V8's (node prints the bytecode); values, objects and the standard library are the host process's. Each later milestone replaces one borrowed part. What milestone 1 establishes is the pipeline from bytecode to compiled code and the tests that keep it honest.

The handoff was a zip archive with a patch against an older commit of the repository (6e334e7, 243 commits behind `origin/main`), the three documents (the milestone 1 guide, the tjs document, the rtq document) and a README with the work order. The work started on current `origin/main` rather than the patch's base, so that the drift would be found at the start in small commits: it was one field, `tags`, which CTK-032 had added to `WasmModule`, and which two module shells in the spike did not set. The patch was committed unchanged first (01c2a51) and every later change is a reviewable diff against it.

The handoff asked for one pull request per phase. The user's standing rule is one pull request per ticket, opened when the ticket is finished, and that rule was followed: Phase B continued on the same branch after Phase A's checkpoint passed.

The finished pipeline has two halves, and the diagram shows how they meet. The left half is milestone 1: bytecode in, compiled integer code out, with the interpreter as the fallback. The right half is the runtime: rtq sources and hand-written library code both become mid through the same library, which is what makes them comparable.

```mermaid
flowchart LR
  JS[program.js] -->|node 22 --print-bytecode| L[listing: bytes + V8's text]
  L -->|decode, verify| IGN[ign: SSA over host values]
  IGN -->|interpret| OUT[output, compared with node's]
  IGN -->|integer functions| TJS[tjs: int32 ops and checks]
  TJS -->|check elimination| TJS2[tjs, fewer checks]
  TJS2 -->|lower| MID[mid]
  MID --> WASM[WebAssembly]
  MID --> NAT[native x86-64 / AArch64]
  WASM -. trap: bailout .-> IGN
  NAT -. trap: bailout .-> IGN
  RTQ[runtime/*.rtq] -->|parse, check, lower| LIB[lib.ts: Rt]
  NTS[number.ts, by hand] --> LIB
  LIB --> MID2[mid runtime module]
```

## 3. One function through the pipeline

The quickest way to see what each stage does is to follow one function through all of them. `corpus/sum.js` is the smallest corpus program:

```js
function sum(n) {
  let s = 0;
  for (let i = 0; i < n; i++) s += i;
  return s;
}
console.log(sum(10), sum(100000));
```

### 3.1 The bytecode

The capture runs the program under node 22 with `--print-bytecode` and keeps V8's disassembly. `npm run js -- bytecode corpus/sum.listing sum` prints the function as the importer decoded it:

```
sum: 2 parameters (the receiver included), 3 registers, 17 instructions
     0  LdaZero
     1  Star0
     2  LdaZero
     3  Star1
     4  Ldar a0
     6  TestLessThan r1, [0]
     9  JumpIfFalse [20]  -> 29
    11  Ldar r1
    13  Add r0, [1]
    16  Mov r0, r2
    19  Star0
    20  Ldar r1
    22  Inc [2]
    24  Star1
    25  JumpLoop [21], [0], [3]  -> 4
    29  Ldar r0
    31  Return
```

`s` lives in `r0` and `i` in `r1`. The comparison `i < n` loads `n` (`a0`) into the accumulator and compares `r1` with it; `JumpIfFalse` leaves the loop. `s += i` loads `i`, adds `r0`, and stores the result back into `r0`; `Mov r0, r2` copies the old `s` into a register nothing reads (V8 keeps the value of the expression `s += i`). `Inc [2]` increments the accumulator, and `JumpLoop` goes back to offset 4.

### 3.2 ign

`npm run js -- ir corpus/sum.listing sum` prints the same function in ign:

```
fn sum(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = smi 0
    %5 = smi 0
    jump b4(%5, %4)
  b4:
    %7 = arg
    %9 = arg
    %8 = lt %7, %a0, 0
    br %8, b11(), b29()
  b11:
    %10 = add %9, %7, 1
    %11 = inc %7, 2
    jump b4(%11, %10)
  b29:
    ret %9
}
```

Every load and store has disappeared. The translator treats the accumulator, each register and the context as variables of an SSA builder, so `Ldar r1` followed by `TestLessThan r1, [0]` becomes one `lt` whose operands are the current values of `r1` and of the accumulator. A block starts at each jump target and is named by its bytecode offset (`b4`, `b11`, `b29`). The loop header `b4` has two parameters, `%7` (`i`) and `%9` (`s`), because those two registers have different values on the edge from `b0` and on the back edge from `b11`. The register `r2` written by `Mov` is never read, so no value for it survives. The last operand of `lt`, `add` and `inc` is the feedback slot.

### 3.3 tjs, and what check elimination removes

`sum` is an integer function, so it is also typed into tjs. Before check elimination (`tjs --raw`):

```
fn sum(%a0) {
  entry:
    %1 = frame_state restart sum@0 (%a0)
    jump b0()
  b0:
    %4 = int32_constant 0
    %5 = int32_constant 0
    jump b4(%5, %4)
  b4:
    %2 = arg int32
    %3 = arg int32
    %6 = int32_lt %2, %a0
    br %6, b11(), b29()
  b29:
    ret %3
  b11:
    %7 = checked_int32_add %3, %2, checks=overflow, state=%1
    %8 = int32_constant 1
    %9 = checked_int32_add %2, %8, checks=overflow, state=%1
    jump b4(%9, %7)
}
```

Both additions can overflow in general, so both carry the `overflow` check and the frame state `%1`, which says how to recover: restart `sum` at offset 0 with the argument `%a0`. Check elimination then asks, for each check, whether the facts of the branches that dominate it make it impossible. In `b11` the branch `int32_lt %2, %a0` was taken, so `i < n`, and since `n` is an int32, `i ≤ 2³¹ − 2`: `i + 1` cannot overflow. The pass replaces that addition with a plain `int32_add`. Nothing bounds `s`, so `s + i` keeps its check (`--stats`: `sum: 2 checks, 1 after check elimination`).

### 3.4 mid, and the trap

The lowering turns each tjs operation into a fixed sequence of mid operations. After mid's optimizer (`mid -O`):

```
  b11:
    %6 = i32.add %2, %1
    %7 = i32.xor %2, %6
    %8 = i32.xor %1, %6
    %9 = i32.and %7, %8
    %10 = i32.const 0
    %11 = i32.lt_s %9, %10
    br %11, bail(), ok1()
  ok1:
    %12 = i32.const 1
    %13 = i32.add %1, %12
    jump b4(%13, %6)
  bail:
    unreachable
```

The overflow check is the sign test of two's-complement addition: the sum overflowed exactly when both operands have a sign different from the result's, which `(s ^ r) & (i ^ r) < 0` computes. A failed check jumps to `bail`, which traps.

### 3.5 Running it

`run --compiled --stats --check` interprets the program, calls the compiled code of each integer function first, and compares the output with node's:

```
interpreted calls: main 1, sum 1; compiled calls: 1; bailouts: 1 (sum 1)
45 4999950000
same output as node
```

`sum(10)` ran compiled. `sum(100000)` overflowed int32 at `s = 2,147,450,880 + 65,536`, trapped, and the interpreter ran the call again, giving node's `4999950000`. The `call` command shows the same call on every engine:

```
ign interpreter       4999950000
mid interpreter       trap: unreachable
Wasm on node's engine trap: unreachable
native x64            trap: unreachable
```

The three compiled engines agree that the call leaves the int32 range; the interpreter gives the answer.

## 4. ign in depth

The ign half of the work is an importer and a translator whose job is to be exactly right about V8's bytecode, or to refuse. This section explains how each piece earns that.

### 4.1 Capturing a program

`src/capture.ts` runs a program under node with `--print-bytecode` through a small driver, `src/driver.cjs`. The driver compiles the program as a function body, calls `%DebugPrint` on it, runs it, and prints what the program printed; the capture keeps V8's text (the **listing**) and the program's output side by side in `corpus/<name>.listing` and `.stdout`. Tests read the listings, so they run on any node from 22.18; only capturing needs node 22's V8 (12.4.254.21), which `scripts/01-fetch-node-22.23.5.sh` fetches from nodejs.org and checks against pinned SHA-256 sums.

The driver does two more things that the work order's tasks needed. A program that throws ends with `uncaught <String(e)>` in its output, so that `Throw` can be executed by the corpus at all (the capture refuses a program that exits with an error). And a program whose first line is `// ctk-js: block-coverage` is compiled with block coverage turned on through `node:inspector`, which is the only way V8 emits `IncBlockCounter`.

### 4.2 Two readings of every instruction

A listing gives each instruction twice: its bytes, and V8's text for it (`TestLessThan r1, [0]`). `src/decode.ts` decodes the bytes with the bytecode table and prints them back in V8's format, and the importer refuses a function in which the two disagree. The table itself (`src/bytecodes.ts`) is generated from V8's `src/interpreter/bytecodes.h` at tag 12.4.254.21; `scripts/02-regenerate-bytecode-table.sh` fetches that one file, records its SHA-256 (`2406c4e1…`) and diffs the generator's output against the committed table. It found no difference.

### 4.3 Constants and strings

A constant is **exact** when the listing determines its value completely, and **inexact** otherwise; an instruction that needs an inexact constant makes its function untranslatable. The spike treated every string containing a backslash as inexact. Reading V8's printer (`String::PrintUC16` in `src/objects/string.cc`) showed that, for one-byte strings, it is reversible:

```cpp
if (c == '\n') accumulator->Add("\\n");
else if (c == '\r') accumulator->Add("\\r");
else if (c == '\\') accumulator->Add("\\\\");
else if (!std::isprint(c)) accumulator->Add("\\x%02x", c);
else accumulator->Put(static_cast<char>(c));
```

`oneByteString` decodes exactly this form and refuses anything the printer would not produce: `\x41` (V8 prints `A`), `\x0a` (V8 prints `\n`), an unescaped `é` (V8 prints `\xe9` in the C locale). Refusing non-canonical forms turns the decoder into a check on the model of the printer: if the model is wrong, a string is refused, never decoded wrongly. A corpus program with a tab, CR LF, a NUL and Latin-1 letters (`strings.js`) prints what node printed. Two-byte strings stay inexact, because `\x` followed by a code above 0xff uses as many hex digits as it needs, and `\x2713` could be one character or two.

### 4.4 What the importer assumes, checked

The importer and the translator rely on facts about the bytecode that a decoding check does not establish: that a jump lands on an instruction, that registers are within the frame, that constant indices are within the pool, that exception handler ranges are sane. `src/verify.ts` checks each of them, and the strongest check is free: V8 prints where each jump goes (`JumpLoop [21], [0], [3] (0x… @ 4)`), so the computed target can be compared with V8's.

That comparison confirmed a bug found earlier by reading V8's sources. The spike computed a jump's target as `offset + operand`. V8's `BytecodeArrayIterator::GetAbsoluteOffset` is `current_offset() + relative_offset + prefix_size_`: a jump with a `Wide` or `ExtraWide` prefix measures its distance from the opcode, one byte after the prefix. The corpus program `machine.js` has `JumpLoop.Wide [388]` at offset 415; V8 prints its target as `@ 28` (415 + 1 − 388), and the spike's arithmetic gave 27. The fix is one function:

```ts
export const jumpBy = (i: Instr, distance: number) => i.offset + (i.scale === 1 ? 0 : 1) + distance;
```

Which operand of an instruction is a constant-pool index cannot be read from V8's operand types, because V8 calls constant indices, feedback slots and context slots all `Idx`. `CONSTANT_OPERAND` in `verify.ts` is therefore written by hand from the `Output…(…entry…)` calls in V8's `bytecode-array-builder.cc`, the long jumps that `bytecode-array-writer.cc` makes, and the tables of the two switches.

After translation, one more check runs: a branch from `JumpIfTrue` or `JumpIfFalse` (which test the accumulator against the true Oddball, without converting) must test a value that is a boolean. In the corpus the 44 such branches all test a comparison directly (`lt` 15, `ref_eq` 9, `gt` 6, `strict_eq` 6, `eq` 3, `for_in_continue` 3, `ge` 1, `le` 1). V8 never produced one that tests a block parameter in the cases tried: `(a < b || c < d) && e < f` compiles to `JumpIfTrue` after the first comparison and `JumpIfToBooleanFalse` after the merge. The check still accepts a block parameter into which only booleans flow, so a future V8 that does merge booleans would not abort a program, and a hand-built ign function tests both outcomes.

Each check has a test that feeds it a damaged input built to pass every earlier check and trip exactly that one, with the exact message expected. Fresh captures under node 22, node's internal functions included, give 301 functions and 28,225 instructions, and none has a problem.

### 4.5 The translator as a table

The spike's translator was one function with a chain of `if`s. It became `TRANSLATIONS`, a record from bytecode name to a function that builds ign for it, given a context `Tx` with the current instruction, register and accumulator access, constants, and `jump`/`branch` (which also seal blocks for the SSA builder). The table made a test possible that the chain did not: every translated bytecode must occur in a corpus program. Its first run listed 30 bytecodes of 113 that no program contained; four new programs (`closures`, `logic`, `nullish`, `throw`) covered 29 of them. `CallAnyReceiver` could not be covered, because V8's `VisitCall` emits it only for `with` calls, private methods and `super` calls, none of which milestone 1 supports; it left the table rather than stay untested.

Task 5 of the guide asked for 37 more bytecodes. Each was located by writing a probe program and reading its bytecode under node 22, then reading V8's generator to confirm the rule. Three of the 37 cannot occur in a capture with node 22's flags: `DefineKeyedOwnProperty` (only class fields and private brands), `JumpIfJSReceiverConstant` (its short form always reaches), and `GetEnumeratedKeyedProperty` (emitted only under `--enable-enumerated-keyed-access-bytecode`, off by default). Five for-in bytecodes, part of `CallRuntime` and the empty-boilerplate case of `CreateObjectLiteral` came in addition, because `ToObject` and `GetIterator` cannot be executed without them. The result is 154 translated bytecodes of the 191 V8 can emit (the table's 203 rows less the two prefixes, `Illegal` and nine `DebugBreak` forms), each executed by the corpus.

The new operations went into an untyped `define()` fragment of the IR rather than the builder's typed chain: adding them to the chain made TypeScript fail with `TS2589: Type instantiation is excessively deep and possibly infinite`.

### 4.6 Four decisions the guide left open

| Question (guide §11.5) | Decision | Why |
|---|---|---|
| How does the runtime know strict or sloppy mode? | Read it from the capture: `%DebugPrint` of a sloppy function lists own `#arguments` and `#caller` accessors, a strict one does not; the listing records the mode and the runtime honours it | The guide proposed `'use strict'` in every corpus program, which would make `DeletePropertySloppy` untestable |
| How do functions reach their actual arguments? | Only functions whose bytecode reads them (`CreateRestParameter`, `CreateUnmappedArguments`) get an `argv` parameter | No other function's ign changes |
| How does `new` meet compiled code? | `IgnRuntime.construct`; compiled code is never entered with `new.target` set | `new twice(21)` must give an object; the compiled `twice` would return 42 (`construct.js` checks it) |
| Which bytecodes stay untranslated? | The three above, documented with the rule that keeps them out | An untranslatable bytecode with a test is better than a translation no test runs |

### 4.7 The interpreter and the corpus

Every ign operation has an evaluation function over the host's JavaScript values, and `src/runtime.ts` supplies globals, contexts, closures and calls. The interpreter therefore needs no object model of its own yet: a property load is a host property load. Its correctness is measured by the corpus, which grew from 7 programs to 24, among them a register machine interpreting its own programs (`machine.js`), closures three deep, objects built in four layouts read at one site (`shapes.js`, the case an inline cache will meet), growing arrays and string building. Each program prints what node printed, interpreted and with its integer functions compiled.

## 5. Compiled code and its guards

### 5.1 Speculation as a table, and predictions that held

tjs's speculation, which maps each ign operation to its typed form, became a table (`SPECULATIONS`) as the translator had; the tjs of every corpus program is identical before and after the change (2,420 lines of output compared with `cmp`).

The tjs document's first task is a review in which one predicts, before running the pass, which checks it removes from two functions the document does not discuss; a wrong prediction is a gap in the document or a bug in the pass. Both predictions held. In `abs` (from `coverage.js`), the negation under `x < 0` keeps its overflow check, because `x ≤ −1` does not exclude −2³¹: 2 checks → 1. In `ifFalse` (from `longjumps.js`, a generated function long enough to need `Wide` jumps), 120 checks → 71: the one multiplication of two constants becomes plain, and 24 additions keep `overflow`, 24 remainders keep `minus_zero`, and 23 multiplications keep `overflow`. Every remaining check survives for the same reason: the pass knows the ranges of values that branches constrain, but not the ranges of operation results. With result ranges, `s % 1009` from a non-negative `s` lies in [0, 1008], and all 120 checks would go. That makes `ifFalse` the first measurement for the tjs document's next task.

### 5.2 A differential test of four evaluators

The second tjs task added a generated test. For each of the corpus's 26 integer functions it makes 300 argument lists from a seeded generator, biased toward the values where int32 arithmetic changes behaviour (near ±2³¹, 0, ±1, powers of two), and runs each list through four evaluators: the ign interpreter (the reference), tjs before check elimination, tjs after it, and mid. Inputs on which the reference does not finish within a bound are skipped; 7,390 ran and 410 were skipped, and no evaluator disagreed with another.

The first version took 14.8 s. Profiling by function showed that the time went to the reference on inputs that ran to the bound of 200,000 values and were then skipped (`collatz` 6,586 ms of which 6,510 in the reference; `sum` 5,917 ms). A bound of 20,000 values skipped nearly the same inputs (for `sum`, 87 became 89) and brought the test to 3.0 s. The bound also counts calls, because each interpreted call starts its own fuel and recursion (`fib`) would otherwise escape it.

### 5.3 Bailing out, three times at most

Before this work a function whose compiled code always trapped paid for a failed compiled attempt on every call. The runtime now counts bailouts per function and stops entering compiled code for a function after three. The trap from a deep compiled call unwinds through the WebAssembly frames to the first closure that entered compiled code, so the count is charged to that function. `corpus/bailouts.js` has one function that always bails out (`scaled`) and one that bails out only for large arguments (`square`); the counts were predicted before the capture and matched: with the bound, 6 bailouts (`scaled 3, given up; square 3, given up`) and 92 compiled calls; without it, 109 bailouts.

## 6. How wide is a tagged value?

The rtq document's first open question was the width of a tagged value. The prototype used a 32-bit word with 31-bit Smis (the value shifted left by one). The alternative is a 64-bit word with 32-bit Smis (the value shifted left by 32), in which every int32 is a Smi, at the cost of 8-byte fields. The question was settled by measurement, and the measurement needed both layouts from one source.

The library therefore took the layout as a parameter. `heap.ts` describes a `Tagging` (its mid type, field size, shift and Smi range), and only the library's tag helpers read it: `isSmi`, `smiUntag`, `smiTag`, `trySmiAdd`, the address computation, the tagged loads and the map store. NumberAdd is the same source for both. `trySmiAdd` carries over unchanged to the 64-bit layout, since the tag bits of both operands are zero and the Smi range overflows exactly when the 64-bit addition does.

The measurement script (the ticket's `scripts/04-tagged-width.ts`) builds NumberAdd and three loops in mid, compiles them through mid's optimizer to WebAssembly, and times them. The loops run inside WebAssembly, because an i64 export would take BigInts from JavaScript at every call and charge the 64-bit layout for a conversion no compiled caller pays. Each loop also counts the values it boxes, and that count is checked against a replica of the loop's arithmetic in JavaScript before any time is reported. The first local run failed that check (`i32 pairs: 362122 boxed values, the replica says 311962`): the replica boxed a result only when the sum left the Smi range, whereas NumberAdd returns a HeapNumber whenever either operand is one, as V8 does. The replica was wrong and the loop right.

The timed run went through the gate's timing family on uu's reserved CPU (r1652; CPU 15 at 3,794 MHz before and after, the other reserved CPUs at most 1.8 % busy), 2,000,000 additions per workload, the median of 9 runs, spread at most 0.7 %:

| workload | i32, 31-bit Smis | i64, 32-bit Smis |
|---|---|---|
| int32 pairs from an LCG | 10.51 ns, 3,622,552 boxed | 6.57 ns, 498,935 boxed |
| a sum past 2³⁰ and 2³¹ | 4.83 ns, 1,953,659 boxed | 4.81 ns, 1,934,464 boxed |
| Smis below 1024 | 3.02 ns, 0 boxed | 3.08 ns, 0 boxed |
| module bytes | 766 | 667 |

The sum workload does not discriminate at this size: past 2³¹ both layouts box every result. The int32-pairs workload, the integer code tjs speculates on, is where they differ: the 64-bit layout boxes 7.3 times fewer values and runs 1.6 times faster, most of it because converting an int32 to a Number is a shift with no branch and no allocation, while the 32-bit layout boxes about half of all random int32s before it can add them. The 64-bit layout became the runtime's (cb66c7e). Its cost, 8-byte tagged fields, arrives with objects in a later step, so the 32-bit layout stays as the measured alternative, tested beside it, until that cost can be measured too.

## 7. The Number library and its harness

The rtq document's phase 1 widens the library, still in TypeScript: Smi subtraction and multiplication with an overflow label (multiplication also leaves for −0, a zero product with a negative operand, which no Smi holds), division and remainder with labels for a zero divisor, for −0 and for a quotient that is not a Smi, `Float64ToNumber`, ToInt32, comparisons, and Oddballs at fixed addresses. Two details are worth stating. The smallest Smi divided by −1 leaves for the not-a-Smi label before `i32.div_s` could trap on it under the 64-bit layout. And ToInt32 of a double is computed exactly in doubles, as `t − floor(t / 2³²) · 2³²` for the truncated value `t`: every step is exact because 2³² is a power of two, and the result in [0, 2³²) is wrapped to an int32.

The document's harness checks every builtin against the host, whose operation is the test oracle: NumberAdd is `+`, ToInt32 is `x | 0`, NumberLessThan is `<`. It runs on three engines: mid's interpreter, WebAssembly, and native code through `apps/wasm`'s host, which loads a shared object and takes commands on standard input. The engines take values differently (mid's interpreter holds an f64 as its bits and an i64 as a BigInt; the native host's protocol carries hexadecimal bit patterns), and none can be handed a HeapNumber made outside it. Each check therefore goes through a **probe**: a test-only runtime function, built beside the builtins, that makes the operands from doubles (a Smi when the value is one, or a HeapNumber even for an integer, as V8's float paths make), calls the builtin, and returns three machine values: the result's kind, its value as a double, and the allocation pointer. Each probe starts the allocation space again, so the pointer says exactly how much the probe and the builtin allocated: one HeapNumber for each boxed operand and one for a HeapNumber result.

Every check compares three things: the value under `Object.is` (so −0 and NaN compare correctly), the representation (a Smi exactly when V8 would make one), and the allocation. A grid of 36 values (both layouts' Smi bounds and their neighbours, int32's, 2⁵³, −0, NaN, the infinities, the largest and smallest doubles) and seeded random values give 26,477 checks per engine under the 32-bit layout and 31,803 under the 64-bit one.

The first run passed everywhere. A clean first run of a new harness proves little, so three faults were planted, one at a time: `f64.add` for `f64.sub` in NumberSubtract (`NumberSubtract(0, 1 (boxed)): heapNumber 1, want -1`), multiplication without its −0 exit (`NumberMultiply(0, -1): smi 0, want 0`: the message printed −0 as `0`, and now prints `-0`), and one HeapNumber too many in multiplication's float path (`NumberMultiply(0, 0 (boxed)): allocated 48 bytes, want 2 HeapNumbers`). Each failed on all three engines under both layouts.

## 8. The rtq compiler

### 8.1 Two layers

rtq has two layers, and the separation is the point of the design. The **library** (`lib.ts`) is TypeScript that builds mid: an `Rt` object for one function being built, with methods for tagged values, heap fields, allocation and labels. The **language** compiles to calls on the library and never to mid directly, so the library is the whole contract between the compiler and the IR. Runtime code can be written against the library by hand before the compiler exists, which is what `number.ts` does, and once the compiler exists, its output can be compared with the hand-written code.

This is NumberAdd in rtq, as the document gives it and as `runtime/number.rtq` now holds it:

```
builtin NumberAdd(a: Number, b: Number): Number {
  try {
    typeswitch (a) {
      case (a: Smi): {
        typeswitch (b) {
          case (b: Smi): return TrySmiAdd(a, b) otherwise goto Float64s(SmiToFloat64(a), SmiToFloat64(b));
          case (b: HeapNumber): goto Float64s(SmiToFloat64(a), b.value);
        }
      }
      case (a: HeapNumber): {
        typeswitch (b) {
          case (b: Smi): goto Float64s(a.value, SmiToFloat64(b));
          case (b: HeapNumber): goto Float64s(a.value, b.value);
        }
      }
    }
  } label Float64s(x: float64, y: float64) {
    return AllocateHeapNumber(x + y);
  }
}
```

### 8.2 The pieces

| File | Lines | Job |
|---|---|---|
| `ast.ts` | 250 | the syntax tree, every node with its position; later phases' syntax included |
| `syntax.ts` | 479 | lexer, recursive descent for declarations and statements, Pratt parsing for expressions |
| `types.ts` | 140 | machine types; tagged types as sets of atoms; subtyping, narrowing, layout |
| `check.ts` | 644 | declarations, then bodies; side tables for the lowering |
| `externs.ts` | 39 | the bindings of `extern macro`s to the library |
| `lower.ts` | 381 | the checked tree to `Rt` calls |
| `cli.ts` | 59 | `npm run js -- rtq check` and `rtq mid` |

The document estimated 2,700 lines for the first six; they came to 1,933.

The parser accepts the whole grammar of the document, including what later phases give meaning to (implicit parameters, generics, `transitioning`, indexed fields, `deferred`, `extern runtime`), and the checker names the phase a construct belongs to. One ambiguity needs lookahead: `Cast<HeapNumber>(o)` against `a < b`. A name followed by `<` starts type arguments when the tokens up to the matching `>` could all be a type list and a `(` follows.

A tagged type is a set of **atoms**, where an atom is Smi or a class, kept with no atom under another: `Number` is `{Smi, HeapNumber}`, `Object` is `{Smi, HeapObject}`. Subtyping, the type a `typeswitch` case binds (`narrow`) and the type still to be matched after it (`minus`) are set operations on atoms and the class tree. A case needs a test unless it is the last, and the checker chooses the cheapest test that separates the case from what remains: the low bit for Smi, its negation when what remains after the case is only Smi. Anything finer needs a class's map, which phase 3 generates; the checker says so rather than guessing.

### 8.3 Lowering, and SSA through the library

Each construct lowers to library calls. A builtin is one `RuntimeModule.define`. A macro call lowers the macro's body in place, with its parameters bound to the argument values, its labels bound to the caller's labels, and each `return` a jump to a label that continues the caller. An extern macro calls its binding in `externs.ts` with the `Rt`, the argument values and the labels, and the lowering checks that the binding returned a value of the declared result's mid type. `X otherwise goto L(…)` passes a fresh label as `X`'s label; after the call, the lowering builds that label's block (the jump to `L`) and returns to the block the call continues in.

`let` variables go through mid's `SsaBuilder` (Braun et al.'s construction), as ign's registers do. The difficulty is that the SSA builder must see every block and every edge, and in rtq many of them are made inside the library: `trySmiAdd` makes its own continuation block and branch. Wrapping only the lowering's own jumps would miss those. The hooks therefore live in `Rt`, the one place every edge passes: each label is handed to the builder when it is made, every `goto`, `branch` and `branchOut` records its edges, and a label is **sealed** (its predecessors declared complete) when it is bound, because by then every jump to it has been built. The single exception is a loop header, which the lowering makes open and seals after the back edge.

### 8.4 The same mid as the hand-written library

The document's gate for phase 2 is that `number.rtq` compiles and agrees with `number.ts`. The test compares the two in two ways. It runs the compiled builtins through the probe harness on all three engines. And it compares their mid: each function as the sorted list of its blocks, each block as the sorted multiset of its values, each value as its operation, its attributes and its operands' operations. Names and order are ignored, everything else must match. All nine builtins of `number.rtq` matched under both layouts on the first run. With `-O` the compiled NumberAdd is the document's listing:

```
fn NumberAdd(%0, %1) {
  entry:
    %4 = i32.const 1
    %5 = i32.and %0, %4
    br %5, a_not_Smi3(), a_Smi2()
  a_Smi2:
    %7 = i32.const 1
    %8 = i32.and %1, %7
    br %8, b_not_Smi5(), b_Smi4()
  b_Smi4:
    %10 = i32.add %0, %1
    %11 = i32.xor %0, %10
    %12 = i32.xor %1, %10
    %13 = i32.and %11, %12
    %14 = i32.const 0
    %15 = i32.lt_s %13, %14
    br %15, TrySmiAdd_Overflow6(), ok7()
  ok7:
    ret %10
  …
```

The Smi path never untags: the tagged words are added directly, since `(x << 1) + (y << 1)` is `(x + y) << 1`. The last case of each typeswitch costs no test, so no map is loaded.

To show that the mid comparison catches what the value checks cannot, one change was planted that keeps every result identical: `b.value * 1.0` in place of `b.value` in one case of NumberAdd (multiplication by 1.0 preserves NaN and −0). The mid comparison failed under both layouts while all 30 other tests, every value check among them, passed.

### 8.5 The checker's messages

The document asks for a test of the message for each of the ten most common mistakes, starting with its own example. The test has sixteen. The document's example, a field of one member of a union read on the union:

```
mistake.rtq:2:29: b.value: b has type Number, and Number has no field value (HeapNumber has; use a typeswitch or Cast<HeapNumber>)
```

Others: arithmetic on tagged values (`a + b: no arithmetic on tagged values (Number); TrySmiAdd and the other Smi macros say what happens on overflow`), a machine value where a tagged one is expected (with the conversions named), operands of two machine types, a call that can leave through a label without `otherwise`, `goto` to a label that is not there (listing the labels that are), a typeswitch that leaves a type unmatched or has a case that can never match, a path reaching the end of a body that returns a value, an assignment to a const, a cycle of macro calls (reported at the call that closes it: `Even calls itself (Even → Odd → Even)`), a Smi literal outside 31 bits, an unreachable statement, an extern macro without a binding, and two constructs of later phases.

## 9. Tests and gates

The suite runs every test twice, with the toolkit's internal checks off and on (`TK_CHECKS=1`). Under node 22.23.5 every test runs: 174 in each mode. The gate hosts run node 24.18.0, where the tests that capture with node need V8 12.4 and are skipped: 150 pass and 24 are skipped in each mode, on uu (x86-64) and on bling (AArch64), the native tests included.

Registering `apps/js` with the gate turned out to need more than one line. The gate's own tests pin the repository's workspaces in three places: the simulation model's list of test files (whose absence failed the catalogue with `the item lister of test/apps/js listed no items`), the expected plans of eight scenarios, and a snapshot of plans from an earlier phase. The first gate run on the branch failed 13 of the gate's tests. With the registration reverted, two still failed: the snapshot test, because the workspace exists in the tree even when it is not registered, and a test that preempts a job, a timing flake on the laptop that passes on uu. Each expectation was changed only after a set comparison of the old and new plans showed that the difference was exactly the added `apps/js` items.

| run | event | result |
|---|---|---|
| r1564 | `test`, Phase A | PASS, 16 items; apps/js 106 per mode on uu and bling |
| r1568 | `checkpoint`, Phase A's tree | PASS after 5:40, 17 items |
| r1652 | `timing`, the tagged-width measurement | the timing family on uu's reserved CPU |
| r1657 | `test`, rtq phase 1 | PASS, apps/js 118 per mode on uu and bling |
| r1667 | `checkpoint`, the final tree | PASS after 1:32, 17 items (14 already proven); apps/js 150 per mode on uu and bling, apps/wasm 272 (x64) and 274 (arm64), tools/gate 211 |

## 10. What the documents did not say, and what was decided

The handoff asks that every departure from the three documents be reported, so that the documents can be updated.

- **Guide, base commit**: the work is on `origin/main` 7f56903, not 6e334e7; the drift was one field.
- **Guide §10.4 task 9**: `tools/gate/suites.ts` no longer exists; workspaces are registered in `.gate.d/10-suites-packages.ts`, and the gate's tests must learn about a new workspace too.
- **Guide §5.6**: three of the 37 bytecodes to add cannot occur in a capture with node 22's flags and stay untranslated; `CallAnyReceiver` left the table.
- **Guide §6.5**: one-byte strings, Latin-1 included, are exact; the printer also escapes `\r`, which the guide's list omits.
- **Guide §7**: jumps with a prefix measure their distance from the opcode; the spike was one byte short.
- **Guide §11.5**: the four decisions of section 4.6.
- **tjs document §7.1**: every check left in `ifFalse` is there for want of result ranges; that function is the measurement for task 4.
- **rtq document §11, the width of a tagged value**: decided by measurement (section 6), not left to step 5.
- **rtq document §9**: the harness checks the allocation pointer as its heap-consistency check, through probes, which the document's sketch of `checkAgainstHost` does not have.
- **rtq document §10, phase 2**: `SmiDiv` has one label in rtq where the library distinguishes three exits; map tests in `typeswitch` are left to phase 3; the checker stops at the first error; `deferred` parses and does nothing yet, since marking cold blocks needs the backends' layout predicate in `packages/backend`.

The questions the guide leaves for later steps remain open: where exact constants come from before step 5 (§11.2), how an operation that can throw leaves its block (§11.3), and how a frame resumes in the interpreter rather than restarting (§11.4). The bailout bound limits what restarting costs in the meantime.

## 11. What is left

The next work in each part follows from what this ticket measured. tjs needs result ranges (its task 4), with `ifFalse`'s 71 remaining checks as the target. rtq's phase 3 adds classes: generated heap constants in place of `heap.ts`'s hand-written ones, `new`, `Cast<T>` and map tests, after which the 8-byte cost of the 64-bit layout can be measured on real objects. Phase 4 adds the context, effects, generics and extern runtime functions. And `deferred` should reach the backends, so that a builtin's slow path is laid out cold and not counted against its inlining.

## Sources

- Ticket: `compiler-toolkit/ttmp/2026/12/08/CTK-038--…/` — the diary (`log/01-diary.md`, Steps 1–13), the handoff (`sources/ctk-js-handoff/`: the three documents and the patch), the scripts (`scripts/01`–`04`), the timing results (`sources/timing/`).
- Code: `apps/js/src/` (`capture.ts`, `listing.ts`, `decode.ts`, `program.ts`, `verify.ts`, `ir.ts`, `translate.ts`, `runtime.ts`, `tjs.ts`, `speculate.ts`, `checks.ts`, `lower.ts`, `tier.ts`, `native.ts`, `rtq/`), `apps/js/runtime/*.rtq`, `apps/js/test/`.
- V8 12.4.254.21: `src/interpreter/bytecodes.h`, `bytecode-array-builder.cc`, `bytecode-array-writer.cc`, `bytecode-array-iterator.cc`, `bytecode-generator.cc`, `src/objects/string.cc`.
