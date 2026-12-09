---
title: "ctk-js whole programs compiled: heap strings, closures called through one table, exceptions as a returned sentinel, and output through WASI"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-003/strings-functions
pr: [46]
tickets: [CTK-JS-003]
tags: [compiler-toolkit, javascript, v8, whole-program, strings, closures, exceptions, wasi, ryu, parseint, runtime, torque, wasm, native, project-report]
status: in-progress
---

# ctk-js whole programs compiled

Until this pull request, no JavaScript program ran in compiled code from start to finish. CTK-JS-002 compiled the functions of a program that computed only with numbers, but every program's top level still ran on the ign interpreter, because every top level does two things the compiled side could not: it makes closures, and it prints with `console.log`, which needs strings, a property lookup on a built-in object and a way to reach the host's output. CTK-JS-003 supplies those things. It adds heap strings, closures and contexts, a single calling convention for every call, dictionary-mode objects for the built-ins, exceptions, and output through WASI. With them a **whole program**, the top level included, compiles into one mid module that runs as a WASI command on mid's interpreter, on WebAssembly, and as native x86-64 or AArch64 code, with no JavaScript engine in the process.

The pull request is [#46](https://github.com/go-go-golems/compiler-toolkit/pull/46), branch `ctk-js-003/strings-functions`, open against `main`: 45 commits, 80 files, about 24,500 lines added. Most of the lines are the runtime in rtq (seven new `.rtq` files and additions to two others, about 4,000 lines), the image builder and the whole-program compiler in TypeScript, four new corpus programs with their listings, and tests (one generated fixture for `pow` alone is 1,947 lines). A helper agent built the conversions between numbers and strings on its own branch, `ctk-js-003/numbers`, which is merged into this one. The branch also merges PRs #44 and #45, which change only the gate's configuration (apps/js's gate jobs, and the scheduler's scenarios on a frozen configuration); this report does not discuss them further.

This report explains what a whole program is and what changes when the top level compiles, follows one closure and one try/catch from JavaScript through ign, tjs and mid, describes the string representation and the number conversions, records a finding about node itself on AArch64, and lists how the result was checked. It contains no timing: "we don't care about timing for any of this work, only once significantly bigger packages start working" (the user, 2026-12-08).

**Headline numbers:**

| | |
|---|---|
| programs that run with no interpreter | before: 0. After: 19 corpus programs, each printing node's output on mid's interpreter, Wasm and native code |
| corpus functions compiled | before: 90 of 240 had a generic version (CTK-JS-002's mixed mode, top levels always interpreted). After: 195 of 240 compile in whole programs |
| still refused | 45 functions, all by ops of CTK-JS-004 (arrays, objects) or CTK-JS-006 (regexp); `new_array` alone refuses 24 |
| the package ladder | all 7 rungs run on the interpreter; its new compiled columns report the ops that keep each rung from compiling whole (none compiles yet) |
| runtime | strings, number↔string (Ryu, Eisel-Lemire, Go's decimal fallback, V8's parseInt), V8 12.4's `pow`, dictionary objects, console.log, errors, calls: about 4,000 new lines of rtq |
| checks against node 22.23.5 | `pow` bit-identical on 201,140 pairs; 10^6 random doubles to string and back, 200,000 random strings, 100,000 parseInt cases: 0 failures (the helper's ticket scripts) |
| tests | apps/js 301 in both modes (`TK_CHECKS` off and on) |
| gates | `checkpoint` r2358 on 4d905e0: PASS (3,366 items). The `pr` verdict r2374 on the final tree was still running when this report was written (section 13) |

> [!summary]
> - **A whole program is one module.** Every function goes through tjs under the speculate-nothing policy to mid with one signature, `f#call(closure, receiver, newTarget, argc, argv) → tagged`; the rtq runtime, a heap image built at compile time and a function table go into the same module, with a WASI `_start`.
> - **Every call is a uniform call.** The arguments are stored on the collector's root stack, the callee is called through `CallFunction` and `call_indirect`, and a parameter is read with `argument`, `undefined` past `argc`. Direct calls and int32 versions were dropped for whole programs: one calling convention, since speed is not measured yet.
> - **An exception is a returned sentinel.** A throw stores the value in the global `pending_exception` and returns the `exception` root; every call that may throw is followed by a comparison with that root. ign's `catch_branch` edges become the branch targets, so try/catch/finally compile without mid's exception ops, which the Wasm backend does not emit.
> - **The oracle can be wrong too.** Past 2^53, in radixes that are neither 10 nor a power of two, node 22.23.5 on AArch64 returns a different `parseInt` result than on x86-64, because V8's C++ accumulates in doubles and the AArch64 build fuses a multiply and an add. Compiled code gives the x86-64 answer on every engine; the tests stopped treating an AArch64 host's `parseInt` as the oracle there.

The earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Milestone 1 - V8's Bytecode as an SSA IR, Integer Functions Compiled Through mid, and a Runtime Language With Its First Compiler - A Technical Deep Dive]] defines ign, tjs, mid, Smis, HeapNumbers, oddballs and rtq; [[PROJECT REPORT - compiler-toolkit - ctk-js After Milestone 1 - Cold Blocks, Overflow Branches, Seven Packages That Fail at Once, and a Plan to Compile All of ign - A Technical Deep Dive]] contains the plan whose third step this is; [[PROJECT REPORT - compiler-toolkit - ctk-js Real npm Packages on the ign Interpreter - Literals Recovered From the Source, Exceptions as Edges, and a Seven-Rung Ladder From ms to React - A Technical Deep Dive]] (PR #39, CTK-JS-001) describes the `catch_branch` edges and the package ladder this PR builds on; [[PROJECT REPORT - compiler-toolkit - ctk-js Baseline on Numbers - Generic Ops That Call rtq Builtins, Two Versions per Function, and int32 Bailouts That Stay Compiled - A Technical Deep Dive]] (PR #40, CTK-JS-002) describes the generic ops, the calling convention and the boundary with the interpreter that this PR removes for whole programs.

## 1. The vocabulary

The milestone 1 and CTK-JS-002 reports define the pipeline's stages and the tagged values. This PR adds the following terms, in the order the sections use them.

- A **whole program** is a JavaScript program compiled from its top level down into one mid module, with no interpreter beside it. If any function of the program cannot be compiled, the program still builds, but the refused function's closures call a stub that aborts when reached.
- The **image** is the part of the heap built at compile time by TypeScript and placed in the module as data segments: the roots (maps, oddballs, the empty string), the program's string constants (internalized), the string table, the shared function infos, the built-in objects, and the tables the number conversions read. Compiled code refers to an image object by its address, as a constant.
- A **shared function info** (SFI) describes one function of the program independently of its closures: its name, its declared parameter count, flags, and its index in the function table. A **JSFunction** is one closure: an SFI, a context, and the table index copied from the SFI.
- A **context** is a heap array holding the variables that closures share: slot 0 is unused (V8's scope info), slot 1 the enclosing context, slots from 2 the variables. This is V8's numbering, which ign's `ctx_get {slot, depth}` already uses.
- The **uniform call** is the one signature every JavaScript function and every built-in function has in a whole program: `(closure, receiver, newTarget, argc: i32, argv: i32) → tagged`. `argv` is the address of `argc` tagged words on the **root stack**, a region of memory between the image and the heap that the collector of CTK-JS-005 will scan.
- The **exception sentinel** is a root oddball, `exception`, which a function returns when it throws; the thrown value is then in the global **`pending_exception`**, which holds the root `the_hole` when nothing is pending. The sentinel is never visible to JavaScript.
- A **one-byte** string stores each UTF-16 code unit in a byte (all are at most 0xFF); a **two-byte** string stores two bytes per unit. A **sequential** string holds its characters; a **cons string** holds two strings and stands for their concatenation. An **internalized** string is the only string with its contents in the **string table**.
- A **dictionary-mode** object keeps its properties in a hash table (a `NameDictionary`), not at fixed offsets described by its map. Every object of this PR is in dictionary mode; CTK-JS-004 adds fast mode.
- An **abort** stops a program for a reason that is not a JavaScript exception (the heap is exhausted, a feature is not built yet): it writes a line to standard error and traps.

## 2. Where this sits

The pipeline is unchanged up to tjs. node 22.23.5 runs the program with `--print-bytecode`; the listing is imported, and each function's bytecode is translated into ign, an SSA IR of V8's bytecode, which the ign interpreter runs as the reference. ign is turned into tjs, the typed IR, and tjs is lowered to mid, from which the toolkit's backends produce WebAssembly and native code. What this PR changes is where the line between interpreted and compiled code falls.

```mermaid
flowchart LR
  subgraph before["CTK-JS-002: mixed mode"]
    I1[ign interpreter<br/>top level, closures, console.log] -->|boundary entry f#entry,<br/>values as kind, double pairs| C1[compiled generic versions<br/>numbers only]
  end
  subgraph after["CTK-JS-003: whole programs"]
    S[_start] --> M[main#call] --> F[every function f#call]
    F --> R[rtq runtime:<br/>strings, objects, conversions,<br/>console.log, errors]
    R --> W[WASI fd_write]
  end
```

In mixed mode the interpreter owns the program: it calls a compiled function through the boundary entry, and only machine values cross. In a whole program nothing crosses: the program's own code, the runtime and the heap are one module, and the only host function it imports is WASI's `fd_write`.

The plan divides the work on compiling all of ign into seven tickets. This is the third:

| Ticket | Builds | State |
|---|---|---|
| CTK-JS-001 | the package ladder; literals, non-integral numbers and try/catch in the interpreter | merged (PR #39) |
| CTK-JS-002 | tagged values, generic ops, the calling convention; every function of the numbers-only programs compiled | merged (PR #40) |
| **CTK-JS-003** | heap strings, closures and function values, output, exceptions; whole programs | this PR |
| CTK-JS-004 | fast-mode objects, properties, prototypes, arrays, a first library | next |
| CTK-JS-005 | a precise copying collector | being built on this branch |
| CTK-JS-006 | regular expressions, JSON, Map, Set, Symbol | being built on this branch |
| CTK-JS-007 | what React's `renderToString` still needs; the first inline caches | planned |

The ticket followed the repository's rule for design changes. Its design document (design-doc/01, written by a separate design agent before any code) is the contract, and its §13 lists the **19 changes made while building**, each naming the section it supersedes and why. Section 11 of this report summarizes them.

## 3. Coverage

Coverage is the measure this work reports, so it comes first. The ticket's script `scripts/04-whole-coverage.ts` calls `compileWhole` on every corpus program and counts the functions compiled and refused, and the op that refused each. Run in the js-041 worktree for this report (tree baa5b07):

```
$ node --conditions=ctk-source ../../ttmp/2026/12/08/CTK-JS-003--…/scripts/04-whole-coverage.ts
…
19 programs compile whole; functions compiled 195, refused 45
refused by: new_array 24, array_literal 4, to_object 4, argv 4, array_from 3, clone_object 2, regexp 2, instance_of 1, define_own_keyed 1
```

### 3.1 Before and after

| measure | before (CTK-JS-002, mixed mode) | after (whole programs) |
|---|---:|---:|
| corpus programs | 34 | 34 |
| functions | 240 | 240 |
| functions compiled | 90 (generic versions; 65 also int32) | 195 |
| programs with no interpreted function | 0 | 19 |

The "before" row comes from the diary (Step 4): the coverage test of `generic.test.ts` counted 240 functions, 65 int32 versions and 90 generic versions after the four new corpus programs were added. Every one of those 90 had its top level on the interpreter, so no program ran compiled from start to finish.

### 3.2 Per program

The script's per-program lines, as printed for this report:

| program | compiled | refused | | program | compiled | refused |
|---|---:|---:|---|---|---:|---:|
| arrays.js | 2 | 3 | | machine.js | 1 | 5 |
| **bailouts.js** | 3 | 0 | | **mixed.js** | 13 | 0 |
| bits.js | 4 | 1 | | **nested.js** | 4 | 0 |
| boilerplates.js | 4 | 5 | | **nullish.js** | 5 | 0 |
| closures.js | 6 | 1 | | **numtext.js** | 4 | 0 |
| construct.js | 5 | 1 | | objects.js | 2 | 1 |
| conversions.js | 8 | 3 | | **oddballs.js** | 20 | 0 |
| **counter.js** | 3 | 0 | | **overflow.js** | 9 | 0 |
| **coverage.js** | 3 | 0 | | shapes.js | 6 | 2 |
| **doubles.js** | 12 | 0 | | strict.js | 3 | 4 |
| exceptions.js | 6 | 6 | | strings.js | 3 | 1 |
| **fib.js** | 2 | 0 | | **strmethods.js** | 3 | 0 |
| forin.js | 1 | 3 | | **sum.js** | 2 | 0 |
| **format.js** | 10 | 0 | | text.js | 6 | 1 |
| **gcd.js** | 3 | 0 | | **throw.js** | 2 | 0 |
| literals.js | 3 | 8 | | **trycatch.js** | 14 | 0 |
| **logic.js** | 11 | 0 | | | | |
| **longjumps.js** | 12 | 0 | | | | |

The 19 programs in bold compile whole. Sixteen are the ticket's done-when list: the twelve existing programs `sum`, `fib`, `gcd`, `nested`, `overflow`, `bailouts`, `coverage`, `throw`, `counter`, `logic`, `longjumps`, `nullish`, and four new ones, `trycatch`, `numtext`, `strmethods` and `format`, captured with node 22.23.5. The other three, `doubles`, `mixed` and `oddballs`, compiled whole once `Object.is` was added (`doubles.js` lacked only that). `test/whole.test.ts` runs each of the 19 on mid's interpreter, Wasm and native code and requires exactly node's standard output, an empty standard error and exit status 0; the gate runs the native column on x86-64 (uu) and AArch64 (bling).

`closures.js` shows what a refusal means in practice. Six of its seven functions compile, but the refused one is `main`, which builds an array. Run whole for this report:

```
$ npm run js -- run corpus/closures.listing --whole --engine wasm --stats
compiled whole: 6 functions; refused 1; closures of functions without IR 0
  refused main: main@70 CreateEmptyArrayLiteral [16]: new_array is not compiled yet
ctk-js: abort: a feature this build does not support yet
wasm trap: unreachable
```

The refusal names the function, the bytecode offset and instruction it came from, and the op. The program builds anyway; `_start` makes a closure of `main`, whose code is the stub `NotCompiledStub`, and calling it aborts.

### 3.3 Why the rest is refused

| op | functions | built by |
|---|---:|---|
| `new_array` | 24 | CTK-JS-004 |
| `array_literal` | 4 | CTK-JS-004 |
| `to_object` | 4 | CTK-JS-004 |
| `argv` (rest parameters, `arguments`) | 4 | CTK-JS-004 |
| `array_from` | 3 | CTK-JS-004 |
| `clone_object` | 2 | CTK-JS-004 |
| `regexp` | 2 | CTK-JS-006 |
| `instance_of` | 1 | CTK-JS-004 |
| `define_own_keyed` (with a computed function name) | 1 | CTK-JS-004 |

The refusals that CTK-JS-002 reported for closures, strings, contexts, `this` and outer variables are gone; what remains is arrays and the object model, and regular expressions.

### 3.4 The package ladder

The ladder of seven npm packages (ms, fast-deep-equal, cookie, semver, picomatch, acorn, React's `renderToString`) runs on the interpreter as before, all seven passing. This PR gives it three compiled columns, `mid`, `wasm` and `native`, in which the rung's program is compiled whole. No rung compiles whole yet, and each column fails with the ops that refused functions. The diary (Step 5) records them:

| rung | refused by |
|---|---|
| ms | regexp 1 |
| fast-deep-equal | array_literal 1 |
| cookie | regexp, clone_object |
| semver | instance_of 7, regexp 5, array_literal 2 |
| picomatch | clone_object 5, regexp 2, array_literal 1 |
| acorn | new_array 8, array_literal 6, regexp 5, to_object 1, instance_of 1 |
| react | new_array 4, array_literal 5, to_object 3, regexp 1, define_own_keyed 1 |

The gate's `expect` for the ladder takes only positive minimums, so the compiled columns are not in it until one of them passes (design §13 change 17).

## 4. What changes when the top level compiles

### 4.1 What the top level needs

The top level of every corpus program makes closures (each function declaration is a `closure` op in it), reads the global `console`, reads its property `log`, and calls it with strings and numbers. Each of these was outside CTK-JS-002's number world, and each needs a part of the runtime that did not exist:

| the top level does | it needs |
|---|---|
| `function f() {}` | an SFI per function in the image, `CreateClosure`, a context to capture |
| `let n` read by an inner function | contexts with V8's slot numbering, `the_hole` for the temporal dead zone |
| `console` | a global object, and `LoadGlobal` |
| `console.log` | property lookup on a built-in object (dictionary mode), a built-in function object |
| `console.log('x', 1)` | heap strings, Number::toString, node's formatting rules, UTF-8, a host call |
| `f(1)` where `f` is a value | a call through a table, since the callee is not known when compiling |
| an uncaught throw | exceptions, and the capture driver's `uncaught <value>` line |

The design weighed building special cases for `console.log` and `f.name` in the lowering, and rejected them because CTK-JS-004 would throw them away. It moved dictionary-mode objects forward from CTK-JS-004 into this ticket instead (design §12 change 1): with them, `{}`, `o.x = v`, `o.m()` and `?.` also work now, which is why `logic`, `longjumps` and `nullish` compile whole.

### 4.2 Two simplifications for whole programs

Two decisions of the design were changed while building, in the direction of fewer mechanisms (§13 changes 3 and 9).

**Every call is a uniform call.** CTK-JS-002 called a known callee directly, `f(closure, receiver, a0, …)`, and the design kept that. The build gave each JavaScript function only its uniform entry `f#call`, and every call, known callee or not, goes through `CallFunction` and the function table. One calling convention means one place where arguments are passed, read, and scanned by the collector. The cost is an indirect call and a memory round trip for every argument, which the design names and accepts: speed is not measured in this work, and direct entries come back with the optimizing tier.

**Whole programs use speculate-nothing everywhere.** In mixed mode an int32 version that left int32 trapped, and the host retried the call on the generic version. A whole program has no host to retry in. The design had proposed compiling the retry into the int32 version's bail block; the build compiles generic versions only, so nothing bails out. CTK-JS-002 had prepared this with its option `lowerProgram(module, { int32: false })`.

### 4.3 The memory and the globals

A whole program's linear memory has five regions, and its runtime has seven globals:

| region | from | holds |
|---|---|---|
| roots | 16 | 18 maps in 32-byte slots, then six oddballs (`undefined`, `null`, `true`, `false`, `the_hole`, `exception`) in 32-byte slots, the empty string, the empty fixed array |
| host space | 2048 | objects that tests make with `HeapView` |
| image | after the host space | the program's strings and string table, SFIs, the native context, built-in objects, number tables |
| root stack | the image's end | 1 MiB of tagged argument words (globals 4 and 5) |
| heap | after the root stack | 4 MiB at first; allocation grows memory by at least 16 pages, up to 1 GiB |

| global | name | holds |
|---:|---|---|
| 0 | `top` | the allocation pointer |
| 1 | `limit` | the end of the allocation space |
| 2 | `pending_exception` | the value being thrown, or `the_hole` |
| 3 | `gc_interval` | declared for CTK-JS-005 |
| 4 | `root_sp` | the root stack's top |
| 5 | `root_limit` | the root stack's end |
| 6 | `abort` | the reason code of the last abort |

CTK-JS-002 had `abort` at global 2. The designs of CTK-JS-003 and CTK-JS-005 wanted 2 to 5, and the renumbering happened once, through the `GLOBAL` table in `src/rtq/lib.ts`, through which every use goes.

The oddballs' addresses explain constants that appear in all the mid below. The roots start at 16 and the 18 maps take 576 bytes, so `undefined` is at 592 and its tagged pointer (the address plus one) is **593**; `true` is 657, `false` 689, `the_hole` **721** and `exception` **753**.

### 4.4 One closure through every stage

`counter.js` is the corpus program for closures:

```js
function makeCounter(start) {
  let n = start;
  return function next(step) {
    n = n + step;
    return n;
  };
}
const a = makeCounter(10);
const b = makeCounter(100);
console.log(a(1), a(2), b(5), a(3), typeof a, a.name, a.length);
```

node prints `11 13 105 16 function next 1`. Each call of `makeCounter` makes a context holding `n`, and a closure `next` over that context; `a` and `b` therefore count independently.

**ign.** `npm run js -- ir corpus/counter.listing` prints the three functions. `makeCounter` allocates the context and stores the argument into slot 2, after first storing the hole (V8 initializes a `let` to the hole, then assigns it):

```
fn makeCounter(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = ctx_new %3, slots=1, scope="function"
    %5 = oddball "hole"
    ctx_set %4, %5, slot=2, depth=0
    ctx_set %4, %a0, slot=2, depth=0
    %6 = closure %4, target="next", cell=0, flags=2
    ret %6
}
fn next(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = ctx_get %3, slot=2, depth=0, immutable=false
    throw_if_hole %4, key="n"
    %5 = add %4, %a0, slot=0
    ctx_set %3, %5, slot=2, depth=0
    %6 = ctx_get %3, slot=2, depth=0, immutable=false
    ret %6
}
```

`next` reads `n` from its closure's context at depth 0, slot 2, checks it is not the hole (a read before initialization is a `ReferenceError`), adds `step`, and stores the sum back. The top level `main` makes the closure of `makeCounter`, calls it twice, and builds the `console.log` call:

```
    %10 = global_get key="console", slot=4
    %11 = get_named %10, key="log", slot=6
    …
    %24 = typeof %6
    %25 = get_named %6, key="name", slot=16
    %26 = get_named %6, key="length", slot=18
    %27 = call %11, %10, %14, %17, %20, %23, %24, %25, %26, slot=20
```

**tjs.** `speculateWhole` (src/whole.ts) gives every function the five parameters of the uniform call. There is no CLI command that prints a whole program's tjs; the following was printed for this report by a short script that calls `compileWhole` and prints `p.tjs`:

```
fn next(%closure, %receiver, %new_target, %argc, %argv) {
  entry:
    %5 = argument %argc, %argv, 0
    %6 = runtime_call FunctionContext %closure
    jump b0()
  b0:
    %7 = int32_constant 0
    %8 = int32_constant 2
    %9 = runtime_call LoadContextSlot %6, %7, %8
    %10 = string_constant "n"
    %11 = runtime_call JSThrowIfHole %9, %10
    %12 = generic_binary add %9, %5
    %13 = int32_constant 0
    %14 = int32_constant 2
    %15 = runtime_call StoreContextSlot %6, %13, %14, %12
    %16 = int32_constant 0
    %17 = int32_constant 2
    %18 = runtime_call LoadContextSlot %6, %16, %17
    ret %18
}
```

Three things changed from ign. The declared parameter `step` became `argument %argc, %argv, 0`, a read of the first word of the argument area, or `undefined` when the caller passed none. ign's receiver and closure parameters became the uniform call's. And every context operation became one tjs op, `runtime_call {builtin}`, a call of an rtq builtin with a tagged result. The design had planned one tjs op per operation (`load_context`, `create_closure` inline, and so on); the build used `runtime_call` for all of them (§13 change 4), for the same reason as the uniform call: one mechanism, and mid's inliner copies a small builtin into its caller anyway.

**mid, before the optimizer.** The lowering (`lowerWholeBody` in whole.ts) turns each tjs op into mid, and after every op that may throw it adds a test:

```
fn next#call(%0, %1, %2, %3, %4) {
  entry:
    %5 = i32.const 0
    %7 = i32.lt_s %5, %3
    br %7, have_argument2(), no_argument3()
  b0:
    %14 = i32.const 0
    %15 = i32.const 2
    %16 = call LoadContextSlot(%13, %14, %15)
    %17 = i64.const 48473
    %18 = call JSThrowIfHole(%16, %17)
    %19 = i64.const 753
    %20 = i64.eq %18, %19
    br %20, propagate(), ok1()
  argument1:
    %6 = arg
    %13 = call FunctionContext(%0)
    jump b0()
  have_argument2:
    %8 = i32.const 3
    %9 = i32.shl %5, %8
    %10 = i32.add %4, %9
    %11 = i64.load %10 align=8
    jump argument1(%11)
  no_argument3:
    %12 = i64.const 593
    jump argument1(%12)
  ok1:
    %21 = call GenericAdd(%16, %6)
    %22 = i64.const 753
    %23 = i64.eq %21, %22
    br %23, propagate(), ok2()
  propagate:
    %30 = i64.const 753
    ret %30
  ok2:
    …
    %29 = call LoadContextSlot(%13, %27, %28)
    ret %29
}
```

Read it in order. The argument is the word at `argv + 8·0` when `0 < argc`, else 593, `undefined`. `48473` is the tagged address of the internalized string `"n"` in the image, the key `JSThrowIfHole` names in its error message. `JSThrowIfHole` and `GenericAdd` may throw (the checker of rtq infers that, section 7.3), so their result is compared with 753, the `exception` root, and a match goes to the cold block `propagate`, which returns 753 to the caller. `LoadContextSlot` and `StoreContextSlot` cannot throw and get no test.

**mid, after the optimizer.** mid's inliner copies the small builtins into `next#call`. The context load becomes two loads, of `JSFunction.context` (offset 32, written 31 because the pointer carries the tag 1) and of the slot:

```
  argument1:
    %6 = arg
    %53 = i32.wrap_i64 %0
    %54 = i64.load %53 offset=31 align=8
    …
  LoadContextSlot.OuterContext_return1.i1116:
    %158 = i32.const 16
    %38 = i32.wrap_i64 %33
    %39 = i32.add %38, %158
    %40 = i64.load %39 offset=15 align=8
    %17 = i64.const 48473
    %48 = i64.const 721
    %49 = i64.eq %40, %48
    br %49, JSThrowIfHole.then1.i1120(), JSThrowIfHole.endif2.i1119()
```

The hole check is a comparison with 721. `GenericAdd`'s Smi path follows inline, as in CTK-JS-002 (two tag tests, a 64-bit add, an overflow test), and its slow path now contains the string case of section 5.4.

**Running it.** `npm run js -- run corpus/counter.listing --whole --engine native --check --stats`, run for this report:

```
compiled whole: 3 functions; refused 0; closures of functions without IR 0
11 13 105 16 function next 1
same output as node
```

### 4.5 Calling a function value

`a(1)` in the top level is a `call` whose callee is a value. The lowering's `rt.callJS` (src/rtq/lib.ts) reserves the arguments' words on the root stack, stores them, calls `CallFunction` with the closure, the receiver, `new.target`, the count and the area's address, and restores the root stack's top. The call site in `rethrow`'s mid (section 7.2) shows the sequence:

```
    %19 = global.get global=4, ty="i32"          // root_sp: the argument area's base
    %20 = i32.const 8
    %21 = i32.add %19, %20
    %22 = global.get global=5, ty="i32"          // root_limit
    %23 = i32.gt_u %21, %22
    br %23, root_stack_overflow4(), ok5()
  …
  ok5:
    global.set %21, 4                            // reserve one word
    i64.store %19, %6 align=8                    // the argument
    %26 = i32.const 1
    %27 = call CallFunction(%16, %17, %18, %26, %19)
    global.set %19, 4                            // release it
```

(The comments are added here; mid prints none.) `CallFunction` is an rtq builtin in `runtime/values.rtq`:

```
transitioning builtin CallFunction(callee: Object, receiver: Object, newTarget: Object, argc: int32, argv: int32): Object {
  typeswitch (callee) {
    case (f: JSFunction): return CallCode(f.code, f, receiver, newTarget, argc, argv);
    case (o: JSReceiver): ThrowTypeError("object is not a function");
    case (Object): ThrowTypeError(StringAdd(ToString(callee), " is not a function"));
  }
}
```

`CallCode` is an extern macro that lowers to mid's `call_indirect` through table 0 with the uniform type. The table holds every compiled function's `#call` entry, every built-in function that JavaScript can call (`ConsoleLog`, the `String.prototype` methods, the error constructors), and the two stubs, `NoIRStub` (a function node never called during the capture, which has no IR) and `NotCompiledStub` (a function this build refuses). mid's `removeDeadFunctions` keeps every function an element segment names, so table indices, which the SFIs store, stay stable after dead-code removal.

Why the root stack and not the caller's mid frame? CTK-JS-005's collector is a copying collector with precise roots. A callee may allocate before it reads its arguments (a rest array, an `arguments` object, or any allocation in its body), and a collection then moves the objects the arguments point to. The words must be in a region the collector scans and updates; the root stack is that region. This was one of the three requests the later designs made of CTK-JS-002's calling convention, described in the PR #40 report, and this PR implements it.

### 4.6 The program's entry

`_start`, the WASI entry, is built in whole.ts:

```ts
m.define('_start', [], [], rt => {
  const closure = rt.call('CreateClosure', rt.taggedConst(sfiOf(main)), rt.imageObject('NativeContext'));
  rt.call('RunMain', closure);
  rt.ret();
});
```

`RunMain` is rtq, in `runtime/js.rtq`. It calls the program with an `undefined` receiver and prints an exception that escapes the program as the capture's driver does:

```
transitioning builtin RunMain(main: JSFunction): Object {
  try {
    Call0(main, UndefinedConstant());
  } catch (e: Object) {
    try {
      WriteString(1, Concat3("uncaught ", ToString(e), "\n"));
    } catch (e2: Object) {
      WriteString(1, "uncaught exception\n");
    }
  }
  return UndefinedConstant();
}
```

`try … catch` in rtq is one of the additions of this PR (section 7.3). It lowers to the same sentinel tests as compiled JavaScript, with the catch block as the target.

## 5. Heap strings

### 5.1 The representation

The string classes are declared once, in `runtime/base.rtq`; their layouts, instance types, maps, the image's encoders and the host's readers are generated from these lines:

```
// hashField: 0 until computed; then bit 0 set, bit 1 "a canonical array index", bits 2 to 31 the hash
@abstract class Name extends HeapObject { hashField: uint32; }
@abstract class String extends Name { length: int32; }
@abstract class OneByteString extends String {}
class SeqOneByteString extends OneByteString { chars[length]: uint8; }
class InternalizedOneByteString extends SeqOneByteString {}
class ConsOneByteString extends OneByteString { first: String; second: String; }
@abstract class TwoByteString extends String {}
class SeqTwoByteString extends TwoByteString { chars[length]: uint16; }
class InternalizedTwoByteString extends SeqTwoByteString {}
class ConsTwoByteString extends TwoByteString { first: String; second: String; }
```

The hierarchy is shaped by the questions compiled code asks. rtq numbers a class's subclasses contiguously, so "is a string", "is one-byte" and "is sequential one-byte" are each one range test on the map's instance type. The six string classes with instances take instance types 3 to 8, and `Is<String>(x)` in `GenericAdd`'s slow path, inlined into `next#call` above, compiles to a load of the map's instance type and one unsigned comparison:

```
    %86 = i32.load %85 offset=7 align=4
    %87 = i32.const -3
    %88 = i32.add %86, %87
    %89 = i32.const 5
    %90 = i32.le_u %88, %89
```

`@abstract` (a class with no instances and no map), indexed fields (`chars[length]`), `new C{…}`, field and element stores, `UnsafeCast`, `Cast … otherwise`, `Is<T>` and instance-type ranges are rtq's "phase 3", which CTK-JS-002 had not built; this PR built it first (diary Step 2).

Four invariants hold for every string, and `VerifyString` checks them:

1. **Canonical encoding.** A sequential string is one-byte exactly when all its code units are at most 0xFF. This differs from V8, which allows a two-byte string of Latin-1 characters. With the invariant, two flat strings of different encodings are never equal, so equality never compares across encodings. Every builtin that produces two-byte data narrows its result when it can (`SubString` scans the range of a two-byte source for a unit above 0xFF).
2. **Cons length.** A cons string has at least 13 code units (V8's `ConsString::kMinLength`) and two non-empty halves, unless it has been flattened. Shorter concatenations are copied.
3. **Maximum length** 2^29 − 24 code units (V8's `String::kMaxLength` on 64-bit hosts); a longer result throws `RangeError: Invalid string length`.
4. **One empty string**, the root `empty_string`.

### 5.2 Why cons strings

`s += c` in a loop copies the whole string at each step when strings are only sequential, which makes the loop quadratic. The corpus program `text.js` builds strings this way, and the design agent's probe of React's `renderToString` found that its destination appends every chunk to one string (`result += chunk`, react-dom-server-legacy line 6661, run 30 times by the probe). A cons string makes the append constant work:

```
builtin StringAdd(a: String, b: String): String {
  if (a.length == 0) {
    return b;
  }
  if (b.length == 0) {
    return a;
  }
  const n: int32 = a.length + b.length;
  if (n > StringMaxLength() || n < 0) deferred {
    ThrowRangeError("Invalid string length");
  }
  const one: bool = IsOneByte(a) && IsOneByte(b);
  if (n >= ConsMinLength()) {
    if (one) {
      return new ConsOneByteString{hashField: 0, length: n, first: a, second: b};
    }
    return new ConsTwoByteString{hashField: 0, length: n, first: a, second: b};
  }
  …   // shorter than 13: a sequential copy through WriteToFlat
}
```

The cost moves to the readers. Every builtin that reads characters calls `Flatten` first, which returns a sequential string with the same characters and **overwrites the cons in place**, so that a second read finds the flat copy:

```
builtin Flatten(s: String): String {
  typeswitch (s) {
    case (c: ConsOneByteString): {
      if (c.second.length == 0) {
        return c.first;
      }
      const flat: SeqOneByteString = AllocateSeqOneByteString(c.length);
      WriteToFlat(c, flat, 0);
      flat.hashField = c.hashField;
      c.first = flat;
      c.second = EmptyStringConstant();
      return flat;
    }
    …
  }
}
```

A string built by `s += c` is a cons whose `first` is a cons, as deep as the loop ran. `WriteToFlat` therefore cannot recurse on both halves. It recurses on the shorter half and loops on the longer one, as V8's `String::WriteToFlat` does, so its recursion depth is at most log2 of the length. The string tests flatten a 1000-deep rope on mid's interpreter and Wasm.

The in-place overwrite matters to the collector: it is a store of a new pointer into an existing object, which a generational collector would have to record. The diary lists it among the places CTK-JS-005 must know about.

### 5.3 Hashing and internalization

A string's hash field is 0 until computed. `ComputeHashField` runs Bob Jenkins's one-at-a-time hash over the code units with a fixed seed, keeps 30 bits (0 becomes 1), and stores them above two flag bits: bit 0 "computed", bit 1 "a canonical array index" (the decimal form of an integer from 0 to 2^32 − 2), which CTK-JS-004's elements will read. The hash is computed over code units, so it does not depend on the encoding. A fixed seed was chosen over V8's per-process seeded hash because deterministic output matters more here than resistance to hash flooding; the hash is one macro and can change.

`Internalize(s)` returns the string table's string equal to `s`, adding a new internalized copy when there is none. The table is an open-addressing hash set in a `FixedArray`, probed quadratically and grown at load factor 1/2. Property keys are always internalized, so a dictionary compares keys by pointer. Every string constant of the program, every key an ign op names (`get_named {key}`, `global_get {key}`), and every function name is internalized at compile time and placed in the image together with the table's initial contents. `StringEqual` uses the invariants before it reads a character: identical pointers are equal; two internalized strings that are not the same pointer are unequal; strings of different lengths, different encodings or different computed hashes are unequal.

### 5.4 Strings in the generic operations

The generic builtins of CTK-JS-002 gained their string and object cases (`runtime/generic.rtq`). `GenericAdd` is the most visible:

```
transitioning builtin GenericAdd(a: Object, b: Object): Object {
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
    // ToPrimitive of both (no hint); a string on either side concatenates, else the Numbers add
    const pa: Object = ToPrimitive(a, 0);
    const pb: Object = ToPrimitive(b, 0);
    if (Is<String>(pa) || Is<String>(pb)) {
      return StringAdd(ToString(pa), ToString(pb));
    }
    return NumberAdd(ToNumber(pa), ToNumber(pb));
  }
}
```

The builtin is now `transitioning`: `ToPrimitive` of an object calls its `valueOf` or `toString`, which is JavaScript and may throw. The Smi path is unchanged, so `next`'s optimized mid still adds two Smis inline. Comparisons of two strings go through `StringCompare` (code-unit order), `==` across kinds follows the specification, the empty string is false under ToBoolean, and `TypeofKind` gained codes 5 (function) and 6 (string).

### 5.5 The String.prototype methods

`runtime/strmethods.rtq` (490 lines) has `charAt`, `charCodeAt`, `codePointAt`, `at`, `indexOf`, `lastIndexOf`, `includes`, `startsWith`, `endsWith`, `slice`, `substring`, `substr`, `toLowerCase`, `toUpperCase`, the three `trim`s, `padStart`, `padEnd`, `repeat`, `concat`, `toString`, `valueOf`, and `String.fromCharCode` and `String.fromCodePoint`. The corpus program `strmethods.js` runs them on a one-byte string, a two-byte string mixing Latin-1, CJK, Greek and Cyrillic, and a string with a surrogate pair, and builds strings past the cons threshold with `+=`. Two lines of node's output show what the runtime must reproduce exactly:

```
GRÜNES, 世界! ΩΜΕΓΑ ЖУК grünes, 世界! ωμεγα жук
4 � 55357 128512 b undefined  NaN
```

The first is case mapping beyond ASCII. The second is `'a😀b'.charAt(1)`, a lone high surrogate, which node writes to standard output as U+FFFD; `WriteString`'s UTF-8 encoder does the same.

Two parts of the library were narrowed (§13 change 13). `localeCompare` is **not provided**: it is ICU collation in node, and the design's fallback of code-unit order would give a wrong order silently, which was judged worse than a missing method. Case mapping covers ASCII, Latin-1, Greek and Cyrillic as code (`ToLowerUnit`, `ToUpperUnit`); `ß` → `SS` and the accented Greek capitals are not mapped, and `strmethods.js` avoids them. CTK-JS-006 has since generated a full case table from node 22.23.5 for case-insensitive regular expressions (`runtime/regexp-case.rtq`), and the diary records that the two are to be reconciled into that one table when it merges.

## 6. Numbers to strings and back

Every `console.log` of a number calls Number::toString, and `numtext.js` exercises the other direction. These conversions must match node bit for bit, and both directions are known to be hard to get exactly right. A helper agent built them on a separate branch, against design §5.4 as its contract, while the main agent built the rest; its diary is `log/03-diary-numbers.md`. All of it is in `runtime/conversions.rtq` (1,529 lines) and `src/numtables.ts`.

### 6.1 Number to string: Ryu

ECMAScript's Number::toString asks for the *shortest* digit string that reads back as the same double, the closest such string when several have the same length, and a fixed layout: digits then zeros up to 21 integer digits, a decimal point inside, `0.` and zeros down to 10^-6, otherwise exponent form. The design chose **Ryu** (Ulf Adams, PLDI 2018), which produces exactly the shortest correctly rounded digits for every double with one algorithm. V8 itself uses Grisu3 with a big-number fallback, two algorithms; Dragon4 needs big integers, which rtq does not have.

Ryu needs two tables of 128-bit powers of five (342 and 326 entries). `numtables.ts` generates them with BigInt at build time and registers them as image `ByteArray`s; the ticket script `01-check-number-tables.ts` compared them with the published tables:

```
Ryu DOUBLE_POW5_INV_SPLIT: 342 entries, all equal
Ryu DOUBLE_POW5_SPLIT: 326 entries, all equal
Go detailedPowersOfTen: 696 entries, all equal
Go leftcheats: 61 entries, all equal
```

(Output from the numbers diary, Step 1.) Ryu also needs the high 64 bits of a 64×64-bit product, which mid has no instruction for. `UMulHigh64` builds it from four 32×32 → 64 products:

```
macro UMulHigh64(a: uint64, b: uint64): uint64 {
  const aLo: uint64 = a & 4294967295;
  const aHi: uint64 = a >> 32;
  const bLo: uint64 = b & 4294967295;
  const bHi: uint64 = b >> 32;
  const b00: uint64 = aLo * bLo;
  const b01: uint64 = aLo * bHi;
  const b10: uint64 = aHi * bLo;
  const b11: uint64 = aHi * bHi;
  const mid1: uint64 = b10 + (b00 >> 32);
  const mid2: uint64 = b01 + (mid1 & 4294967295);
  return b11 + (mid1 >> 32) + (mid2 >> 32);
}
```

`Float64ToString` then takes Ryu's digits `d` and exponent, strips trailing zeros (Ryu's small-integer path leaves them; the specification wants the fewest digits), computes `k` (the number of digits) and `n` (the decimal exponent of the point), and lays the string out by the specification's four cases. The last case, for example:

```
  } else {
    // d.ddd e±(n - 1)
    let e: int32 = n - 1;
    let esign: int32 = 43;
    if (e < 0) {
      esign = 45;
      e = -e;
    }
    …
  }
```

rtq has no tuples, so `RyuShortest` returns its two results through a label, `labels Done(uint64, int32)`, with result type `never`. That choice came from a failure: as a `void` macro that always left through its label, its inlined return block had no predecessors, and `verify-ssa` rejected the caller (`jump (jump) in RyuShortest_return11 uses %1015, which does not dominate it`). The port matched `String(x)` on every test case and engine on its first run.

### 6.2 String to number: three stages

`StringToNumber`, `ParseFloat` and parseInt's radix 10 share one decimal parser, `ParseDecimal(s, from, end, whole)`; `whole` is the only difference between `Number(s)` (the literal must reach the trimmed end) and `parseFloat` (the longest prefix). Converting a decimal string to the correctly rounded double is done in three stages, each falling back to the next:

1. **Clinger's fast path**: at most 15 significant digits and a power of ten of at most 22; then one multiplication or division of two exactly representable doubles is correctly rounded.
2. **Eisel-Lemire** (Lemire, 2021), with Go's table of 128-bit powers of ten from 10^-348 to 10^347 (the design said "powers of five"; the helper's diary corrects this: Go's algorithm reads powers of ten). It decides almost every input with two 64×64 multiplications, and reports when it cannot.
3. **Go's decimal shift** (`strconv/decimal.go`): the digits in an 800-digit buffer, shifted by powers of two until the value is in [1/2, 1), then rounded. It is exact for every input and needs no big integers.

The fallback found a bug in Go. `StringToNumber("9" × 1000 + "e-1000")` gave `1e-200`, where `Number` gives 1. The helper's diary records that Go 1.25.5's own `strconv.ParseFloat` prints `1e-200 <nil>` for the same input: `decimal.set` places the decimal point after the digits it kept (at most 800), not after all the digits before the point. The bug shows only when Eisel-Lemire gives up, which here happens because 19 nines times 10^-19 is too close to a tie. The port counts every significant digit for the point.

The fallback's 801-byte digit buffer is an image object, `DecimalScratch`, not an allocation. The first version allocated one per slow conversion, and with no collector the test heap filled up (`Error: host space is full`). The diary flags the cost of this choice: the buffer is mutable state shared by every call, correct only because `DecimalToFloat64` cannot reenter.

### 6.3 parseInt, as V8 computes it

`parseInt(s, radix)` is not fully specified. ECMA-262 lets the result be an implementation-approximated integer when the radix is not 2, 4, 8, 10, 16 or 32 and the value needs more than 20 significant digits. To give node's answers, `ParseInt` reproduces V8's structure (`StringToIntHelper::DetectRadixInternal` and `NumberParseIntHelper` in `conversions.cc`):

- radix 10: the digit run through `ParseDecimal`, correctly rounded;
- radixes 2, 4, 8, 16 and 32: `ParsePowerOfTwoRadix`, exact with ties to even (V8's `InternalStringToIntDouble`);
- every other radix: `ParseIntGeneric`, V8's `HandleGenericCase`, which gathers digits into 32-bit parts and accumulates them in doubles:

```
macro ParseIntGeneric(s: String, from: int32, end: int32, radix: int32): float64 {
  let result: float64 = 0.0;
  let i: int32 = from;
  let done: bool = false;
  while (!done) {
    let part: int32 = 0;
    let multiplier: int32 = 1;
    while (true) {
      const d: int32 = DigitValue(SeqCharAt(s, i));
      if (d >= radix) {
        done = true;
        break;
      }
      // the next multiplier must stay at most 0xFFFFFFFF / 36
      const m: int32 = multiplier * radix;
      if (Uint32(m) > 119304647) {
        break;
      }
      part = part * radix + d;
      multiplier = m;
      i = i + 1;
      if (i == end) {
        done = true;
        break;
      }
    }
    result = result * ChangeUint32ToFloat64(multiplier) + ChangeUint32ToFloat64(part);
  }
  return result;
}
```

The last line rounds twice: once after the multiplication and once after the addition. Past 2^53 each rounding can change the result, and the exact sequence of roundings decides the answer.

A faithful port of this function still failed at first: on 242 of 3,000 long random strings in radixes such as 5, the port differed from the host by one unit in the last place. The helper simulated `HandleGenericCase` in JavaScript, which differed from node the same way, so the port was faithful to the function but not to its input. The shortest failing input began with "0": V8's `DetectRadixInternal` skips leading zeros before `HandleGenericCase` starts its parts, which shifts every part boundary. With the skip, the simulation agreed with node on all 5,000 cases and the port on all 3,000. The diary's lesson: "A faithful port of a function can still be wrong when its caller prepares the input."

### 6.4 The AArch64 finding: node is not one oracle

The first gate request on the branch, r2129, failed three tests on bling, the AArch64 machine, all on `numtext.js` (the ign interpreter's run, a fresh capture, and the compiled tier). The diary (Step 5) records what node 22.23.5 printed:

| | x86-64 | AArch64 |
|---|---|---|
| `parseInt('123456789012345678901234567890', 36)` | `1.4362876794323633e+45` | `1.436287679432363e+45` |

The corpus program was changed to parse radix-36 strings of at most 20 digits and recaptured. The next checkpoint, r2254, failed again on bling, five tests: `numtext.js` three times, with

| | x86-64 | AArch64 |
|---|---|---|
| `parseInt('9007199254740993', 36)` | `1.9896986116031807e+24` | `1.9896986116031812e+24` |

and twice the conversions test, whose oracle is the host's `parseInt`. A 16-digit radix-36 string is already far past 2^53 (36^10 ≈ 3.7 × 10^15 is below it), so 20 digits was not a safe bound.

The diary's reading (Steps 7 and 8) is that the difference is V8's own: its C++ computes `result * multiplier + part` in doubles, and the AArch64 build of node contracts that expression into one fused multiply-add, which rounds once instead of twice. The compiled programs, meanwhile, passed on bling in r2254 on every engine, native AArch64 included. mid's interpreter and Wasm have no fused multiply-add, and the native AArch64 runs gave the same doubles, so compiled code gives the x86-64 answer everywhere.

This explanation can be checked without V8's sources. For this report, a script simulated `HandleGenericCase` two ways in JavaScript: with JavaScript's own arithmetic (two roundings), and with the multiply-add computed exactly in BigInt and converted to a double once (one rounding, which is what a fused multiply-add gives). It was run with node 22.23.5 on the laptop (x86-64) and on bling (AArch64):

```
"123456789012345678901234567890" node v22.23.5 x64 1.4362876794323633e+45 | two roundings 1.4362876794323633e+45 | fused 1.436287679432363e+45
"9007199254740993" node v22.23.5 x64 1.9896986116031807e+24 | two roundings 1.9896986116031807e+24 | fused 1.9896986116031812e+24

"123456789012345678901234567890" node v22.23.5 arm64 1.436287679432363e+45 | two roundings 1.4362876794323633e+45 | fused 1.436287679432363e+45
"9007199254740993" node v22.23.5 arm64 1.9896986116031812e+24 | two roundings 1.9896986116031807e+24 | fused 1.9896986116031812e+24
```

On both inputs, node's x86-64 result is the two-rounding value and node's AArch64 result is the one-rounding value, while the JavaScript simulation computes the two-rounding value on both machines (V8 does not fuse JavaScript's `a * b + c`). This shows that the AArch64 results are what one rounding per step produces; it does not by itself show which compiler setting produced the fused instruction.

The fix (9ffaf0a) changed the tests, not the runtime:

- `numtext.js` parses radix 36 only up to 10 digits, which stays below 2^53, where every radix is exact. The program's comment records why.
- The conversions test skips the host as oracle exactly where ECMA-262 allows approximation and the machines disagree:

```ts
const want = parseInt(s, radix);
// past 2^53 in a radix that is neither 10 nor a power of two, V8 accumulates in doubles, and its answer on
// AArch64 differs from x86-64's (fused multiply-add; gate r2254 on bling). The port gives x86-64's: on another
// machine the host is no oracle for those
if (process.arch !== 'x64' && Math.abs(want) >= 2 ** 53 && ![0, 2, 4, 8, 10, 16, 32].includes(radix)) continue;
assert.ok(Object.is(got, want), `parseInt(${show(s)}, ${radix}): ${got}, the host ${want}`);
```

There was a misreading to correct on the way. The coordinator first read the failure as compiled code giving a different double on AArch64; the diary (Step 8) answers that the failing tests were exactly those whose reference is node running on bling (the ign interpreter uses the host's `parseInt`, and the capture is node's output), and that the compiled programs passed there. The project's reference engine is node 22.23.5, but that is two different programs on two machines, and for this one function in this range they disagree. Compiled code picks one answer; the tests now say which, and why.

### 6.5 pow: the host is not the oracle

`logic.js` uses `**`, which CTK-JS-002 refused because V8's `pow` was not ported. It is in this ticket's done-when list, so the port was moved forward from CTK-JS-006 (§13 change 12). The helper confirmed in node 22.23.5's V8 (12.4) that `Math.pow` and `**` call `base::ieee754::pow`, V8's port of fdlibm's `e_pow.c`, and ported it word for word as `Float64Pow`, with C's 32-bit halves of a double as `int32`s.

The host node of the laptop (v24.18.0) could not serve as the oracle. `Math.pow(10, -5)` is `0.000009999999999999999` on node 22.23.5 and in the port, and `0.00001` on node 24; on the 1,940 pairs the suite records, the host differs from node 22.23.5 on 59. The ticket script `02-pow-against-node22.ts` therefore runs node 22.23.5 itself, cold and after 200,000 warm-up calls, and compares:

```
node v22.23.5: 201140 results, cold and hot disagree on 0
201140 pairs (1140 grid, 200000 random, seed 20261208): 0 differ from node v22.23.5
```

(Output from the numbers diary, Step 2.) The suite checks the port against a generated fixture of 1,940 pairs (`test/pow-node22.ts`) on mid's interpreter, Wasm and native code. When the reference engine moves past V8 12.4, `pow` becomes libm's and the fixture and port must be regenerated.

### 6.6 The large checks

The design asked for 10^6 random cases, which do not belong in a suite that runs on shared machines. They are the ticket script `03-conversions-random-million.ts`, run once on Wasm (numbers diary, Step 3):

```
1. 1000000 random bit patterns (seed 1000001): Float64ToString and back
2. 200000 random strings (seed 2000002): StringToNumber and ParseFloat against the host
3. 100000 random parseInt cases (seed 3000003): 0 differ from the host v24.18.0, 0 from node 22.23.5
0 failures
```

These ran on x86-64; the AArch64 difference of section 6.4 is in the oracle, not in the port.

## 7. Exceptions

### 7.1 A sentinel, not mid's exception ops

mid has exception operations of its own (`exn.new`, `exn.raise`, `exn.pending`, the `eh` attribute on calls), built for WebAssembly's exception handling. The design did not use them, for four reasons it found in the code:

1. The Wasm backend does not emit them (`packages/backend/src/wasm/emit.ts` has no case for `exn.*`), and the gates require Wasm.
2. Natively, each test of the pending exception is a call into the C runtime (CTK-032's finding), where a sentinel test is a comparison of a register with a constant.
3. The thrown value must be visible to the collector. In a mid global, CTK-JS-005's collector finds and updates it; an `exnref` payload lives in the C runtime, outside the heap.
4. Every function already returns a tagged value, so the sentinel costs no second result.

The representation is V8's own convention for its runtime functions: a throw stores the value in `pending_exception` and returns the `exception` root; every call that may throw is followed by a comparison and a cold branch. The cost is that comparison after every such call, on every engine. Zero-cost unwinding is an open question for when speed is measured.

### 7.2 ign's catch_branch edges

CTK-JS-001 (PR #39) chose how ign represents V8's handler tables: an op that may throw inside a `try` carries the attribute `eh`, and its block ends with the terminator `catch_branch handler, continuation`. The handler block starts with `caught`, which takes the pending exception. This is the design's preferred form, so the compiled side needed no conversion: tjs keeps `catch_branch`, and the lowering sends every op of such a block that may throw to the handler edge.

`rethrow` in `trycatch.js`:

```js
function rethrow(kind) {
  try {
    thrower(kind);
  } catch (e) {
    if (typeof e === 'number') return 'kept ' + e;
    throw e;
  }
  return 'none';
}
```

Its ign (`npm run js -- ir corpus/trycatch.listing rethrow`):

```
fn rethrow(%closure, %this, %a0) {
  entry:
    %3 = context %closure
    jump b0()
  b0:
    %4 = ctx_get %3, slot=2, depth=0, immutable=true
    %5 = oddball "undefined"
    %6 = call %4, %5, %a0, slot=0, eh=true
    catch_branch b12(), b6_1()
  b12:
    %7 = caught
    %8 = ctx_new %3, slots=-1, scope="catch"
    ctx_set %8, %7, slot=2, depth=0
    %9 = oddball "hole"
    %10 = swap_message %9
    %11 = ctx_get %8, slot=2, depth=0, immutable=true
    %12 = typeof %11
    %13 = str "number"
    %14 = ref_eq %12, %13
    br %14, b29(), b38()
  b29:
    …
    ret %17
  b38:
    %18 = ctx_get %8, slot=2, depth=0, immutable=true
    throw %18
  b41:
    %19 = str "none"
    ret %19
  b6_1:
    jump b41()
}
```

The call of `thrower` ends block `b0` with `catch_branch b12(), b6_1()`. The handler `b12` takes the exception, puts it in a catch context (V8 keeps a catch binding in a context, slot 2), and either returns or throws it again. `ctx_new … slots=-1` is a catch or block context whose size ign does not know; a whole program gives such contexts the most slots any of its functions uses (§13 change 14).

The tjs keeps the structure, with the call as `call_js` and the handler's first op as `take_exception`:

```
  b0:
    …
    %11 = call_js %9, %10, %5
    catch_branch b12(), b6_1()
  b12:
    %13 = take_exception
    %14 = int32_constant 5
    %15 = runtime_call AllocateContext %6, %14
    …
  b38:
    …
    %29 = runtime_call LoadContextSlot %15, %27, %28
    throw %29
```

In mid, the comparison after `CallFunction` goes to `b12`, the handler, because the call is inside a `try`; `catch_branch` itself becomes a jump to the continuation; `take_exception` reads global 2 and stores the hole there; and `throw` stores the value and returns the sentinel:

```
  ok5:
    …
    %27 = call CallFunction(%16, %17, %18, %26, %19)
    global.set %19, 4
    %28 = i64.const 753
    %29 = i64.eq %27, %28
    br %29, b12(), ok1()
  ok1:
    jump b6_1()
  b12:
    %31 = global.get global=2, ty="i64"
    %32 = i64.const 721
    global.set %32, 2
    …
  b38:
    …
    %54 = call LoadContextSlot(%34, %52, %53)
    global.set %54, 2
    %55 = i64.const 753
    ret %55
```

A `throw` inside a `try` in the same function is ign's `raise`, which only sets the pending exception; the block then jumps to the handler. Outside a `try`, a throwing op branches to the function's cold `propagate` block (section 4.4). Builtins whose result is not tagged signal a throw by leaving `pending_exception` different from the hole, and the lowering tests that instead.

The diary (Step 4) flags one assumption for review: the handler edge's arguments are values from before the throwing op, because CTK-JS-001's translator writes the op's result after the split. The lowering relies on it when one ign op becomes several tjs ops that may each throw.

### 7.3 Exceptions inside the runtime

The runtime is written in rtq, and a builtin such as `GetProperty` on `undefined` or `StringAdd` past the maximum length throws a JavaScript exception without running JavaScript. rtq's effect lattice gained **`throws`**: the checker infers it from calls of `Throw*` builtins (result type `never`) and of other throwing callables, and `transitioning` (may run JavaScript) implies it. After a call of a throwing callee, rtq's lowering compares a tagged result with the `exception` root, or tests `pending_exception` for a machine result, and a builtin propagates by returning the sentinel. rtq also gained `try { … } catch (e: Object) { … }`, used by `RunMain` above. The inference is conservative: a call inside an rtq `try … catch` still makes its caller `throws` (diary Step 2).

The errors the runtime throws carry node's messages: `Cannot read properties of null (reading 'x')`, `x is not defined`, `Cannot access 'x' before initialization`, `Invalid string length`, `Invalid count value: -1`. They are objects in dictionary mode whose prototype is the constructor's `prototype`, built from one table in `src/builtins.ts`.

### 7.4 finally

V8 compiles `finally` before ign sees it: a completion token in a register, handlers, a `SwitchOnSmiNoFeedback` over the token, and `ReThrow`. ign's `switch` lowers to a chain of Smi comparisons. `caughtThenFinally` shows the token at work in ign:

```
  b67:
    %31 = arg
    %22 = smi -1
    jump b76(%31, %22, %22)
  b73:
    %23 = caught
    %26 = smi 0
    jump b76(%20, %26, %23)
  b76:
    %30 = arg
    %36 = arg
    %38 = arg
    …
    %29 = str "d"
    %33 = add %30, %29, slot=6
    …
    %37 = ref_eq %36, %35
    br %37, b96(), b99()
  b96:
    throw %38
  b99:
    ret %33
```

The `finally` block `b76` receives the string built so far, the token and the pending value, and `%37` compares the token with the Smi 0 (`%35`, elided above): token −1 for a normal completion, 0 when an exception from the `catch` block must be rethrown after the `finally`. Compiled code needs nothing that knows about `finally`.

### 7.5 trycatch.js

`trycatch.js` covers throws of strings, numbers and errors across four levels of calls, rethrow, the six `finally` shapes (after a normal completion, after `return` in `try`, after `break` out of a loop, after a caught throw, after an uncaught throw, and a `finally` that returns and discards the exception), catch bindings captured by closures, runtime errors caught and printed, and an uncaught throw at the end. Its last lines in node's output:

```
TypeError | Cannot read properties of null (reading 'x') | TypeError: Cannot read properties of null (reading 'x') | object
ReferenceError | undefinedGlobal is not defined | ReferenceError: undefinedGlobal is not defined | object
ReferenceError | Cannot access 'early' before initialization | ReferenceError: Cannot access 'early' before initialization | object
RangeError | Invalid string length | RangeError: Invalid string length | object
RangeError | Invalid count value: -1 | RangeError: Invalid count value: -1 | object
fine
nsxooo
CustomError: custom custom [object Error]
last line before the uncaught throw
uncaught TypeError: a type error
```

Run whole on each engine for this report (`run corpus/trycatch.listing --whole --engine E --check --stats`), each ended with:

```
CustomError: custom custom [object Error]
last line before the uncaught throw
uncaught TypeError: a type error
same output as node
```

and `compiled whole: 14 functions; refused 0` on mid, Wasm and native x86-64. The diary records that `trycatch.js` and `strmethods.js` printed node's output on all three engines at their first run, once `Object` was in the global object.

What is not done: `x is not a function` names the callee's source text in node (`f is not a function`), which compiled code does not have, so it prints `ToString` of the value; a stack overflow traps instead of throwing `RangeError: Maximum call stack size exceeded`; and printing an error object does not show node's stack. `trycatch.js` avoids all three; the design called the program `exceptions.js`, but CTK-JS-001 had already added a corpus program of that name with arrays and `JSON`, so this one is `trycatch.js`.

## 8. Output through WASI

### 8.1 One import

The host interface of a whole program is one function of WASI preview 1, `fd_write(fd, iovs, iovs_len, nwritten) → errno`, for standard output and standard error. The design had also planned `proc_exit` for aborts; the build traps instead (section 9), so `fd_write` is the only import. The choice of WASI over a private import module is what made the three engines possible without new hosts: apps/c already has WASI runners for every engine the gates use, tested by its own suites:

| engine | apps/c's runner, as `src/engines.ts` calls it |
|---|---|
| mid's interpreter | `runWasi` from `@go-go-golems/ctk-c/run/interp` |
| WebAssembly under node | `wasiHost` and `jsImports` from `@go-go-golems/ctk-c/wasi-host`, with node's `WebAssembly.Instance` |
| native x86-64 or AArch64 | `buildWasiHost`, `compileNative`, `runNative` from `@go-go-golems/ctk-c/run/native` (the host `ctkc-wasi`) |

apps/c exported only `./wasi-host` before; it now exports `./run/interp` and `./run/native` too, and apps/js depends on `@go-go-golems/ctk-c` (design open question 10, decided: import from apps/c rather than move the runners to a new package). The dependency had a consequence in the gate: checkpoint r2290 failed one planner test, because a change to apps/c now reaches apps/js's type check and tests (`+ 'bench t:apps/c tc:apps/js tc:apps/workbench tc:tools/bench'` against the old expectation). The expectation was updated (e2c07a6), and `package-lock.json` now records the dependency.

### 8.2 console.log

`ConsoleLog` is an rtq builtin with the uniform signature, installed as `console.log` in the image's built-in table. It formats its arguments as node 22.23.5's `util.formatWithOptions` does for the values this ticket has, appends a newline, and writes the result:

```
transitioning builtin ConsoleLog(closure: Object, receiver: Object, newTarget: Object, argc: int32, argv: int32): Object {
  WriteString(1, StringAdd(FormatArguments(argc, argv), "\n"));
  return UndefinedConstant();
}
```

`FormatArguments` treats a first string argument as a format string when more arguments follow (`%s`, `%d` as `Number` so that 42.5 prints 42.5, `%i`, `%f`, `%c`, `%%`; `%j`, `%o` and `%O` abort until CTK-JS-004 and CTK-JS-006 provide JSON and the inspector), prints `-0` as `-0`, and prints functions as `[Function: name]` or `[Function (anonymous)]`. `WriteString` encodes the string to UTF-8 in a new `ByteArray` (a lone surrogate becomes U+FFFD, as node writes it), builds a one-entry iovec in another, and calls `fd_write` until every byte is written.

`format.js` tests the formatter. node prints a function under `%s` by its source text, which compiled code does not have (design open question 3), so `format.js` does not use that case.

## 9. An abort path that does not allocate

`Abort(reason)` (rtq's extern, and `rt.abort` in the TypeScript library) stores the reason in global 6, calls `ReportAbort(reason)`, and traps; the engines report the trap as exit status 134, apps/c's `TRAP_EXIT`. The design had `Abort` write its message with the ordinary output path. The build changed that (§13 change 19), at the request of CTK-JS-005's agent, because the ordinary path allocates twice: `WriteString` makes a UTF-8 copy and an iovec. An abort is how the collector will report that the heap is exhausted, and how it will report a corrupted heap when its verifier finds one; at that point allocation either fails or is the thing that cannot be trusted. `ReportAbort` therefore writes only image strings, through `WriteRaw`:

```
builtin WriteRaw(fd: int32, s: SeqOneByteString): void {
  const buf: ByteArray = AbortScratch();
  const room: int32 = buf.length - 12;
  let from: int32 = 0;
  while (from < s.length) {
    let n: int32 = s.length - from;
    if (n > room) {
      n = room;
    }
    let i: int32 = 0;
    while (i < n) {
      buf.bytes[12 + i] = s.chars[from + i];
      i = i + 1;
    }
    … // the iovec in bytes 0..11, then fd_write until n bytes are written
    from = from + n;
  }
}
```

`AbortScratch` is a 256-byte `ByteArray` in the image: 12 bytes of iovec and count, then up to 244 characters. `ReportAbort` writes `ctk-js: abort: `, one of five fixed reasons (`the heap is exhausted`, `a value of a kind this build does not handle`, `the root stack overflowed`, `a feature this build does not support yet`, or `an internal error`), and a newline. `whole.test.ts` runs `arrays.js`, whose `main` is refused, on mid's interpreter and Wasm and requires status 134 and a standard error beginning with `ctk-js: abort: a feature this build does not support yet`; section 3.2 showed the same line from `closures.js`.

The abort report itself came from a failure. `logic.js` first ended with `wasm trap: unreachable` and nothing on standard error: only `rt.abort` reported, not rtq's `Abort` extern. Both call `ReportAbort` now (diary Step 4).

The same request produced `VerifyString` and `VerifyDictionary` (§13 change 18): builtins returning `bool` that check one object, look one level deep and allocate nothing, for CTK-JS-005's heap verifier to call on every string and properties dictionary it visits. The design had planned to call them after every string builtin under `TK_CHECKS`, which the build rejected because it would make every checked run quadratic in a rope's depth. The tests call them on what the builtins return, and on corrupted objects: a two-byte string of narrow units, a cons with a wrong length, a wrong stored hash, a wrong entry count and two swapped keys are each found.

## 10. Dictionary-mode objects and the built-ins

Property lookup is needed from the first line of output, so this ticket builds the part of the object model that CTK-JS-004 keeps. `JSReceiver.properties` is either the empty fixed array or a `NameDictionary`: a `FixedArray` with a five-slot header (entry count, deleted count, capacity, next enumeration index, identity hash) and three slots per entry (key, value, details), probed quadratically as V8's `HashTable::FindEntry`, grown at two-thirds full. `GetProperty(receiver, key)` has one case per receiver kind: Numbers look in `Number.prototype`; strings answer `length` and index keys, then `String.prototype`; `undefined` and `null` throw node's `TypeError`; a `JSFunction` looks in its own dictionary, then answers `name` and `length` from its SFI, then its prototype chain; any other object its dictionary and prototype chain. The `name` and `length` case is hard-wired because there are no property descriptors yet; the design records that CTK-JS-004 must turn it into native accessors and remove the special case.

The global object, `console`, `Object`, `Function`, `String`, `Number`, `Boolean`, the error constructors and their prototypes, `parseInt`, `parseFloat`, `isNaN` and `isFinite` are image objects described by one TypeScript table in `src/builtins.ts`, to which CTK-JS-004 and CTK-JS-006 add rows. The table is installed lazily: the first image object any builtin names installs all of them. Every run-time object comes from rtq's `new` and the allocation path; the image is built at compile time and does not move, but it is written to: `DictionaryAdd` replaces the `properties` of an image object such as the global object when its dictionary grows. The diary lists these stores for CTK-JS-005.

`new` compiles only for the built-in constructors (SFI flag bit 3); a constructor written in JavaScript aborts until CTK-JS-004's object model exists (§13 change 11). A sloppy function called with a primitive receiver also aborts, since that needs wrapper objects.

## 11. What changed from the design while building

Design §13 records 19 changes. Grouped:

| group | changes |
|---|---|
| fewer mechanisms | every call uniform, no direct entries (3); one `runtime_call` op instead of one tjs op per operation, contexts and closures as builtin calls (4); speculate-nothing everywhere, no int32 versions in whole programs (9) |
| forms chosen by CTK-JS-001 | `catch_branch` instead of a `check_exception` terminator (5); the exceptions program named `trycatch.js` (10) |
| layout | host space at 2048 since the roots outgrew 1024 bytes (1); the root stack and heap regions, `abort` moved to global 6 (2); block and catch contexts sized by the program's largest slot (14) |
| scope moved | V8's `pow` brought forward from CTK-JS-006 (12); `new` for built-in constructors only (11); `localeCompare` not provided, case mapping partial (13) |
| runtime behaviour | `Abort` writes to stderr and traps, no `proc_exit` (6); `NotCompiledStub` for refused functions beside `NoIRStub` (7); the abort path allocates nothing (19); `VerifyString`/`VerifyDictionary` called by tests and the heap verifier, not after every operation (18) |
| tooling | `run --whole` instead of `--engine interp` (8); the gate commands (16); the ladder's compiled columns and their gate expectations (17); `format.js` avoids function source text and the name `anonymous` (15) |

Each entry in the design names the text it supersedes and leaves that text in place. The repository's rule is that a design change is written into the design before the code; the diary shows the entries being added at the points the decisions were made (Step 3 for change 4, Step 8 for 18 and 19).

## 12. What was tricky

The diaries record each failure with its command and error. The ones that taught something about the system:

- **A terminator's edge arguments are its operands.** The first try/catch lowering failed with `TypeError: catch_branch takes 0 args, got 1`: in the toolkit, edge arguments count as a terminator's operands, so tjs's `throw` and `catch_branch` declare `'*'`.
- **A handler nothing reaches.** `try { return 'from try' } finally {…}` has nothing that can throw inside its range, so ign's handler block had no predecessor, and `verify-ssa` rejected the function (`jump (jump) in b11 uses %7, which does not dominate it`). The translator (a CTK-JS-001 file, a three-line fix recorded in the diary) now removes blocks unreachable from the entry. A one-off script then translated every corpus program and found no `verifySSA` failure.
- **Mixed-mode modules have no table.** After a merge of main, 25 tests failed with `CompileError: … Compiling function #24:"CallFunction" failed: table index 0 exceeds number of tables (0)`: CTK-JS-002's mixed-mode modules lower the whole runtime, `CallFunction` included, and have no function table. `CallCode` lowers to an abort in a module without an image.
- **A string constant in a module without an image** first lowered to an abort followed by code in a block with no predecessors, which `verify-ssa` rejected; it is now a branch on a constant to a cold abort block, which mid's optimizer folds away.
- **A shared native build directory.** Native tests failed with `error module ABI version 3, runtime 4`: every checkout built its native runtime in one shared `/tmp` directory, and a worktree of a newer revision had rebuilt it. Each checkout now builds in a directory named by a hash of its source path (`NATIVE_DIR`).
- **Two rtq compiler bugs**, both found by other agents and fixed here: an identity extern such as `Signed(x)` applied to a builtin's own parameter crashed the lowering, because the parameter's type was read before `RuntimeModule.define` set it (the numbers helper's finding); and a macro of result `never` called as a statement left its inlined return block without a terminator (`Refuse_return5 has no terminator`, CTK-JS-006's finding).
- **The name `anonymous`.** `format.js` on the interpreter printed `[Function (anonymous)]` for `const anonymous = function () {}`, which node prints as `[Function: anonymous]`. The translator names a never-compiled function without a name `anonymous (never compiled)`, and the runtime maps `anonymous` back to the empty name, which is wrong for a function really named `anonymous`. The program's variable was renamed; the front-end bug is an open question.
- **The ladder read outside its inputs.** Checkpoint r2254 failed every compiled column of the ladder with `read outside its inputs: apps/js/runtime`: the suite declared `src/**` but not `runtime/**`. It now declares `runtime/**` and the native tools, and checkpoints take it whenever a change reaches apps/js, since its compiled columns depend on apps/c's runners, mid and the backends.

## 13. How it was checked

### 13.1 Tests

apps/js's suite runs 301 tests, passing in both modes (`TK_CHECKS` off and on) on the final tree (diary Step 8). The new ones, from the smallest unit up:

- **`test/rtq-classes.test.ts`**: rtq phase 3 (classes, instance-type ranges, `new`, stores, casts, the `throws` effect, `try … catch`) and the two compiler fixes.
- **`test/strings-builtins.test.ts`**: the string core against the host on mid's interpreter and Wasm (`StringAdd` with cons strings and a 1000-deep rope, `SubString`'s narrowing, the hash against the image's, `StringEqual`, `StringCompare`, `Internalize` against the image's table), and `VerifyString`/`VerifyDictionary` on good and corrupted objects.
- **`test/conversions.test.ts`**: Number::toString, StringToNumber, parseFloat and parseInt against the host on hand grids and seeded random inputs (a sample on mid's interpreter, more on Wasm, a sample natively through an rtq probe that returns a hash of the string's code units); `pow` against the node 22.23.5 fixture.
- **`test/whole.test.ts`**: the 19 programs on mid's interpreter, Wasm and native code, each `verifySSA` and `verifyMid` clean, each printing node's output exactly with an empty standard error and status 0; three of them also without mid's optimizer; every other corpus program's refusals name an op of CTK-JS-004 or CTK-JS-006; and the abort message of a refused function.

Output is compared, never code, as the repository's gate rule requires.

### 13.2 Gates

| run | event, tree | result |
|---|---|---|
| r2129 | `test` on 99f3503e | 811 of 813 items passed; `test/apps/js @arm64` failed 3 (`numtext.js`, section 6.4) and `test/tools/gate @x64` failed one load-sensitive scheduler scenario, in code this branch does not touch |
| r2254 | `checkpoint` on b5e96d4 | cancelled once its failures were known: the ladder's `runtime/**` input, and `numtext.js` and the ParseInt test on arm64 |
| r2290 | `checkpoint` on 9ffaf0a | 3,366 items: 3,238 passed, 127 known failures in allowed suites, 1 failure (the planner test of section 8.1) |
| r2325 | `checkpoint` on de13bb31 | PASS, 3,366 items; apps/js 297 on x64 and arm64 in both modes |
| **r2358** | `checkpoint` on 4d905e0 (tree da4663c3) | **PASS**: 1,881 items run, 1,485 already proven; apps/js 301 on x64 and arm64 in both modes, tools/gate 253, the ladder's interpreter column 7 on both machines |
| r2374 | `pr` on the final tree baa5b07 (tree 052a3f9e, with #44 and #45 merged) | **still running** when this report was written |

The r2358 line was confirmed with `npm run gate -- status r2358` for this report; its only reported failures are the allowed known failures of `corpus/c-testsuite` (1) and `corpus/torture` (126) on native x86-64, which belong to apps/c's suites. `npm run gate -- status r2374`, run three times while writing, showed the `pr` run active: `0 items run, 1457 already proven, 4548 still owed`, then `225 items run, …, 4323 still owed`, and at the last reading before this report was committed `2874 items run, 1457 already proven, 1674 still owed`, with the same allowed known failures as r2358 so far (`corpus/c-testsuite` native/00219, and `corpus/torture` 126 on native x86-64) and no other failure listed. The PR description says its result will be added to the PR when it arrives. The PR description also records that on the final tree tools/gate passes 258 tests locally.

## 14. Open questions

From the design (§10), the diary (Steps 6 and 8) and the PR description:

- **The string table is strong.** Every internalized string lives forever; a program that makes many computed keys grows it without bound. V8's is weak. To be decided with the collector.
- **Function source text.** `String(f)`, `console.log('%s', f)` and `x is not a function` need the source of a function or of a call's callee expression. The program's source is available to the front end (CTK-JS-001 reads it for literals); no part of compiled code reads it yet.
- **Stack overflow as `RangeError`** needs a depth check in every prologue; until then a deep recursion traps.
- **Printing an error object** with node's stack.
- **A function really named `anonymous`** loses its name (section 12).
- **`DecimalScratch`** is mutable state in the image: correct while `DecimalToFloat64` cannot reenter and the collector does not move image objects.
- **parseInt on AArch64.** Compiled code gives node's x86-64 answer for long strings in radixes other than 10 and powers of two. That is a choice of one of two behaviours of the same node version, and the corpus avoids the range.
- **Zero-cost exceptions.** Whether to move to Wasm's `try_table` and native unwinding once speed is measured, which needs the Wasm backend to emit `exn.*` and the collector to see frames it skips.
- **Case mapping** is to become CTK-JS-006's generated table when it merges.

The pull request is under review. While this report was written, the js-041 worktree held uncommitted review fixes, not part of baa5b07 or of the r2374 run: `++` and `--` applied to a string concatenated instead of adding (`GenericIncrement` now calls `ToNumber` first), an array-index key above 2^31 − 1 wrapped to a negative int32 in `ArrayIndexOf` (a key such as `'4294967294'` passed the bounds test on a string), `String.prototype.repeat` treated NaN and a count in (−1, 0) as errors, a new corpus program `coercions.js`, and the gate's expectation raised to 306 apps/js tests. Their outcome belongs to the next report.

## 15. What the next tickets build on

- **CTK-JS-004 (objects).** The object header (`JSReceiver.properties`, `JSObject.elements`), dictionary mode and its `NameDictionary`, `GetProperty`'s one-case-per-receiver structure (ready for a fast-mode case), the function `name`/`length` special case to replace with native accessors, the built-in table to extend (arrays, `Object.*`, `Math`), `new_object` to switch to fast mode, wrapper objects for sloppy primitive receivers, constructors written in JavaScript, and the console formatter's object case. Nine of the ten refusing ops of section 3.3 are its.
- **CTK-JS-005 (collector).** A heap of rtq classes whose sizes and tagged fields are generated; the root stack and `root_sp`/`root_limit`, which already hold every argument in flight; `pending_exception` as a tagged global; the image, which does not move but is written to; the cons string's in-place overwrite; the strong string table; `gc_interval` declared; an abort path that allocates nothing; and `VerifyString`/`VerifyDictionary` for its heap verifier.
- **CTK-JS-006 (regexp).** `Name` with a hash field (symbols are Names), the dictionary's identity-hash slot, the string builtins on which `split`, `replace` and `match` build, `try … catch` in rtq for iterator closing, and the case table to unify.
- **CTK-JS-007.** SFIs as the place for feedback vectors, `LoadGlobal` on a dictionary as the first candidate for an inline cache, and the uniform call as the baseline against which direct calls and inlining will be measured, once measuring is the goal.

The ticket's purpose was to remove the interpreter from the process. For 19 programs it is removed: they are single WASI commands that run on three engines and two machine architectures and print what node prints. The 45 functions still refused are refused by arrays, the object model and regular expressions, which are the next three tickets' work; the ladder's compiled columns will show, rung by rung, when that work makes real packages compile whole.

## Sources

- Repository: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`, worktree `compiler-toolkit-wt/js-041`, branch `ctk-js-003/strings-functions` at baa5b07.
- Ticket: `ttmp/2026/12/08/CTK-JS-003--apps-js-strings-and-functions-as-values-in-compiled-code-heap-strings-closures-contexts-host-output-exceptions/`: `design-doc/01-strings-functions-as-values-host-output-and-exceptions-in-compiled-code.md` (§13 the changes), `log/02-diary.md` (the build, Steps 1–8), `log/03-diary-numbers.md` (the helper), `log/01-diary-design.md` (the design), `scripts/01`–`04`.
- Code: `apps/js/src/whole.ts`, `engines.ts`, `image.ts`, `builtins.ts`, `numtables.ts`, `src/rtq/lib.ts` (`GLOBAL`, `callJS`, `argument`, the pending exception), `src/rtq/heap.ts` (the roots), `runtime/base.rtq`, `strings.rtq`, `strmethods.rtq`, `conversions.rtq`, `generic.rtq`, `values.rtq`, `objects.rtq`, `builtins.rtq`, `js.rtq`; `test/whole.test.ts`, `strings-builtins.test.ts`, `conversions.test.ts`, `rtq-classes.test.ts`.
- Outputs run for this report: `04-whole-coverage.ts`; `ir` of `counter.js` and `trycatch.js`; the whole program's tjs and mid of `next` and `rethrow` (a scratch script calling `compileWhole`); `run --whole` of `counter.js` (native), `trycatch.js` (mid, Wasm, native) and `closures.js` (Wasm); the parseInt simulation with node 22.23.5 on x86-64 and on bling; `gate status` of r2358 and r2374. Every other output quoted is from the diaries, as marked. The coverage script ran on the committed tree; the later runs ran while another agent's uncommitted review edits (section 14) were in the worktree. None of those edits touches the code quoted here, and each run printed node's output.
