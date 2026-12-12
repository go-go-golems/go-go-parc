---
title: "When removing a props store invalidates a layout prediction"
aliases: ["CTK-JS-036 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-036]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# Optimizing the private construction of an escaping props object

A JavaScript component can receive a real object even when some of the work that constructed it was unnecessary. This distinction becomes visible in a compiler that represents object literals as a sequence of operations. For a literal such as `{id: value}`, the JavaScript compiler in this study can first establish the name `id` with the value `undefined`, then define `id` a second time with the argument `value`. If the object is still private and the argument was already available, one definition suffices.

> [!summary]
> CTK-JS-036 uses a small, project-local intermediate representation to describe the private prefix of an object's lifetime. The focused example retains one real object, reduces five named stores to three and replaces one read with the argument it would have returned. The proof ends before an unknown operation could observe the intermediate state. The six-render program nevertheless executed 4.17% more instructions because a later layout check became expensive.

## 1. Why object identity matters during rendering

React's server renderer executes a component and emits HTML. A component can inspect the properties passed to it, enumerate their names or supply the object to another function. The renderer can therefore expose object identity and property order. Consider a simplified call in a list renderer.

```js
items.map(p => h(Row, { key: p.id, item: p }))
```

The object literal is a configuration object. It contains a key used by React and an item intended for the component. In the pinned program, `exports.createElement` constructs a separate props object, copies selected names from the configuration, handles children and defaults, and passes the props to `ReactElement`. The relevant code is in `react-ssr6.js:338–354` under the CTK-JS-023 pinned directory.

A compiler can sometimes show that the identity of a newly created object is never observed. In that case each field can be represented by its own value, and the physical allocation may disappear. **Escape analysis** asks where a reference becomes observable beyond the part of the program the compiler understands. The existing JavaScript pass in `apps/js/src/virtual.ts` accepts a restricted collection of uses. A call taking the object as an argument, a store of the object into another object or a return can force it to remain real.

This experiment asks a more local question. Suppose a later instruction will expose the object. What can a compiler prove about the sequence of operations *before* that instruction?

## 2. Inspect a small input

This function appears in the ticket's focused fixture. The array makes both the value and the object available to the caller.

```js
function build(value) {
  const p = {id: value, title: "Tea", color: value};
  const id = p.id;
  return [id, p];
}
```

Calling `build("red")` gives the first array element `"red"`. The other element is an object with names in the order `id`, `title`, `color`. A test that checked only the first array element could miss a transformation that changed the object.

The compiler converts JavaScript into a bytecode representation called Ign and then into typed JavaScript, or TJS. An intermediate representation is the set of instructions and rules used to represent the program at one stage of compilation. Here, TJS distinguishes creating an empty object, defining a property and loading a property by name. Later the compiler lowers these instructions into Mid, the machine-oriented representation shared by several languages.

In `apps/js/src/whole.ts`, the function `literal` allocates a receiver and defines its properties in order. A computed value receives an initial placeholder. The later bytecode that supplies the actual value defines the property again. The relevant portion of this example, with temporary names simplified and cache attributes omitted, follows.

```text
p  = empty_object
u1 = oddball_constant "undefined"
named_store define p, u1     {key: "id"}
t  = string_constant "Tea"
named_store define p, t      {key: "title"}
u2 = oddball_constant "undefined"
named_store define p, u2     {key: "color"}
named_store define p, value  {key: "id"}
named_store define p, value  {key: "color"}
id = named_load p            {key: "id"}
```

An oddball constant represents a distinguished JavaScript value such as `undefined`. The receiver is the object whose properties the operation examines or changes. Notice that the two stores to `id` enclose the initial definitions of `title` and `color`. Erasing the first store to `id` and keeping its later overwrite would create `title` before `id`. The field values might all be right while `Object.keys` returns a different order.

The safe simplification for this example updates the value at the first definition and removes the second definition. The name still first appears at its original position.

## 3. Give one sequence a small language

CTK-JS-033 established how a JavaScript application can extract a small graph, check it independently and project a result into TJS. This experiment uses three operations in `apps/js/src/ssr-props.ts`.

```ts
const Props = tk.ir('props').use(tk.frag.cfg)
  .op('fresh')
  .op('define', { args: 2, attrs: { key: 'str' } })
  .op('read', { args: 1, attrs: { key: 'str' } });
```

A `fresh` operation introduces the initial state of a single object. A `define` operation consumes a previous state and a value, and produces a successor state with that named field defined. A `read` consumes the latest state and asks for one named field. The key is a fixed attribute on the operation. The property value is a graph input because it can change on each invocation.

```mermaid
flowchart TD
    F[Fresh receiver] --> A[Define id]
    U1[undefined] --> A
    A --> B[Define title]
    T[Tea] --> B
    B --> C[Define color]
    U2[undefined] --> C
    C --> D[Define id again]
    V[Argument value] --> D
    D --> E[Define color again]
    V --> E
    E --> R[Read id]
```

Each state in this graph denotes a point in the construction of one object. The compiler creates no additional JavaScript objects to implement these states. The graph exists only while selecting the optimization. Its function has a parameter for every original definition operand. Two parameters can correspond to the same original JavaScript value. The pass uses each parameter's index to recover the original store.

Static single assignment, or SSA, assigns each compiler value a single definition. The operation `define` yields a new state while retaining the previous SSA value. The toolkit's `tk.std.verifySSA` checks graph structure. A separate application rule must establish that all states describe the same private receiver and that all intermediate effects are accounted for.

## 4. Where the proof ends

A basic block is a sequence of instructions with no intermediate control-flow entry. The extractor starts at `empty_object` and stays within the same block. It accepts literal constant instructions and explicit, named own-property definitions of the same receiver. It can also accept one final read of that receiver. An unsupported operation ends the prefix. Work already proved in the prefix can survive, and all subsequent JavaScript statements retain their original behavior.

This boundary determines the answer to several superficially similar cases.

| Input | Reasoning |
|---|---|
| `{id: value}` | The function argument can already be available when the first store executes. |
| `{key: p.id, item: p}` | Reading `p.id` can invoke a getter. The initial scan stops before this separate receiver access. |
| `const p = {}; p.id = value` | Assignment can invoke a setter inherited from a prototype. A fresh receiver alone does not prove the field was stored. |
| `mutate(p); return p.id` | The call can change the field or install an accessor. Preserve the read. |
| `Object.defineProperty(p, "id", {get: f})` | An ensuing read can execute `f`. It must remain observable. |

The distinction between a definition and an assignment is reflected in the runtime. In `apps/js/runtime/ics.rtq`, `DefineICMiss` handles explicit definitions and `StoreICMiss` includes the additional conditions for assignment. An optimization that replaced the latter by an own definition would need its own proof about the prototype chain. The new pass accepts only the definition form. Indexed names and `__proto__` also end the prefix.

A bailout transfers control to a less specialized part of the program when a runtime assumption fails. Its state can contain the receiver at a particular stage of initialization. Restricting the prefix to the allowed operations avoids changing any intermediate property value visible through such a saved state.

## 5. Apply the proof to TJS

The pass maintains a table from each name to its latest surviving definition. For a repeated definition, it can use the new argument at the earlier position only if the value is available there. A definition dominates a use when every possible path to that use has already executed the definition. An ordinary argument satisfies this condition. A value produced later in the same basic block cannot be moved backward just because the two uses concern the same name.

```text
for each definition in construction order
    original = store corresponding to its input parameter
    prior = latest surviving definition of this key
    if prior stores undefined and the new value dominates prior
        update the value operand of prior
        remove original
    otherwise
        record original as the latest definition

if the final operation reads a key with a known definition
    replace uses of the read by the stored value
    remove the read
```

The actual graph updates are `setArg`, `replaceUses` and `erase`. Keeping the first operation preserves its source position and its existing definition machinery. If a final read names a property the table does not contain, the original lookup stays in place. A prototype could supply that property.

The object still goes through the normal runtime allocation path. Its internal field representation may change when the initial value changes. This pass introduces no new assumptions about the in-memory offset or representation of a property. The application's existing definition machinery and later access checks remain responsible for the physical layout.

## 6. Reproduce the focused evidence

From the compiler repository root, use the directory holding the implementation diary and focused fixture.

```sh
T=ttmp/2026/12/12/CTK-JS-036--props-construction-and-escape-analysis
TK_CHECKS=1 node --conditions=ctk-source "$T/scripts/01-probe.mjs"
node "$T/scripts/case.js"
```

The graph probe reported `{ changed: 5, before: 5, after: 3 }`. The changed count includes all functions in the fixture. The two store counts describe `build` alone. That function retained exactly one allocation. Its own read disappeared. The test also checked that assignment remained unchanged, that reads survived mutation and getter installation, and that a second application had no further work.

Node produced the following output.

```text
red Tea red id,title,color
changed
3 undefined 7
getter
```

The third line is the setter test. Defining a literal field gave the own value 3. Assigning to the fresh object invoked the inherited setter with 7. The setter did not create an own field, so reading it produced `undefined`. This is a small counterexample to a broader but unsound assignment rule.

## 7. What this teaches us about local IR design

The experiment uses `compileWhole(module, {profile, ssrExperiments: ["props"]})` to opt in. The compiler applies the selector after speculation, when the ordinary inliner, virtualizer and field analyses have had their opportunity. Whether a source expression still has an eligible TJS shape depends on those earlier choices.

The local IR has an explicit receiver-state sequence and a simple binding between external operands and definitions. It keeps JavaScript property semantics out of the shared instruction set. Its main limitation is that the domain proof still lives largely in extraction. A direct scan over TJS could implement the same algorithm with fewer graphs. The additional IR would be easier to justify if several analyses consumed the same construction history, or if a semantic verifier checked the allowed effects independently of the recognizer.

One concrete issue concerned the type of a variable holding the current state. TypeScript inferred the specific result type of `fresh` and rejected assignment of the result of `define`. The toolkit's `ValueOf<typeof Props>` describes values of the local representation and supports both operations. This was solved with the existing API. A separate issue concerns imported TJS instructions whose static names are absent from the dynamically registered fragment type. The extraction code uses `AnyValue` at that boundary. A typed description of the subset consumed by a project-local pass would make that boundary easier to review.

A useful next comparison would measure how many candidates stop at an input property read. Extending the proof through a getter or arbitrary call requires reasoning about who can obtain the receiver and what a bailout can observe. Those obligations determine whether a more expressive region is justified. The whole-program counts below describe one workload and cannot establish that the same fractions apply to other component trees.

## Measured result for the six-render workload

The native comparison uses the pinned React SSR program and training profile from CTK-JS-023. Both builds selected the separate enumeration implementation from CTK-JS-033. The experimental build alone also enabled `ssrExperiments: ["props"]`. Each printed Node's length and checksum, `51078 891038458`.

| Measurement | Baseline | props |
|---|---:|---:|
| Callgrind instructions | 432,447,193 | 450,466,487 |
| Shared object bytes | 2,896,952 | 2,892,856 |

The change in executed instructions was **4.17%**. Callgrind counts work performed under instrumentation. This experiment does not measure elapsed time. The compiler ticket tree under `ttmp/2026/12/12` contains the shared reproduction scripts in CTK-JS-035. Its `sources` directory records the cost comparison and caller edges.

The benchmark selected six transformations. The result was a regression despite the favorable focused graph. An instruction-count comparison points directly at the caller whose assumptions changed.

| Calls from getChildFormatContext | Before | With props |
|---|---:|---:|
| FillMapCell | 1 | 9,942 |
| GenericStrictEqual | 0 | 139,350 |
| createFormatContext | 24 | 7,266 |

The call to `FillMapCell` validates a prediction about an object's field layout and caches the matching runtime map. A successful fill normally makes future checks inexpensive. The increase in calls coincides with generic equality returning to a function that previously shared a single internalized-string guard. `GenericStrictEqual` alone gained 9,205,140 self instructions across the program.

The code suggests a specific reason. The pinned renderer creates the four-property object `{insertionMode, selectedValue, tagScope, viewTransition}` at `react-ssr6.js:894–900`. The next function reads `parentContext.tagScope` before its switch. In the training data, map path `m182` marks all four names as literal placeholders. In `apps/js/src/layout.ts:119–126` the model treats those fields as tagged because the first definition stores undefined. The runtime in `runtime/maps.rtq:140` can choose a double representation if the first value is numeric. Moving a numeric argument into the first definition removes exactly the fact on which the model relied. The handler comparison in `runtime/ics.rtq:751` includes representation.

These observations localize the regression and explain why the local proof is incomplete as a profitability test. The aggregate profile does not log each failed claim or establish a particular runtime representation for every call. A direct comparison of the expected and observed handlers at that site would settle the remaining question. Keep the policy off. A conservative revision would retain a placeholder when the first value could become numeric and forward proven reads independently.

The broader lesson is that a store can be unobservable in JavaScript while remaining relevant to a compiler's own representation contract. This is a useful additional property for the local IR. Its verifier could require evidence that a rewritten construction still agrees with every downstream layout prediction it intends to preserve.
