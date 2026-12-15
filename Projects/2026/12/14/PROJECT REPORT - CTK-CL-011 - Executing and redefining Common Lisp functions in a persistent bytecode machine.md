---
title: Executing and redefining Common Lisp functions in a persistent bytecode machine
aliases: [CTK-CL-011, Common Lisp bytecode]
tags: [project, article, compiler-toolkit, common-lisp, bytecode]
type: article
status: active
created: 2026-12-14
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Executing and redefining Common Lisp functions in a persistent bytecode machine

The first time a program calls the function saved in `*old*` below, it returns 11. The program then replaces MAKE-COUNTER with a definition that subtracts. Calling the saved function with 5 returns 16, while calling a newly created function with the same argument returns 5. This observation constrains the lifetime of compiled code, the representation of captured variables and the point at which the system resolves a function name.

```lisp
(defun make-counter (n)
  (lambda (&optional (step 1)) (incf n step)))
(defparameter *old* (make-counter 10))
(funcall *old*)
(defun make-counter (n)
  (lambda (&optional (step 1)) (decf n step)))
(values (funcall *old* 5) (funcall (make-counter 10) 5))
```

> [!summary]
> The live compiler processes one source form at a time. A closure keeps a compiled unit and its captured locations reachable. A call through a global name observes the current definition. The same machine implements multiple results, suspended cleanup and transfers between active invocations.

## A session and its compilation units

Run the example from a checkout of `/home/manuel/code/wesen/go-go-golems/compiler-toolkit` with the workspace dependencies installed.

```sh
npm run -s repl -w apps/common-lisp < apps/common-lisp/examples/counter.lisp
```

The application is under `apps/common-lisp`. Its interactive interface uses `src/world/repl.ts` to process input and retain recent expressions and results. The Node entry point in `src/repl.ts` supplies line input and terminal prompts. A host application can create a `Session` directly and supply complete strings. The session keeps a `World` containing symbol identities, variable and function locations, the active readtable and the managed heap.

A top-level form is one expression submitted to evaluation. The session reads one form, resolves it, compiles it and runs it before requesting the next. The order matters. A declaration can affect how a later binding is interpreted. A host reader callback can observe a value written by the preceding form. Compiling a complete stream against one initial environment can therefore change both the meaning and the structure of a later expression.

```mermaid
flowchart TD
    R["Reader occurrence"] --> S["Resolve symbol uses to binding IDs"]
    S --> A["Analyze capture and result demand"]
    A --> B["Lower and verify bytecode"]
    B --> P["Create code pool and entry closure"]
    P --> E["Execute in a frame"]
    E --> W["Persistent world and returned words"]
    W --> R
    A --> I["Inspect Core"]
    B --> J["Inspect instructions"]
```

An occurrence pairs the object produced by reading with the range of source characters that produced it. The reader retains a source occurrence until the next read or close. The compiler graph keeps source ranges throughout lowering. It can describe the instruction sequence for a DEFUN without installing that function. Installation is a runtime effect. The application tests look up the function cell after requesting the bytecode stage and check that it remains unbound. A new graph is built for each occurrence so that previous stage results cannot silently incorporate a new declaration.

The bytecode is an array of typed TypeScript instructions for each lambda. A program counter selects the next instruction. The representation also records binding descriptions and a shared literal table. It has no portable binary encoding yet. This form permits inspection of source ranges, branch destinations and captures without a decoder.

## What a captured location contains

The compiler assigns the parameter N a binding ID. That ID identifies a declaration across the compiled unit. Each invocation of MAKE-COUNTER creates a different instance of that declaration. The inner lambda both reads and assigns the parameter. Two functions created in one invocation must see the same assignment when they share the variable. The machine stores the parameter in a cell, an object with one mutable field, and copies the handle of that cell into the closure.

A closure is a heap object. Its first field is a code index encoded as a small integer. The next identifies a vector of literal words. The remaining fields hold captures in the order computed by the semantic analyzer. For a captured immutable local, its value can be copied directly. A reference to a mutable location requires copying the location's identity. This distinction is selected before the function runs.

```text
before redefinition
    MAKE-COUNTER.function ──► original outer function ──► pool A
    *OLD*.value ────────────► original inner function ──► pool A
                                         └─────────────► location N = 11

after redefinition and the final call
    MAKE-COUNTER.function ──► replacement outer function ──► pool B
    *OLD*.value ────────────► original inner function ─────► pool A
                                         └────────────────► location N = 16
```

The vector has two purposes. Its fields trace all literal objects referenced by the program. Its stable heap handle identifies the corresponding host metadata, including the instructions. A host map keyed by the handle does not count as a root in the managed heap. When collection reclaims the vector, the session can remove the metadata at its next observation or execution boundary. This also works for a program that contains no literal objects, because an empty vector still receives a unique identity.

The storage experiment in CTK-CL-RET1 runs the five forms directly in a Session, without REPL history. After the final evaluation and explicit collection, two compiled pools remain. The retained old closure accounts for one and the new global function for the other. In a separate test, releasing the final saved function and clearing its global definition allows the count to return to zero. These observations distinguish a closure that deliberately retains a unit from a registry that accumulates every evaluation.

## Arguments, frames and results

A frame is the machine state of one active function call. It contains the code pool, program counter, an argument map, variable slots, an operand stack and active control records. The dispatch loop in `world/machine.ts` pushes frames for Lisp calls and removes them at completion. The caller keeps its continuation in the next program counter. A test makes 16,384 non-tail recursive calls. The maximum frame count is 16,386, including the entry and the base case. The test uses a non-tail call because the addition following the recursive call requires each invocation to resume.

Each operand is a packet, an ordered array of Lisp words. `(values)` produces an empty packet. `(values nil)` produces a packet containing one symbol. A consumer asking for one result takes the primary value, substituting NIL when the packet is empty. An ordinary call requests one result from each argument. MULTIPLE-VALUE-CALL concatenates the entire sequences instead.

```lisp
(list (values) (values 2 3))                        ; (NIL 2)
(multiple-value-call #'list (values) (values 2 3))  ; (2 3)
```

The CALL instruction consumes its function and argument packets. The implementation keeps them on the caller's stack until argument processing finishes, since constructing the rest list may allocate and trigger collection. Keyword parsing retains the first supplied value for each name. The same rule applies to :ALLOW-OTHER-KEYS. The separate argument map lets the machine distinguish absence from an explicit NIL. Default expressions execute as instructions after earlier arguments have been installed. Their effects occur only for missing arguments.

The verifier in `world/bytecode.ts` explores reachable instruction positions with an abstract state containing the packet count and active control scopes. A branch can join another path only when both agree on this state. A body with an active protection record and a cleanup with a saved result may have the same operand count. Their permissible next operations differ. The verifier therefore represents the two phases separately. A mutation test kept the depth intact while removing the save and demonstrated that a depth check alone was insufficient.

## Preserving a result through cleanup

A control record describes an active destination, binding scope or cleanup. Each records the operand depth and the number of active bindings at entry. A transfer can cross several frames. Within a frame it can cross multiple records. The following case records exactly which value cleanup observes.

```lisp
(defparameter *x* 1)
(defparameter *observed* nil)
(catch 'out
  (let ((*x* 2))
    (unwind-protect (throw 'out (values *x* 9))
      (setq *observed* *x*))))
(list *x* *observed*)
```

The catch receives 2 and 9. The final list is `(1 2)`. The order follows the [transfer of control rules](https://www.lispworks.com/documentation/HyperSpec/Body/05_b.htm). When the machine reaches the protection record, it saves the transfer, including both words, and starts the cleanup. The inner binding of *X* is still active. After cleanup finishes the transfer resumes. Leaving the LET scope restores the original binding before reaching the catch.

```text
select the active destination
mark intervening exits as abandoned
while records or frames remain:
    restore the operand and binding marks for the next record
    if the destination is reached:
        deliver results according to the destination's demand
        continue at its next instruction
    if the record protects an expression:
        save the transfer as a pending record
        execute the cleanup
        resume this operation when cleanup finishes
```

A cleanup can itself start a new transfer. Crossing the saved record supersedes its original operation. A catch entirely inside the cleanup can handle an inner transfer and then allow the earlier one to resume. The machine traces all packets in pending records because the cleanup may allocate. Lexical exits carry an activation identity as well as their compile-time binding identity. A closure attempting to return from a block that has already finished cannot use a newer invocation as its target.

## What the external comparison changed

The first replay examined the 435 cases previously verified through the closed compiler. The bytecode machine returned 275 matching observations. Missing procedures accounted for 141 cases, unsupported places for 15 and keyword invocation failures for two. The remaining two produced incorrect results, including the following evaluation-order problem.

```lisp
(let ((n 0)) (values (incf n (setq n 1)) n))
```

The first bytecode implementation read N before running the delta expression. This gave 0 + 1. The delta first assigns 1 to N, so the read must instead yield 1 and the sum must be 2. A temporary lexical binding now saves the computed delta before fetching the variable. The ordinary expression compiler can then evaluate the arithmetic arguments in its usual order. Both INCF and DECF were affected. The fixed tests check the returned value and the stored value independently.

The final comparison uses a fresh session for each of 800 reviewed original expressions, evaluates the reference with SBCL and compares ordered results. The [pinned suite](https://github.com/sbcl/ansi-test/tree/b9536e286dcff1c221c8aa8aa235e45d1cfc4b4b) has a much larger registered inventory. The selection deliberately measures known behavior and related language features. It cannot estimate the fraction of the entire language implemented.

| Group | Selected | Matched |
|---|---:|---:|
| Historical ordinary cases | 408 | 408 |
| Historical cases with specialized helpers | 27 | 27 |
| Additional ordinary cases | 357 | 324 |
| Additional cases with specialized helpers | 8 | 7 |

Of 766 matches, 711 ran without supplied definitions, 21 used original definitions and 34 used specialized helper definitions. The 34 unresolved cases divide into 24 compiler refusals and ten missing operations. The recorded differences include unsupported declarations, generalized places, local setter names and missing sequence callbacks. The replay now compares the set of passing names with the earlier set. A newly passing expression cannot compensate for losing a previously correct one.

## Reproduction and limits

The ticket `ttmp/2026/12/14/CTK-CL-011--common-lisp-execution-and-interactive-evaluation` contains the reference program, four implementation diaries in addition to the integration diary, the selection script, the per-name ledger and both the failing and corrected observations. In the application, start with `test/session.test.ts` and follow the operations to `world/resolve.ts`, `world/bytecode.ts` and `world/machine.ts`. The construction and cleanup tests run with forced collection. The deeper recursion test uses ordinary collection to isolate frame depth.

The narrowed integrated checkpoint r6834 passed 213 application tests per checks mode on x64 and Arm64, 87 toolkit tests per mode on x64 and both type checks. These tests include the earlier closed Mid path. The live execution backend currently runs bytecode. Arithmetic is exact over integers and rationals in the supported operations. Character indexing uses Unicode scalar positions and casing follows the earlier ASCII domain. General macros, the condition and restart system, standard object protocols, separately compiled files and native execution of arbitrary live closures remain open.

The observable result of the counter program depends on retaining precisely the locations that its functions use. The next review measures which of those locations actually need a separate allocation.
