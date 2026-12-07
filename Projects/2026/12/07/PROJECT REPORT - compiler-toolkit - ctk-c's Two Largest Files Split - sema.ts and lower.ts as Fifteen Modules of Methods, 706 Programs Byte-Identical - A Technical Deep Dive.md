---
title: "ctk-c's two largest files split: sema.ts and lower.ts as fifteen modules of methods, 706 programs byte-identical"
date: 2026-12-07
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
pr: https://github.com/go-go-golems/compiler-toolkit/pull/26
ticket: CTK-025
tags: [compiler-toolkit, ctk-c, refactoring, typescript, project-report]
status: pr-open
---

# ctk-c's two largest files split

**PR #26** (`ctk-025/split-sema-lower`, five commits on main ba6f512) splits ctk-c's semantic analysis, `apps/c/src/sema/sema.ts` (2,239 lines), and its lowering to mid, `apps/c/src/lower/lower.ts` (2,668 lines), into fifteen modules. Each module holds one concern and is at most 707 lines long.

**What the compiler produces is unchanged.** For 706 programs, three outputs are byte-identical before and after the split, including the same 36 refusals:
- mid at -O0;
- mid after the optimizer;
- the Wasm binary.

This report explains:
- why the split was deferred until now;
- the technique that lets a TypeScript class be spread over several files without changing a line of its methods;
- how "nothing moved but the code" was checked.

The previous report in this series is [[PROJECT REPORT - compiler-toolkit - Pass Instrumentation - Observe, Time, Verify and Bisect Any Pass Through One Hook, mid's Optimizer as Toolkit Passes and Provenance That Names Them - A Technical Deep Dive]].

## 1. The request, and why the split waited

The user's original request for CTK-025:

> "Clean up the README for the C compiler, it's quite a mess now, it should be a clean simple elegant introduction and overview to the program and its implementation. Also, go over apps/c/src and see if we can maybe organize things a bit more cleanly / elegantly as well. it's a bit confusing."

**What CTK-025's first part did:**
- rewrote the README;
- moved `apps/c/src` into one directory per stage of the pipeline: `front/`, `sema/`, `lower/`, `link/`, `run/`;
- took out the self-contained parts of the two large files: constant evaluation became `sema/const.ts`, and the typed-tree walker moved to `sema/tast.ts`.

**Why the rest was deferred.** Splitting the two classes, `Sema` and `FuncLower`, was planned but put off. Two ladder branches (CTK-023 and CTK-024) were editing the insides of `lower.ts` at the time. A split that moves every method would have turned each of their edits into a merge conflict.

Those branches merged, and so did CTK-027, which rewrote ctk-c's stages as toolkit passes. The user then asked: "can you start the splitting?"

## 2. The problem: one class, many concerns

**The two classes.** Semantic analysis is one walk over the syntax tree. It is written as one class, `Sema`, whose methods call each other through `this`: `expr` calls `convert`, `convert` calls `typeOf`, and a declaration's initializer calls `expr`. The lowering has the same shape, with two classes:
- `ProgramLower` lays out globals and builds the module;
- `FuncLower` lowers one function's statements and expressions into mid.

**Why this hurts readers.** A class in TypeScript is declared in one place, so every method of `Sema` lived in `sema.ts`. A reader looking for how `_Generic` is typed, or how a VLA is freed at the end of its scope, had a 2,000-line file to search.

**The constraint:** split the file without changing how the methods call each other. A rewrite into free functions taking a context argument would change every call site, about a thousand of them. Every one would then need review. The split's correctness would rest on that review rather than on a mechanical check.

## 3. The technique: objects of methods attached to the prototype

A method of a JavaScript class is a function on the class's prototype. Nothing requires that function to be defined inside the class body. The split uses that fact.

**Each module holds an object of methods.** Every method takes an explicit `this` parameter typed as the class:

```ts
// sema/stmt.ts
import type { Sema } from './sema.ts';

export const stmtMethods = {
  stmt(this: Sema, s: Stmt): TStmt {
    /* the method's body, unchanged */
  },
  // …
};
```

**The class's own file attaches them** and tells the type checker that the class has them:

```ts
// sema/sema.ts
type Methods<T> = { [K in keyof T]: OmitThisParameter<T[K]> };

export interface Sema extends Methods<typeof declMethods>, Methods<typeof stmtMethods>, /* … */ {}
export class Sema { /* state, run, scopes */ }
Object.assign(Sema.prototype, declMethods, initMethods, stmtMethods, exprMethods, builtinMethods);
```

**Why this works:**
- **TypeScript's declaration merging.** An `interface Sema` declared beside `class Sema` adds members to the class's type.
- **`Methods<T>`.** It removes each method's `this` parameter, so `this.stmt(s)` type-checks inside any module exactly as it did inside the class.
- **Run time.** `Object.assign` puts the functions on the prototype, where calls through `this` find them as before.

**No runtime import cycle.** A module of methods imports the class only as a type (`import type`), so the dependency is erased at compile time. Two kinds of edge remain at run time:
- the class's file imports each module of methods, to attach it;
- the modules import shared helpers.

Free helpers that several modules needed moved first, in a separate commit (05146bf), to the module where the thing they serve is defined:

| helper | new home | sits beside |
|---|---|---|
| `newSym` | `tast.ts` | `Sym` |
| `fnType`, `VOIDP` | `types.ts` | `ptr` and `arrayOf` |
| `SymMap`, `SymSet` | `link.ts` | `Program.canon` |

A check of value imports among `sema/`, `lower/` and `link/` finds no cycle.

**The one observable difference.** `Object.assign` makes the attached methods enumerable on the prototype, where methods declared in a class body are not. A `for … in` over a `Sema` would now list them. Nothing in ctk-c enumerates these objects; the PR states it for review.

## 4. The result

| `sema/` | lines | holds |
|---|--:|---|
| `sema.ts` | 165 | the class's state, `run`, scopes, `analyze`, and a map of the directory |
| `decl.ts` | 501 | declarations, and types from their syntax |
| `init.ts` | 335 | initializers, string literals, compound literals |
| `stmt.ts` | 215 | statements |
| `expr.ts` | 668 | expressions and their conversions |
| `builtins.ts` | 454 | GCC's builtins and the library functions they stand for |

| `lower/` | lines | holds |
|---|--:|---|
| `lower.ts` | 97 | the entry point, its options and result, the lowering's overview, a map |
| `layout.ts` | 52 | the memory layout's constants (data base, stack size, reserved globals, `jmp_buf` fields) |
| `program.ts` | 445 | `ProgramLower`: globals, data, the module |
| `function.ts` | 481 | `FuncLower`'s state and shared helpers |
| `memory.ts` | 192 | addresses, loads and stores |
| `expr.ts` | 707 | expressions, complex arithmetic included |
| `builtins.ts` | 199 | builtins |
| `stmt.ts` | 378 | statements and control flow |
| `sjlj.ts` | 248 | setjmp and longjmp |

**Headers.** Each file opens with a comment saying what it holds and how it connects. `sema.ts` and `lower.ts` each end their header with a map of their directory. The README's tree and `docs/internals.md` follow the new layout.

**Deviations from CTK-025's plan.** The plan's table was written before the split was attempted. Three deviations, each recorded in the design doc's "As done" section:
- **`lower/layout.ts` is new.** The plan kept the layout constants in `lower.ts`. But `lower.ts` imports `ProgramLower` in order to run it, and the method modules need the constants, so keeping them there would close a cycle through `lower.ts`.
- **Complex arithmetic (`cplx`) is in `expr.ts`, not `memory.ts`.** A complex value is stored as the address of its two parts, which argues for memory. But `cplx` lowers expression nodes, and a reader looks for arithmetic with the other arithmetic.
- **`function.ts` is 481 lines**, against the plan's estimate of 350. The class's state and its shared helpers take that much.

## 5. How "nothing changed" was checked

A refactor that moves 4,900 lines is reviewed by checking its result, not by reading its diff. Three checks were used.

**1. Every line of code is still there.**
- **The tools.** The split was done by a script (`03-split-class.ts`) from a plan per file that assigns each member to a module. A second script, `04-check-moved.ts`, verifies that every line of code of the old file appears in the new files as often as before. It first undoes the split's own edits: the `this:` parameter, the comma after a method, an added `export`.
- **The results:**
  - sema: 1,961 lines checked; only multi-line import continuations differ;
  - lower: 2,203 lines checked, 0 missing.
- **Why lines and regular expressions.** The repository's TypeScript is 7.0.2, which has no JavaScript API for parsing (`require('typescript').createSourceFile` is `undefined`). So the tools work on prettier-formatted lines.
- **Bugs found while building them:**
  - the outline at first ended a class at its first blank line;
  - a dry run dropped an import alias (`Block as TkBlock`);
  - a word-based import computation let two unused imports through, which `--noUnusedLocals` caught.

**2. The compiler's output is byte-identical.** CTK-025's first part had already written `scripts/01-output-snapshot.ts`, which compiles a sample of C programs and prints the sha256 of each program's three outputs.
- **The sample:**
  - apps/c's test programs, C library tests and setjmp tests;
  - apps/wasm's 13 benchmarks;
  - c-testsuite's 220 programs;
  - every fourth of GCC's torture execute tests.
- **The run:** on main and on the final tree, 4 shards each.
- **The diff:** empty. 706 programs, the same 36 refusals.

The snapshot also has a precondition: the C library's index must already exist on disk. A process that builds the index analyzes every library member in index order. It therefore numbers symbols differently from a process that analyzes members on demand, so mid's text would differ even though the Wasm does not.

**3. The gate.**
- `npm run gate -- affected --base ba6f512` selected what depends on apps/c: apps/c, apps/workbench and tools/bench, 32 suites on uu and bling, native engines only.
- It passed: `gate affected: PASS: 32 jobs on uu, bling, 82 records, 4079 passed, 59 skipped; 21 min 13 s`.
- apps/c's own tests passed 219/219 in both modes after each of the two splits.

**What was not run, and why:** neither Csmith nor timing. The generated code is identical by the snapshot, so neither could show a difference.

## 6. What remains

- **Old wording.** The word "codegen" survives in a few moved comments, from before the lowering targeted mid. `tast.ts` still has a field named `cg`. Method bodies were moved unchanged on purpose; both are listed under Deferred in the design doc.
- **A clean base for the next work.** CTK-025's tidy is complete with this PR. The next changes to ctk-c land in files named for what they change:
  - defining `__GNUC__`, which mostly touches `sema/builtins.ts` and the preprocessor;
  - DWARF line tables, which touch the lowering's source positions.

## Sources

- PR #26: https://github.com/go-go-golems/compiler-toolkit/pull/26
- Diary: `ttmp/2026/12/07/CTK-025--…/log/02-diary-the-sema-and-lower-split.md`
- Design doc: `ttmp/2026/12/07/CTK-025--…/design-doc/01-apps-c-layout-and-docs-what-goes-where-and-why.md`, "The follow-up split" and "As done"
- Scripts: `ttmp/2026/12/07/CTK-025--…/scripts/02-class-outline.ts`, `03-split-class.ts`, `04-check-moved.ts`, `01-output-snapshot.ts`
- Snapshot files: `various/02-snapshot-ba6f512.txt`, `various/02-snapshot-1b27196.txt`; gate record `various/gate-affected-1b27196.md`
