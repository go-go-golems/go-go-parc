---
title: "Following one JavaScript comparison to the instructions that compute it"
aliases: ["CTK-WB report", "compiler-toolkit PR 90"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-WB-001, CTK-WB-002, CTK-WB-003, CTK-WB-004]
pr: https://github.com/go-go-golems/compiler-toolkit/pull/90
tags: [project, compiler-toolkit, workbench, provenance, intermediate-representation, risc-v, javascript]
status: merged
---

# Following one JavaScript comparison to the instructions that compute it

Euclid's algorithm in JavaScript has one test, `b !== 0`. After compilation to 32-bit RISC-V, that test is a call to a library routine named `__eqdf2`, with the constant zero and the variable placed in four registers. Between the two lie 42 steps of a compiler. A reader who wants to know how the test became the call has to find the same value in each intermediate program, although its name and its operation change along the way.

[PR 90](https://github.com/go-go-golems/compiler-toolkit/pull/90) makes the compiler workbench answer that question. The workbench is a single offline HTML page that contains the compiler. The pull request adds JavaScript to it, records which value is which at every step, and records which value each RISC-V instruction was emitted for. This report explains how those records are made, why comparing printed programs gives the wrong answer, and where the recorded chain still ends.

> [!summary]
> - A compiler step can renumber every value without changing the computation. In the example, a text comparison of one such step reports 29 lines added and 28 removed. Comparing recorded identities finds 4 changed, 2 added and 1 removed, and 22 lines that only got new numbers.
> - The link from an instruction to a value has to be recorded while the instruction is emitted. The generated code stays the same.
> - x86-64 and AArch64 do not record that link yet. A comparison between two separate compiles still uses text.

## The program and its representations

The example is the `gcd` project of the workbench.

```js
function gcd(a, b) {
  while (b !== 0) {
    const r = a % b
    a = b
    b = r
  }
  return a
}
return gcd(1071, 462)
```

The compiler translates it through a sequence of intermediate representations (IRs). Each is a program in static single assignment form, which means that every value is defined exactly once and has a name such as `%11`.

| Representation | What it expresses | The test `b !== 0` |
| --- | --- | --- |
| Ign | JavaScript operations, with their dynamic meaning | `%7 = strict_eq %5, %6` |
| TJS | operations specialized to observed types | `%11 = float64_eq %4, %10` |
| Mid | machine-independent arithmetic and memory | `%11 = f64.eq %4, %10` |
| RV32, legalized | operations that a 32-bit processor has | `%21 = helper __eqdf2(%6, %7, %19, %20)` |
| RV32, selected | machine instructions with virtual registers | `call %24, %25, %26, %27, "__eqdf2"` |

The target processor, the ESP32-P4, has no double-precision arithmetic. A 64-bit floating-point value therefore occupies two 32-bit registers, and a comparison of two doubles takes four arguments. This explains the four operands in the last two rows.

A *pass* rewrites the program within one representation. A *lowering* builds a new program in the next one. The distinction matters below, because the two treat the identity of a value differently.

## Why a text comparison gives the wrong answer

The obvious way to show what a step did is to print the function before and after it and compare the lines. The workbench did this before the pull request. The comparison fails in both directions.

**It reports changes that did not happen.** The step `rv32-i64` splits 64-bit integers into pairs of words. To do so it builds each function again, and the new values receive new numbers. In `gcd` almost every line differs as text.

| Step | Lines added and removed, by text | Changed, added, removed, by identity | Only renumbered |
| --- | ---: | ---: | ---: |
| `gcd`, rv32-i64 | +29 −28 | ~4 +2 −1 | 22 |
| `gcd`, rv32-f64 | +96 −28 | ~22 +68 −0 | 7 |
| `evaluate`, rv32-i64 | +2009 −1343 | ~758 +712 −46 | 538 |
| `evaluate`, rv32-f64 | +2198 −1903 | ~215 +357 −62 | 1,729 |

`evaluate` is the main function of a larger example, a stack machine, and has 2,525 lines after the second step. The numbers come from captures made with the merged code.

**It does not explain changes that did happen.** The pass `simplify` turns `%11 = f64.eq %4, %10` into `%11 = f64.eq %4, %35`. A text comparison shows the two lines. It cannot say why `%35` stands where `%10` stood. The compiler knows. It computed the conversion of the constant 0 in advance, created `%35`, and replaced every use of `%10`.

## What the compiler already records

The toolkit's value objects carry two kinds of provenance. The *history* of a value is a list of events, for example `created by inline` or `simplify: replaced by %35`. It survives the removal of the value. The *origin* of a value is the value or values it was made from, and a lowering sets it when it builds the replacement in the next representation.

From these, the workbench derives an identity for each value. A pass that edits a function keeps the value object, so the identity stays the same. A lowering makes a new object, which gets a new identity and the list of identities it came from.

```ts
function identify(v: Value<any>): ValueId {
  const known = ids.get(v);
  if (known) return known;
  const base = copied(v);          // a clone is the same value to a reader
  ...
  for (const o of v.origin()) {
    const origin = identify(o);
    from.add(origin.id);
    origin.from?.forEach(x => from.add(x));
  }
```

The list `from` is transitive. A RISC-V call can therefore be related to the Mid comparison directly, without walking through the steps in between.

The case of a clone deserves attention. Each backend changes the program it receives, so the compiler gives each one a private copy. The copied values are new objects with the originals as their origins. Treating them as new values would break the chain at the start of every backend. `copied` recognizes them by the same number, the same representation and the absence of a creation event.

### Two places where the chain was broken

Recording is only useful if every step takes part. Two did not.

The RISC-V legalization built its new functions without naming any origins. A `keepOrigins` option now records them. It is off by default, since an origin is a reference to an object of the previous program and keeps that whole program in memory.

The second gap was in the toolkit. Its builder lets a pass say that everything it builds next comes from a certain value. The manual promises this for "the values built next", but block parameters ignored it. A block parameter carries a value from one block of the control-flow graph into the next one, so every variable of a loop passes through one. The fix passes one additional argument. Before it, the step `rv32-i64` counted 13 changed rows in `gcd`. It now counts 4.

## Comparing two programs by identity

`compare` in `packages/workbench/src/compare.ts` takes two printed snapshots with identities and produces rows. It works in three stages.

1. **Pair.** A later value is paired with the earlier value of the same identity, or else with the nearest one in its `from` list. If one value became several, the pair is the value itself, then one with the same operation, then a call, then the first. The others are additions that name their origin.
2. **Compare the text of each pair.** The operands of the earlier line are first renamed to the values they are paired with. If the lines are then equal, the row is unchanged and may be marked as renumbered.
3. **Find the moves.** The longest increasing subsequence of the pairs stays in place, and any other pair has moved. This takes O(n log n) time.

The second stage contains a subtle hazard. Numbers are reused, so `%10` may exist on both sides and refer to unrelated values. An operand without a successor must not compare equal to anything.

```ts
// an operand that has no successor equals nothing, also when its number was given to another value
const rename = (text: string) => text.replace(REF, r => renamed.get(r) ?? `${r}?`);
```

The added question mark makes the renamed text impossible as a printed line, so the comparison always fails for such an operand.

`track` applies these pairs from step to step, backward and forward from the value a reader selected. When a value is erased with the event `replaced by %35`, the path continues at `%35`. The result for the comparison in `gcd` is the column of operations in the first table, with the step at which each change occurred.

![The comparison before and after simplify, with the recorded reason](_assets/ctk-wb-003-gcd-compare.png)

The interface rests on this path. The reader selects a value once. Moving to another step keeps the selection and shows the new form of the value, and the strip under the listing quotes the recorded event. If nothing was recorded, the strip says so.

We asked the old and the new page the same question, why the comparison reads `%35` after `simplify`, and counted the actions from the step `mid/lower`.

| | Before | After |
| --- | ---: | ---: |
| Actions | 9 | 4 |
| Values selected by hand | 4 | 1 |
| The replacement of `%10` by `%35` was shown | no | yes |

## From the last value to the instructions

The path ends at the last intermediate program, after register allocation. The assembly is a further translation, in which one value can become several instructions and some instructions belong to no value.

One might try to recover the relation by matching opcodes and registers. A bounds check shows why this fails. It becomes a comparison and a branch at its own position, and a precise test placed after the end of the function, where it runs only if the quick test fails. Nothing in the text of that distant code names the check.

The emitter has the information at the moment it writes each line. All lines of the RISC-V emitter pass through two small functions, one for instructions and one for labels. A single variable describes what is being emitted, and a map stores it for each line.

```ts
let made: Made = {};
const push = (line: Line) => {
  out.push(line);
  m.made?.set(line, made);
};
```

`Made` contains the value, or the name of a part of the code, or both. The parts are the prologue and epilogue (which create and remove the stack frame), copies between blocks, slow paths and traps. Because the map is separate from the instructions, the assembler receives the same input with and without it. A test compares the two assembly texts.

One emission pattern needed special care. When several bounds checks in a block use the same address, the first quick test can prove the later ones. The slow path of the first check then continues in a copy of the instructions that follow it. Each copied instruction has to name its own value. Without that, all of them would be attributed to the check.

The result covers the code completely. In `evaluate`, all 2,773 instructions have a value or a named part, and every value they name exists in the last IR.

| Instructions of | `gcd` | `evaluate` |
| --- | ---: | ---: |
| a value's own code | 115 | 2,103 |
| slow paths | 6 | 564 |
| copies between blocks | 10 | 65 |
| prologue and epilogue | 22 | 35 |
| traps | 6 | 6 |

For the test `b !== 0`, the workbench marks three lines.

```asm
mv    a0, s0
mv    a1, s1
call  __eqdf2
```

![The three instructions of the followed comparison](_assets/ctk-wb-004-gcd-rv32.png)

The two preceding lines, `li a2, 0` and `li a3, 0`, load the constant zero. They belong to `%35`, which is another value, so they are not marked.

### Which instructions belong to a followed value

Origins form a graph, not a chain. If a 64-bit value is split, both halves have the same origin. A reader who follows the low half does not expect the instructions of the high half. The view therefore collects identities only from the step at which the reader picked the value, going forward, and marks the lines of those values and their descendants. Selecting the value before the split marks both halves. Selecting one half marks only that half.

## Bytecode, and the targets without records

The same view shows the bytecode the JavaScript front end produces. The translation to Ign gives each value the position of its bytecode instruction, so the relation already existed and needed only to be collected. Most register moves in the bytecode have no Ign value, since the translation replaces registers with values.

For x86-64, AArch64 and Wasm, the view shows one function at a time with aligned columns. The native targets also show their branches. No value links are shown, and the page says that none were recorded. The emitters for x86-64 and AArch64 write text and edit it afterwards, and a record would have to survive those edits.

## What failed

**Identity is local to a program instance.** The C version of the page loads the backends as a separate script with its own copy of the identity counter. Values numbered there would have matched unrelated values in the worker. The type checker cannot detect this, since both are numbers. The worker now passes its identity function to the backend.

**A merge without a conflict broke a program.** While the pull request was open, `main` received a JavaScript compiler that is itself compiled to native code. Its build replaced one source file, and our branch had put another file in front of it. Git merged both without complaint. The resulting compiler failed with `CTK_RTQ_SOURCES is not defined`. A test now runs the packaged compiler on a small program.

**`main` could not compile module packages.** A new check in the front end read the parameters of every generator function. The linker represents a module's top level as a generator without parameters. A one-line fix is part of this pull request.

**One gate failure had another cause.** The full checkpoint passed 2,247 of 2,248 items. The remaining one, a Game Boy image test, runs in two modes that write the same files. Running both at once on the commit before this work gave the same failure in one of 45 rounds.

## State after the merge

The pull request was merged on 2026-12-13 as `1aa481b`. Its continuous integration was not green, and the report should not suggest otherwise.

- The run on the head before the last push failed three tests. Two of them, in `apps/js/test/numbers-types.test.ts`, also fail on `main` since PR 89.
- The third came with this pull request. The gate keeps a recorded copy of its test plans, and the JavaScript workbench added inputs without updating it. The fix is a regenerated file, prepared on the branch `fix/gate-plans` and not yet pushed.
- The runs for the final head and for the merge were still in progress when this was written.
- The full checkpoint ran before the merge with PR 89 and before the assembly view. Those parts were tested with the tests of the changed packages and in Chromium. The complete set has not run on them.
- In one of 14 runs of the C page, an edit made during a compile did not reach the program that ran. The cause is unknown.

## Open questions

- **Comparing two compiles.** After an edit, the two programs share no identities, and one inserted value renumbers the rest. Changing one operator in `gcd` shows 27 lines added and 27 removed. A structural matching could do better, but it would be a guess and would have to be labelled as one.
- **The size of traces.** The trace of the stack machine has 30.5 MB, and about half of an earlier 29.3 MB version was the lineage stored again for each value at each step. Storing it once per value would reduce that.
- **The other native targets.** The emitters of x86-64 and AArch64 need a representation of their output that carries the record through their last edits.

## Where to look

| Subject | File |
| --- | --- |
| Identities and events | `packages/workbench/src/trace.ts` |
| Comparison and paths | `packages/workbench/src/compare.ts` |
| The record of emitted lines | `packages/backend/src/rv32/emit.ts` |
| The IR view and the Output view | `packages/workbench/src/page/ir-view.ts`, `output-view.ts` |
| The JavaScript pipeline in the page | `apps/workbench/src/js/pipeline.ts` |

To repeat the example, run `npm run build -w apps/workbench -- --js`, open `apps/workbench/dist/workbench-js.html#gcd`, enable **Profile once** in Settings and choose **Inspect RV32**. In the IR view select `f64.eq` at the step `mid/lower`, then press `o`.

The designs and diaries are in the repository under `ttmp/2026/12/13/`, in the directories `CTK-WB-001` to `CTK-WB-004`. The question of which compiler results can be reused after a change is treated in [[PROJECT REPORT - CTK-ARCH-001 - What a compiler can reuse after an optimization changes]].
