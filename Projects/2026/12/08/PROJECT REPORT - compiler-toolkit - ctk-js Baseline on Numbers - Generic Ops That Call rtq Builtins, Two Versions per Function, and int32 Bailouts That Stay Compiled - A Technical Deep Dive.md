---
title: "ctk-js baseline on numbers: generic ops that call rtq builtins, two versions per function, and int32 bailouts that stay compiled"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-002/baseline
pr: [40]
tickets: [CTK-JS-002]
tags: [compiler-toolkit, javascript, v8, baseline-compiler, tagged-values, runtime, torque, calling-convention, wasm, native, project-report]
status: in-progress
---

# ctk-js baseline on numbers

CTK-038 compiled a JavaScript function only when every value in it was an int32, and when a check failed the call started again on the ign interpreter. Every other function ran on that interpreter, over the host process's own values. CTK-JS-002 adds the second way of compiling a function that the architecture had planned: a **speculation policy that assumes nothing**. Under it every ign operation becomes a **generic op** on tagged values, and every generic op is lowered to a call of a runtime builtin written in rtq. A function compiles under this policy when it computes only with Smis, HeapNumbers and the four oddballs `undefined`, `null`, `true` and `false`, in any mix: doubles, integers past int32, comparisons, ToBoolean, `typeof x === 'number'`, missing arguments, and calls between such functions.

The pull request is [#40](https://github.com/go-go-golems/compiler-toolkit/pull/40), branch `ctk-js-002/baseline`, stacked on PR #39 (CTK-JS-001, the package ladder), so that it shows only its own changes: nine commits, 43 files, about 4,900 lines added, most of them tests, the runtime in rtq and the corpus listings. It also carries the shared architecture for compiling all of ign (its design-doc/01), which CTK-JS-003 to CTK-JS-007 build on. This report explains what was built and why it is shaped this way, follows one function through both policies, and records how the result was checked.

**Headline numbers:**

| | |
|---|---|
| corpus functions with a compiled version | before: 34 of 141 (int32 only); after, the same 25 programs: 46 with a generic version (34 of them also int32) |
| the corpus as merged with CTK-JS-001 | 203 functions: 65 int32 versions, 88 generic versions, 115 refused |
| the ten numbers-only programs | every function but the top level compiled; node's output on Wasm and native x86-64 (and AArch64 in the gate), no call bailing out to the interpreter |
| `bailouts.js` | CTK-038: 92 compiled calls, 6 bailouts to the interpreter; now: 202 compiled calls (92 int32, 110 generic), 0 bailouts to the interpreter |
| generic builtins | 25 builtins and 4 macros in `runtime/generic.rtq` (400 lines), checked against the host on mid's interpreter, Wasm and native code, under both taggings |
| differential test | tjs against ign: 88 generic versions on 7,297 inputs; mid (before and after `optimizeMid`), Wasm and native code against tjs |
| planted faults | five, each caught (one only after the fmod grid was added) |
| tests | apps/js 222 pass in both modes, 0 skipped, on node 22.23.5 (the merged tree); gate `checkpoint` r1801 PASS on the pre-merge tree |

> [!summary]
> - **One IR, two policies.** The int32 policy and the speculate-nothing policy both produce tjs, and the lowering to mid does not know which made an op. A function in the number world always gets a generic version; it gets an int32 version in addition when the int32 policy accepts it.
> - **A generic op is a call of an rtq builtin.** Each builtin tests for two Smis first and puts everything else under `deferred`, so mid's inliner copies the Smi path into the caller and leaves the slow path as a call, laid out cold.
> - **A failing int32 version now falls back to compiled code.** The tier tries the int32 version, and on a trap calls the generic version with the same arguments. In `bailouts.js` the 110 calls that CTK-038 ran on the interpreter now run compiled.
> - **The calling convention is fixed for the tickets after it.** A direct entry `f(closure, receiver, a0…)` returning a tagged value, a uniform entry for function values with its argument area on the collector's root stack, and a boundary entry for the interpreter through which only machine values cross.

The milestone this builds on is described in [[PROJECT REPORT - compiler-toolkit - ctk-js Milestone 1 - V8's Bytecode as an SSA IR, Integer Functions Compiled Through mid, and a Runtime Language With Its First Compiler - A Technical Deep Dive]]. The plan whose second step this PR is, and the tickets it divides into, are in [[PROJECT REPORT - compiler-toolkit - ctk-js After Milestone 1 - Cold Blocks, Overflow Branches, Seven Packages That Fail at Once, and a Plan to Compile All of ign - A Technical Deep Dive]]. The first step, PR #39 (CTK-JS-001, the package ladder and the front end's gaps), is reported separately; this PR is stacked on it.

A note on names: the ticket was first numbered CTK-040 and was renamed CTK-JS-002 when the number collided with another workstream's CTK-040. The corpus programs it added still say "CTK-040" in their header comments; the rename script left corpus comments and listings alone.

## 1. The vocabulary

The milestone 1 report defines ign, tjs, mid, Smis, HeapNumbers, oddballs and rtq. This PR adds the following terms, in the order the sections use them.

- The **number world** is the set of values this ticket compiles: Smis, HeapNumbers, and the oddballs `undefined`, `null`, `true`, `false`. A function is **in the number world** when every operation it performs takes and gives such values, and every function it calls is in the number world too.
- A **policy** is a rule for turning ign into tjs. The **int32 policy** (CTK-038) types values as int32 and attaches checks. The **speculate-nothing policy** (also called the generic policy, or the baseline) types every value as `tagged` and attaches no checks.
- A **generic op** is a tjs operation on tagged values whose operand types nothing was assumed about: `generic_binary add`, `generic_compare lt`, `generic_to_boolean`, and their kin.
- A **version** of a function is one compiled form of it. The **generic version** of `f` is the mid function named `f`; the **int32 version** is `f#int32`; the **boundary entry** `f#entry` is a third function, an adapter through which the interpreter calls the generic version.
- An **abort** is how generic code stops when it meets a value it does not handle (a heap object that is not a number or an oddball) or runs out of memory: it stores a reason code in an exported global named `abort` and traps. A generic version never deoptimizes; it can only abort.
- **DECLINE** is what compiled code returns to the interpreter for arguments it does not take, such as a string. The interpreter then runs the call itself.

## 2. Where this sits in the architecture

The architecture (design-doc/01 of this ticket) is the plan for lowering every ign function to mid, so that whole programs run as WebAssembly or native code with no JavaScript engine beside them. Its central decisions are these. Every JavaScript value in compiled code is a tagged word, an i64 with 32-bit Smis, and every non-Smi value lives in the module's own linear memory; compiled code never holds a host value. The baseline compiler is a policy over tjs, not a separate compiler. Compiled functions call each other directly when the callee is known, and through one uniform signature otherwise. The ign interpreter stays the reference against which every compiled result is checked. Progress is measured as coverage, not speed: "we don't care about timing for any of this work, only once significantly bigger packages start working" (the user, 2026-12-08). This report therefore contains no timing.

The work is divided into seven tickets, each ending with more programs running:

| Ticket | Builds |
|---|---|
| CTK-JS-001 | the package ladder; literal boilerplates, non-integral numbers and try/catch in the interpreter |
| **CTK-JS-002** | tagged values in tjs, generic ops, the speculate-nothing policy, the calling convention; every function of the numbers-only programs compiled |
| CTK-JS-003 | heap strings, closures and function values, output, exceptions in compiled code, whole programs compiled |
| CTK-JS-004 | maps, properties, prototypes, arrays, a first library |
| CTK-JS-005 | a precise collector |
| CTK-JS-006 | regular expressions, JSON, Map, Set, Symbol |
| CTK-JS-007 | what React's `renderToString` still needs; the first inline caches |

CTK-JS-002 is the first ticket that compiles code outside the int32 subset, and its interfaces are the ones the next five tickets extend: the generic ops, the builtins' shape, the program module, the calling convention and the abort mechanism. The designs of CTK-JS-003 and CTK-JS-005 were written while this ticket was being built, and three of their requests changed its calling convention (section 10).

The ticket followed the repository's rule for design changes: the design document (design-doc/02) was written and committed before any code (e934e08), and each later change to it is marked in place. Two such changes were made: the native engine became a persistent process (section 8.3), and the three requests of section 10 were written in as a new §4.9.

## 3. Coverage

Coverage is the measure this work reports, so it comes first. The ticket's script `scripts/02-coverage.ts` lowers every corpus program with `lowerProgram` and counts, per program, the functions with an int32 version, those with a generic version, and those refused, with the reason for each refusal.

### 3.1 Before and after

| corpus | functions | int32 version | generic version | refused |
|---|---:|---:|---:|---:|
| before this ticket (25 programs) | 141 | 34 | 0 | 107 |
| after, the same 25 programs | 141 | 34 | 46 | 95 |
| after, with `doubles.js`, `mixed.js`, `oddballs.js` | 186 | 65 | 88 | 98 |
| after merging CTK-JS-001's corpus | 203 | 65 | 88 | 115 |

The first two rows come from the diary (Step 7): before the ticket, the int32 policy compiled 34 functions, the number `tjs.test.ts`'s random test pinned. On the same 25 programs the generic policy compiles 12 more functions, from `bits.js`, `conversions.js`, `logic.js`, `longjumps.js` and `nullish.js`. The new programs add 45 functions, 42 of them with a generic version and 31 also with an int32 one. Merging CTK-JS-001 added 17 functions (`boilerplates.js` 3, `exceptions.js` 12, and two more in `closures.js`), all refused, since literals and exceptions are not lowered yet; the compiled counts did not move.

Every function with an int32 version also has a generic version. This is a property of the two policies, and the coverage test asserts it: the int32 policy's operations are a subset of the number world's, and its fixed point over callees is at least as strict.

### 3.2 Per program

The last row of the table above, as `scripts/02-coverage.ts` printed it on the merged tree (6807254) for this report:

| program | functions | int32 | generic | refused |
|---|---:|---:|---:|---:|
| bailouts.js | 3 | 2 | 2 | 1 |
| bits.js | 5 | 2 | 3 | 2 |
| construct.js | 6 | 2 | 2 | 4 |
| conversions.js | 11 | 0 | 3 | 8 |
| coverage.js | 3 | 2 | 2 | 1 |
| doubles.js | 12 | 10 | 11 | 1 |
| fib.js | 2 | 1 | 1 | 1 |
| gcd.js | 3 | 2 | 2 | 1 |
| logic.js | 11 | 5 | 8 | 3 |
| longjumps.js | 12 | 6 | 10 | 2 |
| mixed.js | 13 | 12 | 12 | 1 |
| nested.js | 4 | 3 | 3 | 1 |
| nullish.js | 5 | 0 | 1 | 4 |
| oddballs.js | 20 | 9 | 19 | 1 |
| overflow.js | 9 | 8 | 8 | 1 |
| sum.js | 2 | 1 | 1 | 1 |
| 14 other programs (arrays, boilerplates, closures, counter, exceptions, forin, literals, machine, objects, shapes, strict, strings, text, throw) | 82 | 0 | 0 | 82 |
| **all** | **203** | **65** | **88** | **115** |

The ten **numbers-only** programs are those whose every function but the top level is in the number world: `bailouts`, `coverage`, `doubles`, `fib`, `gcd`, `mixed`, `nested`, `oddballs`, `overflow`, `sum`. Each has exactly one refusal, its top level `main`, which makes closures and calls `console.log` with strings. That is the ticket's done-when: every other function of those programs compiles, and each program, run with them compiled, prints node's output.

`oddballs.js` shows the gap between the two policies most plainly: 19 of its 20 functions have a generic version, only 9 an int32 one. The other ten (`less`, `loose`, `strict`, `isNothing`, `not`, `kind`, `given`, `orElse`, `above`, `countThirds`) return booleans, compare with `null`, or test `typeof`, none of which the int32 policy can express.

### 3.3 Why the rest is refused

The refusal reasons, grouped as the script groups them (the largest; 25 kinds in all):

| refused because | functions | removed by |
|---|---:|---|
| `closure` (makes a closure: every top level, and functions that make closures) | 25 | CTK-JS-003 |
| a string | 18 | CTK-JS-003 |
| `new_array` | 13 | CTK-JS-004 |
| `get_named` | 8 | CTK-JS-004 |
| `ctx_new` (makes a context) | 8 | CTK-JS-003 |
| uses `this` | 6 (+1) | CTK-JS-003/004 |
| reads a variable of an outer function | 4 (+1) | CTK-JS-003 |
| `new_object`, `object_literal`, `clone_object`, `array_from` | 12 | CTK-JS-004 |
| reads its arguments (rest parameter or `arguments`) | 4 | CTK-JS-003 |
| `**` (V8's `pow` is not ported) | 1 | CTK-JS-006 |

The `**` refusal is deliberate. V8 computes `**` with its own port of fdlibm's `pow` (`base/ieee754.cc`), and any other `pow` differs from node's in the last bit for some inputs, so a function using `**` stays on the interpreter until the library has that port.

## 4. One function, three ways

`doubles.js` begins with the smallest function that both policies accept:

```js
function half(x) {
  return x / 2;
}
```

### 4.1 The int32 version in tjs

`npm run js -- tjs corpus/doubles.listing half` (run for this report):

```
fn half(%a0) {
  entry:
    %1 = frame_state restart half@0 (%a0)
    jump b0()
  b0:
    %2 = int32_constant 2
    %3 = checked_int32_div %a0, %2, checks=remainder, state=%1
    ret %3
}
```

The int32 policy assumes `x` is an int32, and the division keeps that assumption only when it is exact, so it carries a `remainder` check: `half(7)` would leave the int32 version, because 3.5 is not an int32. The frame state says how to recover: restart `half` at offset 0 with its argument.

### 4.2 The generic version in tjs

`npm run js -- tjs corpus/doubles.listing --generic`:

```
fn half(%closure, %this, %a0) {
  entry:
    jump b0()
  b0:
    %3 = tagged_constant 2
    %4 = generic_binary div %a0, %3
    ret %4
}
```

Three things differ. There is no frame state and no check: nothing was assumed, so nothing can fail. The constant is a `tagged_constant`, which the lowering will make a Smi or a HeapNumber. And the function has ign's full parameter list, `%closure` and `%this` included; section 7.1 explains why the direct entry keeps them although this ticket never uses them.

### 4.3 Both versions in mid

`npm run js -- mid corpus/doubles.listing half` prints the function's versions in the program's module. Before mid's optimizer, the generic version is one call:

```
fn half(%0, %1, %2) {
  entry:
    jump b0()
  b0:
    %3 = i64.const 8589934592
    %4 = call GenericDivide(%2, %3)
    ret %4
}
```

`8589934592` is 2 shifted left by 32: the Smi 2 under the i64 tagging, where a Smi keeps its value in the high half and has a zero low bit. With `-O`, mid's inliner copies `GenericDivide`'s Smi path into `half`, and its `deferred` slow path stays a call:

```
fn half(%0, %1, %2) {
  entry:
    %3 = i64.const 8589934592
    %6 = i64.const 1
    %7 = i64.and %2, %6
    %8 = i64.eqz %7
    br %8, GenericDivide.a_Smi2.i13(), GenericDivide.Slow1.i19()
  GenericDivide.a_Smi2.i13:
    %12 = i64.const 32
    %13 = i64.shr_s %2, %12
    %14 = i32.wrap_i64 %13
    %44 = i32.const 31
    %45 = i32.shr_s %14, %44
    %47 = i32.shr_u %45, %44
    %48 = i32.add %14, %47
    %49 = i32.const 1
    %50 = i32.shr_s %48, %49
    %52 = i32.shl %50, %49
    %29 = i32.ne %52, %14
    br %29, GenericDivide.Slow1.i19(), GenericDivide.ok9.i18()
  GenericDivide.ok9.i18:
    %30 = i64.extend_i32_s %50
    %31 = i64.const 32
    %32 = i64.shl %30, %31
    jump b0.r19(%32)
  GenericDivide.Slow1.i19:
    %33 = call ToNumber(%2)
    %34 = call ToNumber(%3)
    %35 = call NumberDivide(%33, %34)
    jump b0.r19(%35)
  b0.r19:
    %5 = arg
    ret %5
}
```

Read it in order. The low bit of `x` is tested: zero means a Smi. The Smi is untagged by an arithmetic shift right by 32. Division by the constant 2 became the shift sequence mid's optimizer makes for signed division by a power of two (add the sign bit, shift right by one), and the result is multiplied back (`shl` by one) and compared with `x`: if the division was not exact, the Smi path gives up and goes to the slow path, which converts both operands with `ToNumber` and calls `NumberDivide`, the double division of CTK-038's `number.rtq`, which allocates a HeapNumber for 3.5. If it was exact, the quotient is retagged by a shift left by 32.

The int32 version, after the same optimizer, contains the same arithmetic and differs only where the division is inexact:

```
fn half#int32(%0) {
  entry:
    %5 = i32.const 31
    %6 = i32.shr_s %0, %5
    %8 = i32.shr_u %6, %5
    %9 = i32.add %0, %8
    %10 = i32.const 1
    %11 = i32.shr_s %9, %10
    %13 = i32.shl %11, %10
    %4 = i32.ne %13, %0
    br %4, bail(), ok1()
  ok1:
    ret %11
  bail:
    unreachable
}
```

Where the generic version goes on to `NumberDivide`, the int32 version traps. The pair shows what "speculate nothing" costs and buys. The int32 version takes and returns raw i32 values with no tag tests, and fails on half of all inputs. The generic version tests two tag bits and retags its result, and is correct for every value of the number world.

### 4.4 Running it

`npm run js -- call corpus/gcd.listing gcd 48.5 18` runs one call on every engine (run for this report):

```
ign interpreter       0.5
mid interpreter       0.5  (generic version)
Wasm on node's engine 0.5  (generic version)
native x64            0.5  (generic version)
```

48.5 is not an int32, so the int32 version is not tried and the generic version runs on each engine. With `gcd 48 18` every engine reports `6  (int32 version)`. The milestone 1 report showed `sum(100000)` on the same command giving `trap: unreachable` on every compiled engine; it now gives:

```
ign interpreter       4999950000
mid interpreter       4999950000  (generic version, after the int32 version bailed out)
Wasm on node's engine 4999950000  (generic version, after the int32 version bailed out)
native x64            4999950000  (generic version, after the int32 version bailed out)
```

## 5. The generic builtins

### 5.1 Why builtins, written in rtq

A generic op could have been lowered to inline mid directly in `lower.ts`. The design rejected that (design-doc/02 §10): the fast paths would live in TypeScript beside the lowering, outside rtq's type checker. Written as rtq builtins with `deferred` slow paths, the same code is checked by rtq's checker, tested against the host on its own, and still ends up inline in the caller, because CTK-038's packages work taught mid's inliner to judge a callee by its hot size. Section 4.3 showed the result: `GenericDivide`'s Smi path inside `half`, its slow path a call.

### 5.2 The shape of a builtin

`runtime/generic.rtq` holds one builtin per generic op. Each takes `Object` (any tagged value) and has the same structure: two Smis are handled at once, everything else goes to a `deferred` label. `GenericAdd`:

```
builtin GenericAdd(a: Object, b: Object): Object {
  try {
    typeswitch (a) {
      case (a: Smi): {
        typeswitch (b) {
          case (b: Smi): return TrySmiAdd(a, b) otherwise Slow;
          case (HeapObject): goto Slow;
        }
      }
      case (HeapObject): goto Slow;
    }
  } label Slow deferred {
    return NumberAdd(ToNumber(a), ToNumber(b));
  }
}
```

The slow path converts both operands to Numbers and hands them to CTK-038's `NumberAdd`. `npm run js -- rtq mid --fn GenericAdd -O` shows what rtq compiles it to:

```
fn GenericAdd(%0, %1) {
  entry:
    %2 = i64.const 1
    %3 = i64.and %0, %2
    %4 = i64.eqz %3
    br %4, a_Smi2(), Slow1()
  a_Smi2:
    %5 = i64.const 1
    %6 = i64.and %1, %5
    %7 = i64.eqz %6
    br %7, b_Smi4(), Slow1()
  b_Smi4:
    %8 = i64.add %0, %1
    %9 = i64.xor %0, %8
    %10 = i64.xor %1, %8
    %11 = i64.and %9, %10
    %12 = i64.const 0
    %13 = i64.lt_s %11, %12
    br %13, Slow1(), ok6()
  ok6:
    ret %8
  Slow1:
    %14 = call ToNumber(%0)
    %15 = call ToNumber(%1)
    %16 = call NumberAdd(%14, %15)
    ret %16
}
```

The Smi path adds the tagged words directly, since the low halves are zero, and leaves on the sign test of two's-complement overflow. An overflowing Smi addition does not fail: it falls into the slow path, where `NumberAdd` produces a HeapNumber.

### 5.3 What the slow paths do with oddballs

The slow paths depend on one layout decision CTK-038 made in `heap.ts`. The fixed objects sit at fixed addresses at the start of memory, and each oddball stores its ToNumber as a double at offset 8, the same offset at which a HeapNumber stores its value:

| object | address | tagged pointer | offset 8 (f64) | offset 16 (i32 kind) |
|---|---:|---:|---|---|
| HeapNumber map | 32 | 33 | | |
| Oddball map | 48 | 49 | | |
| `undefined` | 64 | 65 | NaN | 0 |
| `null` | 96 | 97 | 0 | 1 |
| `true` | 128 | 129 | 1 | 2 |
| `false` | 160 | 161 | 0 | 3 |

A tagged pointer is the address plus one. With this layout, the conversions are short:

```
// ToNumber in the number world: a Number is itself, an oddball its ToNumber (undefined NaN, null 0, true 1, false 0)
builtin ToNumber(x: Object): Number {
  typeswitch (x) {
    case (s: Smi): return s;
    case (h: HeapNumber): return h;
    case (o: Oddball): return Float64ToNumber(o.toNumber);
    case (HeapObject): Abort(2);
  }
}

// ToBoolean: a Smi is true unless 0; a HeapNumber unless 0, -0 or NaN; of the oddballs only true
builtin ToBoolean(x: Object): bool {
  typeswitch (x) {
    case (s: Smi): return s != SmiTag(0);
    case (h: HeapNumber): {
      const v: float64 = h.value;
      return v == v && v != 0.0;
    }
    case (o: Oddball): return o == TrueConstant();
    case (HeapObject): Abort(2);
  }
}
```

Two features of rtq that CTK-038 had postponed were brought forward in their smallest form to make this possible.

- **Map tests in `typeswitch`.** `case (h: HeapNumber)` must tell a HeapNumber from an Oddball, which takes a map comparison. CTK-038's checker answered every such case with "comes with classes (phase 3)". It now emits a map test for a class with a fixed map (Map, HeapNumber, Oddball, listed in `heap.ts`'s `CLASS_MAPS`) that no other class extends: the test is `map == constant`. A class without a fixed map keeps the old message, with "for classes without a fixed map" added, and a test checks that a subclass of Oddball turns the map test back into that error.
- **`Abort(reason)`.** The last case, `case (HeapObject)`, is what is left after Smi, HeapNumber and Oddball: in this ticket, a string or an object that leaked in. `Abort` is an extern macro whose result type is `never`. The rtq checker already ended a path at a `never` call, so the source reads `Abort(2);` with no dummy return value. (Design-doc/02 §4.3 still describes the earlier plan, `return Abort…(k)` with a dummy value; the code took the simpler form.)

The equality builtins encode the rules of `==` and `===` for the number world directly:

```
// ==: undefined and null equal each other and nothing else; every other pair compares as numbers (true is 1)
  } label Slow deferred {
    if (IsNullish(a) || IsNullish(b)) {
      return IsNullish(a) && IsNullish(b);
    }
    return ToFloat64(a) == ToFloat64(b);
  }

// ===: two Numbers by value (NaN is unequal to itself, -0 equals 0), anything else by identity
  } label Slow deferred {
    if (IsNumber(a) && IsNumber(b)) {
      return ToFloat64(a) == ToFloat64(b);
    }
    return a == b;
  }
```

`==` on two Smis is a word comparison in the fast path. In the slow path, `null == 0` is false because `null` is nullish and `0` is not, while `true == 1` compares 1.0 with 1.0. `===` compares two Numbers as doubles, so a Smi 0 equals a HeapNumber -0, and anything else by identity, which is right for oddballs because each exists once at its fixed address.

### 5.4 Bitwise operations, shifts, typeof

The bitwise builtins work on `ToInt32` of both operands and convert the int32 result back to a Number (always a Smi under the i64 tagging). The shifts mask the count to five bits, which is JavaScript's rule. `>>>` is the exception: its result is a uint32, which is a HeapNumber when its top bit is set, so it goes through `ChangeUint32ToFloat64` and `Float64ToNumber`.

`typeof` has no string to return yet, since strings come with CTK-JS-003. V8 compiles `typeof x === 'number'` to a single `TestTypeOf` bytecode, which arrives in ign as a `ref_eq` of a `typeof` and a string constant. The policy accepts a `typeof` only in that pair, and fuses the pair into `generic_typeof_is {literal}`. The lowering calls `TypeofKind`, which returns a code (0 number, 1 undefined, 2 boolean, 3 null), and compares it with the codes the literal is true for: `'object'` is true for 3 (null) and for 4 (objects, which do not exist yet). A planted fault in that table is one of the ones the tests caught (section 11.3).

### 5.5 The remainder of doubles

`%` on doubles is C's `fmod`, exact, with the sign of the dividend. mid has no such instruction and the result must match node bit for bit, so `Float64Mod` is musl's `fmod` (`src/math/fmod.c`) transcribed into rtq: both significands made explicit, a subnormal one normalized by a loop, then long division one quotient bit at a time, then the exponent put back or a subnormal result shifted down. It is about a hundred lines of rtq on `uint64` bit patterns, the longest builtin in the file.

It is also where the tests first failed to catch a fault. The diary records the attempt (Step 2): a planted error in the subnormal normalization, `mx << Unsigned(2 - ex)` in place of `1 - ex`, made no test fail. The grid of operands had one subnormal, `Number.MIN_VALUE`, and it never reaches the normalization, because `|x| ≤ |y|` returns early. A dedicated grid, `FMOD_PAIRS` (subnormal dividends and divisors, results that come out subnormal, exact multiples, quotients of many bits), was added, after which the planted fault failed with `GenericModulus(3.5e-323, 1e-323): heapNumber 4e-323, want 5e-324`, and a second planted fault in the result's subnormal shift with `smi 0, want 5e-324`.

## 6. The speculate-nothing policy

### 6.1 Which functions qualify

`numberFunctions` in `src/speculate.ts` decides which functions get a generic version. It is the counterpart of CTK-038's `integerFunctions` and works the same way, over the whole module to a fixed point: every function starts as a candidate, each pass removes the functions with a problem, and a call to a function removed in this pass is a problem in the next one. The acceptance rules, from design-doc/02 §4.2:

| ign | accepted when | tjs |
|---|---|---|
| `smi`, `num` | always | `tagged_constant` |
| `oddball` | undefined, null, true, false (not the hole) | `oddball_constant` |
| `add` … `shr`, `inc` … `to_number` | not `exp` | `generic_binary`, `generic_unary` |
| `eq` … `ge`, `ref_eq` | always (a `ref_eq` with a string only as a fused typeof) | `generic_compare` |
| `to_boolean`, `not` | always | `generic_to_boolean`, `bit_not` |
| `is` | always | `generic_is` |
| `typeof`, `str` | the fused `TestTypeOf` only | `generic_typeof_is` |
| `call` | the callee is known and has a generic version | `call_tagged` |
| `context`, `ctx_get` | only to name a known callee | nothing |

A use of the receiver, an `argv` (rest parameters or `arguments`), and every other op refuse the function, with the first reason recorded; those reasons are the table of section 3.3.

### 6.2 Conditions are bits

A comparison could return a tagged boolean, the oddball `true` or `false`, and a branch could then compare it with `true`. The design keeps conditions as bits instead, the representation the int32 policy already uses, so that a branch on a comparison needs no oddball. Where a condition is used as a value (returned, passed, stored in a block parameter), `bit_to_tagged` makes the oddball. The speculation emits both every time and leaves it to dead-code elimination to drop the unused boolean. The unoptimized mid of `bits.js`'s `hash` shows the pair before that happens:

```
  b5:
    %3 = arg
    %4 = arg
    %7 = call GenericLessThan(%3, %2)
    %8 = i64.const 129
    %9 = i64.const 161
    %10 = select %8, %9, %7
    br %7, b12(), b69()
```

`%7` is the bit the branch uses; `%10` selects between the tagged `true` (129) and `false` (161) and has no use. `oddballs.js`'s `countThirds` (`c = c + third`, where `third = i % 3 === 0`) is the case where the boolean is used: the oddball flows into `GenericAdd`, whose slow path takes its ToNumber.

### 6.3 Calls

A call in a generic version goes to the callee's generic version through its direct entry, with exactly the callee's declared number of arguments: missing ones are filled with `undefined`, extra ones are evaluated and dropped. `oddballs.js`'s `given(a, b, c)` counts the arguments that are not `undefined`, and its calls `given()`, `given(1)`, …, `given(1, 2, 3, 4)` print `0 1 2 2 3` compiled as interpreted.

int32 versions call int32 versions, and generic versions call generic versions. One policy per function would not work: a generic caller holding a double must be able to call a function that the int32 policy also accepts, and an int32-only callee would have nothing to receive the double. Two versions cost only compile time.

## 7. The program module

### 7.1 One module per program

`lowerProgram(module, { int32 })` in `src/lower.ts` builds one mid module for a whole program, using rtq's `RuntimeModule`, the same builder the builtins are compiled with. It contains, in order:

- **The builtins**, compiled from `runtime/*.rtq` (`number.rtq` and `generic.rtq`: 34 builtins). After the module is finished, mid's `removeDeadFunctions` drops every builtin no version calls, with the exports as roots.
- **The versions** of each compiled function: the generic version `f` (the direct entry), the int32 version `f#int32` when there is one, and the boundary entry `f#entry`. All are declared before any body is built, so that calls between them can be built in any order. A program function with a builtin's name is an error.
- **The memory**: 256 pages (16 MiB, minimum equal to maximum). The fixed objects start at 16, the host space at 1024, the program's HeapNumber constants at 4096, and the allocation space follows them to the end of memory.
- **The data**: one active data segment with the fixed objects, and one with the constant pool. mid's interpreter has no data segments, so its context writes the same bytes.
- **The globals**: 0 `top` (the allocation pointer), 1 `limit`, 2 `abort`.
- **The exports**: every function whose name contains `#` (int32 versions and boundary entries), and the global `abort`.

### 7.2 Constants

A `tagged_constant` whose value is a Smi becomes an immediate. Any other number (past the Smi range, non-integral, -0 or NaN) gets a HeapNumber in the constant pool. In `bits.js`, `hash` starts from `let h = 2166136261`, which is past int32; its mid loads the constant as

```
    %5 = i64.const 4097
```

the tagged pointer of the first HeapNumber of the pool, at 4096. Smis appear as shifted immediates in the same function: `255` is `1095216660480`, which is 255 × 2³².

### 7.3 The direct entry's signature

The generic version of `half` is `half(%0, %1, %2)`: closure, receiver, `x`. In this ticket no function objects exist and a function that reads its receiver is refused, so callers pass `undefined` for both. The parameters are there so that CTK-JS-003, which adds closures, contexts and methods, can read them without changing every signature. Design-doc/02 §4.5 fixes the three entries of the calling convention:

| entry | signature | used for | built here |
|---|---|---|---|
| direct | `f(closure, receiver, a0, …, an-1) → tagged` | calls whose callee is known when compiling | yes |
| uniform | `f#call(closure, receiver, newTarget, argc: i32, argv: i32) → tagged` | calls of function values (`call_indirect` through one table) | fixed, built by CTK-JS-003 |
| boundary | `f#entry(k0: i32, x0: f64, …) → (kind: i32, value: f64)` | calls from the interpreter | yes |

For the uniform entry the design weighed three shapes. Fixed arity plus an overflow area gives every function two places to read an argument from. One function type per arity makes `call_indirect`'s type check trap on a mismatched count where JavaScript gives `undefined`, or moves the adapter into every call site. The chosen shape, an argument area with a count, is one function type for every function; it gives `arguments` and rest parameters their values directly; and it is V8's own shape (arguments on the stack, the count in a register, an adaptor where the counts differ).

## 8. The boundary with the interpreter

### 8.1 Only machine values cross

The interpreter runs on host values; compiled code runs on tagged values in its own memory. The boundary entry converts between them, and the design chose to let only machine values cross: each argument is a pair `(kind, double)`, kind 0 for a number, 2 to 5 for `undefined`, `null`, `true`, `false`, and the result comes back the same way (kind 0 a Smi, 1 a HeapNumber). These are the pairs rtq's test probes already used. The alternative, writing host values into the module's heap from outside (the `HeapView` CTK-038's tests use), works for WebAssembly in the same process and not at all for native code in another process. With pairs, one call works on mid's interpreter (an f64 as its bit pattern), on WebAssembly (JavaScript numbers) and through the native host's line protocol (hexadecimal bit patterns).

The boundary entry of `half`, after mid's optimizer, shows each part. It begins by resetting the allocation pointer and the abort reason:

```
fn half#entry(%0, %1) {
  entry:
    %2 = i32.const 4096
    global.set %2, 0
    %3 = i32.const 0
    global.set %3, 2
    %5 = i32.const 2
    %6 = i32.lt_u %0, %5
    br %6, number2(), oddball3()
```

A number becomes a Smi when it is an int32 and not -0 (the truncation compared back, and a check of the sign bit of a zero), and a HeapNumber otherwise, allocated in 16 bytes with the HeapNumber map (33) stored first:

```
  ok9:
    global.set %21, 0
    %25 = i64.const 33
    i64.store %19, %25 align=8
    f64.store %19, %1 offset=8 align=8
    %26 = i64.extend_i32_u %19
    %27 = i64.const 1
    %28 = i64.add %26, %27
    jump value1(%28)
```

An oddball kind became a chain of `select`s over the four tagged pointers (65, 97, 129, 161). Then `half` itself, and `GenericDivide`'s Smi path inside it, were inlined into the entry (blocks `half.GenericDivide.a_Smi2.i13.i360` and so on). The result is described by its tag and map: a Smi returns `(0, value)`, a HeapNumber `(1, value)`, an oddball its kind field plus 2, and anything else aborts with reason 3:

```
  other21:
    %69 = i32.const 3
    global.set %69, 2
    unreachable
```

### 8.2 The arena is reset at every boundary call

The first two stores of the entry are this ticket's entire memory management. In CTK-JS-002 no heap value outlives a boundary call: arguments and the result cross as machine values, and compiled code has no other place to keep a heap value (no objects, no globals, no closures). So every boundary entry can empty the allocation space, and the 16 MiB arena is the limit of one call, not of a program. The invariant is stated in design-doc/02 §5 and the PR description flags it for review: it holds until CTK-JS-003 compiles whole programs, which replaces it with the architecture's arena and, with CTK-JS-005, a collector. A call that does exhaust the arena aborts with reason 1, "the allocation space is used up (there is no collector before CTK-JS-005)", instead of trapping without a reason as CTK-038's allocator did.

### 8.3 Engines

`src/tier.ts` runs a program's module on one of three engines behind one interface, `invoke(fn, machineValues) → machineValues`: `'wasm'` (WebAssembly in this process), `'native'` (x86-64 or AArch64 code through apps/wasm's host) and `'mid'` (mid's interpreter, for tests). A trap on any of them becomes a `CompiledTrap` carrying the abort reason, which each engine reads in its own way: WebAssembly from the exported global, mid's interpreter from its context's globals, the native host with its `get` command.

The native engine changed during the work. The first version of design-doc/02 §4.8 ran one host process per call, which was simple and correct. Writing `native.ts` showed that a persistent process was no harder, and the section is marked superseded with the reason. apps/wasm's host reads commands from standard input and flushes one answer line after each, so `nativeInstance` builds the shared object, makes two FIFOs, starts the host with `sh -c 'exec "$0" < "$1" > "$2"'`, and talks to it with blocking `writeSync` and `readSync`. A call from the interpreter, a synchronous function, waits for its answer line. The host keeps the module's memory and globals between calls, as a WebAssembly instance does, so the engines behave alike, and a program costs one process instead of one per call. The PR description lists the dependency for review: `nativeInstance` relies on the host's `fflush(stdout)` after each answer.

### 8.4 The interpreter's side

`src/runtime.ts` belongs to CTK-JS-001's side of the work, which was being changed on another branch at the same time, so the change to it was kept to one place and named in the diary for the merge. `HostRuntime.compiled` became a map from function name to

```ts
export type CompiledCode = (args: unknown[]) => unknown;
export const DECLINE: unique symbol = Symbol('decline');
```

The interpreter's closure passes the declared arguments (`undefined` for missing ones) and counts the call as compiled unless the code returns `DECLINE`; a trap is a bailout, answered by interpreting the call. The int32 test that used to sit in the runtime moved to `tier.ts`, so the runtime knows nothing about policies. It sees only "a result, DECLINE, or a trap".

## 9. int32 bailouts that stay compiled

`tier.ts` decides, per call, which version runs:

```ts
const code: CompiledCode = args => {
  if (f.int32 && args.every(isInt32) && (stats.int32Bailouts.get(f.name) ?? 0) < tier.maxInt32Bailouts) {
    try {
      const [r] = engine.invoke(f.int32, args as number[]);
      stats.int32Calls++;
      return r;
    } catch (e) {
      if (!(e instanceof CompiledTrap)) throw e;
      stats.int32Bailouts.set(f.name, (stats.int32Bailouts.get(f.name) ?? 0) + 1);
    }
  }
  const pairs = args.map(toBoundary);
  if (pairs.some(p => p === null)) {
    stats.declined++;
    return DECLINE;
  }
  // … the generic version through its boundary entry; a trap here is an abort, counted and rethrown
};
```

The int32 version runs when the function has one, every argument is an int32, and the version has bailed out fewer than three times. When it traps, the same call goes on to the generic version with the same arguments. This is sound because neither version has an effect in this ticket: an int32 version that traps has changed nothing, so running the call again from the start is correct.

`corpus/bailouts.js`, from CTK-038, has one function whose int32 version bails out on every call and one that bails out only for large arguments:

```js
function scaled(x) {
  return x * 65536 * 65536;
}
function square(x) {
  return x * x;
}
let s = 0;
let t = 0;
for (let i = 1; i <= 100; i++) {
  s += scaled(i) % 1000;
  t += square(i * 500);
}
console.log(s, t, square(46340), square(46341));
```

The milestone 1 report recorded, with CTK-038's bound of three bailouts per function: 92 compiled calls and 6 bailouts (`scaled 3, square 3`), after which both functions ran on the interpreter. Run natively for this report, with `npm run js -- run corpus/bailouts.listing --compiled --engine native --stats --check`:

```
interpreted calls: main 1; compiled calls: 202; bailouts to the interpreter: 0
native: int32 calls 92, generic calls 110, int32 bailouts to the generic version scaled 3, square 3, declined 0
49800 84587500000 2147395600 2147488281
same output as node
```

The Wasm engine prints the same counts. All 202 calls run compiled. `square`'s int32 version finishes the 92 calls with `i * 500 ≤ 46000`; it bails out for i = 93, 94, 95, and each of those calls is finished by the generic version; after the third bailout the generic version is called directly, for the last five loop calls and `square(46340)`, `square(46341)`. `scaled` bails out three times and then goes straight to its generic version for its remaining calls. The 110 generic calls are `scaled`'s 100 and `square`'s 10.

The same mechanism shows in `oddballs.js`, run natively:

```
interpreted calls: main 1; compiled calls: 76; bailouts to the interpreter: 0
native: int32 calls 6, generic calls 70, int32 bailouts to the generic version quotient 3, declined 0
2 2 5 NaN 0 7 -0
true false true false true
true false false true true true false
true false false true true false
true true false false
0 0 0 1 0 0 1 0 true false
1 2 3 4 1
0 1 2 2 3
3 4 0 false 2 0 null 2 null 3
true false 4 -1 -0 NaN -0 -2 -1 1 1
same output as node
```

`quotient(0, 0)` is the program's way of making NaN (section 11.4 explains why it is not a literal). Its int32 version bails out, since 0 / 0 has no int32 result, and the generic version returns the HeapNumber NaN; after three such bailouts the generic version is called directly. The first line includes `times(null, -1)`, which is `-0`: `GenericMultiply` sends the oddball to its slow path, `ToNumber(null)` is the Smi 0, and `NumberMultiply` leaves its Smi path for a zero product with a negative operand and returns the HeapNumber -0.

## 10. Three requests from later designs

While the first gate request ran, the designs of CTK-JS-003 (strings, function values, exceptions, whole programs) and CTK-JS-005 (a precise copying collector) were finished on the planning branch, and the coordinator relayed three requests they made of this ticket's calling convention. All three were accepted and written into design-doc/02 as a new §4.9 before any code changed.

**1. The uniform call's argument area is on the collector's root stack.** CTK-JS-005's collector is a copying (Cheney) collector with precise roots on a root stack of tagged words. A callee may read its arguments after a collection has moved objects (building a rest array or an `arguments` object allocates), so the area that `argv` points into must be a region the collector scans. The caller reserves the `argc` words in its own root-stack area, and `argv` is an address into the root stack, which never moves. The design-doc/02 §4.5 text that placed the area in the caller's mid frame (`stack.slot`) is struck through and pointed at §4.9. The alternative, a frame slot registered with the collector by mid's `gcroots` pass, would keep the same information in two places, and a frame slot is not visible to a collector written in rtq without a frame walk. The decision comes with an invariant this ticket states for CTK-JS-005 to enforce: *no raw address into the movable heap is live across a call that may allocate*. Compiled JavaScript holds heap values only as tagged SSA values, which a precise pass can spill and reload; untagged addresses exist only inside a builtin, between computing a field's address and the access, and no builtin in `runtime/*.rtq` calls an allocating function in between (an allocating builtin allocates last). CTK-JS-005's stress mode, a collection at every allocation, is the test.

**2. Every call returns a tagged value.** CTK-JS-003 implements exceptions as a returned `exception` sentinel with the thrown value in a `pending_exception` global, rather than with mid's exception ops, because the mid-to-Wasm emitter has no exception emission. The sentinel must pass through every call, so every entry it can pass through must return `tagged`. Both the uniform and the direct entry already do, so this request changed no code. The exceptions are named: int32 versions (a function that may throw is not in the number world), builtins that return `bool` or machine values (CTK-JS-003 handles those by testing `pending_exception`), and the boundary entry.

**3. A bailout target that is not the interpreter.** In whole programs there is no interpreter beside compiled code, so an int32 version that leaves int32 has nowhere to restart. Today the fallback to the generic version happens in `tier.ts`, in the host. The hook this ticket provides is an option: `lowerProgram(module, { int32: false })` compiles generic versions only, so every function has one version and nothing bails out, and CTK-JS-003's whole-program mode starts with it. A test runs the ten numbers-only programs on Wasm in that mode and requires node's output, no `#int32` function in the module, no int32 call and no bailout. CTK-JS-003's own proposal, recorded as the path for when int32 versions earn their place in whole programs, is a bail block inside the int32 version that calls the generic direct entry with the original arguments (they were Smis, so they are already tagged) and returns its result. That makes int32 versions return `tagged` too, and it is sound only for a version with no effect before the bailout; once CTK-JS-003 adds effects such as output and stores, the int32 policy would refuse such functions or bail only before the first effect. Both answers change one place, the `bail` block of `lowerBody`.

The requests also exposed a conflict the diary flags for review. This ticket put `abort` at global 2; CTK-JS-003's design puts `pending_exception` at 2 and `gc_interval` at 3, and CTK-JS-005's puts `root_sp` and its limit at 4 and 5. Every use goes through the `GLOBAL` table in `src/rtq/lib.ts`, so the renumbering is one table, recorded as an open question for CTK-JS-003's merge.

## 11. How it was checked

### 11.1 An oracle for every stage

The design's last principle is that every stage is checked against the one before it (design-doc/02 §3, §5):

```mermaid
flowchart LR
  NODE[node's output] --- IGN[ign interpreter]
  IGN -->|same value| TJS[generic tjs, evals on host values]
  TJS -->|same value or abort| MID[mid on its heap: unoptimized and -O]
  MID --> WASM[WebAssembly]
  MID --> NAT[native x86-64]
  B[rtq builtins] -->|against the host's operators| HOST[host + - * / % < == === typeof]
```

The tjs generic ops have evaluation functions over host values that compute what JavaScript computes, and refuse a value outside the number world by throwing `Abort`, as compiled code aborts. So the generic tjs of a function can be run directly and compared with the ign interpreter, and every lower stage compared with tjs.

### 11.2 The tests

- **`test/generic-builtins.test.ts`** checks every generic builtin against the host's operator on mid's interpreter, WebAssembly and native code, under both taggings (i64 and i32), with oddballs among the operands: the Number grid of CTK-038's harness (both taggings' Smi bounds, int32's, 2⁵³, -0, NaN, the infinities, the largest and smallest doubles, each boxed and not), 600 seeded random values, and the fmod grid. It also checks that `ToNumber`'s mid contains the HeapNumber and Oddball map constants, and that a probe handing `GenericAdd` the meta map traps with reason 2 in the global `abort`.
- **`test/generic.test.ts`** runs every generic version of the corpus on hand-picked arguments (the four oddballs, 0, -0, 1, -1, 2, 7, 2147483647, -2147483648, 2147483648, 0.5, -2.5, 1e21, NaN, Infinity, -Infinity, each in every position) and seeded random lists from `numberWorldArgument`. Inputs on which the bounded reference interpreter does not finish are skipped. It checks tjs against ign, then mid before and after `optimizeMid` on mid's interpreter, Wasm and native code against tjs; then runs the ten numbers-only programs on Wasm and natively, requiring node's output, `main` as the only interpreted function and no bailout; then the generic-only mode; then pins the coverage counts.

Run in the js-040 worktree for this report with `CTK_JS_COVERAGE=1 node --conditions=ctk-source --test test/generic.test.ts` (node 24.18.0, tree 6807254):

```
tjs against ign: 88 generic versions, 7297 inputs
{
  int32: 65,
  generic: 88,
  refused: 115,
  functions: 203,
  …
}
✔ generic versions in tjs give what the ign interpreter gives, for any arguments of the number world
✔ generic versions on mid's interpreter, WebAssembly give what tjs gives
✔ generic versions after mid's optimizer on mid's interpreter, WebAssembly and native code give what tjs gives
✔ the numbers-only programs print node's output with every function but the top level compiled (wasm)
✔ the numbers-only programs print node's output with every function but the top level compiled (native)
✔ with int32 versions off (whole programs, design-doc/02 §4.9), the generic versions alone run every numbers-only program
✔ coverage of the corpus: functions with an int32 version, with a generic version, refused
ℹ tests 7
ℹ pass 7
ℹ fail 0
```

### 11.3 Planted faults

Every generic builtin agreed with the host on all three engines on the first run. CTK-038's diary had already noted that a clean first run proves little, so faults were planted, one at a time, to see that the tests discriminate. From the diary:

| fault | caught by |
|---|---|
| `==` in rtq as `IsNullish(a) && a == b` | `WebAssembly, i32 tagging: GenericEqual(undefined, null): false, want true` |
| fmod's subnormal normalization shifted by one more | nothing, at first; after `FMOD_PAIRS`: `GenericModulus(3.5e-323, 1e-323): heapNumber 4e-323, want 5e-324` |
| fmod's subnormal result shift | `smi 0, want 5e-324` |
| `le` lowered to `GenericLessThan` | `doubles.js mean(true) on WebAssembly: 0, tjs 0.25` |
| `typeof … === 'object'` without null's code | `oddballs.js kind(null) on native code: 6, tjs 4`, and the program test on `oddballs.js` |

The `mean(true)` case is worth reading: `mean(n)` loops while `i <= n`, and with `n = true` (1) the loop must run once. With `<` in place of `<=` it runs zero times.

### 11.4 What did not work at first

The diary records the failures with their exact messages; three of them shaped the result.

- **NaN cannot be a literal in the corpus.** The first capture of `mixed.js` and `oddballs.js` refused their top levels: `not translated: main @376: LdaConstant [13]: the constant is a number that is not integral (V8 prints six digits)`. V8's parser folds `0 / 0` into a NaN constant, and node's listing prints a non-integral constant with six digits only. The programs call `quotient(0, 0)` instead, which is why that function appears in both. (CTK-JS-001 recovers such constants from the source.)
- **`op` is a reserved attribute name.** The first tjs generic ops had an attribute `op`, and `tsc` failed with `Type '{ op: string; }' is not assignable to type 'undefined'`: in the toolkit an attribute becomes a field of the value, and `op` is reserved (`ReservedAttr`). It became `operator`, in the code and in the design document.
- **The tests became expensive.** After the engines were added, the checks-on test mode slowed down enough to matter on the shared gate hosts. The diary names three causes: every program module carried all 34 builtins through `optimizeMid`, the runtime's rtq was parsed and checked once per program, and the engine tests lowered and optimized each program once per engine. The fixes were `removeDeadFunctions` after `finish`, a cached checked runtime, and one lowering and optimization per program shared by the engines. This is a gate-cost finding, not a performance measurement of compiled code; the diary records the durations, and this report does not repeat them.

### 11.5 Gates

| run | event | result |
|---|---|---|
| r1769 | `test --base fdea7d4`, on 4c6c61e | PASS, 16 items: apps/js 179 per mode (28 skipped: the capture tests need node 22's V8) on uu (x86-64) and bling (AArch64) |
| r1801 | `checkpoint --base fdea7d4`, on 38c511d (pre-merge tree) | PASS, 17 items (3 run, 14 already proven): apps/js 180 per mode on uu and bling; toolkit 52, mid 67, backend 13, apps/c 223, apps/wasm 272 (x64) and 274 (arm64), tools/gate 211 |
| r2017 | `checkpoint`, on 6807254 (CTK-JS-001 and `origin/main` merged in) | running when this report was written |

On the merged tree, the merge commit records apps/js at 222 tests passing in both modes with 0 skipped, and tools/gate at 229. The gate ran native engines only, as AGENTS.md asks by default.

### 11.6 An open review finding

An automated review of the PR (on 6807254) raised one finding that was open when this report was written. `resultRep` in `lower.ts` decides a function's result representation from its `ret` values:

```ts
function resultRep(f: AnyFn): Rep {
  const reps = new Set((f.values('ret') as V[]).map(r => (r.own[0] as V).rep as Rep));
  return reps.has('tagged') ? 'tagged' : 'int32';
}
```

A generic function with no reachable `ret`, such as `function spin() { for (;;) {} }`, gets an empty set and so an `int32` result, while its boundary entry expects a tagged one; the review reports that the module would then fail to instantiate. The code reads as the review says. No corpus program has such a function, and this report did not run the case.

## 12. Open questions and what comes next

The ticket closes with four questions recorded in design-doc/02 §11, and each points at a later ticket.

- **The arena without a collector.** The reset at every boundary entry is sound only while no heap value outlives a boundary call. CTK-JS-003 compiles whole programs, where values live in closures, contexts and strings for the program's lifetime, so it replaces the reset with the architecture's arena; whether 16 MiB suffices before CTK-JS-005's collector is open.
- **The globals' numbering.** `abort` at 2 here, `pending_exception` at 2 in CTK-JS-003's design, `root_sp` at 4 in CTK-JS-005's. One table, `GLOBAL`, renumbered at CTK-JS-003's merge. `abort` keeps a global of its own until CTK-JS-003's host imports can carry it: the architecture's "abort with a message" import was changed to a global and a trap here because apps/wasm's native host links imports only against the spec test module (design-doc/01 §3.4 carries the marked change note).
- **The future of int32 versions.** In whole programs an int32 version needs a bailout target inside compiled code (section 10, request 3), and representation selection (step 9 of the roadmap) will mix speculated and generic operations within one function. Whether a separate int32 version is still worth compiling then is open.
- **`bool` builtins.** Comparisons and ToBoolean return bits, and the caller makes the oddball where a value is needed. Whether builtins should also offer an oddball-returning form for such callers is undecided.

What the next tickets take from this one is concrete. CTK-JS-003 extends the number world with strings, closures and function values: it adds cases to `ToNumber`, `TypeofKind` and `IsNumber` (which today abort on any other heap object, deliberately, so that they cannot return a wrong `false`), builds the uniform entry whose signature §4.5 fixed, reads the `closure` and `receiver` parameters the direct entry already carries, and starts its whole-program mode from `int32: false`. CTK-JS-005's collector relies on the argument area of request 1 and on the invariant that no raw heap address is live across an allocating call, and its stress mode is that invariant's test.

## Sources

- PR [#40](https://github.com/go-go-golems/compiler-toolkit/pull/40) (`ctk-js-002/baseline`, stacked on #39's `ctk-js-001/packages`); its commits e934e08 (design), 6449846 (rtq), 4c6c61e (the baseline), 96d1870 (§4.9 and generic-only mode), 38c511d (coverage), b83eb66 (diary), f01e19e (rename), d3aab40 and 6807254 (merges).
- Ticket: `compiler-toolkit/ttmp/2026/12/08/CTK-JS-002--apps-js-a-baseline-compiler-for-every-function-on-numbers-tagged-values-generic-ops-speculate-nothing/`: the diary (`log/01-diary.md`, Steps 1–8), design-doc/01 (the architecture of CTK-JS-001 to CTK-JS-007), design-doc/02 (this ticket), `scripts/01-inventory.ts`, `scripts/02-coverage.ts`.
- Code: `apps/js/runtime/generic.rtq`; `apps/js/src/speculate.ts` (`numberFunctions`, `speculateGeneric`), `tjs.ts` (the generic fragment), `lower.ts` (`lowerProgram`, `defineTjs`, `lowerBody`), `boundary.ts`, `tier.ts`, `native.ts`, `runtime.ts` (`CompiledCode`, `DECLINE`), `rtq/lib.ts` (`GLOBAL`, `ABORT`, `Rt.abort`, `Rt.hasMap`), `rtq/check.ts` (map tests), `rtq/heap.ts` (`CLASS_MAPS`); `apps/js/test/generic.test.ts`, `generic-builtins.test.ts`; `apps/js/corpus/doubles.js`, `mixed.js`, `oddballs.js`.
- Outputs shown: the tjs, mid, `call`, `run` and coverage outputs and the `generic.test.ts` run were produced for this report in the worktree `compiler-toolkit-wt/js-040` at 6807254 on node 24.18.0 and x86-64. The before-and-after coverage rows, the planted-fault messages, the failures of section 11.4 and the gate results r1769 and r1801 are from the diary; the r2017 status from `npm run gate -- status --all`.
