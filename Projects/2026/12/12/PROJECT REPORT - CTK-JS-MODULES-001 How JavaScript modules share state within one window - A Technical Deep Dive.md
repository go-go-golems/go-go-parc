---
title: "CTK-JS-MODULES-001 – How JavaScript modules share state within one window"
aliases: ["CTK-JS-MODULES-001 report"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-async-await
tickets: [CTK-JS-MODULES-001]
tags: [project, compiler-toolkit, javascript, patchos]
---

# How JavaScript modules share state within one window

Suppose two windows open the same JavaScript application. In one window a button increments an exported counter. A rendering function imported from another file should see the new value. A component loaded later with `import()` should see it too. The other window should still show zero. These three observations identify the unit that owns mutable state in the CTK browser runtime.

> [!summary]
> A package contains compiled code and linkage records. A `ModuleSession` creates the actual bindings and namespace objects. Several paths through one session can resolve to the same binding. A second session creates a new set of bindings from the same package.

## An experiment with two files

The browser entry exports `compileModules(entry, sources)` and `ModuleSession`. The input is a finite map of filenames to JavaScript sources. A host that accepts JSX transforms each source before calling the compiler. This example uses ordinary JavaScript throughout.

```js
const pkg = compileModules("a.js", {
  "a.js": 'import {n,inc} from "./b.js"; export {inc}; export const read = () => n; export const lazy = () => import("./b.js")',
  "b.js": 'export let n=0; export function inc(){n++}'
})
const a = new ModuleSession(pkg).run()
const b = new ModuleSession(pkg).run()
console.log(a.read())
a.inc()
const ns = await a.lazy()
console.log(a.read(), ns.n, ns === await a.lazy(), b.read())
```

The output from the browser entry running under Node was

```text
0
1 1 true 0
```

A **binding** associates a name with a place from which the current value can be read. If the linker had copied the number zero into `a.js` when it evaluated the import, `a.read()` would still return zero. The first two ones show two access paths to the same binding. The boolean establishes a stronger result for namespace objects. The same session returned the identical object on both requests.

## What the compiler can send to a browser

`src/modules.ts` parses each file with Acorn's module grammar. The compiler separates statements that describe relationships between files from statements that compute values. A named import contributes a source specifier, a remote name and a local name. A declaration such as `export let n = 0` contributes an export record and a variable declaration to execute. A side-effect import contributes a dependency even when it introduces no local name.

Each file has its own source offsets. Two files can both declare a function called `read` at the same character position. CTK prefixes function identifiers, addresses, keys and closure references with the filename. A debugger can find the matching file through `BytecodeFunction.file` and then consult the function's positions. The observed load instructions for the example were

```text
a.js:read 0 LdaModuleVariable [1], [0]
a.js:lazy 0 LdaModuleVariable [0], [0]
```

The first operand selects the file's binding slot. Slot zero supplies a dynamic import function bound to the importing file. Slot one is `n`. The second operand is reserved at depth zero. Translation produces an `ign` operation called `module_get`. It looks up a getter in the runtime table for that file and invokes it. Local variables that shadow an import continue through ordinary lexical resolution.

The package consists of records, maps and bytecode, all representable by structured cloning. The test explicitly clones it before constructing each session. Functions that access host state enter separately through the session's `globals` and `libraries` options. Supplying `libraries: {react: React}` lets the loader resolve a bare specifier against that host-provided object. Relative imports are resolved from the importing file's directory. Walking above the package root fails in the loader.

## Why linking needs an execution boundary

Consider a cycle. Module A imports a value from B. Evaluating B calls a function declared by A. That call must be possible before the first statement in A has executed. Now change B to read a lexical variable initialized by A's first statement. The read must report access before initialization. A single flag recording whether A has started cannot express both answers.

CTK already implements the two mechanisms required here. At the beginning of a function it creates hoisted function closures and initializes lexical slots with a distinguished value called the hole. A checked read of a slot still containing the hole raises a reference error. A closure can retain access to that slot after the surrounding function has suspended.

The compiler represents the module root as a generator and inserts a yield of getter closures before the original statements. The following pseudocode describes the arrangement for B.

```text
create lexical slot n with the hole
create inc with access to the same lexical context
yield [getter for n, getter for inc]
initialize n with 0
finish the module
```

The first advance obtains the getters. The second performs the body. The host can therefore create all module environments, resolve every import and construct namespaces while the application statements are still pending. This uses the generator implementation described in [[PROJECT REPORT - CTK-JS-GENERATORS-001 What happens when a generator returns during yield - A Technical Deep Dive]].

```mermaid
flowchart TD
  P[Cloned package] --> V[Check file and function references]
  V --> H[Hoist declarations and obtain getters]
  H --> L[Resolve imports and freeze namespaces]
  L --> A[Start entry A]
  A --> B[Evaluate dependency B]
  B -->|cycle| R[Read an existing A binding]
  R --> B
  B -->|complete| C[Execute statements in A]
  C --> D[Return entry namespace]
```

## Resolving an exported name

A cell in this implementation is a getter with stable identity. A named re-export follows its target. A namespace re-export returns the target's namespace. Star exports require a search. A module can receive the same name through more than one dependency.

| Origins of a name | Result |
| --- | --- |
| An explicit declaration or re-export | Follow that binding directly. |
| Two star paths to one original binding | Both return the same getter. |
| Two star paths to separate variables containing 1 | The name is ambiguous, even though the numbers compare equal. |
| A default export reachable only through a star | Star resolution excludes it. |

Resolution tracks visited file and name pairs to terminate cycles. Namespace construction skips ambiguous star names. Explicitly importing an ambiguous name fails during linking. The table also explains why invoking the getter to compare values would be incorrect. Reading it could encounter the lexical hole before any body had a chance to run.

## Evaluation and limits

The session marks a module as running before descending through its dependencies. A cycle can therefore reach its allocated namespace without starting the same body twice. A completed module supplies its namespace on later requests. A failed evaluation retains the thrown value. Dynamic import resolves its argument in the original file's context and returns a promise. The underlying module bodies run synchronously, so concurrent requests can share the result.

There is a cost to this implementation. The constructor instantiates and links the supplied package, including modules whose statements will execute only on demand. The lazy-loading test records side effects from the requested file. It observed zero executions before the first request and one after two requests. This measures body evaluation. It says nothing about reduced bundle size or network traffic.

The input boundary is a closed, trusted source package with explicitly supplied libraries. Linkage checks do not isolate hostile JavaScript from capabilities available in its host realm. Top-level await would require tracking asynchronous dependencies and cycle completion. The current application pattern puts asynchronous work in exported functions. Those functions can already await both service results and dynamic imports.

## Reproducing the study

The implementation checkpoint is `7ba8cac` in `compiler-toolkit` on the local branch `ctk-js-async-001/async-await`. The ticket's design, host observations and diary are under `ttmp/2026/12/12/CTK-JS-MODULES-001--es-modules-and-dynamic-import`. Paths in this article refer to `apps/js`. Run the focused examples from that directory with installed workspace dependencies.

```sh
node --conditions=ctk-source --test test/language.test.ts
TK_CHECKS=1 node --conditions=ctk-source --test test/language.test.ts
```

These tests exercise the source compiler and host interpreter exposed through `@go-go-golems/ctk-js/browser`. The measurements describe this worktree. Deploying the compiler in a PatchOS window requires updating the consumer separately.

## Related chapters

- [[PROJECT REPORT - CTK-JS-GENERATORS-001 What happens when a generator returns during yield - A Technical Deep Dive|What happens when a generator returns during yield]]
- [[PROJECT REPORT - CTK-JS-CLASSES-001 Compiling JavaScript classes that React can construct - A Technical Deep Dive|Compiling JavaScript classes that React can construct]]
