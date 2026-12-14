---
title: "PATCHOS-033 – Compiling React callbacks to WebAssembly with CTK"
aliases: ["PATCHOS-033 report", "Compiling React callbacks to WebAssembly with CTK"]
date: 2026-12-13
created: 2026-12-13
status: active
type: project-report
project: patchos
repo: /home/manuel/code/wesen/2026-12-13--pulse-ir
revision: "9a65d6baf6129bd58c42b06f172fec4406bbcc17"
tickets: [PATCHOS-033]
tags: [project, project-report, patchos, compiler-toolkit, javascript, webassembly]
---

# Compiling React callbacks to WebAssembly with CTK

The smallest numerical function in the PatchOS Counter is five ign operations long. Compiling this function to WebAssembly is easy. CTK could already do it. The more interesting question is how a compiled click handler can pass a newly created function to the particular setter returned by a previous call to React, then let React call that function after the handler has returned.

I compiled the five functions of Counter into a 2,447-byte WebAssembly module. Chrome instantiated that module twice. I incremented the first counter twice, incremented the second once, then reset the second counter. The two displays read 2 and 0. React called the integer specialization twice in the first instance and once in the second. We can account for each of those calls.

![Two React roots with independent values and counts per compiled function](_assets/patchos-033-counter.png)

> [!summary]
> CTK generated Wasm control flow for all 690 functions in the twenty bundled CTK programs. Five functions also qualified for the checked integer specialization used here. These are static counts.
>
> Counter and a linked asynchronous test program supplied the execution evidence in Chrome. The browser still owns JavaScript objects, coercion, library functions and promise scheduling. The compiler emits calls to those operations. The scope of this first milestone is the compiler and its execution contract. Subsequent work will attach that contract to the actual desktop.

## 1. What changes when a click handler is compiled?

Consider the source of Increment. The real application lives in `workbench/workstation/apps/examples.ts`. These are the relevant expressions.

```jsx
const [count, setCount] = React.useState(0)
<button onClick={() => setCount(n => n + 1)}>Increment</button>
```

There are three function bodies in these two lines and their enclosing component. The component calls the hook, receives a pair, constructs an element and returns it. The callback uses a binding from the component. The updater takes one number and returns another. Two further functions occur in the complete program. The root publishes the component, and the Reset callback supplies a literal zero to the setter.

A compiler that recognizes integer addition can handle the updater. That fact tells us very little about its ability to compile the other four functions. For example, the second call to the component is a new invocation. Its variables have a new environment. Yet React must still associate the click with the correct state cell. We need to distinguish code identity, closure identity and instance identity.

| Object | Lifetime | In this example |
| --- | --- | --- |
| Program | A verified revision of the source | A decoded CTK bytecode program with five functions |
| Compiled code | As long as consumers retain the module | One browser `WebAssembly.Module` |
| Instance | One link to a host and its runtime state | Separate import closures for counters A and B |
| Closure | While its environment remains reachable | A particular React click callback and its captured setter |
| Activation | One invocation, possibly in several synchronous slices | The current function, arguments and suspension frame |

Two closures can execute the same compiled code and still have different values for `setCount`. A cache indexed only by function name cannot hold the environment. The identity of the callable is an input to the compiled function.

## 2. Establish the baseline before modifying execution

The JavaScript frontend of Compiler Toolkit accepts source, produces bytecode and translates it to an IR named ign. The translator computes the values flowing between operations. Register moves disappear when a use can refer directly to the definition that supplied its value. A path that joins two predecessors receives its values as block arguments.

CTK has several ways to execute this program. The host runtime can interpret ign using actual JavaScript objects. The function tier in `apps/js/src/tier.ts` can compile some functions through a typed form called TJS and then Mid, the toolkit's target-independent lower-level representation. A separate whole-program path links a private runtime image and can emit a standalone WASI command.

These paths differ in how they represent a JavaScript value. In the function tier, a caller can supply suitable numbers and ask the compiled code to compute a result. In the whole-program path, objects belong to a heap managed by the compiled runtime. React, however, already holds a browser function. Its lexical environment, internal fields and equality behavior belong to that browser.

I first ran the unchanged function tier on Counter with a state fixture. CTK accepted the entire frontend input. The Wasm tier compiled `f0`, the updater. It rejected the creation of a closure in the root, the creation of a lexical context in Counter and reads of outer variables in both handlers. The input 0 still became 1. That correct result combined interpreted and compiled execution.

Next I enumerated the bundled application sources, including module packages. For each function I took the union of the names accepted by the original int32 and generic numeric policies. Both policies accepting one function counts once.

| Program | ign functions | Original numeric eligibility | Hosted Wasm exports |
| --- | ---: | ---: | ---: |
| Counter | 5 | 1 | 5 |
| Service Lab | 52 | 2 | 52 |
| Coding Agent | 85 | 0 | 85 |
| System Inspector | 151 | 0 | 151 |
| Files | 41 | 0 | 41 |
| All twenty packages | 690 | 9 | 690 |

The first measurement gives a concrete reason to add a general calling convention. It also identifies the limits of the comparison. The 9 functions meet stricter representation conditions. The 690 functions in the new column can use JavaScript imports. The columns measure two different forms of compilation. Neither column is a speed measurement.

## 3. A browser-owned value inside a Wasm function

The Wasm type `externref` lets a JavaScript host provide a reference and receive it back. The guest can pass such a value through a local, an argument, a branch or a return without encoding it as a number. The host supplies the meaning of operations on that reference.

The first independent probe passed an object containing a method into a Wasm function. The function called an imported JavaScript function with that object and returned its result. The browser-targeted bundle emitted 83 bytes. The object observed inside the import and the object received on return compared equal to the original by identity. Calling the returned object's method with 41 produced 42. I also passed undefined, null, negative zero, NaN, a symbol, a BigInt and a function. `Object.is` held in all seven cases.

This experiment answers a narrow question about the boundary. It does not imply that the JavaScript frontend accepts BigInt literal syntax. The input to the boundary probe was a preexisting value supplied by the host.

An alternative representation would assign each browser object an integer index in a process table. The runtime would then have to decide when to recycle indices. A pending promise, an event registration or a captured object can outlive a function return. Releasing all indices at the return would be incorrect. A reference held by Wasm already participates in the browser's reachability rules, which is the property this interface needs.

```mermaid
flowchart TD
  A[JSX source] --> B[CTK bytecode]
  B --> C[ign functions]
  C --> D[Control flow and externref operands]
  C --> E[Eligible checked TJS leaves]
  D --> F[Mid module]
  E --> F
  F --> G[Optimized and encoded Wasm]
  G --> H[Instance A]
  G --> I[Instance B]
  H --> J[Runtime A and React root A]
  I --> K[Runtime B and React root B]
  style G fill:#d6edff,stroke:#2572a1,color:#112
  style E fill:#dbf2df,stroke:#397743,color:#112
```

The same object can be used by several imports. The identity of an import is also important. CTK's primitive operation for creating a closure calls the current runtime. It must reach the correct runtime even when two windows use identical code and the same function name. Binding the imports separately for each instance establishes that property.

## 4. From a control-flow graph to executable branches

The implementation is in `workbench/ctk-js-wasm/`. The compiler consumes the translated module. It does not read the source text or parse JSX. The separate compiler package has two immediate callers, ordinary application sessions and isolated scheduler programs. Both need the same calling convention. Neither needs to import the other's process, audio or window code.

### Enumerating operations

`abi.ts` walks the original functions in program order. It assigns each executable operation a module-wide site number and a function-relative ordinal. The first locates immutable attributes. The second corresponds to the value numbering used by the existing profiler. A block parameter receives an incoming value and does not perform a host operation.

Many sites need identical import signatures. For example, two property reads may select different property names but accept the same number of operands. One import handles the operation kind and arity. A constant emitted by the compiler identifies the attributes for the particular read. Counter contains 155 executable sites but has 31 function imports, including its control helpers.

Conceptually, a dynamic read and a subsequent call lower as follows.

```text
receiver = value supplied by previously compiled code
callee   = import_get_named(readSite, receiver)
result   = import_call(callSite, callee, receiver, argument)
return result
```

The import for a property access has the original CTK operation bound to it. The operation reads its known attributes from the site and acts on the supplied JavaScript operands. There is no host loop that reads a program counter and chooses the next opcode. Wasm already selected the call and supplied the values. This is also where the general implementation incurs a cost. A short arithmetic expression operating on arbitrary JS values may cross the boundary several times.

### Constructing Mid

Read `lowerBody` in `compile.ts` with `compiler-toolkit/apps/js/src/lower.ts` open. The new lowering follows the same two-phase construction as the existing TJS lowering. First create the destination blocks. Then emit definitions and uses. This permits a branch to refer to a loop header or a join before the compiler has emitted all its incoming values.

```text
for each source parameter at position i:
    definitions[parameter] = destination parameter i

for block in reverse postorder:
    destinations[block] = create block with typed parameters
    record each block parameter in definitions

for block in reverse postorder:
    bind destinations[block]
    for operation in block:
        operands = definitions of its inputs
        if ordinary operation:
            emit the typed call and record its result
        if control transfer:
            map each edge to its destination and arguments
            emit a branch, switch, jump, return or throw
```

Suppose a loop simultaneously updates `a` to `b` and `b` to `a`. An implementation that writes the first assignment and then reads the new `a` for the second assignment would duplicate the original `b`. An SSA edge supplies both original operands to the header before the new iteration starts. Mid's typed block parameters express that transfer directly. The Wasm backend is responsible for the local copies it needs to implement it.

A conditional branch asks the browser for the truth value of its operand and receives an i32. The Mid branch transfers control to the correct successor. A protected operation can store a pending exception in the host. The corresponding catch branch tests this condition and selects the handler. A throw that leaves the guest passes the original thrown value to the host, preserving its identity.

The compiler runs Mid verification and optimization before it requests a Wasm module from the backend. The backend performs legalization, control structuring, operand and local assignment and binary encoding. The implementation associates the originating ign value and source location with the generated Mid operations. Those associations are needed when a later inspection tool is asked why a particular call appears in a generated function.

## 5. Specialization without duplicated effects

Counter's updater can take a shorter path. CTK's integer speculation establishes a checked typed computation for suitable operands. The compiler retains acyclic leaves without direct calls to other integer functions. The restriction prevents an unmetered loop or a recursive call from running outside the host operation budget. When the static upper bound on work exceeds the available budget, the normal metered body remains available.

Both versions are emitted into one module. For the updater, the general export is named `js:f0`. The specialization is `i32:f0`. A call using the latter must supply real int32 values. In particular, negative zero must retain its JavaScript semantics. Converting it to an integer before the guard loses information.

```text
if a checked leaf exists and the arguments satisfy the guard:
    try to execute the integer export
    on a checked WebAssembly trap, record a bailout
execute the general export
```

The successful integer return exits before the last line. The catch is deliberately confined to the arithmetic call. A trap from a stateful handler cannot trigger a second execution of that handler. Replaying a setter call could duplicate a state update or an outgoing request.

I set the state fixture to 2,147,483,647 and clicked Increment. Adding one exceeds the largest signed int32. The checked export trapped, the same updater ran through the general Wasm body and the resulting JavaScript number was 2,147,483,648. The fixture made two total increment calls, one with zero and one at the boundary. Its updater counters reported two calls, one successful integer execution and one bailout. The outer handler ran exactly twice.

This recovery is distinct from an interpreter fallback. The general body is a compiled export. The JavaScript addition inside it uses the dynamic host operation. Both these facts matter when interpreting the measurement.

## 6. What actually happened in Chrome

The Chrome fixture compiles the real Counter source, creates one browser module and binds it to two independent HostRuntime objects. Each runtime publishes a component. React mounts each one into a distinct root. The driver uses ordinary browser clicks and reads the resulting displayed text and dispatch counters.

| Function | First root | Second root | Explanation |
| --- | ---: | ---: | --- |
| main | 1 | 1 | Each instance publishes its own component. |
| Counter | 3 | 3 | Each root renders initially and after its two updates. |
| onClick | 0 | 1 | Reset occurred in the second root. |
| onClick#2 | 2 | 1 | Three increment clicks occurred across the two roots. |
| f0 | 2 | 1 | Every increment supplied an updater. |

The updater used the integer export for each of these three browser calls. The general entry recorded for the updater in the overflow fixture comes from a different run. Combining counters across those two experiments would misrepresent both results.

The host wrapper created by `HostRuntime.newClosure` receives the JavaScript call, computes the correct receiver, builds the list of actual arguments and enters the runtime's module. `linkHosted` installs compiled dispatch at that per-session boundary. Each entry saves the previous operation counter and fuel, initializes its own budget and restores the caller's state on exit. This restoration is necessary when an import synchronously calls a second guest function before the first has returned.

I used the same attachment point already used by PatchOS's profiler. The compiler does not change the global Module prototype. The input to linking must be the session's private translated module. Sharing that mutable module across two runtimes would allow the second link to redirect calls from the first. Sharing the immutable browser code is safe.

## 7. Resuming after the Wasm stack has unwound

A second fixture compiled two linked modules. One exported a summation loop. The other imported it, yielded the values 2 and 3 from a generator and summed each prefix. The partial sums were 1 and 3. A class stored the resulting 4 in a private field. The test deliberately rejected a promise with that object. The catch handler checked that the value it received was the identical object and read the private field. A second awaited host call incremented 4 to 5.

Why do this in one test? A returned number alone cannot show that a transported object is the same object after suspension. Reconstructing a plain record with a field containing 4 could produce the right numerical answer in a weaker test. The identity check and the private field together test two distinct observable properties.

```mermaid
sequenceDiagram
  participant Driver as CTK activation
  participant Code as Wasm export
  participant Host as Browser promise
  Driver->>Code: Enter with frame F
  Code->>Host: Request rejected promise
  Code-->>Driver: Save F and return promise
  Host-->>Driver: Reject with the same Box
  Driver->>Code: Resume F in throw mode
  Code->>Host: Read field and request increment
  Code-->>Driver: Suspend again
  Host-->>Driver: Fulfill with 5
  Driver->>Code: Resume F in next mode
  Code-->>Driver: Return 5
```

The driver stores the frame outside the Wasm invocation. Each synchronous slice enters the same export. The frame supplies the saved locals and the resume site. There is no suspended Wasm stack requiring the browser to keep a partially executed call alive.

The recorded trace for the asynchronous function contained an entry, a suspension, a resume in throw mode, another suspension, a normal resume and a return. The generator has its own sequence of suspension and resumption events. These events describe activations, whereas the dispatch counters count individual entries into the compiled body.

The same fixture invoked a loop with no exit. The existing 20,000-operation workstation allowance stopped it. Calling a function after releasing the linked instance raised the closed-session error. A browser worker timeout is still necessary for isolated execution, since a host library call can run for a long time without issuing another guest operation.

## 8. A measurement record that can be audited

The initial corpus had 690 function definitions and 42,863 static executable ign sites. The emitted images totaled 417,457 bytes. These bytes include the Wasm module structure, typed entries, import and export descriptions, code and other generated sections. Dividing the byte count by the number of sites would not yield an instruction size. The code and data are not allocated in equal proportions across functions.

The screenshot, script and raw result are retained together under `ttmp/2026/12/13/PATCHOS-033--browser-wasm-compilation-for-ctk-javascript/`. From the PatchOS checkout, enter `workbench/` and follow `scripts/README.md` in that ticket. The following paths provide the shortest reproducible investigation.

| Script | Evidence |
| --- | --- |
| `01-census.mjs` | Original int32 and generic numeric eligibility, by package |
| `02-counter.mjs` | Original tier, one compiled call and the reasons other functions stayed on the host |
| `03-host.mjs` | Externref identity probe |
| `04-integers.mjs` | Standalone checked arithmetic through CTK's existing lowerer |
| `05-compile.mjs` | All-package Wasm census, executable Counter bytes and overflow counters |
| `06-browser.cjs` and `06-page.ts` | Chrome 138.0.7204.168, actual React, two roots, linked modules, suspension and release |

The application revision containing the compiler is `a6b47c1`. The Chrome fixture and saved observations are at `9a65d6b`. CTK is pinned at `1a6f87b`. The Node-only baseline used an installed CTK workspace whose relevant sources were compared with the pin. No globally installed compiler determines the browser build.

The two key implementation files answer complementary questions. In `compile.ts` read the loop that turns a branch into Mid edges. In `session.ts` read the short closure that binds a known operation to the arguments Wasm supplied. Then inspect the binary using the saved site map's source program. Without the matching imports, the binary alone cannot construct a React element.

## 9. What remains to be measured

A compiled branch can be cheaper than repeated interpreter dispatch, while repeated calls across the JavaScript boundary can be expensive. Both are plausible. The static measurements establish neither effect. A useful timing experiment must distinguish initial compilation, browser instantiation, steady executions and React rendering. It must preserve the same inputs and confirm the same observable answer.

The next step is to make the normal application loader produce and use these artifacts, including installed packages, asynchronous services and later callbacks. The production path must respect the existing process lifetimes and the source-inspection tools. Once that path exists, an inspector can associate a real button click with the emitted Wasm body, record the imported operations it required and show exactly which compiler passes produced it.

The immediate outcome is a sharper definition of what we have compiled. The guest functions now have executable WebAssembly bodies. Their control flow, values passed along edges and selected arithmetic live in those bodies. Their object model and the React library remain in the browser. Each boundary is explicit enough to inspect and measure.
