---
title: "CTK-JS-020: QuickJS and the First Futamura Projection - A JavaScript Compiler from an Interpreter"
aliases:
  - CTK-JS-020 QuickJS Futamura
  - Specialized QuickJS
tags:
  - project
  - compiler
  - javascript
  - quickjs
  - partial-evaluation
status: active
type: project
created: 2026-12-12
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# CTK-JS-020: QuickJS and the First Futamura Projection

This report explains how compiler-toolkit turned QuickJS, an interpreter, into a JavaScript compiler without writing a JavaScript compiler, and what the result is worth. The method is the first Futamura projection: specialize the interpreter on one program's bytecode, and what remains is that program, compiled.

> [!summary]
> - It works. All 55 corpus programs QuickJS can compile print the same specialized as interpreted, and 420 of their 532 functions (79 %) are compiled.
> - The gain is the interpreter's overhead and no more: 1.2 to 3.4 times fewer instructions than interpreted QuickJS. apps/js's own compiler needs 3 to 41 times fewer still.
> - The remaining cost is in QuickJS's values: type tests, reference counts and runtime calls. The bytecode does not decide those, so specializing on it cannot remove them.

## The idea

An interpreter takes two inputs: a program and the data the program works on. When the program is known in advance, every step that depends only on the program can be done in advance: which instruction comes next, what its operands are, how deep the operand stack is. The steps that remain work on the data. Together they are a compiled version of the program.

Take this function:

```js
function sum(n) { let s = 0; for (let i = 0; i < n; i++) s += i; return s; }
```

QuickJS compiles its loop to 13 bytecode instructions, starting with `get_loc_check 1` (push `i`), `get_arg0` (push `n`), `lt` (compare) and `if_false8` (leave the loop). Interpreted, one turn costs about 495 machine instructions, and most of them fetch, decode, dispatch, and move values through memory. Specialized, the same turn costs about 194.

The 194 are the instructive part. The bytecode says *add*. It does not say *add two integers*, so the specialized code still tests both tags on every turn. The projection can only compute what its constant input decides.

## How a program is built

```mermaid
flowchart TD
  JS[program.js] -->|QuickJS's own compiler, at build time| BC[bytecode]
  BC --> IMG[an image and a stub per function, as C]
  QJS[QuickJS's C sources, patched] --> CTKC[ctk-c]
  IMG --> CTKC
  CTKC --> MID[mid: SSA form]
  MID -->|specializeMid| SPEC[stubs replaced by specialized code]
  SPEC --> NAT[native program: interpreter plus compiled functions]
```

**The image** holds a function's bytecode and the few header facts the interpreter reads, as constant C data. **The stub** calls the interpreter with that image as an extra argument:

```c
static JSValue qjs_stub_1(ctx, func_obj, this_obj, new_target, argc, argv, flags)
{
    return js_call_bytecode(ctx, func_obj, this_obj, new_target, argc, argv, flags, &qjs_img_1);
}
```

`specializeMid`, the pass from CTK-045, replaces that one call with specialized code. The stub is then the compiled function.

Three annotations in the interpreter make this possible:

| Annotation | What it tells the specializer | What disappears |
|---|---|---|
| `ctk_assume_constant(code, length)` | these bytes never change | fetching and decoding |
| `ctk_assume_private(local_buf, size)` | only this call reaches the locals and the operand stack | pushes and pops through memory |
| `ctk_specialize_on(pc)` | copy the code that follows once per program counter | the dispatch |

### Why running the compiled code is safe

At start-up, the program reads its bytecode and creates function objects as usual. For each one, `ctk_bind` looks for a stub by a hash of the bytecode, then compares every byte and header field. Only an exact match gets the compiled code. A function made by `eval` finds no match and is interpreted, so every QuickJS feature keeps working even where the compiler has no support.

## What QuickJS demanded of the specializer

CTK-045 built the pass on two toy interpreters of eight opcodes. QuickJS uses C idioms they did not have. When the pass does not understand something it refuses: the stub keeps calling the interpreter and the report says why. No specialized program printed a wrong result during the work. Every problem was a refusal or a failed build.

| What QuickJS does | What went wrong | The change |
|---|---|---|
| Boxes doubles through a union | a value stored as `f64` was read as `i64` | the same bits are reinterpreted |
| Compares stack pointers | an address reached a comparison | addresses in one region compare by offset |
| Frees locals in a loop over an address | copies were joined and the address was lost | states with different addresses are never joined |
| Frees a call's arguments by index | the same, for a counter | a refused call is tried again with more copies |
| Lets a runtime function write above the stack's top | the slot's content was unknown | the word at a passed address is read back |
| Has helpers with locals of their own | each copy entered its own stack frame | one frame around the whole specialization |

A small interpreter with these idioms, `apps/c/test/specialize/boxed.c`, now tests all but the last. The corpus covers that one.

## Results

### Coverage

| Why a function stayed interpreted | Functions |
|---|---:|
| `catch` or `finally` | 35 |
| Other opcodes outside the subset: iteration, classes, spread, `arguments`, regexps | 32 |
| More than 20,000 blocks of specialized code | 23 |
| A closure captures one of its locals | 22 |
| **Total, of 532** | **112** |

These count functions, not how often they run. That matters for `nbody`: its two hot functions hit the block limit, so the kernel gains almost nothing.

### Instruction counts

Whole process, x86-64, callgrind. *ours-pgo* is apps/js's native build with a profile.

| Program | Interpreted | Specialized | Fewer by | apps/js ours-pgo |
|---|---:|---:|---:|---:|
| `sum` | 497.7 M | 196.8 M | 2.5× | not measured |
| `loop` | 1,266.8 M | 375.7 M | 3.4× | 18.7 M |
| `gcd` | 124.0 M | 47.6 M | 2.6× | 5.6 M |
| `fib` | 263.5 M | 150.9 M | 1.7× | 8.6 M |
| `strbuild` | 142.8 M | 104.9 M | 1.4× | 36.7 M |
| `props` | 502.2 M | 390.8 M | 1.3× | 9.6 M |
| `nbody` | 365.1 M | 317.3 M | 1.2× | 34.3 M |

The more of a program's work happens inside QuickJS's runtime, the less it gains. Integer loops are mostly dispatch. `props` and `strbuild` spend their time in property reads, allocation and string operations, which are the same functions either way.

Nothing was timed, against node or anything else. From separate measurements, the ticket's report estimates specialized QuickJS is several times slower than node on `loop`, `fib` and `gcd`.

### Conformance

Interpreted, QuickJS built by ctk-c passes 17,994 of 18,229 test262 language tests. All 235 failures also fail in a gcc build of the same sources, so ctk-c adds none. apps/js's interpreter passed 9,688 of the same tests. **Specialized code has not been run on test262.**

### Cost

A small program adds 23 to 200 KB to QuickJS's 1.39 MB, because each copy of an opcode carries its slow paths. A build takes 20 to 35 seconds, since it recompiles all of QuickJS.

## What this route is good for

The two JavaScript compilers in the toolkit start from opposite ends. apps/js starts from observed types and gives fast code for the language it covers. apps/qjs starts from complete semantics and gives correct code for nearly everything, with the cost of generic values. The projection removed the interpreter. It did not add knowledge about the program's data, and that is where apps/js gets its speed.

The experiment that would show how far this route can go is carrying type facts across opcodes. After an `add` of two integers, the result's tag is known on that path, so later tests of it and its `JS_FreeValue` call could go.

## Status and open questions

Merged to main in PR #83 on 2026-12-12, together with six other tickets' work. The full integration run (r4567) was still running when this was written, so there is no final verdict here yet.

- Does specialized code pass test262? The corpus is 55 small programs, and test262 would test the pass far harder.
- Does it work on AArch64? Nothing had run there before the integration run.
- How much do type facts recover?
- Can slow paths be shared out of line? That would shrink the code and bring `nbody`'s hot functions under the block limit.
- Can stubs be compiled alone and linked to a prebuilt QuickJS? Builds would then take seconds.

## Where things are

- **Workspace:** `apps/qjs`. `src/images.ts` writes images and stubs, `src/build.ts` builds programs, `quickjs/ctk-qjs.patch` is the change to QuickJS.
- **The pass:** `packages/mid/src/spec/specialize.ts`.
- **Ticket:** `ttmp/2026/12/11/CTK-JS-020--…`, with the intern guide (`design-doc/01`), the implementation report (`design-doc/02`) and the build diary (`log/03`).
- **Try it**, from `apps/qjs`: `npm run qjs -- build prog.js --engine spec`, then `npm run qjs -- run prog.js --engine spec --stats`.

## Related notes

- [[PROJECT REPORT - CTK-045 Interpreter Specialization in mid - Design and Starting Point - A Technical Deep Dive]]
- [[PROJECT REPORT - CTK-045 Interpreter Specialization in mid - The Spike, Facts on SSA Values and the QuickJS Assessment - A Technical Deep Dive]]
- [[PROJECT REPORT - CTK-JS-019 Our Own Front End and a test262 Baseline - A Technical Deep Dive]]
