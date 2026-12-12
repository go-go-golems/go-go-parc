---
title: "Choosing an IR for React SSR enumeration"
aliases: ["CTK-JS-030 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-030]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# Where should a compiler retain the meaning of a JavaScript operation?

A renderer iterates over an object's properties. A JavaScript compiler translates the loop into ordinary calls, arithmetic and branches. At which point should it decide that most of the enumeration algorithm is unnecessary? We can make the choice in typed JavaScript, in a separate representation for the renderer, in an extended machine-oriented representation or by recognizing the target of a call. These choices can produce the same executable. They differ in what the compiler must know, where that knowledge is available and how much of the compiler we must change.

> [!summary]
> A new six-render profile assigns 99,207,520 of 475,000,948 instructions to five incoming enumeration edges. The first experiment will keep the runtime algorithm fixed and vary its compiler representation. A construction probe already rules out extending the shared Mid object in place for just one compilation.

## What changed after string specialization

[[PROJECT REPORT - CTK-JS-029 - Specializing JavaScript string equality in the compiler toolkit|The previous study]] established that a single representation guard could serve fourteen comparisons in one function. That study also shows why an optimization can change the ranking of unrelated operations. Reducing work in string equality leaves a larger fraction of the remaining execution in other functions. Before choosing another compiler representation we need a current measurement with the whole process as denominator.



The previous run's four native tracks answer questions about equality at selected JavaScript sites. They do not enumerate every caller in the executable. This study rebuilds revision 2e41a57 using the pinned React program and profile, runs the six renders under Callgrind and checks stdout against Node. `scripts/01-profile.sh` uses the existing 017 builder and 023 symbol resolver. `sources/profile.tsv` sums self instructions. `sources/edges.tsv` records calls and inclusive costs. The run printed `51078 891038458`. Total Ir was 475,000,948. Ir counts executed instructions under instrumentation and is not a cycle count or elapsed time.

| Caller of ForInEnumerate | Calls | Inclusive Ir |
|---|---:|---:|
| pushStartGenericElement | 8,730 | 53,033,862 |
| exports.createElement | 7,254 | 35,231,038 |
| pushStartInstance | 1,200 | 5,877,600 |
| pushStyleAttribute | 1,200 | 5,023,200 |
| pushStartSingletonElement | 12 | 41,820 |
| Total | 18,396 | 99,207,520 |

The first two edges alone contribute 88,264,900 instructions. Searching solely for the name of a React renderer would miss the construction work. The five edges together account for 20.89% of the process. This is the cost of the current subtree. Some work, including production of own keys, remains necessary. In a recursive call graph an inclusive edge can exceed the whole process instruction count because descendants are charged repeatedly. Avoid adding overlapping edges such as renderNode and renderElement.

## What can disappear?

Look inside the enumeration subtree. It calls OwnPropertyKeys 36,792 times, AddElement 65,628 times directly and OwnPropertyAttributes 32,814 times. Each accepted key can be inserted into two lists. On the shortcut, OwnPropertyKeys still creates lists for a receiver and its terminal prototype, but the caller can reuse the receiver list directly. AddElement inside OwnPropertyKeys still executes. Predict a large reduction in the two extra lists and attribute checks, not elimination of every array push.

An alternative is escaping. In the pinned bundle `react-ssr6.js:805–840`, `escapeTextForBrowser` first coerces text, runs a regular expression, then switches on UTF-16 units. Replacing just the switch may miss the common no-match case. Replacing the entire operation requires establishing the behavior of coercion and of the regexp call. Another alternative is `ArrayPrototypePush`, with 46,874 calls and 43,214,245 inclusive instructions from CallFunction. It has observable array length, growth and indexed property semantics. Enumeration offers a larger measured budget and a single existing builtin boundary. The architecture comparison needs no React function recognition.



## Why a property name survives longer than a JavaScript loop

Consider an object with an enumerable `id` property and a non-enumerable `lang` property. Its prototype supplies an enumerable `lang`. The loop emits only `id`. Even though the receiver's `lang` is absent from the output, the implementation must remember it while visiting the prototype. This is why removing a visited list requires a proof about what can appear later.

The generic runtime keeps that list in `apps/js/runtime/keys.rtq:178–218`. It converts the receiver, walks its prototype chain, obtains the keys of each holder and tests attributes. The final holder has no further names to suppress. Earlier work therefore allowed it to use an enumerable-only filter. We can extend this reasoning in a different direction. If the entire inherited contribution is empty, the first holder's enumerable strings already form the result.

```text
receiver               parent              parent's parent
{id, hidden lang}  ->  {enumerable lang} -> null
       |                         |
       |               cannot take shortcut
       +-------- generic walk yields [id]

receiver               parent              parent's parent
{id, hidden lang}  ->  {hidden toString} -> null
       |                         |
       |               enumerable strings = []
       +-------- return own enumerable strings [id]
```

A null prototype supplies the simpler base case. An object with a deeper chain falls back immediately. The proof is evaluated when the program requests the list, so a mutation between calls cannot invalidate a cached assumption. The existing next-key operation checks whether a name is still present. The existing loop body retrieves the value and can invoke a getter. Both are outside the transformation.

## The operation at three levels

The input to this compiler is a program imported from V8 bytecode. The Ign representation has an operation for finding the keys. The typed JavaScript representation, TJS, carries tagged heap values and identifies a builtin by name. Mid is shared by several compilers. At that level a direct call names an index into the current module. The same operation has three spellings.

```text
Ign       for_in_keys(receiver)
TJS       runtime_call(receiver, builtin=ForInEnumerate)
Mid       call(receiver, func=i, ty=machine representation)
          module.fnNames[i] = ForInEnumerate
```

The last line makes a difference to our architectural choice. We can recover the semantic identity of this operation from the module. The direct call has not yet been inlined. It already declares call effects and its type is available. This gives the least expensive implementation a strong starting point.

A transformation concerning a sequence of component calls could have quite different requirements. For example, removing an element allocation needs information about who uses the element, which writes are observable and whether a different function can receive the object. A callee name alone would be insufficient. An architecture experiment must say which of these problems it tests.

## Construction and isolation



The question was whether a compiler instance could extend its local instruction set while another compiler continued to see ordinary Mid. Run `node --conditions=ctk-source "$T/scripts/02-probe.mjs"`. Its output is in `sources/probe.txt`. The result of `a.op(...)` was identical to `a`. Another definition had no user operations. Mid had 240 operation names and no `ssr.test`. Extending an absent operation yielded `probe has no op 'unknown' (ops: ssr.test)`.

In `packages/toolkit/src/ir.ts:225–276` each definition gets a builder prototype. Defining an operation adds an entry to a map and a method on that prototype. The return type uses `WithOp` to describe a builder with a new method. The object returned at runtime is the existing definition. A separate TypeScript binding therefore cannot isolate a modified shared Mid. Cloning a module duplicates functions and values of the same language. It does not fork the language.

There are three relevant forms of reuse.

1. `.use(fragment)` installs a coherent group of operations or members. Mid installs block edges, types, numeric operations, memory, tables, SIMD and pointers at `packages/mid/src/ir.ts:554–556`. More definitions follow in the same expression. Reusing just the fragments would omit the rest.
2. `.extend(name, fields)` attaches facts or formatting to existing operations. TJS applies it to `arg` at `apps/js/src/tjs.ts:465`. It cannot introduce an independently typed enumeration instruction.
3. `tk.attr` holds supplementary information. `ARG_TYPE` and `COLD` in `packages/mid/src/ir.ts:65–75` illustrate different lifetimes. A hint is appropriate when losing it merely prevents an optimization. A required semantic distinction belongs in the operation or a checked call target.

For 032, moving the existing definition expression into a construction function is the smallest way to obtain a second complete typed instruction set. Keep the ordinary exported instance. Check that the new builder retains its extra method without casting the entire compiler to an untyped builder. The control experiment in 034 uses no new definition.

## Pass safety depends on the question a pass asks

Suppose a pass encounters this sequence. The new operation allocates, reads prototype metadata and can invoke the generic runtime.

```text
a = load(address)
k = enumerate(receiver)
b = load(address)
```

Global value numbering (GVN) replaces a computation by an available equivalent result. `packages/mid/src/opt/gvn.ts:104–114` starts new memory and global generations for a call effect. A novel effect string would miss those tests. Loop-invariant code motion (LICM) asks which operations can move outside a loop. `opt/licm.ts:77–86` includes calls among potential writes. A specific effect classification matters even when the value is unused.

| Consumer | Information used | Safe boundary for this experiment |
|---|---|---|
| SSA verifier | Definitions, use order, edges, dominance | Check graphs during the transformation |
| Mid verifier | Tables of signatures, explicit cases for call, branch and return | Supply the extension check, verify normal Mid after lowering |
| GVN and LICM | Purity, effect and alias information | Preserve call effects, avoid scheduling across new ops |
| Inliner | Direct call and callee identity | Expose a direct call before the ordinary pipeline |
| Root management | Calls that may allocate and live tagged values | Lower before keepRoots |
| Dead function removal | Reachability of callees | Lower before pruning or the new helper can disappear |
| Backends | Legal machine operations | Require zero surviving extension operations |

The verifier in `packages/mid/src/verify.ts:90–153` has explicit checks for known kinds. An unrecognized operation cannot rely on these to validate its own operands. Likewise `legalizeMidWith` in `packages/mid/src/legalize.ts:206–231` has a defined collection of transformations. It does not infer how to implement a foreign operation from its effect. The simplest schedule places the two ends of the experiment close together. Expand the interval only for a pass with a specific reason to inspect the richer operation.



## Four implementations, one decision

A TJS instruction would make the choice visible while the compiler still knows the JavaScript representation. A separate SSR graph would establish a new boundary with an explicit receiver and an explicit result. An extended Mid operation would let ordinary machine operations and domain semantics coexist temporarily. A direct-call intrinsic would use the existing call as the domain operation. Each must preserve the location of the original enumeration so that the native attribution developed in [[PROJECT REPORT - CTK-JS-028 - From CPU samples to JavaScript bytecode with trace-repl|the trace-repl investigation]] remains usable.

There is an ordering constraint that applies even to a perfect local rewrite. If the runtime helper has no callers when unreachable functions are discarded, there will be no target left to select later. If the compiler hides an allocating operation while it identifies live heap references, the collector can miss an object. The interval between finishing the program graph and pruning it is therefore a useful place to inspect Mid. At the TJS level the operation can be introduced after speculation and consumed during lowering.



Hold the program, training profile, compiler checkout, target, generic fallback, runtime helper and site eligibility fixed. The only intended difference between variants is where a program call acquires the specialized meaning. Compare with an unselected build. An option enables a variant for that compilation. A second compilation with the option absent should use the ordinary path. Avoid editing the installed source between runs.

```text
for each representation:
    compile the same input with the selected policy
    count selected sites and inspect at least one origin
    require ordinary Mid at the backend boundary
    compare focused program output with Node
    compare six-render output with Node
    record execution cost and code size for distinct generated programs
```

Static selections include generic and optimized versions of functions. Dynamic calls count the executions of those sites. A site might be selected in a cold version and never run. Use site information for diagnosis and whole-process counts for the aggregate result. If emitted code is identical, report that observation and share one execution cost measurement where possible. Identity is a reason to avoid redundant profiling, never a correctness requirement. If it differs, inspect the first divergence and count each distinct build.

For each representation, record how much new surface appears in shared packages, which existing passes can operate unchanged, how the result is verified, what happens to locations, and whether the abstraction enabled a unique optimization. Use the direct call as the minimum-cost alternative. The previous timing run r4702 is historical context only. No wall-clock speedup can be inferred from this study.



## What would justify a larger representation?

A direct-call rewrite would be sufficient evidence for retaining the simplest option if all four representations merely select the same helper and no additional pass consumes the information. Two outcomes would change that conclusion. First, an operation may need information already erased at the call boundary. Second, multiple operations may share a proof that a local rewrite cannot express. Combining consecutive static fragments while respecting output effects would be a useful example of the second case.

For now, a generalized dialect registry would make it harder to measure the actual cost of an extra representation. The four experiments separate definition reuse, graph extraction and call recognition. The result of this investigation is the comparison protocol and its evidence. The runtime saving is still a hypothesis.

## Source and reproduction

The compiler worktree is `compiler-toolkit-wt/js-023-v8-compare` at baseline `2e41a57`. Open `ttmp/2026/12/12/CTK-JS-030--domain-specific-ir-for-react-ssr`. Study 01 follows the complete call path. Study 02 records the construction, verification and serialization audit. Study 03 sets out the common experiment and counterexamples.

```sh
T=ttmp/2026/12/12/CTK-JS-030--domain-specific-ir-for-react-ssr
node --conditions=ctk-source "$T/scripts/02-probe.mjs"
batch bash "$T/scripts/01-profile.sh"
```

The first command requires the workspace packages. The second additionally uses the existing pinned React inputs, Node capture binary, native toolchain and Callgrind. The recorded self and edge tables allow inspection without running another full build.
