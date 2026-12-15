---
title: What a Common Lisp closure must retain
aliases:
  - Common Lisp lexical resolution and closure analysis
  - CTK-CL-010
tags:
  - article
  - compiler-toolkit
  - common-lisp
  - lexical-scope
  - closures
status: active
type: article
created: 2026-12-14
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# What a Common Lisp closure must retain

A function that returns another function can finish before the returned function performs its first read. The compiler must identify the variables needed by the returned function and preserve the relationship between reads and writes. Common Lisp adds two complications. A name can denote a dynamically selected variable, and a function can transfer control to an enclosing block. These dependencies require different treatment.

> [!summary]
> A binding identifies a declaration. Each invocation creates a fresh instance of that binding. A closure carries the instances it will need, including those needed to construct other closures. Dynamic variables are looked up at the time of access. A lexical control target has a lifetime that the runtime must check.

## A variable used after return

A **closure** is a function together with the part of its defining environment that it needs in order to run. A **lexical binding** is a declaration whose uses are determined by source nesting. In this function, the argument `n` belongs to the outer function and the assignment belongs to the inner function.

```lisp
(defun make-counter (n)
  (lambda (&optional (delta 1 provided))
    (setq n (+ n delta))
    (values n provided)))
```

Calling `(make-counter 4)` creates a closure. Suppose the first call to that closure omits the optional argument. The default expression supplies 1 and `provided` is false. The assignment changes the stored value to 5. The two results are 5 and NIL. Now call the same closure with 3. The read of `n` must see 5, so the results are 8 and T. This is the behavior the compiled representation must support.

Where should the compiler store `n`? A single entry shared by every call to `make-counter` would let one counter modify another. A fresh copy for each occurrence of `n` would let a read miss a preceding write. The invariant is that all references to a given instance of `n` must observe the same updates. A mutable cell allocated for each call to `make-counter` implements this invariant even when several closures from that invocation share the variable.

The CTK-CL-010 compiler records the requirement before choosing storage. Its intermediate representation, called **Core**, gives each declaration an integer identity within the compiled program. A binding record says which function owns the declaration, whether an assignment targets it and whether any nested function uses it. A captured binding is one needed outside its declaring function. A closure layout assigns a field to each required outer binding. A backend can inspect these facts before choosing a frame slot, a copied value or a reference to a cell.

## From source occurrences to binding identities

The implementation is in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/common-lisp/src/world/`. The reader produces an occurrence for each written part of a form. An occurrence has a source range and a value represented by a machine word. Symbols have identities in a particular Lisp world. Two references to one symbol can have different source ranges. Two references to one symbol can also denote different bindings.

```lisp
(let ((x 1))
  (let ((x 2) (y x))
    (values x y)))
```

The inner [`let`](https://www.lispworks.com/documentation/HyperSpec/Body/s_let_l.htm) evaluates both initializers in the outer environment. Its `y` initializer refers to the outer `x`. The body refers to the inner `x`. Changing the inner operator to `let*` makes each new binding visible to subsequent initializers. The two forms should produce `(2, 1)` and `(2, 2)` respectively. Looking up the spelling of `X` in the final scope would erase the distinction.

`resolve.ts` implements this decision when it compiles the initializer. It associates the original symbol with a new binding ID in a copied map. A parallel initializer uses the incoming map. A sequential initializer uses the extended map. By the time analysis starts, a lexical read contains an integer ID. No later stage has to reconstruct the spelling or scope that produced it.

```mermaid
flowchart TD
    O["Reader occurrence and world"] --> R["Resolve names in the current scope"]
    R --> B["Resolved Core with lexical IDs"]
    B --> A["Check visibility and value contexts"]
    A --> C["Core with captures and assignment facts"]
    C --> L["Inspect a closure layout"]
    C --> V["Select executable storage"]
    style C fill:#d9ecff,stroke:#396085,color:#13283c
```

The resolver tracks four kinds of lookup. Variables and functions occupy independent namespaces. Blocks and tags supply destinations for control transfers. For example, in `(let ((f 9)) (flet ((f () f)) (values f (f) #'f)))` the first result is the variable, the second is the result of calling the local function and the third is the function itself. The body of the local function reads the outer variable, so the function captures a binding that happens to have its own name.

The scope rules also distinguish [`flet` and `labels`](https://www.lispworks.com/documentation/HyperSpec/Body/s_flet_.htm). For `flet`, resolve function definitions in the incoming function environment. For `labels`, first declare all the functions. Each definition can then refer to the others. In the executable program a pair of mutually recursive functions must be able to refer to one another before the group is complete. Core marks this binding group as recursive so the backend can allocate the locations first.

## Why a closure with no direct reads can need a field

The example below isolates the dependency calculation. The last function reads `a`. The middle function creates that function and performs no reads of its own. When the middle function runs, the first invocation may already have returned. The middle function must retain `a` long enough to pass it to the innermost closure.

```lisp
(lambda (a b c)
  (lambda ()
    (lambda () a)))
```

In `analyze.ts` the compiler visits each function with the declarations currently visible. A stack records declarations in order. A set indexed by binding ID supports membership checks. On entry to a lexical scope, save the stack height. On exit, remove every declaration pushed since that height. Unique declaration IDs allow this removal even when one variable shadows another.

The following pseudocode describes the operation that links functions. A use can originate in a read, an assignment, a control transfer or the capture list of a nested function.

```text
use(binding, function):
    require binding is visible
    if binding.owner differs from function
        add binding.id to function.captures
        record that binding is captured

construct(child, parent):
    analyze child in the visible scope
    for each id in child.captures
        use(binding[id], parent)
```

For the example, the innermost function requests `a`. The middle function receives the same request because it constructs that closure. The outer function owns `a`, so propagation stops there. Each capture set is sorted before storage. Reversing the order of independent reads leaves the assignment of fields to binding IDs unchanged.

The toolkit stage graph permits this measurement without executing any Lisp function. The following code uses the exports from `apps/common-lisp/src/index.ts`.

```ts
import { World, reader, formCompiler } from '@go-go-golems/ctk-common-lisp'

const world = new World()
const input = reader(world, '(lambda (a b c) (lambda () (lambda () a)))')
try {
  const graph = formCompiler(world, input.read()!)
    .node('layout', ['core'], p => p.lambdas.map(f => f.captures.length))
  const stages = graph.stages().describe()
  const fields = graph.get('layout')
} finally {
  input.close()
}
```

The stage descriptions are available before resolution. Requesting `layout` runs its dependencies and produces the vector verified in `test/world-compiler.test.ts`.

| Function index | Function | Number of captures |
|---|---|---|
| 0 | Synthetic entry that constructs the outer function | 0 |
| 1 | Declares `a`, `b` and `c` | 0 |
| 2 | Creates the innermost closure | 1 |
| 3 | Reads `a` | 1 |

The `fields` array contains only counts. The example releases the input after obtaining those counts. Code retaining heap constants must register their roots before closing the reader or advancing it to another form. A JavaScript reference to a word does not tell the Lisp collector that a value remains live. Similarly, resolution uses the current world's declarations. The stage graph cannot infer external changes to a mutable world. Construct a fresh graph after executing a new declaration.

## Defaults and dynamically bound variables

An [ordinary parameter list](https://www.lispworks.com/documentation/HyperSpec/Body/03_da.htm) expresses a sequence of bindings. For `(lambda (x &optional (y x)) y)` the default for `y` can read the previously established `x`. For `(let ((x 4)) (lambda (&optional (x x)) x))` the default uses the outer `x`. Its own parameter is still absent when the default runs. The compiler records the default as an expression and adds the new parameter to the environment afterward.

This ordering affects storage. Consider `(lambda (x &optional (y (lambda () (setq x 1)))) y)`. There is no read of `x` anywhere. A function created in the default can still change it. The compiler must visit defaults as well as bodies and count an assignment target as a use. Otherwise a closure created when the argument is absent has nowhere to perform the write.

A **special variable** is looked up through the current dynamic bindings of its symbol. A local special declaration changes both the binding operation and subsequent access. In the following code the runtime must install a dynamic binding for `x` before evaluating the default for `y`.

```lisp
(lambda (x &optional (y x))
  (declare (special x))
  (setq x y))
```

Core retains the parameter ID so the function can install the binding. The default reads `global(name)` and the assignment uses the symbol word as its target. Neither operation requires a captured lexical field. A lexical closure created in this region consults the dynamic environment when it runs. Retaining the value in force when the closure was created would change its behavior.

## Nonlocal control and multiple results

A lexical target can itself be captured. In `(block done (flet ((finish () (return-from done (values 1 2)))) (finish)))` the local function transfers to a block outside its own definition. Resolution selects a static binding ID. Each execution of that block establishes a distinct live destination. The runtime must check that the destination still exists when the transfer occurs. A closure can survive a block's exit even though the destination cannot.

A different rule applies to `catch` and `throw`. The destination is found by comparing the evaluated tag with dynamically active handlers. The resolver records expressions for the tags and leaves the search to the runtime. A cleanup introduced by `unwind-protect` can run during either kind of transfer.

To preserve multiple results, each expression has a value context. An ordinary operand consumes one result, substituting NIL if there are none. A `multiple-value-call` consumes every result from each producer. Earlier forms in a sequence run for their effects. The payload of a transfer must keep all results even when the transfer appears in such a discarded position. These distinctions are recorded by `one`, `all` and `discard` in `core.ts`.

## What the measurements establish

The experiment compares a closure capturing the full enclosing parameter list with one retaining precisely the used IDs. The baseline is the number of enclosing parameters. The experiment measures the compiled layout of the selective implementation. No second VM or allocation benchmark is involved.

| Enclosing parameters | Inner expression | Full parameter count | Selected fields |
|---|---|---|---|
| `a b c` | `(values a)` | 3 | 1 |
| `a b c` | `(values a b c)` | 3 | 3 |

The sparse case omits two fields. The dense case saves none. A separate test enumerates all eight subsets of three variables, reverses use order and checks both the innermost and intermediate capture lists. Three variables permit an unreferenced middle position between two referenced ones. The test therefore distinguishes a precise set from a contiguous range. The measurements do not establish a speedup or a reduction in total heap use.

The verifier reruns the same traversal on an existing plan and compares the derived facts with its stored facts. Tests remove a required capture, clear an assignment flag, redirect an initializer to an invisible binding, alter a multiple-value argument's demand and move a jump beyond the legal exit index. For a body with N statements the legal destinations are 0 through N, where N denotes normal completion. Each modification must be diagnosed. Reusing the analysis detects stale metadata. The separately specified expected capture sets are necessary to detect a mistake in the analysis algorithm itself.

The local x64 Gate verdict on tree `d2a98278b0b16e4d` passed all 21 scheduled items in 18 seconds. Both checks modes passed 157 Common Lisp workspace tests, including the 18 semantic compiler tests. Typechecking passed. This was a narrowed test of the frontend integration. Execution across garbage collection and redefinition belongs to the VM integration tests. The compiler accepts ordinary functions, direct source rewrites and control forms. In particular, unexpanded quasiquote syntax still requires an expansion stage.

## Reading and extending the implementation

The repository root is `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. Commit `7119220` introduces the resolver and analyzer. Commit `888e1eb` adds the semantic fixtures and the unexpanded syntax diagnostic. The design guide and Gate logs are under `ttmp/2026/12/14/CTK-CL-010--common-lisp-semantic-compiler/`.

- Start with `apps/common-lisp/src/world/core.ts` to see the distinction between a binding ID, a function ID and a symbol word.
- Follow a declaration through `resolve.ts` and then through `analyze.ts`. A change to scope must agree in both traversals.
- Read `apps/common-lisp/test/world-compiler.test.ts` before changing capture layout. The fixtures separate lexical visibility, result demand and representation checks.

The next backend decision is how to represent the instances identified by these plans. An immutable field can hold a value directly. A writable binding shared by several closures needs a shared location. A captured control destination needs a lifetime check. Keeping the three cases distinct lets a backend change storage policy while preserving the language's observable behavior.
