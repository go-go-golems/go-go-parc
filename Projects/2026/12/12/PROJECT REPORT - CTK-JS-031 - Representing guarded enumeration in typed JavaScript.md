---
title: "Representing guarded enumeration in typed JavaScript"
aliases: ["CTK-JS-031 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-031]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# Representing a guarded JavaScript enumeration in TJS

Creating a React element can require copying property names from its configuration object. Rendering the element can require visiting those names again. A JavaScript compiler already sees both requests as operations on objects. Can we specialize them inside that compiler and leave the shared machine representation unchanged?

The experiment in CTK-JS-031 introduces one operation, `ssr_enumerate`, in typed JavaScript (TJS). It takes a receiver, constructs an ordered list of property names under a runtime guard and returns a tagged result. A short application pass chooses this operation. The implementation uses the same guarded runtime function as three other experiments, so we can separate the cost of selecting a representation from the cost of executing its algorithm.

> [!summary]
> A TJS node can record which enumeration policy the compiler selected and where. Its existence says nothing about whether an individual object will satisfy the guard. This distinction determines which facts a later pass may use.

## The cost of producing names

Server-side rendering (SSR) runs React before the client receives the HTML page. In the six-render profile from [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|CTK-JS-030]], five callers invoked the runtime's `ForInEnumerate` 18,396 times. The inclusive instruction count for those calls was 99,207,520 out of 475,000,948. Inclusive cost counts work performed inside the callee and its descendants. Producing a list of names costs instructions even when each eventual value is cheap to load.

The two largest callers give different reasons to execute the same operation.

| Direct caller | Enumeration calls | Inclusive instructions |
|---|---:|---:|
| pushStartGenericElement | 8,730 | 53,033,862 |
| exports.createElement | 7,254 | 35,231,038 |

The first caller participates in rendering. The second constructs an element. The compiler can select both by looking for an operation with a known JavaScript meaning. It never has to recognize either function by spelling.

Consider the following small program.

```js
const props = { id: "p", title: "Tea" }
const seen = []
for (const name in props) {
  seen.push(name)
  if (name === "id") delete props.title
}
console.log(seen.join(",")) // id
```

The initial list contains both strings. When the loop considers the second name, the property has been deleted. The compiler must preserve the distinction between obtaining candidates and determining whether a candidate is still present. In this runtime `ForInEnumerate` produces candidates and `ForInNext` checks existence. Reading a property value is a third operation. It can invoke a getter. Our change touches the first operation alone.

## The semantic boundary

The compiler imports bytecode into Ign, an intermediate representation of JavaScript operations and control flow. The translator in `apps/js/src/translate.ts` expresses preparation, continuation, advancement and key selection separately. A second representation, TJS, specifies how each value is stored. A tagged value can hold a JavaScript value such as a small integer or heap reference. Other parts of the program may instead use unboxed integers or doubles.

TJS represents the original list producer as a runtime call. The builtin name is an attribute on that operation. Mid, the shared machine-oriented representation, encodes a direct call using a function index within a particular module. At that later stage a compiler must look up the module's function names to recover the identity that TJS still carries explicitly.

```text
Ign                    for_in_keys(x)
                             |
TJS before selection   runtime_call(x, builtin=ForInEnumerate)
                             |
TJS after selection    ssr_enumerate(x)
                             |
Mid                    call(x, func=index of SSREnumerate)
                             |
Runtime                guarded own keys or generic enumeration
```

There are two independent transformations in this diagram. The JavaScript compiler makes a static choice about which sites should use the specialized algorithm. Inside the compiled program the helper checks each receiver's current prototype chain. Static selection can succeed at every site while every execution takes the generic branch. Counting operations in a graph cannot establish the frequency of the shortcut.

## Deriving the guard from the enumeration rules

An object's own property names can include numeric indices and other strings. A property descriptor records attributes such as enumerability. Own keys preserve an order, with numeric indices first. An inherited property of the same name can be hidden by an own property even if the latter is non-enumerable.

Suppose the receiver contains a hidden `lang` and the parent contains an enumerable `lang`. A traversal which simply appends each holder's enumerable keys would incorrectly yield the inherited name. The generic algorithm records visited names, including names omitted from the result. This lets it decide which inherited properties have already been shadowed.

The special case depends on an observation about the entire remaining chain. If no inherited enumerable string can possibly enter the result, the receiver's own enumerable string keys suffice. Two cases have inexpensive proofs in the runtime used here.

1. The receiver's prototype is null. Traversal ends immediately after the receiver.
2. The parent is a supported object with a null prototype and an empty list of enumerable string keys. Checking the parent accounts for every possible inherited contribution.

A parent with an enumerable key causes the helper to choose the generic algorithm. It may turn out that all of that parent's keys are shadowed. The guard accepts the expense of a fallback to avoid proving that stronger condition.

```text
SSREnumerate(x)
    if x is an eligible object
        parent = current prototype of x
        if parent is null
            return own enumerable strings of x
        if parent is eligible and has a null prototype
            if own enumerable strings of parent is empty
                return own enumerable strings of x
    return ForInEnumerate(x)
```

Each invocation rechecks the current prototype. A mutation can change the answer between consecutive calls on the very same object. An implementation that reused the original proof across calls would have to account for those mutations. The helper uses the existing storage-specific routines in `apps/js/runtime/keys.rtq` and lets the runtime manage any allocation.

## Writing the transformation in the JavaScript project

The operation appears in the whole-program fragment of `apps/js/src/tjs.ts`.

```typescript
ir.op('ssr_enumerate', {
  args: 1,
  effect: 'call',
  rep: 'tagged',
  eval: notEvaluable
})
```

The arity fixes the number of operands. The call effect matters because enumeration can allocate and depends on mutable state. A compiler cannot generally replace a second evaluation by the first one. The result representation tells the lowering stage what kind of value consumers expect. The whole-program runtime lives in compiled code. Its TJS operation follows the same evaluation convention as the ordinary runtime call. Running the isolated operation on host JavaScript objects would exercise a different object model.

The selection procedure in `apps/js/src/ssr-tjs.ts` visits values with a named toolkit pass. It checks for a runtime call, the exact builtin name, one argument and a tagged representation on that argument. The receiver may still hold a primitive. The runtime handles that possibility.

The location and replacement code is short.

```typescript
v.replaceWith(b => {
  if (v.loc) b.loc(v.loc.where, v.loc.text)
  return b.ssr_enumerate(v.arg(0))
})
```

A value in this graph has one definition and can have several consumers. The builder supplied by `replaceWith` inserts the new definition before the old one. It records the old value as its origin. The toolkit redirects every use and erases the old definition. The receiver used by the replacement is the original operand, so evaluating a receiver expression with side effects still happens once.

The call `compileWhole(module, { ssrEnumeration: "tjs" })` enables the experiment. Omitting the option leaves the ordinary operation in place. The experiment schedules selection after the JavaScript compiler has performed inlining, virtualization, access splitting, redundant load elimination and retyping. Consequently each of those passes sees the ordinary operation it already understands. The resulting node is present during the transition into Mid. This timing minimizes the number of passes that must be audited. It also limits the opportunity to exploit the new semantics in earlier optimizations.

## A structural check independent of the benchmark

The ticket's `scripts/01-selection.mjs` constructs a small graph with one receiver and one list consumer. The two bytecode offsets are synthetic and serve only to test location preservation. Here is the probe output.

```text
fn props(%o) {
  entry:
    %3 = ssr_enumerate %o
    %2 = runtime_call ForInLength %3
    ret %2
}
[ 'created by ssr-tjs-enumeration' ] { where: 'props@4', text: 'ForInEnumerate' }
```

The result numbered 3 precedes the use numbered 2. Numeric identifiers record allocation of values. The order within the block controls evaluation. The probe checks origin identity, location equality, the call effect, the tagged result and the identity of the value now consumed by `ForInLength`. A second selection changes zero sites. This follows directly from the predicate. A selected node has ceased to be a runtime_call.

A compiler engineer can reproduce that check without a native build.

```sh
T=ttmp/2026/12/12/CTK-JS-031--domain-specific-tjs-operations
node --conditions=ctk-source "$T/scripts/01-selection.mjs"
```

This experiment also clarifies what trace data are available. The node carries a location and an origin suitable for the site lookup in `apps/js/src/stages.ts`. The history records the pass name. A trace capture still needs to request the appropriate compilation policy. A stored origin by itself supplies no instruction counts.

## The six-render experiment

In this build `compileWhole` received `ssrEnumeration: "tjs"` alongside the pinned training profile. The compiler produced 34 calls in the pre-optimization Mid graph. Matching caller and location pairs reduced that to 21 distinct entries. For example, `exports.createElement@36` occurs twice. Measuring execution gives a third count, 18,396 dynamic requests from five callers. The recorded site list agrees across all four approaches.

| Quantity | Original | This build |
|---|---:|---:|
| Six renders, Callgrind instructions | 475,000,948 | 432,446,269 |
| Enumeration edges including descendants | 99,207,520 | 57,337,255 |
| Calls from the enumerator to OwnPropertyKeys | 36,792 | 36,792 |
| Shared object bytes | 2,896,880 | 2,896,952 |
| Output length and checksum | 51078 891038458 | 51078 891038458 |

The instruction reduction is 8.96%. The renderer's `pushStyleAttribute` edge went from 5,023,200 to 8,967,083 inclusive instructions despite the overall reduction. The collector ran five times instead of six in the intrinsic run. Inclusive charges depend on which allocation triggers a collection. The measurements do not establish the cause of this individual regression, and no new elapsed-time comparison against Node was made.

The TJS pass and the ordinary direct-call implementation generated identical assembly. TJS supplied a named decision that could appear in a compiler trace, but this program gained no additional machine-level saving from that name.

The evidence is in the compiler worktree under `ttmp/2026/12/12`. See CTK-JS-030 for the profile and [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|the design investigation]]. CTK-JS-034 contains `sources/account.txt`, `sources/sites.tsv` and the per-policy edge counts. The shared native fixture in `apps/js/test/ssr-enumeration.test.ts` checked the four policies and an unselected compilation against the observed Node output. Only x86-64 execution was measured.

## Which responsibilities belong in the toolkit?

The transformation needs one small fact that ordinary Mid types do not express. A machine-sized integer can represent many things. The TJS operand carries an explicit JavaScript representation, and the runtime call carries an explicit builtin name. These are enough to make a precise local selection. They also let a reviewer see why an unrelated direct call, a length read and a fallback in the runtime remain untouched.

The toolkit supplies three capabilities that are already useful to unrelated projects. It maintains use lists, provides a builder at a selected instruction and records the actor and origins of replacements. Adding knowledge of JavaScript prototypes to any of these mechanisms would create a dependency on an object model the shared machinery never needs to inspect.

Two small areas deserve attention.

- **Source attribution.** A one-to-one replacement has an origin by construction. The visitor still copies the location explicitly, as does other JavaScript rewriting code in `apps/js/src/access.ts`. A convenience for retaining a single source location could avoid omissions. Fusions and value motion can require different choices, so an unconditional default would need more evidence.
- **Operation declarations.** The toolkit's `Fragment.define` in `packages/toolkit/src/ir.ts` accepts an optional declared operation map. Installing operations inside the callback alone does not expose those names to TypeScript as inferred builder methods. The existing whole-program fragment uses dynamic registration. A project that wants stronger static validation could first try the typed declaration or a chained operation definition. Only repeated duplication across projects would justify changing the shared API.

There is also a cost inside the JavaScript application. Its TJS vocabulary now contains a renderer-specific name, even in builds that never select the operation. Every future pass placed between selection and lowering must respect its effect. The operation expresses guarded key discovery, a behavior which could serve other applications as well. If it acquires independent consumers, a name describing that behavior would be more accurate than one describing the original benchmark.

## When a richer operation pays for itself

The direct-call experiment can select the same runtime helper with a change of target. In this one-producer case the dedicated TJS operation adds explicit attribution and a place to check the input representation. Its practical value depends on whether another transformation or diagnostic can use those facts.

One consequential future experiment would follow a selected list into the corresponding next-key operation and a keyed property read on the same receiver. The compiler would have to prove that the exact key and receiver flow there and revalidate the field at the read. JavaScript between the two operations may have changed the object. The current guard proves that the initial list can be produced cheaply. It establishes neither the later existence of a field nor the absence of a getter. Keeping the distinction explicit makes a later optimization easier to review.

For now the TJS experiment gives a concrete comparison point. It uses one application-level instruction and one named pass. It introduces no React operation into Mid and needs no new backend support. The next decision should depend on the measured helper behavior and the additional facts that real consumers require.
