---
title: "ctk-js CTK-JS-001: real npm packages on the ign interpreter: literals recovered from the source, exceptions as edges, and a seven-rung ladder from ms to React"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-001/packages
pr: [39]
tickets: [CTK-JS-001]
tags: [compiler-toolkit, javascript, v8, ignition, bytecode, ssa, exceptions, npm, acorn, glibc, project-report]
status: in-progress
---

# ctk-js: real npm packages on the ign interpreter

CTK-JS-001 makes seven real npm packages, from `ms` to React 19's `renderToString`, run on the ign interpreter and print exactly what node prints. The ign interpreter is the reference of ctk-js: every compiled tier is checked against it, so a package has to run interpreted before any compiled form of it can be tested. When this ticket began, every one of the seven failed before printing a character. Two of the three causes were not missing translations but missing information: node's bytecode listing prints an object literal's template only by its size and a non-integral number only to six digits. The ticket recovers that information from the program's own source text, with a matching procedure that refuses whenever the source does not settle a value. It gives ign a representation of exceptions in which every operation that can throw inside a `try` ends its block with an explicit edge to the handler. And it turns the seven packages into a reproducible measurement, the **package ladder**, which the gate now runs on both of its hosts.

This note continues [[PROJECT REPORT - compiler-toolkit - ctk-js After Milestone 1 - Cold Blocks, Overflow Branches, Seven Packages That Fail at Once, and a Plan to Compile All of ign - A Technical Deep Dive]], which ended with the seven failing probes and the plan of seven tickets, and [[PROJECT REPORT - compiler-toolkit - ctk-js Milestone 1 - V8's Bytecode as an SSA IR, Integer Functions Compiled Through mid, and a Runtime Language With Its First Compiler - A Technical Deep Dive]], which explains ign, the importer and the interpreter. The work is pull request [#39](https://github.com/go-go-golems/compiler-toolkit/pull/39), branch `ctk-js-001/packages`, 17 commits on `origin/main` (the first two are the plan's tickets and the probes), worktree `compiler-toolkit-wt/js-039`. The ticket was first numbered CTK-039; the JavaScript engine's tickets were renamed to CTK-JS-NNN because another workstream already used CTK-039 to CTK-042 for different work. Commit messages from before the rename keep the old number.

## Coverage first

Each **rung** of the ladder is a small driver program that requires a package and prints deterministic results. The driver is bundled with its packages into one file, run under node 22.23.5 to capture its bytecode and its output, then translated to ign and interpreted. A rung runs when the interpreter's output equals node's, byte for byte.

| rung | bundle | functions node compiled | translated | output |
|---|---:|---:|---:|---|
| ms 2.1.3 | 3.8 KB | 10 | 10 | node's |
| fast-deep-equal 3.1.3 | 2.2 KB | 6 | 6 | node's |
| cookie 1.1.1 | 9.8 KB | 13 | 13 | node's |
| semver 6.3.1 | 42 KB | 58 | 58 | node's |
| picomatch 4.0.4 | 63 KB | 36 | 36 | node's |
| acorn 8.17.0 | 250 KB | 130 | 130 | node's |
| React 19.2.7 `renderToString` (react, react-dom 19.2.7, scheduler 0.27.0) | 282 KB | 65 | 65 | node's |

The table was reproduced for this report by running the ladder in the worktree with the packages already fetched (`npm run ladder -w apps/js -- --offline --work <scratch>`); the bundle sizes are those of the bundles that run wrote. Its own output:

```
rung             runs  functions  translated  refused by (functions)
ms               yes          10          10  -
fast-deep-equal  yes           6           6  -
cookie           yes          13          13  -
semver           yes          58          58  -
picomatch        yes          36          36  -
acorn            yes         130         130  -
react            yes          65          65  -
```

"Functions node compiled" needs a word of explanation, because it is smaller than the number of functions in each bundle. V8 compiles a function to bytecode lazily, the first time it is called, so a listing contains only the functions that ran during the capture. The acorn bundle's text contains about 400 `function` keywords and arrows; 130 functions ran while acorn parsed the driver's one line of JavaScript. Coverage at this level is therefore complete for what each driver exercises, and says nothing about the rest of a package. Wider drivers are how the ladder will grow.

**Other numbers:**

| | |
|---|---|
| apps/js tests | 195 in each mode, none skipped; before: 156 on the gate hosts with 25 capture tests skipped, 181 under node 22 |
| bytecodes translated | 160 (CTK-038 left 154): `CreateArrayLiteral`, `CreateCatchContext`, `SetPendingMessage`, `ReThrow`, `InvokeIntrinsic`, `DefineKeyedOwnProperty` |
| new corpus programs | `boilerplates.js` (literals, doubles, two-byte and long strings, dead code), `exceptions.js` (try/catch/finally in nine shapes); `closures.js` gained two cases from the ladder's bugs |
| new code | `src/source.ts`, 785 lines; the ladder (`ladder/fetch.ts`, `ladder.ts`), 246 lines, with seven drivers and a manifest |
| gate | `ladder/js` (7 rungs, x64 and arm64); checkpoint r1807 PASS on the pre-rename tree, 924 items; checkpoint r1996 PASS on the final tree (head e5eeabb), 924 items, `ladder/js` 7 and apps/js 195 per mode on both hosts |

> [!summary]
> - **What the listing does not print, the source does.** Object and array literals, non-integral doubles, two-byte and long strings are recovered from the program's text: literals by lining up the source's literals with the bytecode's in V8's emission order and checking each pair, primitives by finding the one source literal that V8 would print exactly as it printed the constant. Two candidates, or a pair that does not check, leave the constant inexact and the function untranslated, with the reason.
> - **Exceptions are edges in ign.** An operation that can throw inside a try range carries `eh` and is followed by `catch_branch handler, continuation`; the handler block begins with `caught` and receives the live registers as block arguments from the SSA builder. The interpreter needs nothing but ordinary terminators, and the form is the one mid already uses, so the compiled tiers lower it without splitting blocks again.
> - **The ladder is a measurement anyone can repeat.** Nine tarballs pinned by sha256, downloaded outside the repository, bundled by a pinned esbuild, captured under a pinned node, compared with node's output; the gate fetches all of it on its own and runs the ladder on x86-64 and AArch64.
> - **The ladder found bugs no corpus program had.** picomatch's `Object.assign` copied the runtime's hidden closure bookkeeping, React needed the `prototype` of a function that never ran, and acorn's identifier tables exposed two ways V8's string printer depends on the C library, one of which made the same listing differ between glibc 2.35 and 2.39.

## 1. The vocabulary

The sections below depend on these terms. Those defined in the milestone 1 report (ign, accumulator, register, constant pool, context) are used as defined there.

- The **listing** is the text node prints with `--print-bytecode`: for each function that ran, its bytecode with bytes and V8's disassembly, its constant pool, its handler table and source positions. ctk-js reads nothing else of V8's.
- A constant is **exact** when the listing determines its value, and **inexact** otherwise. An instruction that needs an inexact constant makes its function untranslatable, and the function then runs into an internal error if it is called.
- A **boilerplate** is V8's precomputed template of an object or array literal: the properties or elements whose values are known when the code is compiled. `CreateObjectLiteral` and `CreateArrayLiteral` copy it; the bytecode then stores the values that are computed at run time.
- A **handler table** lists, for a function with `try`, rows `(from, to) -> handler (prediction, data)`: an exception raised by an instruction at an offset in `[from, to)` continues at `handler`, with the exception in the accumulator and the context restored from register `data`.
- An **`eh` op** is an ign operation marked as being inside a try range: if it throws, the exception becomes the runtime's **pending exception** and the operation produces `undefined` instead of propagating.
- A **rung** is one driver with its packages; the **ladder** is the ordered list of rungs and the tool that runs them.
- An **internal error** is a failure of the engine rather than of the program (a missing translation, a broken invariant, a host stack overflow). A program's `catch` never receives one.

## 2. Where the previous ticket stopped

The probes of 2026-12-08 bundled each package with esbuild and ran it through `npm run js -- run X.bundle.js --check`. They are kept in the ticket (`sources/probes-2026-12-08/`). This is the whole result of the `ms` probe, minus stack lines:

```
not translated: f0 @20: CreateObjectLiteral [4], [4], #41: the literal's boilerplate: its contents are not in the listing
not translated: __require @3: its handler table: try, catch and finally are not translated yet
not translated: …/node_modules/ms/index.js @66: LdaConstant [5]: the constant is a number that is not integral (V8 prints six digits)
not translated: plural @0: LdaConstant [0]: the constant is a number that is not integral (V8 prints six digits)
uncaught Error: function f0 has no IR: node never called it during the capture, or it uses a bytecode the translator does not support
DIFFERENT from node, which printed:
172800000 3600000 -210000 1m 2 minutes 1 day
```

The first two lines appear in all seven probes (React's top-level literal is at offset 31 rather than 20), and the reason is esbuild rather than the packages. Every CommonJS module in a bundle is wrapped by esbuild's helper, which is the first code a bundle runs. From the `ms` bundle the ladder wrote:

```js
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
```

The bundle's top-level function, which the importer names `f0`, passes each module to this helper as an object literal, `__commonJS({ "…/ms/index.js"(exports, module) { … } })`; that literal is the `CreateObjectLiteral` at offset 20 of `f0` in the first line. The `try` gives `__require` a handler table, the second line, and `{ exports: {} }` inside it is one more literal. Neither could be translated, so no package got past its first `require`. `ms` adds the third cause: `var y = d * 365.25` needs the double 365.25, which the listing prints as `<HeapNumber 365.25>` here only because six digits happen to suffice.

## 3. What a listing loses, and why

V8's listing is a debugging aid, and its printer abbreviates. A small function makes the losses concrete. This was captured under node 22.23.5 for this report:

```js
function rate(x) {
  const units = { s: 1000, m: 60000, y: 1000 * 60 * 60 * 24 * 365.25, tags: ['short', 2.5] };
  return [units.y * x, units.tags, units];
}
```

The relevant part of the listing:

```
   35 S> 0xf55f6881ef8 @    0 : 81 00 00 0c       CreateObjectLiteral [0], [0], #12
         0xf55f6881efc @    4 : c9                Star0
  115 S> 0xf55f6881efd @    5 : 7e 01 01 25       CreateArrayLiteral [1], [1], #37
  …
Constant pool (size = 4)
           0: 0x05f119e1bfd9 <ObjectBoilerplateDescription[8]>
           1: 0x05f119e1c0b9 <ArrayBoilerplateDescription PACKED_SMI_ELEMENTS, 0x05f119e1c091 <FixedArray[3]>>
```

The whole of `units`, including the nested array and the folded product `1000 * 60 * 60 * 24 * 365.25`, is constant 0, and the listing says only that it has 8 slots (a key and a value for each of four properties). The returned array is constant 1: three slots, of Smi kind, whose contents the bytecode stores afterwards with `StaInArrayLiteral`. Nothing in the listing says what the four keys are.

Three printers produce the abbreviated forms:

| constant | V8's printer | what is printed | what is lost |
|---|---|---|---|
| object literal | `ObjectBoilerplateDescription` | `<ObjectBoilerplateDescription[n]>`, n = 2 × properties | keys, values, nesting |
| array literal | `ArrayBoilerplateDescription` | elements kind and `<FixedArray[k]>` | the elements |
| double | `HeapNumber::HeapNumberShortPrint` | `<n>.0` for a safe integer, else C++'s `%g`: six significant digits | every digit after the sixth |
| string over 1024 characters | `String::StringShortPrint` | `<String[n]: #...<truncated>>>` | the text |
| two-byte string | the same, through `std::isprint` | `\x` escapes of no fixed length, or raw bytes (section 7.4) | sometimes, which character was meant |

The source has every one of these values. The question the ticket had to answer was how to find, in the source, the value that belongs to a given constant, without ever choosing wrongly.

## 4. Recovering constants from the source

### 4.1 Two witnesses

The design's principle is stated as "the source is the second witness, the listing the first". Everything recovered from the source is checked against what the listing does print: a number against its six digits, a literal against its slot count, elements kind and flags, a position where one is printed. If the two witnesses disagree or the source offers more than one candidate, the constant stays inexact and the reason is attached to it. The importer never picks the likelier of two values.

The source has to be parsed as JavaScript to do this: function extents, literals, and number literals after V8's constant folding. The design weighed writing a parser against using acorn and chose acorn 8.19.0, pinned exactly, as a dependency of `apps/js` only. The toolkit itself keeps its rule of no runtime dependencies. A parser of the project's own is planned for a later step of the engine and will replace acorn behind the same module, `src/source.ts`.

### 4.2 Finding each function's source

`importProgram(listing, source)` maps each bytecode function to a function node of acorn's tree. The root is the whole program text, because the capture driver compiles the program as one function body. Any other function is looked for among the direct child functions of its parent's source function, where the parent is the function whose constant pool holds it. The child chosen is the one whose source range contains every source position printed in the function's listing. Siblings do not overlap, so at most one child fits. A function with no positions, or none that fits, gets no source, and its inexact constants stay inexact with the reason `its function was not found in the source`.

### 4.3 Literals: an alignment, not a lookup

The brief for the ticket assumed that each `CreateObjectLiteral` carries its literal's source position, so that the literal could be looked up by offset. The first probe disproved that. In `lit.js`, the returned array literal printed position 224, the offset of the `return` keyword, while its `[` is at 231; nested literals that are array elements printed no position at all. Reading V8's `BytecodeGenerator` at the tag node 22 uses explained it: `VisitObjectLiteral` and `BuildCreateArrayLiteral` never set an expression position, so the position printed before them is whatever was set last. The same is visible in `rate` above: the `115 S>` before `CreateArrayLiteral` is the offset of `return`, seven characters before the literal's `[`. The `35 S>` before `CreateObjectLiteral` does happen to be the offset of the `{`, which is exactly why a lookup by position looks plausible on a first probe and fails on the next.

Recovery therefore works by alignment. For each function, `literalSites` lists the source's literals that V8 makes with `CreateObjectLiteral` or `CreateArrayLiteral`, in the order V8's bytecode generator emits them, and the list is paired one to one with those instructions in offset order. The order model follows V8's generator:

- An object literal that is empty is `CreateEmptyObjectLiteral`, and one that starts with a spread is `CloneObject`; neither is a site. The argument list of a call with a non-final spread is a site, because V8 builds it as an array literal.
- Sites are visited in pre-order, an outer literal before the literals inside it, but a nested literal whose contents are all compile-time values is part of its parent's boilerplate and is not a site of its own.
- V8 reorders some code: a `for` statement's update is emitted after its body, and a `switch` statement's case tests before the case bodies.
- V8 omits dead code: statements after `return`, `throw`, `break` or `continue` in a block, and the branch of an `if`, `?:`, `&&`, `||` or `??` that a literal condition rules out.

The unit test's function shows every rule at once. Run through `literalSites` for this report:

```js
function f(n) { 0 && g([1]); for (let i = 0; i < n; i = i + [2][0]) h([3, n]); if (false) [4]; return [{ a: n }, [5]]; [6]; }
```

```
[3, n]           array 2 PACKED_SMI_ELEMENTS shallow {"kind":"array","elements":[{"kind":"value","value":3},{"kind":"computed"}]}
[2]              array 1 PACKED_SMI_ELEMENTS shallow {"kind":"array","elements":[{"kind":"value","value":2}]}
[{ a: n }, [5]]  array 2 PACKED_ELEMENTS nested {"kind":"array","elements":[{"kind":"computed"},{"kind":"array","elements":[{"kind":"value","value":5}]}]}
{ a: n }         object 1 - shallow {"kind":"object","properties":[["a",{"kind":"computed"}]],"nullProto":false}
```

`[1]` is behind `0 &&` and `[4]` behind `if (false)`, so V8 emits neither; `[6]` follows a `return`. The loop body's `[3, n]` comes before the update's `[2]`. `[5]` is a compile-time value inside its parent and appears only in the parent's boilerplate, while `{ a: n }` holds a computed value and is a site of its own, after its parent. The same function captured under node 22.23.5 gives four literal instructions whose sizes and kinds match the list in order:

```
   @   13 : 7e 00 01 25       CreateArrayLiteral [0], [1], #37
   @   31 : 7e 01 07 25       CreateArrayLiteral [1], [7], #37
   @   48 : 7e 02 0b 04       CreateArrayLiteral [2], [11], #4
   @   55 : 81 03 0c 29       CreateObjectLiteral [3], [12], #41
           0: <ArrayBoilerplateDescription PACKED_SMI_ELEMENTS, … <FixedArray[2]>>
           1: <ArrayBoilerplateDescription PACKED_SMI_ELEMENTS, … <FixedArray[1]>>
           2: <ArrayBoilerplateDescription PACKED_ELEMENTS, … <FixedArray[2]>>
           3: <ObjectBoilerplateDescription[2]>
```

Each pair is then checked, and any failure refuses every literal of the function:

1. The two lists have the same length.
2. The kinds agree (object with `CreateObjectLiteral`, array with `CreateArrayLiteral`).
3. The boilerplate size agrees: twice the properties before the first computed key or spread, or the elements before the first spread.
4. For arrays, the elements kind agrees, computed from the constant elements as V8 computes it (`PACKED_SMI`, `PACKED_DOUBLE`, `PACKED`, and the `HOLEY_` forms).
5. The shallow bit of the flag operand agrees with whether the literal contains a nested literal. In the listing above, `#37` and `#41` have bit 0 set and `#4` does not: the third literal is the one with `[5]` inside.
6. Where the instruction has a source position p, p lies between the start of the literal's innermost enclosing statement and the literal's start.

The refusal messages name the disagreement. The unit test removes one array literal from a `switch` case of `boilerplates.js` and expects, for every literal of that function: `the source has 4 literals V8 makes with a boilerplate, the bytecode 5`.

The recovered boilerplate is stored as a structured value, not an opaque copy. A `LiteralValue` is a primitive `value`, a `hole`, a `computed` slot (V8's "uninitialized", stored by the bytecode right after), or a nested `object` or `array` of the same form. That shape was requested by the design of CTK-JS-004, which will expand a literal into the specification's sequence of property definitions for compiled code and should not need to read the program's source to do it.

### 4.4 Numbers and strings: exactly one candidate

For an inexact number or string, the candidates are the literals of the constant's own function. For numbers, they include every value of a number literal and of every subtree of number literals under V8's folds, which are `Parser::ShortcutNumericLiteralBinaryExpression` (`+ - * / % | & ^ << >> >>> **` on two number literals) and the unary `-`, `+`, `~` and `!`. The subtrees are included too, so that a fold the model does not know cannot hide the true value behind a wrong one. A candidate recovers the constant when V8 would print it the same way, and exactly one distinct value must remain.

Printing as V8 prints requires C's `%g` exactly, and JavaScript has no `%g`. `printG6` computes the double's exact decimal expansion with BigInt and rounds to six significant digits, half to even, on that exact value. The diary records why the obvious shortcut fails: `3.140625` is exactly representable, C prints it as `3.14062` (the tie goes to the even digit), and `toExponential(5)` gives `3.14063`.

A function with two literals that print alike shows the refusal. Captured and imported for this report:

```js
function year(x) { return x * 365.25; }
function third(x) { return x * 0.3333333333333333 + 0.33333333333333337; }
```

The constant pools as V8 printed them, `year`'s first and then `third`'s:

```
           0: 0x2fbbb239c031 <HeapNumber 365.25>
           0: 0x1a13d419c0b9 <HeapNumber 0.333333>
           1: 0x1a13d419c0c9 <HeapNumber 0.333333>
```

and what the importer made of them (`npm run js -- bytecode`, its function headers and constant lines, and the translator's refusal; the second constant's message is shortened):

```
year: 2 parameters (the receiver included), 0 registers, 3 instructions
  constant 0: {"kind":"number","value":365.25}
third: 2 parameters (the receiver included), 1 registers, 6 instructions
  constant 0: <HeapNumber 0.333333> (not exact: a number that is not integral (V8 prints six digits); the source has 2 numbers V8 prints so: 0.3333333333333333, 0.33333333333333337)
  constant 1: <HeapNumber 0.333333> (not exact: … the source has 2 numbers V8 prints so: 0.3333333333333333, 0.33333333333333337)
not translated: third @0: LdaConstant [0]: the constant is a number that is not integral (V8 prints six digits); the source has 2 numbers V8 prints so: 0.3333333333333333, 0.33333333333333337
```

The two constants are in pool order, and the two literals are in source order, and in this function the orders agree. The importer still refuses, because nothing it reads guarantees that a pool's order follows the source's, and a guess that is usually right is a guess. When `third` is called, the interpreter stops with `InternalError: function third has no IR`, which `run --check` reports rather than printing a wrong number. In `boilerplates.js`, the second third was moved into a function of its own, which is the remedy the refusal suggests: each function's candidates come only from its own text.

### 4.5 Interpreting a literal

Two ign ops carry the recovered boilerplates: `object_literal` and `array_literal`. Each evaluation makes a fresh host object from the structured value, with nested boilerplates copied anew, as V8's deep copy does. `rate` from section 3, through the whole pipeline:

```
fn rate(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = object_literal {"s": 1000, "m": 60000, "y": 31557600000, "tags": ["short", 2.5]}
    %5 = array_literal [_, _, _]
    %6 = smi 0
    %7 = get_named %4, key="y", slot=3
    %8 = mul %7, %a0, slot=2
    define_own_keyed %5, %6, %8, slot=5
    %9 = smi 1
    %10 = get_named %4, key="tags", slot=7
    define_own_keyed %5, %9, %10, slot=5
    %11 = smi 2
    define_own_keyed %5, %11, %4, slot=5
    ret %5
}
```

The folded product appears as its value, 31557600000, because the parser folded it before the boilerplate was built. Each `_` is a computed slot, filled by the `define_own_keyed` that follows.

A computed slot is not created as `undefined`. It is created as an accessor whose getter and setter throw an internal error, and the bytecode's store replaces it with a data property. If the order model of section 4.3 paired a literal wrongly, so that a slot V8 would have filled is read before any store, the program stops with a message naming the literal instead of continuing with `undefined`. A unit test erases one store from `boilerplates.js` and expects exactly that: `shapes@9, property c: read before the bytecode stored it`.

## 5. Exceptions in ign

### 5.1 What V8 gives

A handler table is all V8 says about `try`. This function was captured for this report:

```js
function root(x) {
  let tries = 0;
  try {
    tries = 1;
    if (x < 0) throw new RangeError('negative');
    tries = 2;
    return Math.sqrt(x);
  } catch (e) {
    return e.name + ' after ' + tries;
  }
}
```

Its bytecode, shortened to the parts that matter here:

```
         @    2 : 19 ff f8          Mov <context>, r1
   48 S> @    5 : 0d 01             LdaSmi [1]
         @    7 : c9                Star0
   69 E> @    9 : 71 03 00          TestLessThan a0, [0]
         @   12 : 9e 11             JumpIfFalse [17] (… @ 29)
   74 S> @   14 : 21 00 01          LdaGlobal [0], [1]
   …
   80 E> @   23 : 6c f7 f6 01 03    Construct r2, r3-r3, [3]
   74 E> @   28 : ac                Throw
  112 S> @   29 : 0d 02             LdaSmi [2]
         @   31 : c9                Star0
   …
  139 E> @   41 : 61 f7 f6 03 09    CallProperty1 r2, r3, a0, [9]
  147 S> @   46 : ae                Return
         @   47 : c7                Star2
         @   48 : 87 f7 04          CreateCatchContext r2, [4]
         @   51 : c8                Star1
         @   52 : 10                LdaTheHole
         @   53 : ab                SetPendingMessage
         @   54 : 0b f8             Ldar r1
         @   56 : 1a f7             PushContext r2
  168 S> @   58 : 17 02             LdaImmutableCurrentContextSlot [2]
   …
Handler Table (size = 16)
   from   to       hdlr (prediction,   data)
  (   5,  47)  ->    47 (prediction=1, data=1)
```

The range `[5, 47)` covers the `try` block, and the handler at 47 begins with the exception in the accumulator. Register `r1` holds the context to restore (`Mov <context>, r1` at offset 2 saved it). The handler stores the exception, makes a catch context whose slot 2 holds it (`CreateCatchContext`), and clears V8's pending message (`LdaTheHole; SetPendingMessage`). `tries` lives in `r0`, and its value at the handler depends on where the exception came from: 1 if the `throw` or the comparison threw, 2 if `Math.sqrt` did.

That last fact is the crux. In an SSA IR there are no registers to inspect when an exception arrives: each value is defined once, and a block that can be entered from several places receives its values as block arguments. A handler is such a block, and every instruction in the range is a place it can be entered from.

### 5.2 Three options

The design compared three representations:

| Option | Interpreter | Compiled tiers | Verdict |
|---|---|---|---|
| A. An op that may throw ends its block with an exceptional edge, as an `invoke` does | needs a terminator that produces a value, which the toolkit's terminators cannot (their edges pass existing values only) | direct | needs a toolkit change |
| B. Blocks unchanged; the interpreter consults the handler table when an evaluation throws | must resume in the middle of a function with the registers' values, which do not exist in SSA form | would have to imitate it | rejected |
| C. A pending exception: an op in a range is marked `eh` and catches into the runtime's pending slot; the next instruction branches on "an exception is pending" | ordinary evaluations and terminators; the handler's arguments come from the SSA builder like any join | mid already has this model (`call … eh`, `exn.pending`, a branch) | chosen |

Option C keeps the throwing operation an ordinary value-producing op and puts the edge in a separate terminator right after it. The edge is explicit in the control-flow graph, which is what option A wanted, and no new kind of terminator is needed.

### 5.3 The ign

`npm run js -- ir raise.js root` on the program above:

```
fn root(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = smi 0
    %5 = smi 1
    %6 = smi 0
    %7 = lt %a0, %6, slot=0, eh=true
    catch_branch b47(%5), b9_1()
  b14:
    %8 = global_get key="RangeError", slot=1, eh=true
    catch_branch b47(%5), b14_2()
  b29:
    %11 = smi 2
    %12 = global_get key="Math", slot=5, eh=true
    catch_branch b47(%11), b32_4()
  b47:
    %24 = arg
    %15 = caught
    %17 = ctx_new %3, slots=-1, scope="catch"
    ctx_set %17, %15, slot=2, depth=0
    %18 = oddball "hole"
    %19 = swap_message %18
    %20 = ctx_get %17, slot=2, depth=0, immutable=true
    %21 = get_named %20, key="name", slot=11
    %22 = str " after "
    %23 = add %21, %22, slot=13
    %25 = add %23, %24, slot=14
    ret %25
  b9_1:
    br %7, b14(), b29()
  b14_2:
    %9 = str "negative"
    %10 = construct %8, %8, %9, slot=3, eh=true
    catch_branch b47(%5), b23_3()
  b23_3:
    raise %10
    jump b47(%5)
  b32_4:
    %13 = get_named %12, key="sqrt", slot=7, eh=true
    catch_branch b47(%11), b36_5()
  b36_5:
    %14 = call %13, %12, %a0, slot=9, eh=true
    catch_branch b47(%11), b41_6()
  b41_6:
    ret %14
}
```

Running it prints `3 RangeError after 1` and `same output as node`. The points to read in it:

- **Every operation that can throw ends a block.** Even `lt` carries `eh=true`, because `x < 0` calls `valueOf` on an object `x` and that can throw. The try range of this small function ends in six `catch_branch` terminators. Blocks split this way are named after the instruction's offset and a counter (`b9_1`, `b14_2`).
- **The handler receives `tries` as a block argument.** `b47` has the parameter `%24`. The edges from before `tries = 2` pass `%5` (the Smi 1) and those after it pass `%11` (the Smi 2), and the handler's last addition reads `%24`. This is the SSA builder doing at the handler exactly what it does at any join, because the exceptional edges are ordinary edges.
- **The context needs no argument here.** The translator sets the handler's context to the value of the register the row's `data` names, `r1`. `Mov <context>, r1` before the range made that `%3`, and nothing in the range writes `r1`, so it is `%3` on every edge and the builder gives the handler no parameter for it.
- **A `throw` inside a range is `raise` and a `jump`.** `Throw` at offset 28 becomes `raise %10; jump b47(%5)`: the value becomes pending and control goes to the handler directly. Outside every range, `Throw` remains ign's `throw` terminator, which leaves the function.
- **`caught` takes the pending exception and clears it.** It is the handler's first operation, and its value is what V8 would have put in the accumulator.
- **`swap_message` models `SetPendingMessage`.** V8 keeps a pending message object beside the exception for its error reporting; the interpreter keeps an opaque slot and swaps it as V8 does. The compiled tiers may treat it as a no-op.

### 5.4 How the translator builds it

The translations of individual bytecodes did not change. The translator hands them a builder wrapped in a JavaScript `Proxy`: while the current instruction lies inside a range, any call that builds an op from the set `THROWING` adds `eh: true` to the op's attributes, then ends the block with `catch_branch` to the handler and the continuation, and continues in a new block. Which ops can throw is a property of the op, not of the bytecode that produced it, so one place decides it. `THROWING` is computed from the IR's own op table: every op with an effect, except those declared `throws: false` (context slots, closures, new empty objects, literals, and the exception ops themselves). The same loop gives each such op the optional `eh` attribute through `Ign.extend` and wraps its evaluation:

```ts
for (const n of THROWING) {
  const op = Ign.opNamed(n);
  const f = op.spec.eval!;
  Ign.extend(n as any, {
    attrs: { ...op.attrs, eh: 'bool?' },
    eval: (args: unknown[], attrs: any, rt: Rt) => {
      if (!attrs.eh) return f(args, attrs, rt);
      try {
        return f(args, attrs, rt);
      } catch (e) {
        rt.pend(e);
        return undefined;
      }
    },
  });
}
```

`rt.pend` rethrows an internal error instead of making it pending: `InternalError`, the toolkit's `TkError`, `UnsupportedError`, and a host stack overflow. A JavaScript program can catch any value, including a `RangeError`, so without this rule a `try { … } catch {}` in a package would silently swallow a missing translation or a broken invariant, and the ladder would report a pass for a program that did not run as node ran it. The stack overflow is internal because the interpreter's frames are much larger than V8's, so it can overflow where node did not.

Two details of the SSA construction took care. First, a handler block must not be sealed (declared to have all its predecessors) when its count of normal edges reaches zero, because exceptional edges from later instructions of the range are still to come. V8 lays every range out before its handler, which the translator checks and otherwise refuses, so the handler is sealed when the offset-ordered walk reaches it, by which time every edge into it exists. Second, the values on an exceptional edge must be those of the registers before the throwing instruction writes its result. The split happens inside the builder call, before the translation's own `setAcc` or register store, so the edge reads the earlier values.

### 5.5 Why edges and not a side table

While this ticket was in progress, the agent writing the designs of CTK-JS-003 to CTK-JS-007 relayed a request: CTK-JS-003, which compiles exceptions, would accept either explicit handler edges in ign or a side table recording each op's handler, and preferred edges. The design's §12.2 records the answer. The SSA builder has to see the edges anyway to give the handler block its arguments; with a side table, every consumer of ign would have to recompute what is live at each handler. The interpreter needs nothing beyond ordinary terminators. And the form is mid's own, so CTK-JS-003 lowers `eh` with `catch_branch` to its `check_exception` terminator and `caught` to its `take_exception` op, testing a `pending_exception` global after a call, with no block splitting of its own.

## 6. The ladder as a measurement

### 6.1 What makes it reproducible

A measurement of "which real packages run" is only useful if a later run measures the same thing. The ladder pins every input:

- **Packages.** `ladder/manifest.json` lists nine tarballs from `registry.npmjs.org`, each with the sha256 computed when the manifest was written. All were older than the user's seven-day minimum release age (ms 2.1.3 from 2020-12-08, acorn 8.17.0 from 2026-06-11, React 19.2.7 from 2026-06-01).
- **Download.** `ladder/fetch.ts` downloads each tarball once with `curl` (HTTPS only, also on redirect) into the third-party directory beside the repository, checks its sha256 and deletes and refuses a mismatch, then extracts all nine into a new directory and renames it into place. The directory is named `ctk-js-ladder-<pin>`, where the pin is a hash of every package's name, version and sha256, so a changed manifest gets a directory of its own. Nothing a tarball contains is run.
- **Bundling.** esbuild 0.28.2, a dev dependency of apps/js, bundles each driver with `--platform=node --format=iife`. `process.env.NODE_ENV` is defined as `"production"`, because React's index chooses between its development and production builds by it and esbuild then drops the other. React's legacy server renderer is not in react-dom's `exports`, so the rung names that file through an esbuild alias.
- **Capture.** node v22.23.5, whose V8 (12.4.254.21) is the one the bytecode table was generated from. `capture.ts` now finds it on its own: the running node if it is that one, else `$CTK_JS_NODE`, the third-party directory, or `~/.cache/ctk-js`. `tools/node22.ts` installs it from nodejs.org against the sha256s in `tools/node22.json`. Before this, the 25 tests that capture were skipped on any other node, including the gate hosts' node 24.
- **Verdict.** The interpreter's output is compared with node's output from the same capture, so the reference cannot drift from the bytecode.

The drivers are deliberately small. `ms.js`, in full:

```js
const ms = require('ms');
console.log(ms('2 days'), ms('1h'), ms('-3.5m'), ms(60000), ms(2 * 60000, { long: true }), ms(36e5 * 30, { long: true }));
```

and React's:

```js
const React = require('react');
const Server = require('react-dom-server-legacy');
function Item(props) { return React.createElement('li', { className: 'item' }, props.name, ': ', props.count); }
function List(props) { return React.createElement('ul', null, props.items.map(i => React.createElement(Item, { key: i.name, name: i.name, count: i.count }))); }
console.log(Server.renderToString(React.createElement(List, { items: [{ name: 'a', count: 1 }, { name: 'b<c', count: 2 }] })));
```

whose node output, matched by the interpreter, is `<ul><li class="item">a<!-- -->: <!-- -->1</li><li class="item">b&lt;c<!-- -->: <!-- -->2</li></ul>`.

### 6.2 The report

For each rung the ladder prints whether it runs, the functions node compiled, those translated, and, for the rest, the bytecodes that refused them, with a count and one example. When the ladder becomes a target for compiled tiers, that column says which bytecode to work on next. It also writes one `ctk-records/2` line per rung for the gate, with the key `interp`; later tickets add a key per compiled engine.

### 6.3 Climbing

The first run had four rungs passing (ms, fast-deep-equal, cookie, semver). Each failure on the remaining three was followed to its cause, fixed, and given a corpus program or a corpus case that fails without the fix. Section 7 takes them one at a time. The order mattered: the ladder found the bugs in the order a growing package exercises the engine, which is not the order a hand-written corpus would have chosen.

## 7. What the ladder found

### 7.1 picomatch: the runtime's bookkeeping was visible to the program

The interpreter runs ign over host values, so an ign closure is a host JavaScript function. The runtime needs two pieces of information about each closure that JavaScript does not keep for it: the name of its ign function and the context it was created in. CTK-038 stored both as symbol-keyed properties on the host function, `closure[FN]` and `closure[CONTEXT]`.

picomatch failed with `InternalError: function scan (never compiled) has no IR`. The symptom suggested control flow, but a trace of `module.run` calls showed `picomatch#2` reading `pico` from its context and getting the function of `lib/scan.js`: it was running with another closure's context. The cause is one line of picomatch's `index.js`:

```js
Object.assign(picomatch, pico);
```

`Object.assign` copies own enumerable properties, symbol-keyed ones included. The symbol properties of `pico` overwrote those of `picomatch`, which then ran with `pico`'s context. The fix keeps the context beside the function rather than on it:

```ts
/** the context each closure was made in: beside the function object, not on it, where a program could see it
 * (`Object.assign(f, g)` copies symbol-keyed properties too: picomatch does it) */
const CONTEXTS = new WeakMap<object, HostContext>();
```

`closures.js` gained the case that reproduces it, and the diary records that it discriminates. With the runtime of commit 436ddae, `run corpus/closures.listing --check` printed `b:1 b:2 x 2` and reported a difference from node. With the fix, it prints node's `a:1 b:2 x 0`: `tagA` keeps its own `tag`, and it has no symbol-keyed properties to copy. The general rule the bug taught is that anything the runtime attaches to a host value must be invisible to the program.

### 7.2 React: a constructor that never runs

A function node never called during the capture has no bytecode and so no ign. CTK-038 created such a closure as an arrow function that throws when called, on the reasoning that making the closure is harmless and only calling it is an error. React's second run failed with `uncaught TypeError: Cannot set properties of undefined (setting 'isReactComponent')`. React's `Component` is a constructor that `renderToString` never calls for function components, and React executes `Component.prototype.isReactComponent = {}` at load time. An arrow function has no `prototype`.

The placeholder is now an ordinary function, so it has a `prototype`, and it is given the source function's name; calling it remains the internal error. `closures.js` gained `Never.prototype.marker = true`, which prints `Never object true` as node does. One difference is left and listed in the PR as a known gap: the listing does not give a never-called function's parameter count, so its `length` is 0.

### 7.3 acorn: `DefineKeyedOwnProperty` outside classes

acorn stopped at `DefineKeyedOwnProperty: f1: no translation yet`. CTK-038's diary had concluded from V8's generator that this bytecode is emitted only for class fields and private brands, and left it untranslated. acorn's keyword table showed a third use:

```js
keywords$1 = { 5: …, "5module": …, 6: … }
```

An object literal with an integer-like key whose value is computed stores that value with `DefineKeyedOwnProperty`. It is translated as `define_own_keyed`, as `DefineKeyedOwnPropertyInLiteral` already was, and `boilerplates.js` has a literal of that shape (`{ 5: n, five: n, 6: k }`).

### 7.4 acorn: V8 prints strings through the C library

acorn's identifier tables are long strings of non-ASCII characters, and recovering them exposed how V8 prints a two-byte string. `String::StringShortPrint` decides, for each character, whether to print it or to escape it as `\x` and hex digits, by calling `std::isprint(c)`. For a value over 255 that call is outside what the C standard defines, and glibc answers it by indexing past the end of its character-class table. Whatever bytes lie there decide the answer. When the answer is "printable", V8 writes the character's low byte, raw, into the output.

The corpus string `'café ✓ 日本'` shows both forms. Captured for this report on the laptop (glibc 2.39), the constant's line in bytes:

```
<String[9]: u#caf\xe9 \x2713 \345,>
```

`é` (U+00E9) is a one-byte character and is escaped as the printer defines. `✓` (U+2713) is escaped. `日` (U+65E5) came out as its low byte 0xE5 (octal 345), and `本` (U+672C) as its low byte 0x2C, which is a comma. The listing had been read as UTF-8, which turns a lone 0xE5 into U+FFFD, so the first fix was to read listings as latin1: one byte, one character, nothing replaced.

The second form is a consequence of the first. When a character printed raw has a low byte of zero, V8's C string ends there, and so does the line. acorn's `nonASCIIidentifierChars` has 569 characters; its print stops after U+FB1E's raw byte 0x1E, at U+FE00, without the closing `>`.

`printsAs(s, text)` therefore accepts, for each character over 0xFF, either form, and treats a print that ends at a character with a zero low byte as complete. It explores both possibilities per character as a small search over (character index, text position) pairs, with a visited set so that the search stays linear in practice. Exactly one source string must still match. The unit test states the accepted forms directly:

```ts
assert.ok(printsAs('a✓b', '<String[3]: u#a\\x2713b>'));
assert.ok(printsAs('日本', '<String[2]: u#å,>'));
assert.ok(!printsAs('日本', '<String[2]: u#xx>'));
```

The gate then showed that the choice between the two forms differs between C libraries (section 8.2). Because each two-byte string's value comes from the source, this does not affect execution; it only affects comparisons of listing text.

## 8. The gate

### 8.1 What changed

- **Two fetches.** `node-22.23.5` runs `apps/js/tools/node22.ts`, and `js-ladder` runs `apps/js/ladder/fetch.ts`. Both are data pins of the gate: `node22.json` and `manifest.json` are read as JSON by `.gate.d/02-data.ts`, so that reading the gate's configuration runs none of apps/js's code, and their hashes enter the fingerprints of the suites that use them. node 22.23.5 was also installed by hand on uu and bling into `~/.cache/ctk-js` for runs outside the gate.
- **A suite, `ladder/js`.** One item per rung, records keyed `interp`, on x64 and arm64, run with `--offline` after the fetch so that the runner itself never touches the network, expecting 7 passes.
- **apps/js's tests run in full.** The suite `test/apps/js` fetches node 22 and expects 195 in each mode. A failing fetch is a setup error, not a reason to skip.
- **Checkpoint takes the ladder** when a change edits apps/js, through the same policy row that makes apps/c's corpora and apps/wasm's spec suite required for a changed front end (`.gate.d/90-events.ts`). The diary flags this as a policy change for the coordinator to confirm. The ladder is not part of the quick `test` event, because it captures and interprets seven bundles.

### 8.2 One test, two C libraries

The first gate run, r1778 (`test` with `--also ladder/js`), passed everything except apps/js's tests on uu:

```
test/apps/js @x64 uu: checks-off 194 (1 failed)
✖ boilerplates.js: so does every listing of a fresh capture, and the committed listing is current … AssertionError [ERR_ASSERTION]: run `npm run corpus`
```

The import test captures each corpus program afresh and compares the listing text with the committed one, addresses removed. The two texts differed by five characters in the constant pool. A capture by hand on uu showed why: there `'café ✓ 日本'` printed `…\x2713 <0xe5>\x672c>`, while on the laptop it printed `…\x2713 <0xe5>,>`. uu runs glibc 2.35 and the laptop 2.39, and the two libraries have different bytes past the end of the table that `isprint` reads, so `本` is "printable" on one and not on the other. The same node binary, given the same program, prints a different listing.

The fix is in the test, not the importer: the comparison reduces each two-byte string constant to its length, `<String[n]: u#…>`. The value is always recovered from the source and is checked there against whichever form this machine's glibc produced. The diary's summary of the lesson: a listing's text is not a function of node alone, because V8 calls the C library while printing.

### 8.3 Verdicts

| run | event | result |
|---|---|---|
| r1778 | `test --also ladder/js` | FAIL on the import test on uu (section 8.2); `ladder/js` 7 on x64 (uu) and arm64 (bling); apps/js 195 per mode on bling |
| r1807 | `checkpoint`, pre-rename tree | PASS after 12:30, 924 items (113 run, 811 already proven); apps/js 195 per mode on both hosts, `ladder/js` 7 on both, the real-world programs (doom, lua, sqlite, zstd) natively |
| r1996 | `checkpoint`, final tree (head e5eeabb, after the rename and a merge of `origin/main`) | PASS after 15:33, 924 items (917 run, 7 already proven); `ladder/js` 7 and apps/js 195 per mode on uu and bling, tools/gate 224 (5 skipped), spec/native and bench on both, doom, lua, sqlite and zstd natively on uu |

Locally, for this report, `npm test` in apps/js under the laptop's node 24.18.0 (capturing through node 22.23.5 found in `~/.cache/ctk-js`) gave `tests 195, pass 195, fail 0, skipped 0` in both modes. Following the user's instruction for this line of work, nothing was timed, and only the native engines ran.

## 9. What was tricky

- **The order model is the riskiest part, and the checks bound the risk without removing it.** `literalSites` models V8's visit order, including its reorderings and dead-code rules. A wrong model almost always produces a mismatch of count, kind, size, elements kind or shallow bit, and is refused. The case the checks cannot catch is two literals of the same kind, size and shape that V8 emits in an order the model does not know: they would be swapped silently. The known reorderings (`for` updates, `switch` tests, `for-in`/`for-of`, destructuring assignment) are modelled, and the computed-slot accessor of section 4.5 catches a swap whenever it moves a computed slot.
- **The brief's premise was wrong, and the probe found it before any code.** Looking up literals by position would have worked on the probes' first lines and failed on nested literals. The design was written after reading V8's generator, and the alignment exists because of that reading.
- **The symptom of the picomatch bug pointed away from its cause.** "A never-compiled function was called" suggested a control-flow error in the translator; the cause was a host-level leak of runtime state into program-visible properties.
- **Handler blocks and sealing.** The general SSA rule (seal a block when its last predecessor is known) is wrong for handlers in an offset-ordered walk, and the fix depends on a layout property of V8 that the translator verifies rather than assumes.

## 10. Open questions, and what builds on this

The questions this ticket leaves open:

- A never-called function's `length` is 0. The listing does not give it; the source does, and the same mapping of section 4.2 could recover it.
- Recovered constants are not written into committed listings. Every listing sits beside its program today, so nothing needs that, but a listing alone can no longer be run completely.
- No rung needs classes, generators, `super` or a mapped `arguments` object yet, so none is translated. The census of the later tickets confirmed that the drivers' run code uses none of them. Wider drivers will.
- Coverage counts only functions that ran. A driver that exercises more of a package is the cheapest way to raise the bar, and each new driver is a new measurement rather than a change to an old one.
- acorn is a dependency of apps/js until the engine has its own parser; the module boundary (`source.ts`) is where it will be replaced.

Two tickets build directly on this one. **CTK-JS-002** (pull request #40, stacked on #39) adds the baseline compiler: a second speculation policy that speculates nothing, turns every ign op into a generic op on tagged values, and lowers each to a call of a runtime builtin written in rtq. Its first target is the number world: the ten numbers-only corpus programs give node's output on Wasm and native code with every function compiled except each program's top level. Its PR counts 203 corpus functions after merging this ticket's corpus, of which 115 are still refused: closures, strings and object and array creation, which are CTK-JS-003's and CTK-JS-004's, and the functions with this ticket's literals and exception edges, for which the baseline policy has no rule yet. **CTK-JS-003** brings strings, closures, host output and exceptions to compiled code. Its design takes the edges of section 5 as they are: `eh` with `catch_branch` becomes `check_exception` after the call or generic op, `caught` becomes `take_exception` reading and clearing a `pending_exception` global, `raise` and `throw` set that global and jump, and `swap_message` may compile to nothing. CTK-JS-004 will expand `object_literal` and `array_literal` from the structured `LiteralValue` of section 4.3 into the specification's property definitions. The ladder suite then gains a key per compiled engine beside `interp`, and the same seven rungs measure each compiled tier.

## Sources

- Pull request: [#39](https://github.com/go-go-golems/compiler-toolkit/pull/39), branch `ctk-js-001/packages` (worktree `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-039`), range `origin/main..origin/ctk-js-001/packages`, head e5eeabb.
- Ticket: `ttmp/2026/12/08/CTK-JS-001--apps-js-real-npm-packages-on-the-ign-interpreter-the-package-ladder-and-the-front-end-s-gaps/`: the diary (`log/01-diary.md`, Steps 1–5), the design (`design-doc/01-…`, §2 evidence, §4 constants, §5 exceptions, §7 the ladder, §12 additions), the probes (`sources/probes-2026-12-08/`).
- Code: `apps/js/src/source.ts`, `src/translate.ts` (`translateFunction`: the builder proxy, handler blocks), `src/ir.ts` (`object_literal`, `array_literal`, `catch_branch`, `caught`, `raise`, `swap_message`, `THROWING`), `src/runtime.ts` (`pend`, `CONTEXTS`, the never-called closure), `src/capture.ts` (`captureNode`, latin1), `apps/js/ladder/` (`manifest.json`, `fetch.ts`, `ladder.ts`, `drivers/`), `apps/js/tools/node22.{ts,json}`, `apps/js/corpus/{boilerplates,exceptions,closures}.js`, `apps/js/test/{source,import}.test.ts`; `.gate.d/02-data.ts`, `10-suites-packages.ts`, `90-events.ts`, `lib.ts`.
- Run for this report in the worktree (nothing in it modified): the ladder offline (section "Coverage first"), `npm test` in apps/js, and captures and `bytecode`/`ir`/`run --check` of the small programs `rate`, `f`, `year`/`third`, `root` and the two-byte string, written in a scratch directory. The probe output, the gate runs r1778 and r1807, the uu capture and the picomatch and React error messages are quoted from the diary and the ticket's sources.
- Next: pull request #40 (CTK-JS-002); the CTK-JS-003 design on branch `ctk-js/plan`, §5.7.
