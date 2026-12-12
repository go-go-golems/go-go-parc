---
title: "Verifying a separate React SSR region"
aliases: ["CTK-JS-033 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-033]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# A separate intermediate representation for one React SSR operation

An intermediate representation gives a compiler a vocabulary for stating what a program does. The choice of vocabulary affects which mistakes a verifier can recognize. Consider an operation that collects the keys of an object. In a machine-oriented representation the instruction may be a direct call with a numeric function index. A type checker can establish that the argument and result fit the machine signature. The JavaScript developer also cares about the order of the names, whether a hidden property suppresses an inherited property, and whether discovering a name invokes a getter. Those questions require different information.

This study investigates how far we can reduce the representation while keeping enough information to verify a useful optimization. We extract one operation from the typed JavaScript program, express it in a local language, apply one rewrite and return to the original program. The application owns both the rule and the conditions for returning to JavaScript. The shared compiler toolkit supplies graphs, pattern matching and verification.

> [!summary]
> The local language contains two domain operations. Both accept the original receiver and produce a list of names. Only one may execute at the source site. In a small control experiment, two calls followed by a return passed ordinary static single assignment verification. The application-specific check rejects that shape. This distinction explains why a short project-local verifier can be worthwhile.

## The first property read happens after enumeration

React server-side rendering executes components to produce HTML. The constructor for a component may use a JavaScript object containing its input properties. The renderer can iterate over that object to select HTML attributes. Consider this smaller example.

```js
let reads = 0
const props = {
  id: "product",
  get title() {
    reads++
    return "Tea"
  }
}
const names = []
for (const name in props) names.push(name)
console.log(names.join(","), reads)
```

For this ordinary object and the standard unmodified prototype the answer is `id,title 0`. A getter is a function called when the value of a property is requested. Learning that the property exists does not request its value. Moving `props[name]` into key discovery could add effects to a loop whose body never read the value.

The JavaScript compiler in this repository separates three events. First, it produces the key list. Second, it checks the next candidate key, because a name may have been deleted since the list was built. Third, the loop body can perform a property read. The relevant code begins at `apps/js/src/translate.ts:276–287`. The first operation reaches the typed JavaScript representation as a runtime call to `ForInEnumerate`. This is the only boundary modified by the experiment.

The study in [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|CTK-JS-030]] recorded 18,396 calls to that builtin in six renders. Its five incoming edges accounted for 99,207,520 instructions including descendants. That measurement motivated work on key construction. It does not predict how much of that work can disappear.

## Establish the meaning of the optimized operation

The prototype of an object is another object from which it can inherit properties, or the end of the chain, represented by `null`. A JavaScript `for…in` loop can observe an enumerable string name inherited from any level. A non-enumerable own property can suppress an inherited name. Consider a parent with two enumerable keys, `lang` and `dir`, and a child with enumerable `id` and hidden `lang`. The correct sequence is `id,dir`. Returning the child's own enumerable strings would lose `dir`. Appending the parent's keys would incorrectly include `lang`.

The shared runtime keeps a generic algorithm that visits holders in order and records shadowing. The proposed shortcut has a smaller proof obligation. When the inherited part cannot contribute any enumerable string name, only the receiver's own enumerable strings can appear. In this implementation the guard covers a null prototype or a terminal parent whose enumerable string list is empty. For other cases the helper uses the original algorithm.

```text
enumeration of receiver x
    |
    +-- supported object with null prototype
    |       return ordered own enumerable strings
    |
    +-- supported object with terminal object parent
    |       if parent has no enumerable strings
    |           return ordered own enumerable strings
    |
    +-- otherwise
            return the original enumeration of x
```

This decision occurs when the generated program runs. A successful check for one object does not establish a fact about a later receiver, and an ordinary object can acquire a different prototype. The function `SSREnumerate` in `apps/js/runtime/keys.rtq` carries out the test. It delegates ordering and filtering to `OwnPropertyKeys`. The existing next-key check and body remain in their original positions.

## Define a small language for the relevant distinction

The parent representation, TJS, models tagged JavaScript values, numeric operations, guards and calls. A tagged value carries representation information needed to distinguish immediate values from heap references. The local language has no numeric representation decisions. Each local function takes one parameter that corresponds to the original receiver and returns a key list.

The definition in `apps/js/src/ssr-ir.ts` uses the toolkit's existing control-flow fragment. That fragment supplies the function's return operation.

```typescript
const Ssr = tk.ir('ssr').use(tk.frag.cfg)
  .op('chain_keys', { args: 1, effect: 'call' })
  .op('guarded_own_keys', { args: 1, effect: 'call' });
```

The first operation denotes ordinary enumeration. The second includes the runtime test and the generic path on failure. The one-argument declaration constrains the builder. The call effect records that the operation observes mutable state and can allocate. Neither operation should be freely deleted or moved as pure arithmetic.

A pattern in the local language now states a complete instruction selection decision.

```typescript
const selectKeys = tk.pass('ssr-select-keys').rules(
  tk.rules('ssr-keys', Ssr)
    .rule('guard-empty-inheritance')
    .match('chain_keys(receiver)')
    .to(({ receiver }, b) => b.guarded_own_keys(receiver)),
);
```

The rule is unconditional because its target includes a guard. Replacing the target with an operation that always returns only own keys would require additional evidence. The operation name and the helper contract must agree. No pattern matcher can discover that relationship from spelling alone.

## Keep the two graphs separate

The application selects this experiment with `compileWhole(module, { profile, ssrEnumeration: "separate" })`. Selection runs immediately after `speculateWhole`. Omitting the option leaves the original path in place.

The unit of extraction is a region, a piece of code with known inputs and outputs. For a single enumeration, the input is the receiver and the output is the list. The original operation can have many consumers. Each consumer must continue to receive the same result from the same execution of the call.

```text
TJS graph                          local SSR graph
%receiver -----------------------  parameter %receiver
%keys = runtime_call ...           %a = chain_keys %receiver
                                      |
                                      | guard-empty-inheritance
                                      v
                                   %b = guarded_own_keys %receiver
                                   ret %b
                                      |
%keys = runtime_call ...  <-----------+  change builtin at original site
%size = ForInLength %keys
```

The correspondence between the two receivers is positional. The local parameter belongs to the local function. A separate origin reference records which parent instruction supplied the region. Inserting a value from one graph as an operand in the other would bypass the local function's definition and use relationships.

After the rewrite, the selector checks the graph, then changes the original call's `builtin` attribute through `setAttr`. The function, block, operands, instruction identity and consumers stay in place. This is possible because both helpers have the same calling convention. Changing the number of arguments or introducing multiple calls would require a different projection.

## What the verifier can see

A program in static single assignment form defines each value once. A definition must be available on every path to its uses. The toolkit verifier checks this structure and the consistency of use lists. It also checks that the block ends with a terminator such as a return.

Here is the result of a control probe using the standard verifier on a function that calls an effectful operation twice.

```text
valid SSA [ '%1 = keys %x', '%2 = keys %x', 'ret %2' ]
```

The graph is valid. The first value is unused, yet its producer has a call effect. A projection that simply found the returned call and discarded the other operation would lose an effect. This possible failure determines the shape of the local verifier.

- The complete body must contain exactly one operation and one return.
- The operation must be the selected guarded enumeration of the receiver parameter.
- The return must expose exactly the result of that operation.

The corresponding code appears in `apps/js/src/ssr-ir.ts:27–36`. It checks the part of the program we intend to lower. It cannot establish that `OwnPropertyKeys` handles every object correctly. That question belongs to the runtime and the comparison against Node.

## Follow a site back into TJS

The focused experiment creates a synthetic TJS function containing an enumeration followed by a list-length operation. Run it from the compiler worktree at `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare`.

```sh
T=ttmp/2026/12/12/CTK-JS-033--separate-react-ssr-ir
TK_CHECKS=1 node --conditions=ctk-source "$T/scripts/01-region.mjs"
```

The probe printed the following line.

```text
sample@17 %1 = runtime_call SSREnumerate %receiver %2 = runtime_call ForInLength %1
```

The location `sample@17` is a test fixture. The test verifies that the location object itself survived, that the call still consumes the original parameter and that the length instruction still consumes the original call result. The selector changed one site. Applying it a second time changed zero sites, since the result names a different builtin.

Source location matters for attribution. `apps/js/src/stages.ts` resolves an instruction to a function key and bytecode offset by following locations and origins. The retained TJS value gives the existing source mapping a stable starting point. The temporary SSR graph is discarded. The final TJS graph alone cannot reproduce the intermediate rule application. A trace of the selected call and a trace of the selection process answer different questions.

## The six-render experiment

In this build `compileWhole` received `ssrEnumeration: "separate"` alongside the pinned training profile. The compiler produced 34 calls in the pre-optimization Mid graph. Matching caller and location pairs reduced that to 21 distinct entries. For example, `exports.createElement@36` occurs twice. Measuring execution gives a third count, 18,396 dynamic requests from five callers. The recorded site list agrees across all four approaches.

| Quantity | Original | This build |
|---|---:|---:|
| Six renders, Callgrind instructions | 475,000,948 | 432,446,283 |
| Enumeration edges including descendants | 99,207,520 | 57,337,255 |
| Calls from the enumerator to OwnPropertyKeys | 36,792 | 36,792 |
| Shared object bytes | 2,896,880 | 2,896,952 |
| Output length and checksum | 51078 891038458 | 51078 891038458 |

The instruction reduction is 8.96%. The renderer's `pushStyleAttribute` edge went from 5,023,200 to 8,967,083 inclusive instructions despite the overall reduction. The collector ran five times instead of six in the intrinsic run. Inclusive charges depend on which allocation triggers a collection. The measurements do not establish the cause of this individual regression, and no new elapsed-time comparison against Node was made.

The separate graph and the direct-call implementation generated identical assembly. The local graph acquired its value from what it could validate during compilation. The region itself is transient. The recorded Mid location survives, while the private rewrite history would require explicit observation before projection.

The evidence is in the compiler worktree under `ttmp/2026/12/12`. See CTK-JS-030 for the profile and [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|the design investigation]]. CTK-JS-034 contains `sources/account.txt`, `sources/sites.tsv` and the per-policy edge counts. The shared native fixture in `apps/js/test/ssr-enumeration.test.ts` checked the four policies and an unselected compilation against the observed Node output. Only x86-64 execution was measured.

## What this says about the size of Mid

Mid is the shared machine-oriented representation. It expresses instructions, function signatures, memory operations and control flow for several front ends. Those facilities remain useful once the program's operation has become a concrete runtime call. During the local proof there is no need to inspect the numeric function index, resolve a signature table, model pointer arithmetic or extend an instruction serializer.

The experiment isolates three responsibilities.

| Owner | Responsibility |
|---|---|
| Compiler toolkit | Construct a graph, parse the rule, replace the value and verify SSA |
| JavaScript project | Decide which calls can enter the region, check its effects and reconnect it |
| Runtime and ordinary Mid pipeline | Execute the guard, preserve generic behavior, protect live references and generate code |

The cost of this separation is visible in the implementation. Each matching static call creates a module and a function, performs a rewrite and invokes a verifier. There is no additional SSR graph in the executable. A direct call rewrite can express this particular decision more economically. The separate representation earns its additional compile-time work only if another transformation uses the extra semantic structure.

Two concrete improvements fit the observed boundaries. The first belongs in the JavaScript project. The TJS whole-program fragment registers operations dynamically. The toolkit supports declaring the operation set in the type argument to `fragment.define`, documented near `packages/toolkit/src/ir.ts:145`. A typed declaration for the relevant operations would let a client request the named call and its attributes more directly. The current selector iterates over all values and tests their kind.

This limitation surfaced in the actual build. TypeScript reported TS2367 on the comparison with `runtime_call` even though the graph probe had just built that operation successfully. The implementation uses the application’s existing `f.values() as AnyValue[]` convention at the import boundary and checks the kind, builtin name and arity there. The local rule retains the typed builder produced by the two explicit `.op` declarations. A project can therefore improve the declaration of the imported fragment without changing Mid or widening the types of the local language.

The second concerns inspection of temporary graphs. Before introducing a shared extension mechanism, a project can record which source site entered a local rule, what shape the rule returned and which instruction received the result. Existing origin and location facilities supply most of the information. A second project with the same need would provide better evidence about which parts deserve a common API.

## A criterion for the next experiment

A useful next case would connect enumeration to a later read of the same property on the same receiver. A region could explicitly represent the object, the selected key and the eventual read. The difficult case is a mutation between selection and access. A proof based only on the initial object layout would fail. A correct design must recheck relevant facts at the read or establish that intervening effects cannot invalidate them.

That problem tests a relationship among multiple operations. The present study demonstrates a smaller result. A project can define its own operations and enforce a semantic constraint that general graph verification cannot infer. A larger shared Mid instruction set was unnecessary for this decision.
