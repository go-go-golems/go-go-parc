---
title: "Lowering Scheme closures and tail transfers into Mid"
aliases: ["CTK-SCHEME-002 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-SCHEME-002]
tags: [project, compiler-toolkit, scheme, closures, compiler]
status: complete
---

# Lowering Scheme closures and tail transfers into Mid

Two closures created in one lexical scope can share a variable. If either closure mutates that variable, the next read through the other closure must observe the change. This requirement connects name resolution, closure conversion and memory layout. The first Scheme workspace demonstrates that connection in running code and measures the cost of its current allocation strategy.

## What the milestone implements

The private application compiles closed, single-file Scheme programs with a final integer or Boolean expression through public CTK packages. It follows [the Scheme study](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-001--research-a-scheme-frontend-for-compiler-toolkit/design-doc/01-compiling-scheme-with-the-compiler-toolkit.md) and [R7RS small expressions](https://standards.scheme.org/corrected-r7rs/r7rs-Z-H-6.html) for binding and evaluation. Code is private to `apps/scheme`. No changes to a shared calling convention or target are needed.

The input uses proper lists, line comments, identifiers, decimal signed 32-bit exact integers and Booleans. The subset includes named procedure and variable definitions, fixed arity procedures, sequencing, lexical mutation, ordinary and named `let`, `let*`, `letrec*`, branching and arithmetic. The reference environment supplies the selected base library. A small positional `syntax-rules` subset illustrates hygienic expansion. The expander resolves use-site names and definition-site references separately. A local `+` must override the addition primitive in user code without changing its meaning inside a macro defined outside the binding.

A **closure** keeps a procedure's code identity and the bindings it needs from its defining environment. A **tail call** returns its answer directly to the calling procedure's own caller. These two rules interact when the called procedure is computed at runtime. CTK's shared intermediate representation, Mid, lets the compiler carry a new closure and argument vector along an ordinary control edge while preserving a non-tail caller's pending work. Seven programs exercised this representation. Every result matched Guile in Mid, WebAssembly and native x64 execution.

## Decisions

**Control.** A single Mid dispatch function has a typed block parameter for the closure, argument count and each argument up to the largest declared procedure arity. A switch on closure code selects a procedure body. Tail applications transfer directly to the dispatch header, whereas non-tail applications call the dispatch function and use its result. This extends the study's local group to all closures in a closed program. The simplest alternative, direct recursive application, consumes a native or interpreter frame per tail call. An explicit heap continuation dispatcher would also support resumption, but this milestone has no capture of control.

**Storage.** Resolve names before lowering. Keep immutable local values in static single assignment (SSA) form. Copy free values into closures and store recursive or mutated bindings in shared locations. A nested lambda may need to relay a cell to its own children even if it never reads that cell. Represent a source integer, Boolean or closure by a tagged `i64`. Use linear memory for captured fields and mutable cells, with storage reclaimed as a unit at the end of an invocation. The lifetime is enough for escaping procedures inside a closed program. Repeated dynamic allocation still grows retained memory and requires a tracing collector for long-running programs.

**Evidence.** Check behavior against independent Guile execution on the example sources. Include the nested-caller counterexample from the previous ticket, a repeated tail transfer, lexical shadowing, shared state between sibling closures and a macro capture test. Verify both Mid SSA and Mid types. Test outputs on compiled artifacts. Do not gate graph text or machine code identity.

## Implementation report

### Read one program all the way to a result

The implementation at `01b769b` compiles seven example sources. The compiler evaluates the verified Mid artifact, emits a Wasm binary or supplies a Mid program to the native backend. The [workspace manual](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/README.md) gives the complete supported grammar and command syntax. There is one language implementation. The three execution paths consume the same lowering.

Consider [mutual recursion](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/examples/01-mutual.scm). This is the research counterexample with an explicit library declaration and a final call. It no longer requires the Racket reader, a hard-coded group of known procedure names or a host-generated argument vector.

```scheme
(import (scheme base))
(define (left n a b)
  (if (= n 0) (+ a b) (right (- n 1) b (+ a 1))))
(define (right n a b)
  (if (= n 0) (- b a) (left (- n 1) b (+ a 2))))
(define (answer n)
  (+ 100 (left n 5 2)))
(answer 65537)
```

Each pair of tail transfers transforms `(n,a,b)` into `(n−2,a+1,b+2)`. After 32,768 pairs the program enters `left` with `(1,32773,65538)`. The remaining transfer enters `right` with `(0,65538,32774)`. Its subtraction gives −32,764. A return to the pending addition must produce −32,664. Losing that final addition was the original native compiler defect. This implementation gets the expected result on all three engines.

[`compile`](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/src/index.ts) retains three representations to inspect during a debugging session. The located forms record the source spelling and file position. The resolved core gives each variable an identity, a storage decision and a scope owner. The Mid module contains the actual control flow and memory operations.

```text
source
  read         → forms with file, line and column
  expand       → main expression, procedure bodies and resolved bindings
  lower        → Mid functions alloc, apply and main
  verify       → toolkit SSA check and Mid type check
  execute      → Mid interpreter, Node WebAssembly or CTK native host
```

Each view corresponds to retained compiler data. `snapshots()` calls the workbench's `printFunction` on each Mid function, preserving the source location attached through `b.loc`. The command-line and programmatic interfaces are the entry points in this milestone.

### Which binding did the compiler resolve?

[`read`](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/src/reader.ts) uses an explicit stack of open lists, preserving the location of each opening parenthesis and atom. [`expand`](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/src/expand.ts) interprets the first identifier of a list in a lexical environment. Entries distinguish keyword, primitive, macro and variable bindings. For example, a local binding of `if` to `+` makes `(if 40 2)` an ordinary two-argument application returning 42. A parser that decided a form's meaning solely from the first token would lose this distinction.

The [hygiene example](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/examples/03-hygiene.scm) introduces two independent opportunities for capture.

```scheme
(define-syntax add-one
  (syntax-rules ()
    ((_ operand) (let ((tmp 1)) (+ tmp operand)))))
(let ((tmp 41) (+ -)) (add-one tmp))
```

For one flat positional template the implementation needs much less machinery than the general scope-set expander in the study. It assigns a fresh lexical key to introduced identifiers per invocation. When resolving a template identifier, an introduced binder with that key takes precedence. Otherwise the expander looks up the binding recorded from the transformer's defining scope. Actual operands keep their original keys. In the [saved resolved form](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/sources/hygiene.json) the two reads of `tmp` use IDs 4 and 0. The operator is primitive addition despite the caller's variable named `+`, ID 3, holding a procedure for subtraction. Evaluating `1+41` yields 42.

This design is deliberately limited to macros over expressions and fixed positional arguments. An empty literal list and a single non-repeating pattern make simple substitution of matched syntax sufficient. Nested ellipses need a structure for repeated matches. Macros that introduce new definitions into an enclosing body need a more general treatment of definition contexts. Neither behavior is inferred from this example.

### Why a closure sometimes captures an address

An assignment updates a location, and all observers of that location must see the same value. The [shared-counter source](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/examples/04-shared.scm) returns a procedure selecting one of two sibling closures. One increments `n`. The other reads it. A fresh call to the enclosing factory creates a distinct location even though the same lexical binding is being executed again.

The [captured environments](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/sources/shared.json) show the following compile-time layout. A free binding is one declared outside the procedure that needs it. A cell is an addressable word containing the current value.

| Procedure ID | Role | Captured fields |
|---:|---|---|
| 0 | Factory | None |
| 1 | Increment | Cell for `n`, binding 1 |
| 2 | Read | Cell for `n`, binding 1 |
| 3 | Select operation | Closure values `increment` and `current`, bindings 2 and 3 |

The factory's parameter is marked as a cell because the increment closure assigns to it. The factory allocates that cell once per activation. Both sibling closures copy its address. The selector then captures the two closures as immutable values. After two updates, reading the first factory's cell yields 12 and reading the second yields 10. The difference is 2. Capturing a copy of the original integer or sharing one cell across all factory calls would yield 0.

The resolver propagates a free binding through every intervening procedure up to its owner. This covers a procedure that merely creates another closure. Its own generated code must be able to fill the nested closure's fields. Resolving all uses before lowering also ensures an assignment encountered late in the source changes the storage used by earlier references.

### A single application convention

In [`lower`](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/src/lower.ts), the function `apply` accepts a tagged closure value, a raw argument count and tagged argument words. The count of argument words is the largest fixed arity declared in the closed program. Shorter calls pad unused positions with zero. The supplied count is checked against the closure header before any body can read the parameters. This makes distinct arities share a single typed Mid control edge. The cost is extra operands at narrow calls in programs with a wide procedure.

At the dispatch header, `%5` is the current closure and `%6` is the supplied count. Removing the reference tag gives the address `%17`. The first word contains a 32-bit code ID and a 32-bit arity. Captured fields begin at offset eight. These are selected lines from the [emitted Mid](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/sources/mutual.mid).

```text
%18 = i32.load %17 offset=4 align=4
%19 = i32.eq %6, %18
…
%21 = i32.load %17 align=4
switch %21 [0 -> proc0_5(), 1 -> proc1_6(), 2 -> proc2_7()], invalid2()
…
jump dispatch1(%62, %103, %82, %9, %102)
…
jump dispatch1(%144, %185, %164, %9, %184)
```

Each jump passes the next procedure, the count and the entire new argument tuple together. The two recursive edges do not create additional native or JavaScript activations. The `left` call inside `answer` has a pending consumer. It returns into the same block sequence that evaluates the addition.

```text
%187 = i64.const 400
…
%193 = call apply(%189, %192, %7, %190, %191)
…
%199 = i64.shr_s %187, %198
%205 = i64.shr_s %193, %204
%206 = i64.add %199, %205
```

The constant 400 is the tagged encoding of 100. An application of a user procedure in a procedure's tail position transfers to the dispatch label. A source call in an operand preserves the caller through `call apply`. The compiler passes a result destination through the chosen arms of `if`, the body of a binding form and the last expression of `begin`. This structural rule handles computed procedure values too. It avoids relying on an optimizer to prove mutual recursion, as required by [R7RS tail contexts](https://standards.scheme.org/corrected-r7rs/r7rs-Z-H-5.html).

A jump to a shared header handles every callee in this closed program, so separate Mid tail instructions are unnecessary. For a large library split across compilation units, the per-program switch and maximum arity become costs worth measuring against a procedure table. Capturing a continuation would require a persistent representation for the pending addition. The current non-tail activation only lives until its ordinary return.

### Numeric and allocation invariants

An integer is shifted left by two bits. A closure has low tag 1. A cell capture is an untagged linear address in a field whose binding is known statically to require a cell. The words 2 and 6 encode false and true respectively. Only equality with 2 selects the alternative of an `if`, which explains the true branch for integer zero in [example 7](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/examples/07-branch.scm). Exact source arithmetic accepts signed 32-bit integers. Products of two such integers fit a signed 64-bit intermediate. The lowerer compares the arithmetic result with its signed 32-bit round trip before retagging it. This preserves exactness throughout the supported range without silently turning overflow into a different Scheme integer.

Linear memory begins with an unused word to keep a nonzero, aligned allocation address. Each object starts at an eight-byte boundary. The allocator detects wraparound and calls `memory.grow` only when the new end requires more pages. [Example 6](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/examples/06-growth.scm) creates 4,096 closures in the loop. Each has one header word and one captured word, so the loop alone requests 65,536 bytes, exactly one Wasm page. The initial objects and reserved word force page growth. The escaping final closure reads 1 after crossing this boundary.

Tail-control space and heap space are different here. In the mutually recursive example each iteration uses existing closures and integer arguments. In the growth example each iteration allocates a closure even though the previous closure becomes unreachable. The allocator does not recover that space until the arena resets. A proper general-purpose implementation needs collection before it can support arbitrarily long allocating loops in bounded live space.

## Reproducing the evidence

Run these commands from the repository root to inspect the same artifacts. The CLI writes the selected representation to standard output.

```sh
cd apps/scheme
npm run -s scheme -- examples/01-mutual.scm mid
npm run -s scheme -- examples/03-hygiene.scm core
npm run -s scheme -- examples/04-shared.scm core
npm run -s scheme -- examples/01-mutual.scm
```

The coordinator's [workspace gate](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-ROADMAP-001--composable-compilers-and-elixir/sources/language-second.txt) on tree `7b22d99c340b5b7d` passed TypeScript and [eight application tests](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/test/scheme.test.ts) with checks off and on. The separate [Guile gate](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/sources/guile.txt) ran on tree `6745f213ff7c13b9`. Its [script](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/scripts/01-guile.mjs) evaluates the trusted sources independently in Guile, then compares those values with CTK's Mid executor, Node's Wasm engine and the CTK x64 native host. The suite needs Guile installed on the local host. Run the next commands from the repository root.

```sh
ticket=ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid
npm run -s gate -- link "$ticket/gate"
npm run -s gate -- test --here --base bbaa365 --suites scheme/guile
npm run -s gate -- unlink 71-scheme.local.ts
```

[The recorded worker](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/sources/guile-output.txt) used Guile 3.0.9 and Node v24.18.0 on x64. Every CTK result agreed with Guile, giving 21 comparisons across seven programs. The three CTK paths use one source compiler, so a source-level misunderstanding could cause all three to agree with each other and still be wrong. That is why the Guile column matters.

| Program | Guile | Mid | Wasm | x64 | Mid values | Wasm bytes | Assembly text bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| Mutual recursion | −32664 | −32664 | −32664 | −32664 | 327 | 921 | 9275 |
| Shadowing | 42 | 42 | 42 | 42 | 105 | 354 | 4935 |
| Hygiene | 42 | 42 | 42 | 42 | 102 | 346 | 4864 |
| Shared locations | 2 | 2 | 2 | 2 | 186 | 630 | 6836 |
| Higher order | 42 | 42 | 42 | 42 | 193 | 633 | 6804 |
| Growth | 1 | 1 | 1 | 1 | 155 | 543 | 6113 |
| Branch | `#t` | `#t` | `#t` | `#t` | 117 | 391 | 5115 |

The closed integer experiment in CTK-SCHEME-001 produced 154 bytes of Wasm for the recursive group and its ordinary caller. The new source program produces 921 bytes and includes a main entry, allocation, tagged arithmetic, ordinary and computed application and checked dispatch. These artifacts perform different work, so their 767-byte difference cannot be attributed to any single feature. Assembly bytes count printed text. This ticket did not measure throughput or executable size.

### Review exercise

Change only the last transfer inside `left` to add one after receiving the result of `right`. Which edge must change, and what space behavior follows? The pending addition makes the application non-tail. The lowerer must emit an ordinary `call apply` there. The edge from `right` back to `left` is still a tail edge. The example now retains one pending return per pair of steps.

## Later

- Precise moving collection needs an object traversal description, root placement and forced movement cases.
- First-class continuations need explicit reifiable return records and dynamic environments.
- Richer numbers, compound literals, general macros and library loading require additional language coverage.
- AArch64 and other target comparisons need their own gated execution evidence.

## Project record

This report covers the implementation checkpoint `fc7090b` of `compiler-toolkit`. The [ticket](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/index.md) contains the scripts, gate definitions, evidence and implementation diary. Local file links refer to the checkout named in this note. The measurements describe the supported input profile at this revision.

## Measuring coverage of the lexical core

The [Chibi comparison](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/scheme/test/chibi.test.ts) keeps the upstream expression in its lexical context. A small `syntax-rules` definition expands the test to the expression being measured. The harness reads the expected literal separately and compares it with the value returned through Mid. This separation prevents a defect in the compiled equality operator from deciding both the observed value and the success of the test.

There are 27 assertions in the fixture. The input domain admits integer and Boolean expectations. The selection record documents 320 other sites in the reviewed groups and 639 further sites outside those groups. A passing assertion supplies evidence for the operations on its execution path. A conformance claim for R7RS-small would additionally require an inventory of the omitted features and a harness capable of observing them. The [reading guide](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-002--compile-the-scheme-lexical-core-to-mid/sources/SPECS.md) identifies both the published and corrected editions.
