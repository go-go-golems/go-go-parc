---
title: Condition handling and restart selection in a live Common Lisp machine
aliases: [CTK-CL-013]
tags: [article, project, compiler-toolkit, common-lisp, conditions, debugging, virtual-machines]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Condition handling and restart selection in a live Common Lisp machine

A Common Lisp program can select a recovery action while the function that detected the problem is still running. The action can return an ordinary value to the selecting function. It can also cause control to leave several active calls, execute intervening cleanups and resume at a different lexical position. An implementation has to preserve enough state to make both outcomes possible.

This chapter examines that requirement in the Common Lisp compiler in `compiler-toolkit`. CTK-CL-013 added condition classes, handlers, restarts, interactive correction, dynamic binding by symbol and a source-aware debugger to the persistent bytecode machine. The preceding work on [[CTK-CL-012]] established a compiler capable of executing user-defined macro functions during expansion. Both features depend on the ability to enter the same machine synchronously while an earlier invocation is still active. The code references below are relative to `apps/common-lisp/` unless indicated otherwise.

## Three observations during one recovery

Start with the following definitions from the ticket's `scripts/02-probe.lisp`. A condition is a Lisp object describing a situation. This definition adds a slot for an index and a function that can write a description of the situation to a stream. A value supplied to `:index` is available through the reader `requested-index`.

```lisp
(define-condition input-required (error)
  ((index :initarg :index :reader requested-index))
  (:report (lambda (c stream)
             (format stream "Index ~D" (requested-index c)))))

(defparameter *where* :outside)
(defparameter *events* nil)
```

A handler is a function selected by the type of a condition. A restart is an operation established for a particular dynamic extent. The routine below installs a handler for INPUT-REQUIRED and establishes a restart named SUPPLY. The handler is outside the restart in the source. At the time the handler runs, the restart is active. The distinction between lexical placement and dynamic extent is essential to the example.

```lisp
(defun trial ()
  (handler-bind
      ((input-required
         (lambda (c)
           (push (list :handle *where* (requested-index c))
                 *events*)
           (invoke-restart 'supply 12))))
    (restart-case
        (let ((*where* :signaling))
          (unwind-protect (error 'input-required :index 3)
            (push (list :cleanup *where*) *events*)))
      (supply (x)
        :report "Supply the missing value"
        (push (list :resume *where* x) *events*)
        (values x (1+ x))))))
```

The return packet of TRIAL is `(12 13)`. A packet is the ordered sequence of all values returned by an expression. Both the reference implementation and the CTK machine produced these events in chronological order.

| Event | Value of *WHERE* | Additional data |
|---|---|---|
| Handler entry | `:SIGNALING` | Index 3 |
| Protected cleanup | `:SIGNALING` | None |
| Clause execution | `:OUTSIDE` | Replacement 12 |

The handler can inspect the binding inside the LET, even though its lambda was defined outside the LET. The cleanup still sees the same value because the protected region ends before the LET does. The restart clause executes after the LET has exited. Any implementation that removes the signaling frame before running the handler will get the first observation wrong. A direct call of the clause body inside the handler will get the third observation wrong.

```mermaid
sequenceDiagram
    participant F as Signaling function
    participant S as Condition service
    participant H as Handler
    participant M as VM transfer
    participant R as Recovery clause
    F->>S: ERROR with index 3
    S->>H: Call with condition in active scope
    H->>M: Invoke SUPPLY with 12
    M->>F: Execute protected cleanup
    F-->>M: Cleanup returns normally
    M->>M: Restore prior dynamic bindings
    M->>R: Apply selected clause
    R-->>M: Return values 12 and 13
```

The [Common Lisp condition system](https://www.lispworks.com/documentation/HyperSpec/Body/09_a.htm) provides the language vocabulary. The trace above is an execution result. It also identifies where each responsibility belongs in the implementation.

## How a condition becomes inspectable data

The machine represents Lisp values as 64-bit words. A heap handle identifies a mutable or immutable object in a compacting arena. Object identity remains stable when the collector moves the payload. `src/world/condition-classes.ts` uses records for conditions. The first field is a type symbol. The remaining fields are alternating slot names and values for instance storage. The slot names are identities in the current world. Two packages can contain same-spelled symbols without conflating the corresponding slots.

```text
Condition object             Effective definition
----------------             --------------------
INPUT-REQUIRED      ------>  direct parent ERROR
INDEX                        initarg :INDEX
3                            reader REQUESTED-INDEX
                             report function
```

Constructing an instance requires more than copying keyword arguments. DEFINE-CONDITION has executable subforms. The expander emits ordinary functions for initialization expressions and an ordinary function reference or string for the report. A compiled file can therefore reconstruct the definition in its target world. A class slot stores its value on the defining class. Two instances inheriting that class slot refer to the same location. An instance slot has separate storage in each condition.

`src/world/types.ts` computes the precedence order from the direct parent lists. A condition can have several parents. SIMPLE-TYPE-ERROR, for example, has the initialization and reporting behavior of SIMPLE-CONDITION and the datum and expected type of TYPE-ERROR. Resolving the effective slot declarations determines the accepted initialization keys, applicable type constraints and inherited initialization expression. The inherited reader locates the slot in the receiver. A separate marker distinguishes an unbound slot from a bound slot containing NIL.

The service installs standard readers such as `type-error-datum`, `cell-error-name` and `arithmetic-error-operands`. The compiler does not need a new instruction for each reader. Installing an ordinary function in the world's function cell gives a reader the same calling convention as a user function. The implementation is an intermediate step toward general generic-function dispatch. At this revision, a condition reader resolves its applicable definition through the condition registry. A test requiring the reader itself to be a generic function is outside the measured set.

### Detecting a Lisp fault at its source

The argument checker for division has the actual Lisp operands, their exact rational representation and the operation name. This is the point at which it can construct an accurate description of division by zero. An outer catch seeing only a string could no longer recover those relationships reliably.

```lisp
(handler-case (/ 2 3 0)
  (division-by-zero (c)
    (values (arithmetic-error-operation c)
            (arithmetic-error-operands c))))
```

The results are the symbol `/` and the list `(2 3 0)`. An absent function supplies its name. A compound SETF name is reconstructed as a list containing SETF and the accessor symbol. A checked list operation supplies the offending datum and the type required at that point. These values can themselves require tracing.

`src/world/faults.ts` defines an internal carrier for a recognized Lisp operation failure. The dispatcher passes the carrier to `Conditions.problem` before unwinding. The service protects its fields while allocating the condition. If every handler declines and no debugger action transfers control, the machine attaches the source location and propagates a diagnostic through its existing cleanup machinery. It treats implementation errors such as a missing code pool as host failures. Converting every host exception into an ordinary Lisp condition would let IGNORE-ERRORS mask defects in the compiler.

## Handler search in the active stack

HANDLER-BIND evaluates its handler expressions and creates one group of type and function pairs. Groups are ordered from the newest establishment to the oldest. Within a group, handlers are considered from left to right. A returning handler declines. The values it returns do not determine the result of SIGNAL.

A nested signal inside a handler must search the handlers outside the active group. This requirement determines the temporary binding in `Conditions.signal`. The following pseudocode uses `tail` to mean the groups older than the one being considered.

```text
cursor = current handler groups
while cursor has a group
    group, tail = split(cursor)
    for each pair in group in source order
        if the condition satisfies the pair's type
            bind handler groups to tail
                call the handler with the same condition
    cursor = tail
```

On an ordinary return the search continues inside the current group. On a nonlocal transfer the temporary binding is restored as control exits. The implementation uses `Machine.withBinding` to delimit host operations, and ordinary special bindings for groups introduced by compiled Lisp. The same stack supports PROGV, which accepts lists of symbols and values computed at runtime. When there are fewer values than symbols, the extra bindings are present but unbound. Reading such a variable signals UNBOUND-VARIABLE even if a global definition exists.

The caller of `signal` decides what to do when the search completes normally. SIGNAL returns NIL. ERROR calls the debugger. WARN reports the condition on the error output stream unless a handler used MUFFLE-WARNING. CERROR offers CONTINUE and allows the interrupted program to resume through that action. These policies use one search procedure.

## Choosing an action and selecting a destination

`src/world/restarts.ts` records a restart's name, function, report, interactive argument function and applicability test. A name is insufficient to identify a choice. Two nested scopes can offer actions with the same name and an anonymous action can have NIL as its name. Enumeration returns objects in dynamic order. The debugger assigns display IDs local to that stop.

A condition can limit the actions that should be presented to a handler. WITH-CONDITION-RESTARTS creates a dynamic association between a specific condition and a list of restart objects. A restart associated with several conditions is available for a matching condition. Unassociated actions remain candidates. A query without a particular condition permits every association. The test function can further restrict applicability. These are the selection rules of [COMPUTE-RESTARTS](https://www.lispworks.com/documentation/HyperSpec/Body/f_comp_1.htm).

For a direct signaling form protected by [RESTART-CASE](https://www.lispworks.com/documentation/HyperSpec/Body/m_rst_ca.htm), an implicit association also applies. The expander first resolves a macro call that may produce the signaling form. The generated call evaluates the arguments once, creates one condition and associates the new restart group with that object. The handler must receive exactly the object used to construct the association. An independent signal inside a protected PROGN is a different case.

### Returning actions and nonlocal clauses

A function supplied to RESTART-BIND can return to INVOKE-RESTART. Its full packet becomes the result of the invocation. The following expression consumes two values inside the establishing scope and returns their sum, 25.

```lisp
(restart-bind ((supply (lambda (x) (values x (1+ x)))))
  (multiple-value-bind (a b) (invoke-restart 'supply 12)
    (+ a b)))
```

A clause supplied to RESTART-CASE transfers outside the protected region. The compiler in `src/world/recovery-macros.ts` builds a zero-argument closure containing the selected clause call. A nonlocal return carries that closure to an enclosing block. The receiving code invokes the closure after the old dynamic state has been restored.

```text
block finished
    call the function returned by
        block selected
            return from finished with
                protected computation with restart functions installed
                    on selection with arguments
                        return from selected with
                            a closure that will apply the chosen clause
```

The two exits preserve zero, one or multiple return values. The ordinary result exits FINISHED directly. A selected clause receives the original arguments after unwind. HANDLER-CASE uses the same structure. Its optional success clause sees all the ordinary return values outside the handler bindings.

The destination of a built-in CONTINUE can belong to a suspended host operation. `Machine.withEscape` creates a temporary continuation for that extent. `Restarts.offer` associates it with the action and removes it on exit. The host procedure table has a fixed entry for the operation. A loop calling WARN does not need to append one permanent host function on each iteration.

```mermaid
flowchart TD
    A[Invoke selected action] --> B{Action returns normally}
    B -->|Yes| C[Deliver its result packet to the invoker]
    B -->|No| D[Locate the destination while frames are active]
    D --> E{Protected region on the way}
    E -->|Yes| F[Save pending transfer and execute cleanup]
    F --> G{Cleanup transfers}
    G -->|Yes| D
    G -->|No| E
    E -->|No| H[Resume at the selected destination]
```

An unsuccessful search for a transfer destination is itself recoverable. A previous implementation marked intervening exits inactive as it searched for a matching THROW target. If no target existed, a handler for CONTROL-ERROR could find its own exit invalidated. Commit `eaabb8c` changed the ordering. First find the destination. Only after a successful search may the machine abandon the intervening exits. An executable example signals an unmatched THROW inside HANDLER-CASE and recovers through the active clause.

## The debugger as a synchronous client

The compiler uses the toolkit's `Documented` and `Collection` abstractions for frame and restart inspection. The client can enumerate restart descriptions without invoking report functions. This matters because a report is Lisp code. It can allocate, write to a stream, modify a counter or signal another condition. An explicit call to `report()` requests the report. A saved description remains available after a stop. An action that invokes code expires as soon as its callback returns or leaves through a nonlocal transfer.

```ts
import { Session, printer } from '@go-go-golems/ctk-common-lisp';

const session = new Session().debug(stop => {
  console.log(stop.type, stop.frames().describe());
  for (const action of stop.restarts().filter(r => r.name === 'SUPPLY')) {
    console.log(action.report());
    const [value] = stop.evaluate('(+ 10 2)');
    action.invoke(value);
  }
});

try {
  const result = session.evaluate(
    '(restart-case (error "missing") (supply (x) (values x (1+ x))))'
  );
  const output = printer(session.world);
  console.log(result.map(value => output.print(value)));
} finally {
  session.close();
}
```

`stop.evaluate` starts a new lexical environment while retaining active dynamic bindings. A client can inspect the saved lexical values in a frame. It cannot mutate a suspended lexical variable merely by typing its name into a fresh evaluation. The distinction prevents accidental confusion between an optimized local, a captured cell and a similarly named special.

The debugger runs after the Lisp debugger hook has had an opportunity to act. The hook receives the condition and the previous hook value, with the hook dynamically disabled during its own invocation. BREAK bypasses that hook and offers a CONTINUE action. A noninteractive batch caller can leave the default policy in place. The source-aware diagnostic then propagates through the normal cleanup path.

### Terminal input and output

The command-line client in `src/repl.ts` owns one buffered reader for the entire submission. A line can contain a form which requests another line before the first submission returns. The same reader services the debugger and the interactive correction functions used by ASSERT and CHECK-TYPE. Keeping unconsumed bytes in one buffer prevents the main loop from consuming an action selection in advance.

The recorded transcript suspended FAIL-HERE on a SIMPLE-ERROR. The command `:stack` showed FAIL-HERE and the top-level frame. The command `:locals 0` showed argument N equal to 4 and lexical Y equal to 5. The expression `:eval *x*` produced 12. The action `:invoke 0 *x* (length "a  b")` supplied 12 and 4, including both spaces in the string. The protected cleanup printed once. The selected clause returned 16 and the restored outer value 1.

In a second submission CHECK-TYPE requested an integer in place of `:BAD`. The client selected STORE-VALUE interactively and entered `(+ 40 2)`. The compiled place writer stored 42, and the retry read the updated place. The implementation uses the five-value place expansion protocol from [[CTK-CL-012]]. A side-effecting address computation must remain stable as the code retries the type test.

The string stream used by a condition report is an ordinary heap record. Its accumulated chunks form a traced list. `GET-OUTPUT-STREAM-STRING` consumes that list and returns the accumulated string. This implementation handles the FORMAT controls needed by the measured reports. Full stream protocols, more general formatting and pathname operations belong to CTK-CL-014C.

## What the measurements establish

The new differential set began with a census of 21,829 registered upstream tests. The condition chapter contained 673 registrations. Another query identified 2,801 registrations mentioning the SIGNALS-ERROR helper. Twenty-four appeared in both sets. The union contained 3,450 registrations, including 2,572 located original bodies. The review selected 866 originals with the dependencies available in this implementation. The remaining 1,706 located originals in that union were outside the reviewed set.

| Checked behavior | Original bodies | Observation |
|---|---:|---|
| Ordinary condition-system behavior | 234 | Entire result packet |
| PROGRAM-ERROR | 477 | The requested condition family |
| TYPE-ERROR | 150 | Condition family and a datum that does not satisfy its expected type |
| UNDEFINED-FUNCTION | 3 | Requested symbol identity in the name reader |
| CONTROL-ERROR | 2 | Missing applicable action |

A helper that returned true for any error would accept an absent function where the test requires a bad argument type. The VM-side SIGNALS-ERROR helper is specialized to the reviewed non-inline calls. Its handler verifies the requested type, checks the relevant readers and exercises the condition report. The six independent controls include a consistent datum and type that must fail the error check, a mismatched cell name, a different error that must propagate and a successful multiple-value call. None of the six enters the original-test count.

The first complete comparison agreed on 865 cases. WARN.14 supplied an existing warning object and additional initialization arguments. The VM completed WARN normally. The helper consequently returned two NIL values. The checked SBCL run expected a type error and returned T. Commit `3166060` added the argument check and a regression. This records the checked behavior of the selected case. The [general condition designator rules](https://www.lispworks.com/documentation/HyperSpec/Body/09_aba.htm) leave the consequences of extra arguments to an existing condition unspecified unless an operator specifies otherwise. [CERROR](https://www.lispworks.com/documentation/HyperSpec/Body/f_cerror.htm) explicitly permits arguments used by its continuation report.

The reference setup also affected the results. SBCL's batch debugger suppression intercepted four debugger tests before the Lisp hook could act. Running those forms with the implementation hook disabled in an isolated noninteractive child restored the intended hook order. Setting the checked safety policy used by the upstream helper made an invalid ELT index observable. The ticket records both changes to the reference harness. The original forms remained unchanged.

The final x64 run on tree `c08875604eedc254` matched all 866 selected originals and all 800 earlier selections. Joining the two identity columns gave 1,666 distinct registrations. This number describes reviewed execution tests, including the cases requiring specialized helpers. It does not measure full ANSI conformance. The broader x64 checkpoint on `159e8092601bd79a` passed all 70 scheduler items, including 311 Common Lisp tests and 56 Workbench tests in each checking mode and both typechecks. The remote scheduler could not be reached at `uu.local` during qualification. The AArch64 check remains open.

### Allocation and retention answer different questions

The recovery probe also measured five workloads in independent sessions. Each defines a function once and executes it inside a loop. The number of iterations in a round equals the number of initially live Lisp objects. A leak of one such object per iteration would double that count. Each round checks the sum of the returned values, the callback count and the cleanup count, then performs a collection and verifies the heap. A second round repeats the same work on the same session.

| Workload | Iterations per round | Callbacks | Allocations per round | Live objects after either collection |
|---|---:|---:|---:|---:|
| Direct protected value | 393 | 0 | 4 | 393 |
| Declining handler | 394 | 394 | 1,975 | 394 |
| Returning action | 393 | 393 | 1,577 | 393 |
| Selected clause | 394 | 788 | 5,521 | 394 |
| Suppressed warning | 394 | 394 | 3,945 | 394 |

Every row executed one cleanup per iteration. The selected clause executed a handler and then a clause, explaining the two callbacks. The ordinary protected value incurred four allocations for the submission as a whole. The nonlocal recovery workload allocated about fourteen Lisp objects per iteration including setup. These are different source programs. The counts measure their total allocations and do not isolate an instruction cost or imply a time ratio.

Each session retained one program pool and 385 host procedures. The numbers of live Lisp objects and used words were equal before and after both rounds. The next question is whether the same property holds under repeated compilation. A generated name is stored in a host-side symbol map. The Lisp arena can be empty of transient lists while that map continues to grow. CTK-CL-RET3 measures that additional lifetime and compares it with the scope of introduced identifiers in the Scheme expander.

## Reproducing the evidence

Open the compiler repository at `3166060` for the integrated client and the WARN regression. The recovery macro work is in `50709d3` and `d0632d4`. The class and type implementations include `a4f6b88`, `73e88e9` and `0a34cd5`. The VM integration is in `764d206`. The accompanying ticket lives under `ttmp/2026/12/15/CTK-CL-013--common-lisp-conditions-restarts-and-debugger/`.

- Start with `design-doc/01-signaling-conditions-and-recovering-with-restarts-in-a-live-lisp-machine.md` for the control flow and API references.
- Use `scripts/02-probe.lisp`, `scripts/02-probe.mjs` and `sources/terminal-and-retention.txt` for the two implementations, synchronous client and allocation experiment.
- Inspect `reference/01-reviewed-ansi-condition-cases-and-differential-evidence.md` for the selection process and the commands that reproduce the two reference cohorts. The packet ledgers are `sources/ansi-vm-cl011.tsv` and `sources/ansi-vm-cl013.tsv`.
- Read `test/recovery.test.ts`, `test/recovery-macros.test.ts` and `test/condition-classes.test.ts` in the application for the smallest programs exposing each boundary. The tests include collection before allocation, stale action handles and a cleanup that supersedes a pending transfer.
