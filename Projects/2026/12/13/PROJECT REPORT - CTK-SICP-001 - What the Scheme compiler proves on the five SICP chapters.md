---
title: "What the Scheme compiler proves on the five SICP chapters"
aliases: ["CTK-SICP-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-SICP-001]
tags: [project, compiler-toolkit, scheme, validation, compiler, sicp]
status: complete
---

# What the Scheme compiler proves on the five SICP chapters

## Two independent kinds of evidence

There are two useful questions about an implementation of Scheme. Can it compile the programs a reader encounters in a particular book? Does it implement the behavior required by a language standard? Each question admits counterexamples that the other test collection might miss.

For example, a procedure that appends to a mutable queue must update a cell visible through an existing reference. A chapter 3 queue program can test this behavior through the item returned by a subsequent deletion. It need not test a malformed port operation, an exception handler or an exact rational literal. Conversely, a group of independent tests for individual procedures could miss a binding error that occurs only when the compiler and evaluator both use the name `apply`.

The [CTK selection](https://github.com/go-go-golems/compiler-toolkit/tree/main/ttmp/2026/12/13/CTK-SICP-001--compile-the-mit-press-sicp-programs-with-ctk-scheme/scripts/programs.mjs) uses the five chapter files published with the [second edition of Structure and Interpretation of Computer Programs](https://mitp-content-server.mit.edu/books/content/sectbyfn/books_pres_0/6515/sicp.zip/code/index.html), by Harold Abelson and Gerald Jay Sussman with Julie Sussman. The ticket contains the original files, hashes and [attribution](https://github.com/go-go-golems/compiler-toolkit/tree/main/ttmp/2026/12/13/CTK-SICP-001--compile-the-mit-press-sicp-programs-with-ctk-scheme/sources/README.md). The compiler implementation is described in [[CTK-SCHEME-003 report]].

## Building a closed program

A chapter file preserves a teaching sequence. Earlier and later versions of a procedure can have identical names and incompatible assumptions. Chapter 1 presents several factorial algorithms. Chapter 5 includes machine controller descriptions alongside Scheme procedures that interpret controller descriptions. The intended input to the Scheme compiler is a selected system of definitions with its invocation.

The manifest names each selection and records inclusive source ranges. The driver verifies the complete file against its SHA-256 before extracting any range. It joins the requested definitions, adds the required textbook bindings and supplies an observation. Where a result would be an aggregate the observation may compare it with a quoted structure and produce a Boolean. This allows all clients to communicate a scalar result without sharing a heap decoder. It also tests the comparison procedures used inside the Scheme program.

The [differential driver](https://github.com/go-go-golems/compiler-toolkit/tree/main/ttmp/2026/12/13/CTK-SICP-001--compile-the-mit-press-sicp-programs-with-ctk-scheme/scripts/compare.mjs) writes a temporary source file and evaluates it with Guile. It then compiles that same program with CTK, invokes the Mid entry point, instantiates the emitted Wasm and invokes the native shared object through the toolkit host. Each result must equal the Guile result. A Boolean oracle must also be true. An error in one selection is retained while the remaining selections run.

## Reading the results

| Chapter | Programs agreeing | Distinct definition sites included | Column-one definition sites |
|---|---:|---:|---:|
| 1. Procedural abstraction | 19 | 37 | 107 |
| 2. Data abstraction | 14 | 40 | 233 |
| 3. Modularity and state | 8 | 23 | 184 |
| 4. Metalinguistic abstraction | 6 | 84 | 268 |
| 5. Register machines and compilation | 8 | 88 | 125 |
| Total | 55 | 272 | 917 |

The [final record](https://github.com/go-go-golems/compiler-toolkit/tree/main/ttmp/2026/12/13/CTK-SICP-001--compile-the-mit-press-sicp-programs-with-ctk-scheme/sources/final.jsonl) counts a definition by chapter and line. A shared definition used by three programs contributes one site. Other versions under the same name count separately. The 645 sites outside the selection include alternate versions and incomplete exercises. They have no verdict. A selected definition can contain branches never reached by the supplied arguments.

One chapter 2 selection differentiates a symbolic product and checks its simplified structure. Chapter 3 checks destructive list operations and a cyclic pair by identity. The stream sieve computes the element at zero-based index ten as 31. Each of these exercises a different property of a runtime that must share and mutate data. These examples do not establish bounded memory use over an unbounded stream.

## Evaluating a program using two evaluators

The guest defines a recursive list-copy procedure, applies it to a three-element list, updates the variable holding the result and obtains 42. The first chapter 4 evaluator dispatches on the form of the expression at evaluation time. The analyzing evaluator first constructs procedures representing the work and applies them to environments. Both rely on common representation and environment operations.

The guest is quoted data. The surrounding program preserves the underlying Scheme `apply` before binding the evaluator’s own `apply`. Otherwise the primitive bridge could call the evaluator recursively using its own representation of procedures. Capturing the original procedure in an enclosing lexical scope expresses the required distinction without changing the published evaluator bodies.

## Running the compiler inside the compiled program

The most extensive selection includes the chapter 4 environment operations, the chapter 5 compiler and the register-machine simulator. The harness supplies a list of machine operations and extends the guest environment with numeric equality, subtraction and multiplication. The guest defines factorial recursively and invokes it on six.

CTK compiles the surrounding program. At runtime the textbook compiler emits a sequence of symbolic instructions. The simulator resolves the labels, installs instruction procedures, initializes the environment register and begins execution. The observed value is the contents of the machine’s `val` register. Guile, Mid, Wasm and native x86-64 all yielded 720. The same experiment can be rerun using the [ticket instructions](https://github.com/go-go-golems/compiler-toolkit/tree/main/ttmp/2026/12/13/CTK-SICP-001--compile-the-mit-press-sicp-programs-with-ctk-scheme/index.md).

## Relating the result to R7RS

[The Scheme standards archive](https://standards.scheme.org/) publishes R7RS-small. [The pinned Chibi suite](https://github.com/ashinn/chibi-scheme/blob/3e5654a8226770679848c692fc14f228a8c57269/tests/r7rs-tests.scm) supplies executable checks. CTK’s existing extractor counts 986 plain test sites in the file. Five previously reviewed sections account for 347. The offline compiler suite currently runs 27. The [census](https://github.com/go-go-golems/compiler-toolkit/tree/main/ttmp/2026/12/13/CTK-SICP-001--compile-the-mit-press-sicp-programs-with-ctk-scheme/sources/chibi-count.txt) distinguishes the 320 reviewed exclusions from the 639 sites outside those sections.

A site count cannot be converted to a language-completeness percentage. Test macros can generate multiple examples. Conversely, multiple sites may exercise one rule. An implementation can support a feature whose original assertion requires additional harness behavior. A useful next measurement groups the remaining checks by report section and separates a missing feature from missing setup, unsupported oracle representation and a wrong answer. That distinction is especially important now that the language supports pairs, delayed streams and generated symbols beyond the earlier lexical subset.
