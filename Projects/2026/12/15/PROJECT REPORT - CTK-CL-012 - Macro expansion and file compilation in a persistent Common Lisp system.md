---
title: Macro expansion and file compilation in a persistent Common Lisp system
aliases: [CTK-CL-012]
tags: [article, project, compiler-toolkit, common-lisp, macros, compilation, virtual-machines]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Macro expansion and file compilation in a persistent Common Lisp system

A file that defines a macro and then uses it presents two different execution problems. The compiler needs the macro function while processing the file. The user loading the result needs the program produced by that function. The two executions can happen in different Lisp worlds, each with its own heap, function definitions and active bindings. CTK-CL-012 implements that separation in the Common Lisp application of compiler-toolkit. Paths beginning with `src/` or `test/` below are relative to `apps/common-lisp/`.

The following program is the complete example from `apps/common-lisp/examples/macro-counter.lisp`. The reader turns its text into Lisp objects. The compiler runs WITH-COUNTER on the source of FACTORY, resolves the generated lexical names and records a function that constructs a closure. Calling FACTORY later allocates the captured variable. The final form returns two integers, 11 and 16.

```lisp
(defmacro with-counter ((name initial) &body body)
  (let ((storage (gensym "COUNT")))
    `(let ((,storage ,initial))
       (flet ((,name (&optional (step 1)) (incf ,storage step)))
         ,@body))))

(defun factory (start)
  (with-counter (advance start) #'advance))

(defparameter *counter* (factory 10))
(values (funcall *counter*) (funcall *counter* 5))
```

> [!summary] Evidence from the implementation
> A phase experiment compared interactive evaluation, compilation and a fresh load against SBCL. The file contained 77 Core programs and 375 literal slots. The compiler recorded 127 accepted expansions and the loader recorded none. A separate replay matched all 800 reviewed expressions drawn from the ANSI test registry. The complete registry contains 21,829 entries.

## 1. Where the two executions meet

A world is the owner of symbol identities and a heap of live objects. A session adds an execution machine, an expansion service and a root for the latest result. The machine executes bytecode with explicit call frames. The compiler represents a resolved program in an intermediate representation called Core. Its binding records name individual lexical variables and its functions list the bindings they capture.

When the session encounters the definition of WITH-COUNTER, it constructs code for a function with two arguments. One argument is the complete invocation as a Lisp object. The other denotes the lexical environment at the point of invocation. In the call inside FACTORY, the nested pattern `(name initial)` binds NAME to the symbol ADVANCE and INITIAL to the symbol START. No call to FACTORY has yet supplied the number 10.

The expander calls GENSYM and evaluates the backquoted body to construct an expression. The following is a schematic printing of the result, with one label denoting the same uninterned symbol at two positions.

```lisp
(let ((#1=#:COUNT0 start))
  (flet ((advance (&optional (step 1)) (incf #1# step)))
    #'advance))
```

An uninterned symbol has no home package. Constructing a new one with the same printed name at each position would cause the increment to refer to a different binding. This explains the choice of representation in `src/world/syntax.ts`. The builder constructs lists of actual object identities, and an occurrence adds a filename and character range. A generated expression inherits its invocation site. Reused pair subforms can retain their original source positions.

```mermaid
flowchart TD
    R[Reader occurrence] --> T[Top-level processing]
    T --> M[Expansion function on the VM]
    M --> T
    T --> L[Lexical resolver]
    L --> M2[Expand expression in lexical environment]
    M2 --> L
    L --> C[Verified Core]
    C --> B[Bytecode]
    B --> E[Immediate execution]
    C --> F[Compiled file with literal slots]
    F --> W[Relocate in target world]
    W --> V[Verify and emit bytecode]
    V --> X[Target execution]
```

The entry into lexical resolution is significant. A recursive traversal over every cons would treat the list after QUOTE as a call, a lambda list as an expression and a function binding as a variable. The resolver already distinguishes all these positions. It invokes expansion only at an expression boundary. A second traversal would duplicate the rules for which names a binding introduces and when they become visible.

## 2. Macro functions use the ordinary compiler

The expander in `src/world/pattern.ts` translates a macro lambda list to sequential bindings. Each binding consumes an input element, records a tail, decides whether a default needs evaluation or checks the shape of a sublist. A nested pattern has its own cursor. A supplied argument whose value is NIL still counts as present. The same generated code handles the default expression of a macro and the corresponding default in DESTRUCTURING-BIND.

Consider the difference between a missing keyword and one supplied as NIL.

```lisp
(destructuring-bind (a &key (b (+ a 1) supplied))
    '(4)
  (values a b supplied))

(destructuring-bind (a &key (b (+ a 1) supplied))
    '(4 :b nil)
  (values a b supplied))
```

The first computation returns 4, 5 and NIL. The second returns 4, NIL and T. The keyword parser produces separate presence and value fields. The generated IF reads the presence field before choosing the value or evaluating the default in the scope containing A. A table containing only the keyword value would lose the distinction.

Backquote introduces another kind of nesting. At depth one a comma evaluates the following expression. A splicing comma inserts the elements of the result. Inside another backquote the depth changes, and some comma forms must remain available for a subsequent expansion. `src/world/quasiquote.ts` lowers these cases to ordinary list operations. The SBCL probe included nested comma splices and vector templates. The executable cases and observations are in `scripts/pattern-probe.lisp` and `sources/pattern-sbcl.txt` under the ticket.

## 3. The environment of a call

An expansion function has a definition environment and can also examine the environment of its caller. MACROLET compiles its functions in the surrounding environment. Inside the body, an invocation can supply this new lexical environment to another expander. The distinction can be observed without inspecting any internal data structure.

```lisp
(defmacro left (x) `(right ,x))
(defmacro right (x) `(+ ,x 1))

(macrolet ((right (x) `(- ,x 1)))
  (values (left 4) (macroexpand '(left 4))))
```

The first result is 3. Expansion of the invocation in the body sees the lexical RIGHT. The explicit call to MACROEXPAND receives no environment and therefore uses global definitions. Its primary result in this VALUES form is the list `(+ 4 1)`. A macro author can receive an environment using `&environment` and pass it explicitly to MACROEXPAND. The [Common Lisp expansion protocol](https://www.lispworks.com/documentation/HyperSpec/Body/f_mexp_.htm) also specifies the hook through which the expansion function is called.

`src/world/environment.ts` uses two maps. A key absent from a map permits lookup in the corresponding global definition cell. A key present with an undefined expansion identifies a lexical binding that blocks global lookup. The representation is necessary for FLET and LABELS. A local function shadows a macro of the same name. The initializers of FLET see the enclosing function environment, while those of LABELS can refer to the functions being defined.

A compiler macro is an optional program transformation. A lexical function definition masks the global transformation, and NOTINLINE prevents its use for calls in that declaration's scope. An eligible expander may return the exact object it received to decline. The top-level processor and the resolver cooperate so that a declined expansion is considered once. This matters whenever the expansion function has effects, including an instrumentation counter. The [compiler macro specification](https://www.lispworks.com/documentation/HyperSpec/Body/03_bba.htm) defines how that function receives a form and environment.

## 4. Generalized assignment depends on evaluation order

The Common Lisp term *place* denotes an expression describing an accessible location. A place can require several computations before its contents can be read or changed. The five results of [GET-SETF-EXPANSION](https://www.lispworks.com/documentation/HyperSpec/Body/f_get_se.htm) describe these computations. The implementation in `src/world/places.ts` converts between the five Lisp values and a small internal plan.

| Part of a plan | Role in `(incf (nth (incf i) xs) delta)` |
|---|---|
| Temporary names | Hold the selected index and list |
| Initializer forms | Compute the increment of I and evaluate XS once |
| Store names | Receive the updated element |
| Writer form | Assign the selected element from the store |
| Reader form | Retrieve the element using the saved operands |

Evaluation of DELTA can itself modify the selected location. The correct program computes the operands of the place, evaluates DELTA and then obtains the old contents. This is why `(let ((x 0)) (incf x (setq x 1)))` returns 2. Reversing the last two reads would yield 1. The program also illustrates why a compiler cannot deduce the absence of mutation from the visual simplicity of an accessor.

The plan is used by sequential and parallel assignment, read-modify-write operations, SHIFTF and ROTATEF. A VALUES place introduces more than one store variable. The compiler retains the packet of values destined for each place until the writer is allowed to run. `src/world/place-primitives.ts` installs ordinary SETF functions for the supported primitive accessors. A source-defined writer and an expression such as `#'(setf get-item)` resolve through one canonical function identity associated with GET-ITEM.

One independent check exposed a reference limitation. SBCL 2.2.9 rejected a long DEFSETF form with a computed keyword during expansion. The toolkit emits a lambda that receives evaluated arguments at runtime. The [DEFSETF example with optional keyword arguments](https://www.lispworks.com/documentation/HyperSpec/Body/m_defset.htm) explains the requirement. Five other assignment probes agreed directly with SBCL. The computed-keyword case remains a separately justified test and contributes no reference match.

## 5. Returning through an active host operation

The expansion hook, GET-SETF-EXPANSION and ordinary library functions need a way to invoke Lisp from a host procedure. An invocation may run arbitrary Lisp, including a transfer to a lexical block established outside the host call. A separate machine would have no record of that block.

```lisp
(block found
  (mapcar (lambda (x)
            (when (plusp x) (return-from found (values x :positive))))
          '(-2 0 3 4))
  nil)
```

Execution visits -2, 0 and 3. At 3 the lambda returns two values to FOUND, so MAPCAR never visits 4. An intervening UNWIND-PROTECT would still have to run its cleanup. The VM handles this by assigning every entry into the dispatch loop a frame depth. A normal return to that depth hands a result packet to the host function. A transfer to an earlier frame must abandon the host function as well.

```mermaid
sequenceDiagram
    participant B as Block frame
    participant H as MAPCAR host procedure
    participant C as Callback frame
    B->>H: Call with closure and list
    H->>C: Invoke with -2 and then 0
    C-->>H: Normal primary values
    H->>C: Invoke with 3
    C-->>H: Transfer to FOUND with two values
    H-->>B: Leave host operation and resume VM unwind
    Note over B: Deliver 3 and POSITIVE to the block
```

The machine already saves suspended result packets in pending control records. These records are among the objects the garbage collector traces as roots. The new `Machine.call` registers the function and arguments across entry, then uses the same dispatch loop as a top-level invocation. The code in `src/world/machine.ts` restores the previous frame limit even if control leaves the host operation. A stress test in `test/callbacks.test.ts` forces a collection before every allocation while a callback exits across two nested mapping operations and two cleanups. Each cleanup observes the correct dynamic value, and the destination receives both allocated lists.

## 6. The execution policy of a top-level form

A top-level form is a form processed by the file compiler under the rules for file compilation. Top-level status can extend through a grouping form and through a macro expansion. Inside a function body an EVAL-WHEN is an ordinary expression and uses the execution situation. At file top level, the compiler needs a mode indicating whether ordinary forms should also execute immediately. The [file processing table](https://www.lispworks.com/documentation/HyperSpec/Body/03_bca.htm) defines that mode.

Let C, L and E denote membership of `:compile-toplevel`, `:load-toplevel` and `:execute` in the situation list. The following pseudocode shows the decision implemented in `Session.process`. The mode starts false at the beginning of a file.

```text
immediate = C or (E and mode)
if L
    process the body as top level with mode = immediate
else if immediate
    evaluate the body now using evaluation semantics
else
    skip the body
```

The second branch is important. Consider a compile-only outer form containing a nested EVAL-WHEN selecting only EXECUTE. The body of the outer form is evaluated. The nested form therefore runs. Treating that body as more ordinary file input would discard the nested expression. The same distinction arises when a macro expands to a PROGN containing definitions and an EVAL-WHEN.

A DEFMACRO at top level has a specific compilation requirement. Its expansion function must be available to compile later forms. The system compiles a definition operation, executes it immediately and places the corresponding Core in the output file. Loading that definition installs the function in the new world. Code that already used the macro has been expanded, so the installation cannot change the compiled uses.

## 7. What a compiled unit owns

The compiler's heap stores mutable objects behind stable integer handles. A source world and a target world cannot agree on a common handle for a cons or an uninterned symbol. `UnitBuilder.add` in `src/world/unit.ts` verifies Core and snapshots its rooted constants. The snapshot associates each identity with a slot. Core binding IDs use JavaScript numbers, while live Lisp words use bigints. In a saved template the bigint positions denote literal slots. That invariant applies to global assignment targets, parameter keywords and function names as well as literal expressions.

A circular list requires reserving a slot before visiting the next cons. During loading, the inverse operation creates an empty object before following its fields. The loader retains incomplete objects across allocations and visits each unit only when the names it references can be linked. The same source object referenced by two units in a file has one destination identity for a given load. A second load has its own table.

The tests in `test/unit.test.ts` include a list containing one cons for every unsigned 16-bit value. Its literal graph occupied 131,073 slots. This case exercises slot values wider than 16 bits and a chain longer than a normal JavaScript call stack. Other tests preserve the identity of the numerator of a ratio when it is also referenced separately, and check that an imported symbol cannot silently substitute for a source package's own symbol.

The source compiler and the loader now offer different stage graphs to the same backend. The source graph has syntax and resolution stages. The loader begins at Core. Initially, TypeScript rejected a source graph when the backend required a concrete two-stage graph. A toolkit stage graph supports writes as well as reads, so its full schema affects the parameter types of its methods. The solution constrains a generic type parameter and preserves all additional stages supplied by the caller.

```ts
type FormStages = { core: CoreProgram; bytecode: Bytecode };
type FormGraph<N extends FormStages = FormStages> = StageGraph<N>;

interface Backend {
  compile<N extends FormStages>(
    graph: FormGraph<N>,
    world: World,
    original: (name: Word) => boolean
  ): Executable | undefined;
}
```

This change is local to `src/world/backend.ts`. The existing toolkit already provides the graph and dependency operations. A loader can therefore construct a two-stage graph with an actual Core program as its input. A source compiler can still expose a longer history for inspection.

## 8. Reproducing the observations

The smallest programmatic example uses two sessions. Run the following as an ES module from the repository root, selecting `ctk-source` through the workspace's Node conditions.

```ts
import { readFileSync } from 'node:fs';
import { Session, printer } from '@go-go-golems/ctk-common-lisp';

const text = readFileSync('apps/common-lisp/examples/macro-counter.lisp', 'utf8');
const build = new Session();
let file;
try {
  file = build.compile(text, 'counter.lisp');
} finally {
  build.close();
}
const target = new Session();
try {
  const print = printer(target.world);
  console.log(target.load(file).map(word => print.print(word)));
} finally {
  target.close();
}
```

The larger experiment is `scripts/01-phases.mjs` in `ttmp/2026/12/15/CTK-CL-012--common-lisp-macro-expansion-and-compilation-phases`. It enumerates eight sets of situations under four enclosing contexts. Each selected form pushes a unique index onto a list. Reading the list in reverse gives the exact observable order. The compile-time observation from both implementations was the following list.

```lisp
(23 22 21 20 15 14 13 12 11 9 7 5 3 1)
```

The same workload evaluates seven families of expressions at seven inputs. These include the values immediately inside and outside the signed fixnum range. A phase error could preserve all arithmetic results and still change the list of recorded effects. This is the reason the comparison checks each of the three complete observations.

| Evidence | Result | Scope |
|---|---|---|
| Phase comparison | 32 situation cases and 49 generated expressions | Interactive evaluation, compilation and fresh load |
| Expansion trace | 127 accepted at compilation and zero during load | This generated file |
| Reviewed original expressions | 766 before and 800 after, with all earlier matches retained | Fixed set of 800, including 35 with specialized helpers |
| Local Gate checkpoint | 276 tests per checks mode and a successful typecheck | x64, tree `8c1876e0ad298520` |

The initial independent source probe failed because it attempted to define a macro named INSPECT in a package inheriting COMMON-LISP. SBCL enforced its package lock. Renaming that user definition to INSPECT-CALL made the source legal. The failure is preserved alongside the successful experiment. The remote scheduler hostname failed to resolve during the cross-host request, so this checkpoint supplies no AArch64 verdict.

The implementation is intended for trusted, synchronous programs. A compiled file is an in-memory value. It does not yet provide a portable file encoding or dependency checks. The current array access protocol covers the one-dimensional storage provided by the existing heap. THE accepts a type promise without inserting a runtime check. DEFSETF documentation metadata has no persistent representation yet. The next engineering question concerns conditions and restarts. A handler needs access to the same live dynamic context that allowed the callback in section 5 to reach FOUND.

The main integration commit is `b7dd4f7`. The reproducible phase experiment and strengthened identity check are in `ca43b40`. The ticket contains the exact Gate requests in `sources/verification.txt`, complete phase observations in `sources/phase-output.txt` and the per-expression ledger in `sources/vm-fixed-set.tsv`.
