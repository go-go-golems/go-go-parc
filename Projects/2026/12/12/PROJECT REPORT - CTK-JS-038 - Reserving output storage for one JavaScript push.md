---
title: "Reserving output storage for one JavaScript push"
aliases: ["CTK-JS-038 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-038]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# When a JavaScript array can publish its length once

A server renderer can produce an HTML attribute by appending several pieces of text to an array. The array stores fragments until a later operation collects them into output. Each call to `push` receives an ordered sequence of values. The general implementation assigns every value separately and performs the checks required by JavaScript assignment. Under what conditions can the renderer's compiler check the array once, reserve enough space for the entire sequence and update the length after writing the final value?

> [!summary]
> CTK-JS-038 uses a small project-local intermediate representation to describe a guarded batch of array writes. The compiler selects the existing push builtin by its function-table identity. The runtime checks the receiver and its prototypes on each invocation. A miss calls the original implementation with all five compiler arguments intact. This study also exposes a limitation of an operation graph that selects a hand-written helper. The graph can express the required ordering of effects, while correctness of the helper remains a separate obligation.

## A concrete append

The pinned React renderer in CTK-JS-023 emits attribute fragments in the production bundle around lines 990–1006. A simplified version of one call looks like this.

```js
const target = ["<div"]
const name = "id"
const value = "product"
const n = target.push(" ", name, '="', value, '"')
```

The expected return value is six. Index zero still contains the initial text. The new values occupy indices one through five, and the next append will start at six. Argument expressions finish evaluating before the builtin begins. If a call computes the value by escaping a string, that work has already happened by the time the append algorithm runs.

This fact determines the region that we optimize. A region is a part of a program with explicit inputs and outputs. In this experiment it starts at the entry of the original array push builtin and ends with its return. A transformation involving two source calls would also need to account for everything observed between them. Even an intervening expression that computes the next argument could read the first append's result.

The earlier profile in [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|CTK-JS-030]] counted 46,874 calls from the runtime's function dispatcher to `ArrayPrototypePush`, followed by 78,122 calls from that builtin to `SetElement`. Those totals include all uses of the builtin in the measured program. They motivate looking at repeated assignment checks. The current experiment measures the result separately with the enumeration experiment from CTK-JS-033 enabled on both sides.

## Why a store can execute JavaScript

An array element can be an ordinary data property. It can also participate in JavaScript's prototype lookup. The prototype is the next object consulted when a property is missing on the receiver. A property on that object can provide a setter, a function that runs on assignment. The setter can observe the receiver and modify it.

```js
const parent = Object.create(Array.prototype)
let seen = ""
Object.defineProperty(parent, "1", {
  set(value) {
    seen = value + this.length
    this.length = 2
  }
})
const array = ["initial"]
Object.setPrototypeOf(array, parent)
const result = array.push("hit", "last")
```

Here the first assignment invokes the setter at index one. The setter records `"hit1"`. The next value goes into index two. The final length is three. A direct write to index one would omit the observable callback. Publishing length three before calling the setter would change what the callback sees.

The original algorithm in `apps/js/runtime/arrays.rtq:53` begins by converting the receiver to an object. On an array it reads the current length and calls `SetElement` for each argument. It also supports borrowing the method for an array-like object. That branch reads its length as a property and writes the updated length after the assignments.

`apps/js/runtime/elements.rtq:420–502` shows the obligations inside element assignment. A dictionary can represent sparse elements, accessors and attributes. An inherited property may intercept the write. A receiver may disallow extensions. Its length may be read-only. The next step toward a simpler implementation is to identify a set of arrays for which these checks all have known outcomes.

## A representation for the ordering of effects

An intermediate representation specifies operations and relationships between their results. Static single assignment, abbreviated SSA, gives each result a single defining instruction. The initial operation in the output experiment has three inputs.

```text
length = push(array, count, argv)
return length
```

The receiver is represented by `array`. The number of already evaluated arguments is `count`. The address `argv` refers to the vector containing those values. The JavaScript calling convention additionally carries the called function and a new-target value. The generic fallback still receives both. The local graph focuses on the three values needed by the successful append.

The rewrite in `apps/js/src/ssr-output.ts` replaces the push request with an ordered plan.

```text
reservation = guard_and_reserve(array, count)
filled      = copy_args(reservation, argv)
length      = publish_length(filled)
return length
```

A reservation represents the receiver and a range of storage that can be filled safely. The compiler uses this intermediate value to express a dependency. The runtime allocates no object to represent a reservation. The copy consumes the reservation and the original vector. The final operation consumes the result of the copy. Its result must become the return value.

This is a useful place to distinguish the kinds of checks a compiler can perform.

- The toolkit's SSA verifier checks whether the graph uses defined values in a valid order. It accepts many possible programs.
- The local verifier requires exactly one reservation using the original receiver and count, one copy from the original vector, one publication and the corresponding return. It rejects an additional write even if that write has valid SSA operands.
- The implementation of the selected helper must establish that its runtime conditions make the plan safe. The shape of the graph cannot prove those conditions.

The implementation uses `tk.ir` with `tk.frag.cfg` to define the four operations. `tk.rules` describes the replacement, and a named toolkit pass runs that rule. The call effect marks operations that can enter the runtime. The write effect signals a visible mutation. The graph exists only while the compiler chooses a helper. The current application constructs it from the known builtin contract. It does not discover arbitrary sequences of JavaScript writes or generate the helper's machine instructions from individual nodes.

## How to select the correct builtin

JavaScript retrieves methods dynamically. A component could assign its own `push` function to an object. It could also save the original builtin in another variable. The textual property name is insufficient to decide which code will execute.

The compiler's executable image contains function objects. A compiled function object selects an entry in a table. That entry identifies the function implementation for the module. The application represents this mapping through the module description returned by `RuntimeModule.finish` in `apps/js/src/rtq/lib.ts`. The element initializer contains `ref.func` instructions whose indices refer to the module's function names and signatures.

```text
JavaScript function object
          |
          v
existing table slot for ArrayPrototypePush
          |
          | before selection         after selection
          v                          v
ArrayPrototypePush             SSROutputPush
                                     |
                                     +-- failed guard --> ArrayPrototypePush
                                     |
                                     +-- success -------> batch and return
```

`selectOutput(ir, shell)` inspects the surviving entries for the original builtin. It compares the input and result signatures against those of the new helper. Only after checking the local plan does it change the entry's function index. The object and table slot keep their identities. Callers using a different method continue to dispatch to that method.

The order of compiler passes matters. The JavaScript compiler first prunes unused builtins according to the names and references the program can reach. The selector then changes the surviving push entry. The compiler subsequently computes collector roots and removes dead functions. This ordering keeps the replacement visible to the final reachability analysis. The direct call inside `SSROutputPush` still reaches `ArrayPrototypePush`. Rewriting that fallback as well would produce recursion whenever a guard fails.

## The runtime proof

The guarded implementation in `apps/js/runtime/ssr-output.rtq` first requires the image's standard packed tagged array map. A map describes the receiver's layout. Packed means there are no missing elements below the length. Tagged storage uses a representation that can hold all the JavaScript values supplied by an ordinary call. An array currently storing only small integers or unboxed doubles may need a different representation when a string arrives. The generic implementation handles these transitions.

The exact map also establishes the original array prototype, extensibility and writable length. In this runtime changing an object's prototype or making it nonextensible changes its map. The receiver map alone cannot establish that the prototypes themselves are unchanged. The helper therefore checks the current parent of the array prototype, the end of the chain at the object prototype and zero element capacity on both holders. A holder that once had an indexed property can retain allocated capacity after deletion. Such a receiver takes the conservative fallback.

The append then checks that the argument count fits within the runtime's fast-element limit minus the current length. Subtracting before adding prevents wrapping the new length. On a successful guard the algorithm can proceed as follows.

```text
end = current length + argument count
if end exceeds capacity:
    grow backing storage to end + floor(end / 2) + 16
read the current backing storage
for i in argument order:
    storage[old length + i] = argv[i]
array.length = end
return array.length
```

The formula comes from the existing `AddElement` growth policy in `elements.rtq`. Here the input to that policy is the final required length of the batch. The ordinary loop grows according to the next individual store. The two capacities can therefore differ. Reserving the entire batch can avoid repeated growth, and it can also allocate unused space.

A growing array may move during garbage collection. The helper obtains its backing storage after `GrowFastElements` returns. The runtime's typed lowering keeps live tagged references visible to the collector and emits the usual write barrier when installing tagged elements. The argument vector is already populated. The operation `GetArgument` lowers to a bounded load through `Rt.argument`. No user callback runs during the copy. These properties are necessary for deferring the length update until the array is complete.

## Reproducing the focused checks

The ticket is `ttmp/2026/12/12/CTK-JS-038--output-buffer-construction`. From the compiler root, these commands exercise the selector and show the JavaScript oracle.

```sh
T=ttmp/2026/12/12/CTK-JS-038--output-buffer-construction
TK_CHECKS=1 node --conditions=ctk-source "$T/scripts/01-plan.mjs"
node "$T/scripts/case.js"
```

The selector probe includes an unrelated table entry, a second pass over the already selected table, a signature mismatch and a check of parameter order at the fallback call. The source fixture exercises zero arguments, mixed values, enough repeated writes to grow the buffer, a sparse array, an array-like object and the inherited setter described earlier. The native differential matched these five lines from Node.

```text
1 6 6 start| |name|=|3|true
86 0 x
5 false more
3 v 2
3 hit1 last
```

## Measured result for the six-render workload

The native comparison uses the pinned React SSR program and training profile from CTK-JS-023. Both builds selected the separate enumeration implementation from CTK-JS-033. The experimental build alone also enabled `ssrExperiments: ["output"]`. Each printed Node's length and checksum, `51078 891038458`.

| Measurement | Baseline | output |
|---|---:|---:|
| Callgrind instructions | 432,447,193 | 406,761,501 |
| Shared object bytes | 2,896,952 | 2,897,032 |

The change in executed instructions was **-5.94%**. Callgrind counts work performed under instrumentation. This experiment does not measure elapsed time. The compiler ticket tree under `ttmp/2026/12/12` contains the shared reproduction scripts in CTK-JS-035. Its `sources` directory records the cost comparison and caller edges.

The selector changed one indirect table entry. The dispatcher called `SSROutputPush` 46,874 times. Of those requests, 19 transferred to the original implementation. The generic builtin made 78,122 calls to `SetElement` before specialization and 19 afterward. The regular keyed store path elsewhere in the program continued to use `SetElement`.

The original push subtree accounted for 37,322,480 inclusive instructions. The replacement accounted for 18,371,964, including its rare fallback. The helper entered `GrowFastElements` 94 times. Growth was still necessary. The whole-process saving exceeds the difference between those two inclusive edges. Collection and allocation work can move among callers. The matched totals are the measure of overall benefit.

This experiment does not establish that intermediate array lengths may be hidden across separate JavaScript calls. It establishes the narrower result that one call on a checked packed tagged array can reserve once and publish once. That distinction avoids assumptions about callbacks between pushes.

## The cost of one call

A selected table slot is one static compiler decision. At runtime that slot can serve every indirect call to the original push builtin, including calls outside the renderer. A call to the guarded helper can succeed or delegate. The count of incoming requests and the number of delegations therefore answer different questions. Costs charged to the helper may include growth, allocation and collection. Adding the cost of the helper to the cost of these descendants would count those instructions more than once.

The smallest alternative would be to retarget the same table entry after checking the signatures, without building the local graph. That would select the same machine implementation. The graph documents a required ordering and catches mistakes in its own transformation. It cannot, on its own, establish that a hand-written runtime helper follows that order. A more demanding evaluation would ask whether two independently selected plans can share a verifier, or whether a transformation across several source operations can use its intermediate values to prove that no observation is lost.

For the shared compiler this suggests two concrete priorities. Keep array layouts and the JavaScript rules for setters inside the JavaScript application. Improve the visibility of indirect target selection when a developer wants to trace a measured runtime call back to the pass that changed it. A project-specific event associating the original slot, selected function and policy would be enough to test that idea before adding a general feature to Mid.
