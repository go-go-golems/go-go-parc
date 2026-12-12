---
title: "Adding one instruction to a private Mid definition"
aliases: ["CTK-JS-032 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-032]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# Adding one instruction to a private Mid definition

The JavaScript compiler can now create a version of its machine-oriented intermediate representation with a single extra instruction. The instruction expresses a request to enumerate an object's property names using the server renderer's guarded runtime helper. It exists for one transformation inside the JavaScript application. The ordinary Mid definition, verifier, instruction selectors and register allocators never need to recognize its name.

This experiment asks what the additional operation makes easier to express and what a project must preserve when it introduces one. The most instructive result came from replacing a single value. The toolkit preserved where that value came from. The replacement lost the annotation that tells the garbage collector it can hold a heap reference.

> [!summary]
> A fresh Mid definition supports project-local operations while retaining the standard builders and evaluators. The local instruction makes its input, result and effects independently checkable. Direct call selection still has a strong advantage when the entire optimization is a change of callee. The richer representation has to earn its additional implementation cost through analysis or a transformation that uses its semantics.

## 1. The operation the renderer needs

Consider a server component with a small props object.

```js
const props = { id: "p1", title: "Tea" }
for (const key in props) {
  consume(key, props[key])
}
```

The engine must discover the names, visit them in the required order and read their current values. Those tasks have different observable behavior. If the loop body deletes the next property, the next iteration may skip the property. If a property is an accessor, reading its value can execute JavaScript. Obtaining its name must leave the getter alone.

The transformation studied here only changes how the internal list of names is constructed. The existing next-key operation still checks membership. The loop body still reads the value. These two facts narrow the proof considerably.

JavaScript property lookup can continue through an object's prototype. A property owned by the receiver suppresses an inherited property of the same name even if the receiver's property is non-enumerable. To implement this, the generic runtime keeps a list of visited names as well as the list it will return. The guarded helper identifies a common case in which nothing inherited can contribute a name. A null prototype meets this condition. A terminal prototype with no enumerable string keys also meets it. Other cases go to the generic algorithm.

The compiler can therefore ask for guarded enumeration without assuming that every future call receives the same object layout. It delegates the changing part of the proof to runtime code. This is the common algorithm across the four experiments introduced in [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|the initial investigation]].

## 2. Why call identity matters in Mid

An intermediate representation defines the instructions that compiler transformations inspect. In the typed JavaScript representation, the name of the runtime function is an explicit attribute. In Mid the same function is identified by an integer assigned in its own module.

```text
TJS     names = runtime_call(receiver) {builtin=ForInEnumerate}

Mid     names = call(receiver)         {func=i, ty=i64}
        module.fnNames[i] = ForInEnumerate
```

The index can change between modules. A pass must resolve it against the current module. The result type in this build is a 64-bit machine value holding a tagged JavaScript object. A tag distinguishes categories of runtime values, such as small integers and references into the heap. A general 64-bit integer and a tagged JavaScript value can have identical machine types. The machine type alone does not determine whether the collector must examine it.

The compiler knows which functions belong to the JavaScript program. The runtime helpers are compiled into the same module. Targeting the program functions matters because the new helper itself contains the fallback call to `ForInEnumerate`. Selecting that call would make a failed guard recursively enter the helper.

There is a simple implementation for this policy. Resolve the two function indices, compare their signatures and change the call target. CTK-JS-034 implements this alternative. CTK-JS-032 instead preserves the selected decision as an instruction during an intermediate step.

```text
call(receiver) {func=generic}
          |
          | select one eligible site
          v
ssr.enumerate(receiver) {target=guarded}
          |
          | verify the local contract, then lower
          v
call(receiver) {func=guarded}
```

The intermediate value is a real instruction with inputs, users, a result type, an effect and executable semantics. It retains the resolved helper index for evaluation. A subsequent pass can identify its meaning directly from its kind.

## 3. Isolating the instruction set

The toolkit represents a language definition and a program written in that language as two different objects. A definition contains operations and installs methods on builders. A module contains functions, blocks and values associated with that definition.

Calling `.op()` on a definition adds a method to the same definition's builder prototype. The TypeScript type returned by the method includes the newly available operation. A second binding to the original definition still refers to the mutated object. Likewise, cloning a module copies program state while retaining the definition. Neither approach isolates a new operation from an ordinary compilation in the same process.

The factory in `packages/mid/src/ir.ts` constructs the complete definition again. It applies the same toolkit fragments, operation declarations and interpreter rules that initialize the standard instance. Existing callers continue to use the exported `Mid`. A project can call `createMid()` and extend the resulting private definition.

```ts
const enumerationMid = () => createMid().op('ssr.enumerate', {
  args: 1,
  attrs: { target: 'int' },
  effect: 'call',
  type: TAGGING.type,
  eval: strict('ssr.enumerate', (args, { target }, ctx: MidRuntime) =>
    ctx.call(target, args)[0]),
})
```

This declaration in `apps/js/src/ssr-mid.ts` gives the builder a typed method for a unary instruction. A call can allocate memory and inspect changing runtime state. Marking the operation with a call effect communicates that it cannot be discarded as an unused pure expression. The evaluator delegates to the actual helper through the Mid runtime and selects its single result.

The explicit `strict` wrapper illustrates a subtle boundary. Mid uses a distinguished poison value for a violated compiler assumption. Pure operations can propagate poison, while an effectful operation receiving poison reports undefined behavior. During Mid construction the definition walks its operations and installs the appropriate checks. A new operation added afterward must supply its own check. A project author who copies only the apparent call semantics might miss this requirement.

The runtime builder in `apps/js/src/rtq/lib.ts` accepts a prepared module. This lets `compileWhole` choose the language definition before the runtime and program are built. No React-specific condition is needed in that builder. The normal constructor still creates a module from the standard definition.

## 4. The value that changed twice

The toolkit uses static single assignment. Each result has one definition, and users refer to that result. A call producing a key list may have several users. Changing all of them by hand would be error-prone. The callback form of `replaceWith` provides a builder positioned before the old operation and redirects the uses to its replacement.

There are several kinds of associated data. The distinction is visible in a graph with only two instruction kinds. The following reduced example starts with a root mark on the old value.

```ts
GC_ROOT.set(oldValue, true)
const replacement = oldValue.replaceWith(b => b.b(oldValue.arg(0)))
```

The first line of the probe in `scripts/01-replace.mjs` reports the observed behavior.

```text
root follows false origin follows true remaining 0
```

The old operation has left the active graph. The replacement can still refer to it as an origin. A tracing tool can follow this relation back to the earlier instruction. The root mark lives in a separate table keyed by the value object. The declaration in `packages/mid/src/opt/gcroots.ts` does not request automatic propagation on replacement.

That policy has a reason. Some replacements change a representation. An operation that extracts a raw integer from a tagged value could yield a result that should no longer be treated as a heap reference. Here the replacement computes the same tagged key list. The application has enough information to preserve the mark deliberately.

Both transformations use the same rule. They set the source location on the replacement builder when the old value has one. They then copy the root mark if present. The final direct call has the original source position and the two intermediate origin relationships.

```text
active graph      call(guarded, receiver) -----> uses of the key list
                     |
history              +--> ssr.enumerate --> call(generic, receiver)

root table        call(guarded, receiver) = true
source            f@12
```

This distinction matters for native attribution. A sample or call count can be tied to the original bytecode through the location. A reviewer can examine the chain of replacements to understand how this call was chosen. A local operation that has already been lowered will not appear automatically as its own stage in a saved trace.

## 5. Validate while the semantic operation exists

The application first recognizes program calls to the generic helper. It then traverses the selected operations in each function and verifies their meaning before lowering. The shared utility `enumerationTargets` compares helper signatures and returns the current module's indices.

The local verifier checks four facts.

- The receiver has the expected tagged machine type.
- The result has the same representation as the helper result.
- The instruction still carries the call effect.
- The chosen target identifies this module's guarded helper.

The base instruction declaration supplies the operand count and the target attribute's integer type. An arbitrary Mid call can accept many signatures. The dedicated operation expresses a stricter contract, and its checker can reject a violation independently of the code that recognized the original call.

The operation is lowered before the compiler determines which helpers are reachable and which live values need root protection. Both analyses must see ordinary direct calls. A new instruction that merely declares a call effect need not be recognized by code that specifically searches for the kind `call`. The same issue affects a serialized module. The standard reader in `packages/mid/src/serial.ts` recreates a program with the standard Mid definition. Lowering before this boundary avoids a dependency on an application-specific reader.

## 6. A reproducible compiler probe

The ticket includes a synthetic module with two runtime entries and one program function. The generic helper has index zero. The guarded helper has index one. The mock runtime returns the input plus the chosen index. This distinguishes the two dispatch decisions without emulating JavaScript object behavior.

```sh
T=ttmp/2026/12/12/CTK-JS-032--extended-mid-with-optional-operations
node --conditions=ctk-source "$T/scripts/01-replace.mjs"
```

The second output line records the final call.

```text
origin ssr.enumerate site f@12 root true target 1
```

The probe checks that input 5 produces 6 in both the semantic evaluator and the final graph. It verifies SSA and ordinary Mid, checks the absence of live extension operations and confirms that the standard definition still lacks the new instruction. The site is synthetic. The native experiment exercises the JavaScript runtime independently.

## The instruction selection failure

The first complete native build exposed a constraint that the one-call probe missed. Both selectors constructed a toolkit lowering from the exported `Mid` object. The application had removed every `ssr.enumerate` instruction, yet its graph still belonged to the private definition. In `packages/toolkit/src/lower.ts:50`, the input module's IR must be the exact object supplied to `tk.lower`.

This minimal diagnostic reproduces the original mismatch without compiling React.

```js
import { tk } from "@go-go-golems/compiler-toolkit"
import { Mid, createMid } from "@go-go-golems/ctk-mid"
tk.lower(Mid, tk.ir("probe"), "select-x64").run(createMid().module())
```

The diagnostic was `select-x64.run(…) takes a mid module, got a Module`. Both definitions have the same printable name. Checking operation names alone would weaken the isolation that motivated this experiment.

The fix changes the native compiler's setup. `packages/backend/src/compile.ts` passes `ir.ir` to the x64 and a64 selection factories. Each registers its existing cases against the supplied definition. No selector handles an SSR operation. A surviving foreign operation would still need a lowering case. A focused test compiles an integer return from a fresh definition on both targets and verifies the graphs. The full workload ran on x86-64 only.

One alternative is to rebuild every function into the exported definition. That would duplicate graph allocation and require a policy for transferring value metadata. Another is to bypass the toolkit identity check. That would permit unrelated definitions at the lowering boundary. Passing the exact input definition keeps the check and adds no new copying step.

This result qualifies the initial goal of unchanged backends. The ordinary instruction rules were sufficient. The code that constructed their lowering needed to accept a module-local definition. A better diagnostic could print whether two definitions with the same name differ by identity.

## The six-render experiment

In this build `compileWhole` received `ssrEnumeration: "extended"` alongside the pinned training profile. The compiler produced 34 calls in the pre-optimization Mid graph. Matching caller and location pairs reduced that to 21 distinct entries. For example, `exports.createElement@36` occurs twice. Measuring execution gives a third count, 18,396 dynamic requests from five callers. The recorded site list agrees across all four approaches.

| Quantity | Original | This build |
|---|---:|---:|
| Six renders, Callgrind instructions | 475,000,948 | 432,448,682 |
| Enumeration edges including descendants | 99,207,520 | 57,337,255 |
| Calls from the enumerator to OwnPropertyKeys | 36,792 | 36,792 |
| Shared object bytes | 2,896,880 | 2,896,952 |
| Output length and checksum | 51078 891038458 | 51078 891038458 |

The instruction reduction is 8.96%. The renderer's `pushStyleAttribute` edge went from 5,023,200 to 8,967,083 inclusive instructions despite the overall reduction. The collector ran five times instead of six in the intrinsic run. Inclusive charges depend on which allocation triggers a collection. The measurements do not establish the cause of this individual regression, and no new elapsed-time comparison against Node was made.

The extended build used 2,409 more instructions than the intrinsic. Of these, 2,399 are accounted for by the self cost of pushStyleAttribute. The emitted assembly differs in spill and root slot assignments. The first observed difference swaps two stored values and their subsequent loads in exports.createElement. This observation does not establish a unique cause for the allocation choices.

The evidence is in the compiler worktree under `ttmp/2026/12/12`. See CTK-JS-030 for the profile and [[PROJECT REPORT - CTK-JS-030 - Choosing an IR for React SSR enumeration|the design investigation]]. CTK-JS-034 contains `sources/account.txt`, `sources/sites.tsv` and the per-policy edge counts. The shared native fixture in `apps/js/test/ssr-enumeration.test.ts` checked the four policies and an unselected compilation against the observed Node output. Only x86-64 execution was measured.

## 7. How much belongs in shared Mid?

The construction probe in CTK-JS-030 counted 240 named operations in the shared definition. A project that needs one extra operation currently pays for construction of another complete definition when it selects this experiment. The mixed graph still needs ordinary arithmetic, control flow, runtime code and memory operations. Creating a smaller language is more attractive when a pass can isolate a small closed region and return its result to the original program.

Three concrete costs deserve attention. First, the typed module crossing the existing runtime builder temporarily appears as an ordinary Mid module. The pass recovers the extended type after checking that its instruction is registered. The local type assertions identify a possible opportunity for a narrower interface expressing which builder operations a consumer requires.

Second, instruction meaning is distributed across the declaration, evaluator, effects, application checker and metadata propagation. A local definition is a good place to collect those obligations. Adding a shared mechanism should wait until another operation needs the same validation lifecycle. A parser's character scan could provide such a case if it also needs an executable local operation and independent validation.

Third, the two replacement traversals create values and maintain their origins. For a single change of target, the direct-call baseline avoids this work. A stronger reason to keep the new operation would be an analysis that relates enumeration to the subsequent indexed property load. Such a transformation would need a proof about the current receiver, the current key and intervening mutations. The two operations could carry explicit relations that are harder to recover from arbitrary direct calls.

The main design result is the separation of responsibilities. The shared factory provides an independent definition. The JavaScript project specifies what enumeration means, which sites qualify, how to preserve root information and when the temporary operation must disappear. A useful next experiment should establish what additional optimization that local meaning enables before expanding Mid's permanent instruction set.
