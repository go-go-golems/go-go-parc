---
title: When a macro handles an error during Common Lisp compilation
aliases: [CTK-CL-021]
tags: [article, project, compiler-toolkit, common-lisp, conditions, macro-expansion, asdf]
status: active
type: article
created: 2026-12-16
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# When a macro handles an error during Common Lisp compilation

Changing one string in a Common Lisp source file from `"24"` to `"default"` caused the build to fail. Both strings specify a field 24 bits wide. The macro that reads the declaration understood both spellings, computed the right width and generated the same operations. The compiler nevertheless told the build system that an error had occurred. With its ordinary settings, the build system printed two warnings and produced a working application. With strict checking enabled, it rejected the file.

The difference was in the execution of the macro. The first spelling is a valid integer. For the second spelling the integer parser signals an error. The macro handles that error, checks the spelling and returns the default width. The compiler was recording the error before the macro's handler had an opportunity to act.

The correction rests on a precise rule. Let handlers established during expansion act first. Count a diagnostic when the search for a handler reaches the caller of the compiler. At that point the caller may still suppress its display. We will use that rule to explain a multi-file build and examine a different case in which the caller needs to receive an error because a macro has produced malformed code.

## 1. A declaration that runs a program

The Common Lisp implementation in the compiler toolkit, abbreviated CTK, compiles functions and files in a live Lisp session. The session contains packages, functions, macros and runtime state. When it encounters a macro call, the compiler invokes the macro's expansion function on the source form and its lexical environment. The result is a replacement form for the compiler to process. The expansion function can call ordinary functions, examine data and establish handlers while computing its result. A build therefore executes parts of the program it is compiling.

The example system, `receipt-wire`, represents an invoice number, a priority and an amount in one integer. An eight-bit version number precedes all three fields. The declaration below supplies the remaining widths to a macro named `DEFINE-LAYOUT`.

```lisp
(define-layout (invoice "16") (priority "3") (cents "default"))
```

The width of an amount is 24 bits by default. The function called by the macro is short enough to examine in full.

```lisp
(defun width-bits (text)
  (handler-case (parse-integer text)
    (parse-error (condition)
      (if (string= text "default") 24 (error condition)))))
```

A **condition** is an object describing a situation during execution. Signaling the condition initiates a search for a handler, a function that can respond to conditions of a specified type. Here `HANDLER-CASE` establishes a handler for `PARSE-ERROR` while the call to `PARSE-INTEGER` runs. If the parser succeeds, its primary value supplies the width. On a parse error control leaves the protected computation and enters the clause with the condition bound to a local variable. The clause recognizes exactly one alternative spelling. For another nonnumeric spelling it signals the error again.

Consider the first receipt in the application. Its invoice is 4,660, its priority is 5 and its amount is 208 cents. The macro computes field positions by starting at offset 8 and increasing the offset by the width of each preceding field. Bit zero is the least significant bit.

```text
 50                   27 26     24 23              8 7          0
┌───────────────────────┬─────────┬─────────────────┬────────────┐
│ cents                 │ priority│ invoice         │ version    │
│ 24 bits               │ 3 bits  │ 16 bits         │ 8 bits     │
└───────────────────────┴─────────┴─────────────────┴────────────┘
```

The macro emits an encoder named `PACKET` and a decoder named `UNPACK`. The encoder checks the range of each field, shifts the fields left by their offsets and combines them with a bitwise inclusive OR. The version appears as a literal in the emitted code. The arithmetic below shows the first record for version 1, after the range checks.

```lisp
(logior 1
        (ash 4660 8)
        (ash 5 24)
        (ash 208 27))
;; => 28002366465
```

The decoder checks the low byte and uses `LDB` to extract each field. It returns three values. Both spellings of the width give the same shifts, the same extraction positions and the same three results. Yet one spelling has an extra condition signal during expansion. To understand why that difference reached the build system, we need to inspect the compiler's own return values.

## 2. Three values from a compiler call

[`COMPILE`](https://www.lispworks.com/documentation/HyperSpec/Body/f_cmp.htm) accepts a function name and an optional definition. When the name is `NIL` and the definition is a lambda expression, the primary result is a function the caller can invoke. With a name, the compiler installs the definition and returns the name. [`COMPILE-FILE`](https://www.lispworks.com/documentation/HyperSpec/Body/f_cmp_fi.htm) reads source and returns the output pathname after a successful file compilation.

Each function also returns two logical results. The second value, `warnings-p`, tells the caller whether the compiler detected a warning or an error. The third, `failure-p`, excludes warnings of type `STYLE-WARNING` from that test. In the table, `T` is true and `NIL` is false.

| Conditions detected during this invocation | `warnings-p` | `failure-p` |
|---|---|---|
| No warnings or errors | `NIL` | `NIL` |
| Style warnings alone | `T` | `NIL` |
| At least one ordinary warning or error | `T` | `T` |

A primary result and two true flags can occur together. A compiler may produce code after diagnosing a problem. A driver can decide whether to use that product, warn the developer or reject the build. When control leaves the compiler by an exit to a handler, the driver takes that exit instead of receiving the three normal results.

We can isolate the problem without starting a build system. With `WIDTH-BITS` defined in the current package, the following program reduces the declaration reader to one expansion. The quote on the lambda expression matters. It supplies source data to `COMPILE` so that the measured compiler invocation must expand `AMOUNT-WIDTH`.

```lisp
(defmacro amount-width ()
  (width-bits "default"))

(multiple-value-bind (fn warnings failure)
    (compile nil '(lambda () (amount-width)))
  (values (funcall fn) warnings failure))
```

The first returned value answers a question about the generated program. It should be 24. The other two answer a question about how the compiler obtained that program. A useful diagnostic test must check both questions. A test that only invokes the function cannot detect the original failure.

The CTK-CL-021 experiment used one macro, `INSPECT-EXPANSION`, to vary the condition behavior while holding the compiler entry points fixed. The function case supplies a quoted lambda. The file case writes a function definition containing the same macro call and invokes `COMPILE-FILE`. A surrounding Lisp function records the product kind, the two flags and any events its handlers observed. Here are two measurements on the original compiler.

```text
ROW compile/clean       (:RETURN :FUNCTION NIL NIL NIL)
ROW compile/caught-type (:RETURN :FUNCTION T T NIL)
```

The last `NIL` in each record means the caller observed no warning events. The label `caught-type` identifies a failed integer parse. Its handler catches an error and returns 17 as the expansion. The file entry produced the same discrepancy. Steel Bank Common Lisp, or SBCL, returned two false flags for the handled parse failure in both cases. The difference is already present in the compiler's return values, before a build system examines them.

## 3. Where the diagnostic belongs in handler search

The runtime developed in [[CTK-CL-013]] represents the active handlers as a list of groups. Each group contains the type and function pairs established together by a binding form. The innermost group is first. A handler can return normally and let the search continue. It can also transfer control to another point in the program. A successful `HANDLER-CASE` clause uses the latter behavior.

The list has a useful identity property. In `apps/common-lisp/src/world/recovery-macros.ts`, the expansion of a binding creates a new list cell whose tail is the previous list. The previous list remains available to code that entered before the binding. The internal variable `CTK::*HANDLERS*` is dynamically bound. Its active value follows the calls in progress, including a call into a macro defined in another file.

Suppose the application has established a warning handler before calling `COMPILE-FILE`. Let `B` denote the list object visible on entry to the compiler. A macro then establishes a local warning handler and calls `WIDTH-BITS`, which establishes a handler for parse errors. The direction of search is from the top down.

```text
newest active group
    │
    ▼
    parse-error handler in WIDTH-BITS
    │     └── exit to clause → 24 → macro expansion continues
    ▼
    local warning handler in the macro
    │     └── normal return continues the search
    ▼
B   caller's warning handler
    │     └── may suppress printing of the warning
    ▼
    remaining caller groups, if any
    │
    ▼
    NIL
```

The parser's condition leaves the search through the first group's transfer to its clause. The search never reaches `B`. If an ordinary warning passes through the two local groups, the search arrives at `B` before invoking the caller's handler. CTK counts that warning at this point. When the caller has established no handlers, `B` is `NIL`. The search must still examine this final position or it would lose every unhandled warning in that case.

The runtime already carries the information needed to make the distinction. The compiler saves one reference at entry. The condition dispatcher compares it with the current cursor as it traverses the list. The following pseudocode omits the debugger hook and the mechanics of invoking a handler.

```text
compile(body):
    previous = active_compilation
    current = {boundary: active_handlers, warnings: false, failure: false}
    active_compilation = current
    try:
        product = body()
        return values(product, current.warnings, current.failure)
    finally:
        active_compilation = previous

signal(condition):
    owner = active_compilation
    cursor = active_handlers
    loop:
        if owner exists and cursor is owner.boundary:
            if condition is a WARNING or an ERROR:
                owner.warnings = true
                if condition is not a STYLE-WARNING:
                    owner.failure = true
        if cursor is NIL:
            return
        group = first(cursor)
        cursor = rest(cursor)
        for handler in matching members of group, in order:
            call handler with active_handlers bound to cursor
```

The implementation is in `Conditions.compiling` and `Conditions.signal` in `apps/common-lisp/src/world/conditions.ts`. A list reference is a Lisp word, a stable identity in CTK's managed heap. The machine retains the live dynamic bindings during nested execution. Comparing the two words checks whether this particular shared tail has been reached. Comparing list lengths would lose that information. Copying the list would destroy the very identity that the comparison uses.

There are two tempting places to perform the accounting without saving a boundary. Counting on entry to `signal` was the original implementation. It records every parse error even if a macro resolves it immediately. Counting at the end of `signal` has a different problem. An exterior handler may transfer control to suppress a warning before the search reaches its end. That warning has already reached the compiler. The shared tail identifies the point between these two events.

## 4. The effect of moving a handler

`WARN` establishes a restart named `MUFFLE-WARNING`. A restart makes a recovery action available to a handler while the operation is active. Selecting this particular restart returns from `WARN` without printing the warning. The following examples vary the location of the handler that selects the restart.

```lisp
(defmacro local-warning ()
  (handler-bind ((warning #'muffle-warning))
    (warn "inside expansion"))
  17)

(defmacro outward-warning ()
  (warn "visible to caller")
  17)

(compile nil '(lambda () (local-warning)))

(handler-bind ((warning #'muffle-warning))
  (compile nil '(lambda () (outward-warning))))

(compile nil '(lambda () (outward-warning)))
```

The first two calls suppress the printed warning. In the first call, the macro establishes its handler after compilation has begun. It transfers to the restart before dispatch reaches the saved list. In the second call the handler was already present on entry to the compiler. Dispatch reaches the saved list and marks both flags before calling the handler. The third call displays the ordinary warning. Its flags agree with those of the second call in CTK.

The following table combines the measured function and file cases. Each pair lists `warnings-p` followed by `failure-p`. “Caller observes” means a matching handler records the event and returns normally.

| Action inside expansion | CTK before | CTK after | SBCL |
|---|---|---|---|
| Return a literal | `NIL NIL` | `NIL NIL` | `NIL NIL` |
| Catch an explicit error locally | `T T` | `NIL NIL` | `NIL NIL` |
| Catch the failed integer parse locally | `T T` | `NIL NIL` | `NIL NIL` |
| Muffle an ordinary warning locally | `T T` | `NIL NIL` | `NIL NIL` |
| Caller observes an ordinary warning | `T T` | `T T` | `T T` |
| Caller observes a style warning | `T NIL` | `T NIL` | `T NIL` |
| Caller muffles an ordinary warning | `T T` | `T T` | `NIL NIL` |
| Caller muffles a style warning | `T NIL` | `T NIL` | `NIL NIL` |
| Signal a plain condition | `NIL NIL` | `NIL NIL` | `NIL NIL` |

The exterior suppression rows document an implementation choice. The CTK interface already promised that a caller could suppress display without losing the diagnostic result. The measured SBCL configuration cleared the flags in these cases. A cross-implementation test that required exact agreement on every row would change the CTK contract. The permanent test checks the documented result for each implementation.

Two additional details influence the interpretation of such a comparison. First, `SIGNAL` on an object of type `STYLE-WARNING` has no obligation to supply the restart that `WARN` supplies. In the separate bare-signal experiment CTK returned `T NIL` and the SBCL driver observed an error after seeing the style warning. An initial SBCL script terminated while attempting to use an unavailable restart. The retained comparison loads the same source explicitly in a noninteractive process. This is why the table uses `WARN` for its warning cases.

Second, `ERROR` and `WARNING` are the actual classes being tested. Classifying every `SERIOUS-CONDITION` as an error would also classify `STORAGE-CONDITION`, a separate subclass. The focused compiler test signals an ordinary instance of that class to check the classification. It makes no claim about recovery from an exhausted heap.

### A handler can signal another condition

A caller's warning handler may perform a computation of its own. The following test makes that computation signal an error object without requesting the debugger. The macro `ADVICE` generates a style warning.

```lisp
(defmacro advice () (warn (make-condition 'style-warning)) 44)

(handler-bind ((warning (lambda (condition)
                          (signal (make-condition 'error))
                          (muffle-warning condition))))
  (multiple-value-bind (fn w f)
      (compile nil '(lambda () (advice)))
    (values (funcall fn) w f)))
;; => 44, T, NIL
```

The first search reaches the caller's list and records a style warning. While a handler runs, the active group and all the more recent groups are temporarily absent from the search chain. The signal inside the handler therefore begins *after* the saved list. The second search never visits that list. It leaves `failure-p` false. A single flag saying that a compiler was running would incorrectly charge the second condition to that compiler.

### Nested compilations can share the same list

Suppose the macro invokes `COMPILE` without installing any intermediate handlers. The parent and child can save the same list object. Which compilation receives a warning that reaches it? The dispatcher uses the innermost active compilation. The dynamic extent of the call determines the owner, and the list position determines whether the condition reaches that owner.

The measured child case uses an exterior handler to muffle an ordinary warning. The caller records both the warning event and the result reported by the child.

```text
ROW compile/child (:RETURN :FUNCTION NIL NIL (:WARNING (:INNER T T)))
```

The two false flags belong to the outer function. The inner call reports both flags true. Returning from the child restores the parent's diagnostic state. A `finally` clause in `Conditions.compiling` performs the same restoration when a child leaves through a nonlocal transfer. The regression test exercises this case by warning in the child, transferring a value to an enclosing `CATCH` and signaling a style warning in the parent. The compiled function returns the transferred value, 45. Its compiler reports `T NIL`, accounting for the parent's style warning alone.

## 5. A source error that the caller must receive

Now let a macro produce `(if t)`. The syntax of `IF` requires a test and a consequent, with an optional alternative. The compiler discovers the missing consequent while resolving the expanded code. This error originates in the source being compiled. The Lisp program that requested compilation has a reason to handle it.

```lisp
(defmacro generated () '(if t))

(let ((events nil))
  (handler-case
      (unwind-protect (compile 'result '(lambda () (generated)))
        (push :cleanup events))
    (program-error ()
      (push :handled events)
      (reverse events))))
;; CTK => (:CLEANUP :HANDLED)
```

The CTK resolver checks the structure of a form while assigning names to bindings. It runs in the JavaScript host. The original resolver constructed a JavaScript exception containing a location and the reason. The host observed `<compile>:0: wrong number of operands` for a lambda expression constructed from Lisp data. In the measured file it saw `broken.lisp:42: wrong number of operands`. The host had a useful message, but the Lisp clause never ran. Another generated expansion, `(locally (declare (special 10)) 17)`, reached the declaration processor and escaped with `expected a variable name`.

The runtime already distinguishes a failed Lisp check from an exception in its host implementation. `fault` in `src/world/faults.ts` raises a `LispFault` carrying the intended Lisp condition type, the message and any condition fields. Its default type is `PROGRAM-ERROR`. The resolver's source rejection helper now uses this function. So do the checks for an empty declaration and an invalid `SPECIAL` target.

```text
Lisp caller
    │
    ├─ COMPILE or COMPILE-FILE
    │    └─ expand macro → resolve generated form → failed source check
    │                                                   │
    │                                              LispFault
    │                                                   ▼
    │                               machine dispatch → Conditions.problem
    │                                                   │
    │                                        signal PROGRAM-ERROR
    │                                                   │
    └─ protected cleanup runs ← selected Lisp handler ───┘
          │
          ▼
       execute the HANDLER-CASE clause
```

The order of selection and execution matters. In `recovery-macros.ts` the handler generated for a `HANDLER-CASE` clause transfers a zero-argument function to an enclosing block. The transfer runs intervening protected cleanups. The block then calls the function to execute the clause. The test in `test/compiler-interface.test.ts` records `(:CLEANUP :HANDLED)`. It performs the failed compilation inside another macro. The surrounding compiler completes with two false flags and the resulting function returns 48. A later definition of the same macro generates 49. A new call to `COMPILE` installs a working named function in that same session.

A file test performs the corresponding operation with `COMPILE-FILE`. The handler observes that `*COMPILE-FILE-PATHNAME*` has returned to its earlier value. The corrected file compiles and its result can be loaded by a fresh session. The test then installs a JavaScript subscriber with `session.onCompile` that throws a host exception. The exception remains visible to the embedding program even when Lisp surrounds the file compilation with a handler for `ERROR`. A blanket conversion of exceptions at the session boundary would mask this distinction.

[The compiler's exceptional situations](https://www.lispworks.com/documentation/HyperSpec/Body/03_be.htm) permit a compiler to handle errors and continue under an implementation-specific strategy. The measured SBCL returned a product and two true flags for both malformed expansions. CTK transfers to the caller's `PROGRAM-ERROR` clause. Those results support different recovery strategies. The CTK test verifies that the caller can submit corrected code and execute it successfully. It does not assert that every malformed Lisp input now follows this route.

## 6. From macro expansion to an ASDF decision

The Lisp system that exposed the original defect consists of four source files. ASDF is the Common Lisp facility used here to describe a system, plan its prerequisites and perform build operations. UIOP supplies portability services used by ASDF, including its file compilation support. The experiment uses a private copy of ASDF 3.3.7.3, with the CTK implementation support introduced in CTK-CL-017. SBCL loads its own copy of the pinned ASDF source.

```lisp
(asdf:defsystem "receipt-wire"
  :description "Generate compact receipt records from a field layout"
  :serial t
  :components ((:file "package") (:file "schema")
               (:file "codec") (:file "report")))
```

The serial relationship makes the order of compilation and loading part of the example. `PACKAGE` creates the package and defines functions for recording events. `SCHEMA` defines the version variable, the parser and the macro. Its definitions must be available when `CODEC` invokes `DEFINE-LAYOUT`. `REPORT` defines the application that calls the generated functions. The ASDF plan loads the provider before compiling the dependent file. ASDF calls the compilation operation for one source component `COMPILE-OP`.

Where does the generated code run? The file compiler in [[CTK-CL-012]] processes top-level forms in order. At each step it expands the head of the form before deciding how to process it. The macro emits a top-level `PROGN`. The compiler processes its children in the same top-level context, which is precisely what allows generated `EVAL-WHEN` forms to specify file phases. The following sketch omits the field calculations.

```lisp
(progn
  (eval-when (:compile-toplevel) (note :generated-compile))
  (eval-when (:load-toplevel) (note :generated-load))
  (defun packet (invoice priority cents) ...)
  (defun unpack (record) ...))
```

The compiler uses a file mode containing an output builder and a flag called `alsoNow`. In ordinary file mode it prepares code for later loading. With `alsoNow` in effect it also evaluates the selected body during compilation. A compile-only form can instead be evaluated immediately with no file output. The relevant part of `KernelSession.process` can be written as follows. The letters `C`, `L` and `E` mean the presence of `:COMPILE-TOPLEVEL`, `:LOAD-TOPLEVEL` and `:EXECUTE` in an [`EVAL-WHEN`](https://www.lispworks.com/documentation/HyperSpec/Body/s_eval_w.htm) form.

```text
process_eval_when(body, mode, C, L, E):
    if this is ordinary evaluation:
        if E: evaluate body
        return

    now = C or (E and mode.alsoNow)
    if L:
        process body in file mode with alsoNow = now
    else if now:
        mark a compile-only effect
        evaluate body now
```

Each call to `NOTE` prepends an event to a Lisp list. `HISTORY` reverses the list so we can read the events in order. The driver clears the list before each subsequent build. An event in `CODEC` uses both compile and load situations. The macro itself records `:EXPAND` before reading the field widths. The generated form records the two distinguished phase events. `REPORT` records its compile and load events separately. Inside the ordinary function `SUMMARY`, an `EVAL-WHEN` with `:EXECUTE` records `:RUN` when the function executes. The following trace shows the first build from an empty application state, also called a cold build. CTK and SBCL produced the same event order.

```text
(:SCHEMA-COMPILE :SCHEMA-LOAD
 :CODEC :EXPAND :GENERATED-COMPILE
 :CODEC :GENERATED-LOAD
 :REPORT-COMPILE :REPORT-LOAD
 :RUN)
```

One can now locate the original failure. After building with explicit widths, the experiment changed the amount width to `"default"`, cleared the event history and made another request. The driver asks the build system to raise an error when the file compiler reports failure.

```lisp
(let ((asdf:*compile-file-failure-behaviour* :error))
  (asdf:load-system "receipt-wire"))
```

The first strict CTK run recorded these lines. The observer caught the build condition so that it could still read the history.

```text
CTK fallback BUILD (:ERROR UIOP/LISP-BUILD:COMPILE-FILE-ERROR) COMPILED
CTK fallback HISTORY (:CODEC :EXPAND :GENERATED-COMPILE)
```

The final `:GENERATED-COMPILE` event proves that the macro returned a form and the compiler reached the generated compile-time body. The empty list of completed compilations after `COMPILED` shows that `COMPILE-OP` for `CODEC` did not finish successfully. The strict driver rejected the result of the compilation before executing any of the file's load-time forms.

After the handler change the same edit completed the `CODEC` and `REPORT` compilations and produced the following suffix.

```text
(:CODEC :EXPAND :GENERATED-COMPILE
 :CODEC :GENERATED-LOAD
 :REPORT-COMPILE :REPORT-LOAD
 :RUN)
```

The schema was already installed in this session, so its two events are absent. The history also shows why the failure requires more than a test of the final function. A caller might still have a working function from a previous successful build. The phase trace distinguishes the execution of that old function from a successful installation of the edited source.

## 7. Distinguishing an incremental build from a stored result

The declaration edit deliberately leaves the amount width unchanged. A stale build could therefore return the right number for the wrong reason. The experiment uses a second change with a predictable arithmetic consequence. It changes `*VERSION-BYTE*` in `SCHEMA` from 1 to 2. Because the macro inserts that value into the generated functions, the low byte of each encoded record must increase by one. The decoder must accept the new version.

The experiment restores each edited file's previous modification time. CTK's ASDF integration records the input paths of the action and its dependencies, hashes their contents and checks the corresponding build record when ASDF considers an action current. The check includes the compiler revision, the implementation context and the output's digest. The inputs for this example follow the declared component dependencies. This makes a content change observable even when the modification date is unchanged. ASDF still supplies the dependency order and performs the operations.

The following table lists completed source-file compilations. The application runs after each build, so the unchanged load still records a call.

| Step | Completed compilations | First encoded record | Observable history |
|---|---|---:|---|
| First load | PACKAGE, SCHEMA, CODEC, REPORT | 28,002,366,465 | Full |
| Unchanged load | None | 28,002,366,465 | `:RUN` only |
| Version 2 in provider | SCHEMA, CODEC, REPORT | 28,002,366,466 | Full |
| Default amount width | CODEC, REPORT | 28,002,366,466 | From the first `:CODEC` |
| Explicit width restored | CODEC, REPORT | 28,002,366,466 | From the first `:CODEC` |

The report validates more than the low byte. It encodes three records, decodes them, checks equality with the original rows and sums the amounts. It also supplies a priority of 8, which lies outside the three-bit field, and an encoded record with version zero. Here is the complete version 2 result.

```lisp
((28002366466 137455795970 2251799796909826)
 T 16778447 :RANGE :VERSION)
```

The list of integers gives three observations of field placement. The boolean checks a round trip. The total checks the application calculation. The two keywords record rejection of the invalid priority and version. An encoder and decoder with the same incorrect shifts could still pass the round trip. The test therefore calculates expected integers independently using the specified bit offsets and JavaScript `BigInt` arithmetic.

Two new sessions test different persistence obligations. The original session records the output of each completed compilation, saves a Lisp image and closes. A fresh session loads the four output files in their observed order. Only those files supply the definitions. Their load-time forms must run, but the compiler's actions and the macro that generated the codec have already completed. The recorded history contains only load-time effects and the application call.

```text
(:SCHEMA-LOAD :CODEC :GENERATED-LOAD :REPORT-LOAD :RUN)
```

The other session restores the saved image. A Lisp image contains the state of an already initialized system. The host reconnects its file provider, source registry, artifact revision and execution backend during restoration. The first unchanged build completes without a source compilation and records only `:RUN`.

The next operation changes the codec to `"default"` a second time. The restored definition of the macro and its local handler must now participate in a new compilation. The build again compiles `CODEC` and `REPORT`. Finally, the experiment changes the version from 2 to 3 while retaining the default width. `SCHEMA`, `CODEC` and `REPORT` compile, and the first record becomes 28,002,366,467.

The SBCL reference performs five forced builds in separate processes. It checks the packets and the cold phase order at the initial source, the version 2 edit, the fallback, the return to the explicit width and the version 3 edit. It provides independent evidence about the meaning of each program. Decisions to skip components in a warm CTK session are checked against the dependency and event observations in CTK itself.

## 8. Did the generated functions run natively?

The Common Lisp implementation can execute verified bytecode in a virtual machine or use the native backend described in [[CTK-CL-016]]. A native function can suspend to request a service from the Lisp machine and later resume in generated code. The work in [[CTK-CL-RET5]] eliminated machine-code invocations at certain positions where the execution would proceed immediately to a runtime service. A count of Lisp calls, a count of runtime services and a count of machine-code invocations therefore measure different things.

This matters when checking a small program in a large system. A global native invocation count could include the compiler, the build system, the source expression used to enter the application and any previously loaded functions. Even an observation around `SUMMARY` alone could succeed if some of its callees were interpreted.

The test calls the generated functions separately using `Session.call`. This method enters an existing Lisp function through a live word in the same session. It can accept a symbol, in which case it uses the current definition, or a particular function object. A symbol is appropriate here because the test needs to observe a replacement definition after each rebuild.

The following excerpt shows the direct call for the largest payload. The fixed integers fit the immediate integer representation of this Lisp system.

```ts
const pkg = session.world.package('RECEIPT-WIRE')
const symbol = pkg.intern('PACKET')
const fields = [65535n, 7n, 16777215n].map(n => session.world.heap.integer(n))
const before = session.describe().native.invocations
const encoded = session.call(symbol, ...fields)
const delta = session.describe().native.invocations - before
```

All 43 payload bits are set in this case. The expected integer is `2^51 − 2^8 + version`. A second direct call supplies this word to `UNPACK` and checks all three returned values. A third enters `SUMMARY`. The counters bracket each of the three calls independently, with no Lisp reader or newly compiled wrapper between the two observations.

On x86-64 and AArch64 the native runs both reported differences of 20, 10 and 199 for `PACKET`, `UNPACK` and `SUMMARY`, respectively. The same values appeared at all nine application checks with each toolkit check setting. Both virtual machine runs recorded three zeros at every check. A native interval includes work in its callees. The evidence establishes native activity while executing each named computation. It does not attribute every invocation to a particular instruction or determine the speed of the code. The assertions require a positive difference for each native call, leaving the optimizer free to change the exact counts.

The initial test boots ASDF in the VM and selects the requested backend for the application. In the image test the restoration callback selects the backend before the runtime reinstalls the saved programs. The native image test therefore also checks the ability to restore the build system as native functions and run a subsequent compilation through it.

## 9. Review and reproduce the result

The implementation is in `apps/common-lisp` in the compiler toolkit repository. The principal changes are `af9b9ce` for condition accounting, `9838d8e` for source rejection and `243a2c4` for the multi-file test. A reader investigating another failure can start at the point corresponding to the observation.

| Question | Source or test under `apps/common-lisp` |
|---|---|
| Where does a compiler call acquire its diagnostic state? | `src/world/compiler-symbols.ts`, `installCompilation`, and the file callback in `src/world/session.ts` |
| Which handler groups can see the condition? | `src/world/conditions.ts`, `Conditions.signal`, and `src/world/recovery-macros.ts` |
| Where is a source error converted to a Lisp condition? | `src/world/resolve.ts`, `src/world/environment.ts`, `src/world/faults.ts` and `src/world/machine.ts` |
| Why did a generated form run at this phase? | `src/world/session.ts`, `KernelSession.process`, and `test/phases.test.ts` |
| Why did ASDF recompile a dependent file? | `src/systems.ts` and `src/system-facts.ts` |
| What remains usable after a compiler call fails? | `test/compiler-interface.test.ts` and `test/compile-file.test.ts` |

The full project checkpoint, `r9476`, ran all 372 scheduled items on the submitted source tree `373ddf0034220a0a`. Gate is the repository's test scheduler. Its items identify work units, and a single unit can execute many test cases. Common Lisp passed 802 tests with the toolkit's internal checks disabled and the same 802 with checks enabled on each of x86-64 and AArch64. The dependent workbench passed 56 tests in each mode on x86-64. Both applications passed their TypeScript checks. The focused compiler and condition run repeated 65 of the Common Lisp tests on both targets.

The experiment directory is `ttmp/2026/12/16/CTK-CL-021--common-lisp-compiler-diagnostics-and-phase-effects`. The archive separates observations of the initial defect, the change to handler search, the recovery checks and the final application runs. These commands inspect the raw evidence from the repository root.

```sh
ticket=ttmp/2026/12/16/CTK-CL-021--common-lisp-compiler-diagnostics-and-phase-effects
grep '^PASS' "$ticket/sources/06-checkpoint.txt"
bash "$ticket/scripts/03-observations.sh"
gzip -dc "$ticket/sources/02-strict-vm.txt.gz" | grep 'fallback'
gzip -dc "$ticket/sources/04-compare-ctk.txt.gz" | grep 'ROW compile/'
gzip -dc "$ticket/sources/04-compare-sbcl.txt.gz" | grep 'ROW compile/'
gzip -dc "$ticket/sources/06-remote-schema-native-arm64.txt.gz" | grep 'CTK restored'
```

The ticket's `scripts/01-conditions.lisp` defines the shared macro and observer. `scripts/01-conditions.mjs` checks the ordered records. Sixteen macro inputs exercised through two entry points give 32 records per run. `scripts/receipt-wire/` holds the four source files and system definition. `scripts/02-schema.mjs` controls the provider edits and session lifetimes. `scripts/02-reference.lisp` performs an independent forced load with SBCL. The test sources and the ASDF bootstrap are trusted inputs in a private directory. The experiment exercises these four files and the resolver and declaration checks identified above. Additional compiler analyses, deferred warnings and recovery for other malformed input require separate tests.

The diagnostic rule is local to a single compiler call. A handler inside the expansion can finish a computation before a condition reaches the compiler. When the search for a warning or error reaches the compiler's entry list, the compiler records the diagnostic and the caller still determines what to do about it. Preserving that distinction allowed a valid default width to compile under a strict build policy. Preserving the Lisp control context at a rejected source form allowed the same caller to correct the program and compile again.
