---
title: "Specializing enumeration with an ordinary Mid call"
aliases: ["CTK-JS-034 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-034]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# Specializing JavaScript enumeration with an ordinary Mid call

A JavaScript compiler has already determined that a program needs a list of enumerable property names. After lowering, the operation looks like a call to an integer function index. Can an application still make a useful optimization decision based on that representation? In the compiler toolkit the answer depends on when we inspect the call and on which tables are still available.

> [!summary]
> In six React renders, a project-local compiler pass selected a guarded builtin at 34 compiled call sites. Five callers accounted for all 18,396 dynamic executions. The total instruction count fell by 8.96%. The optimization needed the shared IR's existing call, signature and attribute machinery. The proof about property names stayed in the JavaScript runtime.

## A small object and a precise result

Suppose a component receives an object containing the properties `className` and `id`. The renderer iterates over the object to decide which attributes to emit. JavaScript permits additional properties to come from an object's prototype, which is the next object consulted during property lookup.

```js
const parent = Object.create(null)
const props = Object.create(parent)
props.className = "item"
props.id = "tea"
Object.defineProperty(props, "lang", {value: "de"})

function names(x) {
  const result = []
  for (const k in x) result.push(k)
  return result
}
```

At this point `names(props)` returns `["className", "id"]`. The property `lang` exists but its descriptor does not mark it enumerable. Now execute two assignments.

```js
parent.lang = "fr"
parent.dir = "ltr"
```

The next call returns `["className", "id", "dir"]`. The receiver's hidden `lang` suppresses its inherited counterpart. An algorithm that simply concatenates the two enumerable lists would incorrectly emit `lang`. An algorithm that remembers the first result without invalidation would omit `dir`.

The existing runtime in `apps/js/runtime/keys.rtq` handles this using a list of visited names. It records names that prevent later emission, including hidden ones, and separately builds the array that the loop will consume. The last object has nothing left to shadow. This observation already lets the generic implementation filter its final holder.

## A sufficient condition for returning the receiver list

Our implementation examines the current chain before building the output. It considers two cases. An object with a null prototype has no inherited keys. An object with a terminal parent whose enumerable string list is empty has no inherited keys that could contribute to the output. Both cases reduce the problem to finding the receiver's own enumerable strings in order.

```text
SSREnumerate(receiver)
    if receiver is a supported object
        parent = PrototypeOf(receiver)
        if parent is null
            return ownEnumerableStrings(receiver)
        if parent is an object and PrototypeOf(parent) is null
            inherited = ownEnumerableStrings(parent)
            if length(inherited) == 0
                return ownEnumerableStrings(receiver)
    return ForInEnumerate(receiver)
```

This condition is sufficient. Some objects that take the generic path could in fact use only their own keys. If all the parent's visible names happened to be shadowed, proving it would require many of the comparisons we are trying to avoid. The local branch preserves the complete algorithm on such inputs.

The helper reuses `OwnPropertyKeys` with the string and enumerable flags. The runtime already knows how to enumerate numeric elements, walk property descriptors, sort dictionary entries and omit symbols. It still allocates an array of parent keys in the common two-object case. It avoids the further loop that retrieves each candidate, checks attributes and appends to two different arrays. Skipping those operations is the expected source of instruction savings.

The result is an internal list. `ForInNext` checks whether a key still exists when its iteration begins. Property reads, including accessor invocation, remain in the program. A later deletion or a getter with observable effects is one reason to keep this boundary narrow.

## What an intrinsic supplies

An intrinsic is an operation to which a compiler assigns known semantics. In this experiment the semantic identity comes from the particular direct call target. At the level of the JavaScript compiler we know the target by name. At the level of Mid the call uses an index. The module supplies a correspondence between the two.

```text
program function                       compiler-owned module
    %keys = call(%x) {func = g}  -->   fnNames[g] = ForInEnumerate
                                        funcTypes[g] = (T) -> T
                                        fnNames[h] = SSREnumerate
                                        funcTypes[h] = (T) -> T
    %keys = call(%x) {func = h}
```

Here `T` is the machine type representing a tagged JavaScript value. Matching the two machine signatures establishes that we can use the same operands and users. It says nothing about the validity of the shortcut for a particular object. The guard supplies that second part of the proof.

In `apps/js/src/ssr-intrinsic.ts`, `enumerationTargets(ir)` uses the same module for both lookups. It verifies a single parameter and a single result on both functions and requires the tagged machine type to agree across them. The `selectIntrinsicEnumeration(ir, program)` pass then visits direct calls within program functions. It invokes `v.setAttr('func', guarded)` on matching sites. A single attribute update preserves the position, the list of users, the compiler's knowledge of live heap references and the original source location.

The set of program functions is important. The runtime is compiled into this same module. Its own `SSREnumerate` implementation calls `ForInEnumerate` on a miss. A pass that rewrote every matching call in the module would turn this fallback into recursion. Restricting the pass to the existing JavaScript function set makes the intended boundary explicit.

## When to perform the transformation

A direct call has a useful interval during compilation. Before the module is finished, the function table is still being assembled. Later, the optimizer might inline the generic implementation, removing its direct identity. Dead function elimination can discard the guarded helper if nothing references it. Garbage collection requires a correct call graph when the compiler decides which references must survive an allocating call.

```text
speculateWhole              JavaScript guards, inlining, typed operations
        |
RuntimeModule.finish        function names and machine signatures available
        |
selectIntrinsicEnumeration  change the direct target here
        |
pruneBuiltins               determine reachable builtins
keepRoots                   protect live heap references
removeDeadFunctions         discard unused functions and renumber references
        |
optimizeMid and backend     ordinary compiler pipeline
```

The opt-in entry point is `compileWhole(module, {profile, ssrEnumeration: "intrinsic"})`. A default compilation skips selection. The runtime source still defines the helper. The focused test confirms that it disappears from the final default program when it has no references. This is an experimental programmatic option. Its spelling makes the experiment reproducible without introducing target selection by a filename or a React function name.

## Reading the profile without double counting

The original implementation entered `OwnPropertyKeys` 36,792 times from `ForInEnumerate`. The guarded implementation called it exactly as often. The direct `ForInEnumerate → AddElement` edge, previously responsible for 65,628 calls, disappeared from the measured path. Other routines still use `AddElement`. Across the entire process its self cost fell from 13,773,452 to 8,664,404 instructions.

A self cost counts instructions attributed to the current function. An inclusive edge includes its descendants for that invocation. This distinction is necessary to interpret the following observation. Calls to the collector fell from six to five, while the inclusive cost of the enumeration helper's own-key calls actually rose from 42,878,020 to 55,865,575. The self cost of `OwnPropertyKeys` rose much less, from 6,380,082 to 6,741,036. A change in where allocations trigger collection can move inclusive costs between callers. These aggregate edges alone cannot isolate the reason for the change in the style renderer.

## The six-render experiment

In this build `compileWhole` received `ssrEnumeration: "intrinsic"` alongside the pinned training profile. The compiler produced 34 calls in the pre-optimization Mid graph. Matching caller and location pairs reduced that to 21 distinct entries. For example, `exports.createElement@36` occurs twice. Measuring execution gives a third count, 18,396 dynamic requests from five callers. The recorded site list agrees across all four approaches.

| Quantity | Original | This build |
|---|---:|---:|
| Six renders, Callgrind instructions | 475,000,948 | 432,446,273 |
| Enumeration edges including descendants | 99,207,520 | 57,337,255 |
| Calls from the enumerator to OwnPropertyKeys | 36,792 | 36,792 |
| Shared object bytes | 2,896,880 | 2,896,952 |
| Output length and checksum | 51078 891038458 | 51078 891038458 |

The instruction reduction is 8.96%. The renderer's `pushStyleAttribute` edge went from 5,023,200 to 8,967,083 inclusive instructions despite the overall reduction. The collector ran five times instead of six in the intrinsic run. Inclusive charges depend on which allocation triggers a collection. The measurements do not establish the cause of this individual regression, and no new elapsed-time comparison against Node was made.

The intrinsic, TJS and standalone graph variants emitted identical assembly. Their process counts differ by at most fourteen instructions. Neither of the richer encodings unlocked another transformation in this comparison.

The evidence is in the compiler worktree under `ttmp/2026/12/12`. See CTK-JS-030 for the profile and [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|the design investigation]]. CTK-JS-034 contains `sources/account.txt`, `sources/sites.tsv` and the per-policy edge counts. The shared native fixture in `apps/js/test/ssr-enumeration.test.ts` checked the four policies and an unselected compilation against the observed Node output. Only x86-64 execution was measured.

## The limit of direct call recognition

If the decision is simply to select one of two implementations of a single operation, the ordinary call already contains enough information. The JS project owns the semantic contract. Mid provides a stable representation of a call, a type table and a way to change its target. There is no reason to teach shared arithmetic, legalization or register allocation about inherited property names.

A more demanding experiment concerns a later keyed read, `props[key]`. The compiler would need to know that the key came from the same receiver and loop position. It would also have to account for intervening effects, including calls that modify the receiver. This information is distributed across several instructions. Reconstructing it late from unrelated helper calls may be more complex than expressing the relationship in a small project-local IR.

The design lesson is to distinguish essential information from a convenient spelling. Changing an operation's name can make a trace easier to read. A stronger reason to create an IR is that a verifier can reject a transformation the ordinary call signature permits, or a pass can prove a fact before it is erased. The next investigation should test exactly such a relationship.
