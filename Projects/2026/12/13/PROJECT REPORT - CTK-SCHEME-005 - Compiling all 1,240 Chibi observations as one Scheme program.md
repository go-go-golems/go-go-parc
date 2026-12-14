---
title: "Compiling all 1,240 Chibi observations as one Scheme program"
aliases: ["CTK-SCHEME-005 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-SCHEME-005]
tags: [project, compiler-toolkit, scheme, compilers, conformance]
status: complete
---

# Compiling all 1,240 Chibi observations as one Scheme program

At the beginning of CTK-SCHEME-005, the Scheme frontend matched 263 of the 1,240 observations in Chibi's R7RS-small test file. The compiler rejected the programs for 964 observations. Ten programs gave incorrect results and three trapped in a way that left their exception behavior unknown. The current frontend matches all 1,240 in isolation and when it compiles the original file as one program on Mid.

This chapter explains what that measurement means. The most useful result for a compiler engineer is the difference between the problems exposed by the isolated assertions, by the complete source, and by native execution of SICP examples.

## 1. Define the observable result

Consider an assertion on a mutable object. The test first observes a pair, then changes its tail, then observes it again. Recording two references and printing them at the end would print the final state twice. In the pinned file, six assertions share the outer form at line 1099. They include a pair that eventually points back to itself.

The reporter implements `test` as a syntax transformer. Removing the expectation at expansion time keeps the compiler under test from computing its own answer.

```scheme
(define-syntax test
  (syntax-rules ()
    ((_ expected expr) (observe! expr))))
```

The callback receives the tagged word, a view of the current linear memory and a flag that distinguishes a caught condition from an ordinary value. It decodes the result before execution resumes. For exceptions the macro uses `guard` to call the condition reporter. A primitive that traps does not reach that callback. The negative control `(test-error (car 42))` verifies that an untyped trap cannot earn a pass.

The reference job builds Chibi at revision `3e5654a8226770679848c692fc14f228a8c57269`. It compares the vendored source to the file in the checked archive, runs the original suite, then records expected results from an instrumented copy. The job compares the resulting 1,240 lines with the committed reference. The regular CTK tests use the pinned files offline.

| Experiment | Input | What a failure tells us |
| --- | --- | --- |
| Reference capture | Chibi's original file and a copy with reporting | The reference inputs or expectations changed |
| Isolated CTK execution | One outer form with its setup and an event ordinal | A compiler diagnostic, an execution error or a mismatched value can be assigned to an assertion |
| Whole-file CTK execution | The original source, with a supplied `(chibi test)` library | Execution order, shared scope, dynamic state and the number of events matter |
| SICP differential run | 55 selected programs from all five chapters | Mid, Wasm and native x64 must agree with Guile on the selected results |

The 1,106 outer forms emit 1,240 assertions. The isolated checker counts events already emitted by setup code and indexes each result within its group. The whole-file checker never extracts source ranges. It advances through the reference exactly once, rejecting both missing and additional observations. The two checks share the comparator in `apps/scheme/test/chibi/survey.ts`.

An exact integer expectation requires an exact answer. For scalar inexact results the comparator uses the pinned Chibi tolerance of `1e-5` relative to the larger magnitude, with absolute error when either argument is zero. Bytevector output normalizes hexadecimal elements. Compound results use printed Scheme representations, preserving a decimal point for integral doubles. This comparison establishes the observable results of the corpus. It cannot establish object identity beyond the assertions that explicitly examine it.

## 2. From text to a binding

The frontend's entry point is `compile(source, file, modules)` in `apps/scheme/src/index.ts`. A module entry supplies source for an imported prelude. The test uses this facility to provide the reporter. Scheme code and the reporting macros go through the same reader and expander.

```text
source and imported preludes
    -> reader.ts            datums, locations, labels
    -> expand.ts            bindings, procedures, requested library definitions
       syntax.ts            pattern captures and hygienic templates
       derived.ts           derived forms
    -> continuations.ts     explicit return procedures when capture is reachable
    -> lower.ts             verified Mid functions, blocks, data and imports
    -> host.ts              instantiate Mid and supply requested services
    -> main                 tagged result and synchronous observations
```

A syntax identifier carries a spelling and a lexical key. Matching a literal in `syntax-rules` checks binding identity. A template variable substitutes the caller's datum. An identifier introduced by the template gets a fresh key and a link to its definition scope. These distinctions matter when expansion itself discovers definitions.

```scheme
(define-syntax def
  (syntax-rules ()
    ((_ name) (define (name) (f)))))
(def g)
(define (f) 42)
(let ((f (lambda () 1))) (g))
```

The definition of `g` becomes visible before the scan reaches the definition of `f`. Recording the binding of `f` immediately would lose the forward reference. The expander instead records the definition scope and looks up the original identifier when it processes the generated body. The call returns 42. An inner use-site binding named `f` does not change it.

Each level of repetition contributes a dimension to the captured datums. For a template `(list x ... ...)`, the emitter iterates outer rows and then the elements in each row. It checks lengths for captures traversed together at the same level. Empty rows contribute zero elements. Dotted substitution has a separate rule. When `xs` is `(1 2 3)`, `(list . xs)` becomes an ordinary four-element application. When the tail is an atom, the result remains dotted. These three cases came from review of [PR 109](https://github.com/go-go-golems/compiler-toolkit/pull/109) and have explicit regression tests.

## 3. Represent values in the generated program

Mid sees an i64 at a Scheme value boundary. The low two bits of a small integer are zero. For example, the Scheme integer 42 is the word 168. Heap allocations use eight-byte alignment, so low bits distinguish closures, pairs and inexact reals. Additional object categories use bits above the 32-bit address. A closure contains a procedure ID and its captured values or locations. Aliases to a mutable binding share the same location.

Integer arithmetic promotes to signed magnitudes with base 32,768 digits. The choice follows from the intermediate product. For base B, multiplying two digits and adding a digit and a carry gives at most `(B−1)² + 2(B−1) = B²−1`. With B equal to 2¹⁵ this fits the signed 32-bit arithmetic used by the digit routines. At 2¹⁶ it can exceed that range. `integers.ts` supplies those routines in Scheme under a scope that resolves machine arithmetic directly. Recursively calling generic multiplication to multiply two digits would re-enter the same promotion logic.

Reduced fractions and rectangular complex numbers build on that integer representation. Exactness survives division and component arithmetic. Number parsing serves source literals and runtime conversion. The runtime conversion boundary deliberately reproduces a radix-specific Chibi behavior for large nondecimal numerators followed by alphabetic denominator digits. The workspace README documents the distinction so a future change of reference implementation can reconsider it.

Unicode operations use generated Unicode 15.1 tables. A string index counts scalar values. A mutable string keeps a shared location so changing the encoded size of one character preserves aliases. Bytevectors use packed bytes, and vectors hold Scheme words. These representations make it possible to distinguish storage size, logical length and identity in compiled code.

## 4. Understand the procedure switch

`lower.ts` defines a Mid function named `apply`. Its arguments include the closure, an argument count, a list of remaining arguments and the fixed argument slots. The fixed width follows from the largest fixed parameter list in the program. On entry, the dispatcher checks the closure tag, reads the code ID and selects the procedure block. Each block validates arity, installs the captured environment and evaluates its body.

An ordinary call can return to a pending expression. A tail call inside `apply` transfers its new arguments to the dispatch block using a control-flow edge. Repeated tail transfers therefore avoid accumulating host return frames. A call at the top level enters `apply` from `main`.

The Mid evaluator examines switch cases sequentially. With n procedures, partitioning the IDs into groups of width w gives at most `ceil(n/w) + w` case positions over the two switches. The continuous minimum is at the square root of n. For 4,927 procedures the chosen width is 71, giving at most 70 group positions and 71 local positions. This counts positions examined, not processor cycles.

The native backends already emit bounds checks and indexed jumps for dense switches. In the first grouped implementation, the second switch retained global IDs. The Mid evaluator and Wasm used the explicit values, while native code indexed the shorter table with a global ID. Twenty-one of the 55 SICP programs trapped on x64. The corrected lowering subtracts the start of the group and emits local cases from zero. All 55 now agree, including the Chapter 5 compiler returning 720 for factorial.

For a known immutable procedure, a future optimization could branch directly to its entry block with explicit arguments and environment. A self-tail call could branch back to a loop header. A procedure obtained from an unknown caller still needs runtime selection. Direct edges require a proof about the binding and must preserve the closure's environment. Two closures can share a code ID and contain different captures.

## 5. Reify the continuation when the program can capture it

A procedure call such as `(+ 1 (f))` normally leaves an implicit instruction to add one after `f` returns. A captured continuation can be invoked when that original caller has already returned. Its representation must survive independently of the host stack.

The frontend checks for `%capture` in the set of reachable primitives. Without capture, ordinary code retains its direct calling convention. When capture is reachable, `continuations.ts` adds a return argument to converted procedures. A schematic translation, omitting operator evaluation and the handling of multiple values, illustrates the change.

```text
return (+ 1 (f)) to k
    resume(value) = transfer k (+ 1 value)
    transfer f resume

capture(receiver, k)
    escape(ignoredReturn, result) = transfer k result
    transfer receiver k escape
```

An invocation of the escape procedure abandons its own pending return. An ordinary procedure instead sends its result to the return closure supplied by its caller. A multiple-value result travels in a packet that fits the same word. The generated continuation can be called repeatedly because it is an ordinary closure whose captures remain in the invocation arena.

Dynamic extent adds another requirement. `dynamic-wind` records a persistent list of before and after procedures. When an invocation transfers to a different dynamic extent, `%transfer` locates the common suffix of the two lists by identity. It removes each abandoned frame before executing its after procedure. It enters the target frames in the opposite order, invoking each before procedure before publishing the frame. Parameter bindings and exception handlers use this same mechanism. Calling a continuation that re-enters `parameterize` therefore reinstates the saved parameter values.

The whole file exposed three costs that small programs missed.

1. Return procedures can transitively refer to many module locations. The compiler assigns the invocation's root locations fixed addresses and omits them from per-closure captures.
2. Converting every computation creates unnecessary return procedures. A subtree of ordinary operations with no Scheme call and no capture can be evaluated directly. The whole program decreased from 7,200 to 4,927 procedures, a reduction of 2,273. That is a count of generated procedures. It gives no direct estimate of native speed.
3. Recursively visiting nested return closures exhausted the default Node stack. The fix queues child procedures while assigning ownership, then walks the edges in reverse to propagate free bindings toward enclosing procedures. The original file now runs with the ordinary Node stack setting.

The allocator grows memory geometrically and falls back to the exact capacity required if speculative growth fails. The last observation in the whole program saw 8,388,608 bytes of linear memory capacity. That value includes reserved space. It does not measure live objects or peak process memory.

## 6. Keep host and compiled operations consistent

The compiled module owns its arena. A host operation such as parsing a number or reading a datum must allocate a value the next compiled expression can inspect. `Objects` in `src/objects.ts` calls the module's exported allocator and interner. A nested call may grow memory, so the next access obtains the current view. Retaining the old view could send a write to the wrong buffer.

The `System` argument supplies virtual files, command-line arguments, an environment and clocks. The Chibi harness supplies a synthetic PATH for the assertions about environment variables. The compiler does not need the developer's environment. The default seconds clock reports Unix time without leap-second correction. Transcendental functions use reachable typed math imports. A freestanding native program has a different host surface from the Mid instance that runs Chibi.

A reader consumes one datum at a time. To construct a cyclic pair or vector it installs the object's label before filling its fields. The writer similarly distinguishes an active cycle from a shared subobject. `write-shared` retains information about both. These rules explain why the reader, allocator and observation boundary must agree on object identity.

## 7. What the evidence covers

| Milestone | Matching isolated observations | Change |
| --- | ---: | --- |
| Initial inventory | 263 | Existing Scheme compiler |
| 308640d | 297 | List operations and macro matching |
| 3532fe7 | 595 | Vectors, characters, Unicode strings and UTF-8 |
| ef806b2 | 645 | Derived forms, values, promises and records |
| 37aa319 | 804 | Exact and inexact arithmetic and conversion |
| 8c004f6 | 1,172 | Streaming reader, ports and live observations |
| 0def2c7 | 1,240 | Control, conditions, supported environments and complete program |
| b6111f6 | 1,240 | Mandatory whole-file check and additional macro regressions |

The local workspace gate reported 74 passing tests in each checks mode plus a successful typecheck. Each mode checked both the isolated corpus and the complete source, with no excluded assertions. The separate cross-architecture checkpoint r5568 was pending at publication.

The SICP differential check covered 272 distinct definition sites in the selected examples. By chapter the counts were 37, 40, 23, 84 and 88. Guile, Mid, Wasm and the x64 native host agreed on all 55 invocations. This includes the metacircular evaluator, the analyzing evaluator, a register machine and the compiler exercise. It does not imply that all definitions in SICP have been exercised.

The supported input for the full-file result is the pinned Chibi R7RS-small program with the CTK reporter supplied for its testing library. The frontend compiles quoted `eval` operands under the supported literal environments. Computed operands would require runtime compilation or another evaluation mechanism. Standard imports share a base scope and supplied source preludes. General library isolation, complete file and port semantics, garbage collection and running this entire host-dependent suite on native targets require separate work.

## Source and reproduction

- [Compiler and README](https://github.com/go-go-golems/compiler-toolkit/tree/b6111f6/apps/scheme) describe the public entry points and supported runtime services.
- [Whole-file checker](https://github.com/go-go-golems/compiler-toolkit/blob/b6111f6/apps/scheme/test/chibi/whole.ts) and [isolated comparator](https://github.com/go-go-golems/compiler-toolkit/blob/b6111f6/apps/scheme/test/chibi/survey.ts) specify what was counted.
- [The pinned Chibi source](https://github.com/ashinn/chibi-scheme/blob/3e5654a8226770679848c692fc14f228a8c57269/tests/r7rs-tests.scm) supplies the tested program. [The reference script](https://github.com/go-go-golems/compiler-toolkit/blob/b6111f6/ttmp/2026/12/13/CTK-SCHEME-004--run-the-complete-chibi-r7rs-suite-against-ctk-scheme/scripts/reference.sh) checks the archive and regenerates the expected observations.
- [The intern guide](https://github.com/go-go-golems/compiler-toolkit/blob/b6111f6/ttmp/2026/12/13/CTK-SCHEME-005--implement-r7rs-small-scheme-through-the-complete-chibi-suite/design-doc/01-from-the-chibi-baseline-to-full-scheme-execution.md) follows a closure from source to execution. [The implementation diary](https://github.com/go-go-golems/compiler-toolkit/blob/b6111f6/ttmp/2026/12/13/CTK-SCHEME-005--implement-r7rs-small-scheme-through-the-complete-chibi-suite/log/01-scheme-conformance-diary.md) records the intermediate failures and corrections.
