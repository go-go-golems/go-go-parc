---
title: "One guard for fourteen JavaScript string comparisons"
aliases: [CTK-JS-029 report, Specializing strict string equality]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-029]
tags: [project-report, compiler-toolkit, javascript, optimization, trace-repl, v8]
status: active
---

# One guard for fourteen JavaScript string comparisons

The first fourteen string comparisons in React's `getChildFormatContext` all ask about the same value. Each compares an HTML tag with a different string literal. In the original native program those tests repeatedly called the general implementation of JavaScript strict equality. In the revised compiler, one check establishes a property of the tag's representation. Every comparison reached through that check can use a machine word comparison.

This report explains the proof that makes that substitution correct, how a compiler can keep the proof valid across branches, and how to determine whether the resulting machine code actually runs. The experiment uses React server-side rendering, but the implementation depends only on JavaScript operations, profile feedback and control flow.

> [!summary]
> - For 200 page renders, median native process time fell from 1,639.68 ms to 1,425.69 ms. Node measured 354.64 ms in the new run.
> - A separate six-render profile recorded 12.73% fewer instructions. One guard covered 14 comparisons in `getChildFormatContext`, where 136,668 calls to the equality helper disappeared from execution.
> - The native file grew 2.02%. A second large function, `renderElement`, retained all 225,924 calls because its exception handlers exclude it from the existing speculative compilation policy.

## 1. Why a string switch needs a proof

Take a small function with three possible matches. This is a reduced example of the operation under investigation.

```js
function tag(s) {
  if (s === "div") return 1
  if ("表" === s) return 2
  if (s === "") return 3
  return 4
}
```

When `s` is `"span"`, the function evaluates all three comparisons. The different operand order in the second comparison is intentional. Strict equality compares the two already evaluated values. It does not convert the right operand to the type of the left.

JavaScript defines equality of primitive strings in terms of their sequences of UTF-16 code units. Two separately allocated strings may contain exactly the same sequence. An object wrapping a string is a different kind of value. The following cases constrain the optimization.

| Input | Result | Why |
|---|---:|---|
| `"div"` | 1 | The first literal has the same text. |
| A string built by appending `"v"` to `"di"` at runtime | 1 | Separate storage does not change string equality. |
| `"表"` | 2 | Two-byte string storage must be supported. |
| `""` | 3 | The empty string has a special permanent object in this runtime. |
| `42` or `null` | 4 | Neither value is a string. |
| `new String("div")` | 4 | Strict equality does not unwrap the object. |

The table describes language behavior. The focused native test exercises the first five rows. The wrapper example illustrates the semantic boundary.

If a compiler replaces `s === "div"` with a pointer test unconditionally, it will reject a separately allocated but equal sequence. If it reads a header from a small integer as though it were a heap object, the operation is invalid before it ever reaches the comparison. These are distinct errors. A correct fast path needs to exclude both.

## 2. Establish one fact at compile time and another during execution

The CTK compiler builds an initial heap image containing the program's constants. The image builder has a table of strings keyed by their contents. Looking up the same piece of text returns the same tagged pointer. A string with that uniqueness property is called **internalized**. The runtime uses one-byte storage for suitable text and two-byte storage for other strings.

`Image.string` in `apps/js/src/image.ts:170–188` handles the empty string first, then checks the table and creates an internalized object only if the entry is absent. The permanent empty string is itself an internalized one-byte string, as shown in `apps/js/src/rtq/heap.ts:234`. This establishes a fact about every literal used by the comparison. The compiler can obtain its canonical representative directly.

The other operand is a runtime value. The training profile records the kinds of values that reached each comparison. A slot containing only the kind `string` is useful evidence about likely inputs. The same slot can contain observations of canonical strings, concatenations and independently allocated strings. The profiler makes no distinction among those representations.

The compiler therefore uses two decisions at different times.

1. At compile time it decides whether the recorded operand kinds and the available bailout path justify a specialized comparison.
2. During execution it checks the tagged value and its map. A map is the runtime object that identifies the representation and layout of a heap object. Here we need only identify the two internalized string maps.

For a dynamic value `x` and literal `L`, the implication used in the fast path is

```text
canonical(x) and canonical(L)
    implies
    (same code-unit sequence) == (same tagged reference)
```

The literal's canonicality follows from image construction. The dynamic value's canonicality follows from the runtime check. The argument still holds if the training workload was unrepresentative, because execution can reject the speculative path.

## 3. Selecting the sites

The compiler imports bytecode into `ign`, an intermediate representation in which uses refer to specific definitions. Translation to the next representation, `tjs`, can choose a more specialized operation. The usual lowering of a strict comparison whose operands have general JavaScript types is `generic_compare strict_eq`. Later, the compiler turns that into a call to `GenericStrictEqual`.

The new rule in `apps/js/src/whole.ts` sits after the existing numeric equality rules. Here is simplified pseudocode for the relevant part.

```text
if this is strict equality and either input is a string literal
    if this comparison may resume in generic code
        if the slot recorded strict equality with only string operands
            literal = the literal input
            dynamic = the other input
            checked = checkedString(dynamic)
            return string_identity(checked, literal)

return the existing comparison
```

The predicate `slowBails` is the compiler's existing rule for using a bailout on a slow path. A **bailout** transfers execution to a less specialized region of the same compiled function. That region can handle values that violate an earlier assumption. The rule excludes the generic region itself, previously failed sites and widened loop versions that must handle slow cases locally. Functions with exception handlers do not enter this speculative mode.

The compiler recognizes a literal in either operand position. Both computations have already taken place in the incoming representation. Selecting which tagged value to check does not change the evaluation order of the original expressions. The rule does not apply to loose equality, two arbitrary variables, or a profile slot that also saw numbers.

An alternative would be to put the fast test inside `GenericStrictEqual`. A previous private runtime experiment did just that. It reduced program-wide instruction count by 8.60% but left all 1,053,072 outer calls in place. The work attributed to comparisons in `retryNode` actually increased from 1,409,382 to 2,135,850 instructions. The compiler has information unavailable to that single general routine, including which operand is a literal and which other operations use the same value.

## 4. What it means to share a guard

In static single assignment form, or SSA, each value has one definition. Reassigning a JavaScript variable produces a new value. A compiler that identifies operands only by a source variable's name can accidentally reuse an earlier type check after the variable changes. This implementation keys its record of successful checks by the actual tagged SSA operand.

Identity of the operand is necessary but insufficient. The second condition concerns control flow. A block A **dominates** a block B if every route from the function entry to B passes through A. Within one block the operation performing the check must already have been emitted. Translation proceeds in instruction order, so earlier checks in the current block meet that condition.

Consider a comparison that can be skipped.

```js
function bypass(s, first) {
  if (first && s === "div") return 1
  return s === "span" ? 2 : 3
}
```

When `first` is false, execution never reaches the first string test. The later comparison must be able to handle an unchecked value.

```mermaid
flowchart TD
  E["Entry"] --> Q{"first"}
  Q -->|true| G["Check s before the div comparison"]
  Q -->|false| J["Second comparison"]
  G --> D{"s equals div"}
  D -->|true| R["Return 1"]
  D -->|false| J
  J --> H["Establish a separate proof for s"]
  H --> T["Compare with span"]
```

This diagram shows the paths relevant to dominance. The miss edges into generic code are omitted. The first check cannot provide a proof at the join because the edge from `first == false` bypasses it. Hoisting the first check to the entry would also change which executions encounter a speculative assumption. The compiler keeps the guard at the first eligible use.

The actual lookup in `whole.ts:799–816` retains a list of checked values for each operand. Distinct arms of a conditional may supply different valid proofs in their respective descendants. The compiler asks the toolkit for dominators only if it finds a prior candidate to reuse.

```text
checkedString(x):
    for each earlier proof associated with x:
        if its original block dominates the current block:
            return its checked result

    state = values needed before this comparison
    checked = check_internalized_string(x, state)
    remember (current block, checked) for x
    return checked
```

The analysis uses the original function's blocks. The speculative blocks are still being built. The check is inserted before the use and its failure exits that speculative path. A new loop iteration can have a different value for a parameter at the loop header. If the check is inside that loop, the machine executes it again on each visit. Reusing the result in compiler IR does not install a cache across invocations.

## 5. How the check becomes machine operations

The new `check_internalized_string` operation produces the original tagged operand on success. The result is a value that later `string_identity` operations consume. This explicit dependency gives a reviewer a way to verify which proof each comparison uses.

A tagged small integer stores its numeric payload directly in the value. Other tagged values refer to heap objects. The lower-level `mid` code first tests for the integer representation. Only the heap-object path may read the map. The following pseudocode preserves that ordering.

```text
if isSmallInteger(x):
    resumeGeneric(state)
m = loadMap(x)
if m differs from both internalized string maps:
    resumeGeneric(state)
checked = x
answer = taggedWordEqual(checked, literal)
```

The two rejection paths share a single semantic bailout state. In the compiler's diagnostic mode for forcing failures, the first branch participates in guard selection and the second reuses that selection. The ordinary execution path has no allocation for a string conversion. A miss does not intern arbitrary input.

The new operations do not execute JavaScript or change object layouts. The map analysis in `apps/js/src/maps.ts` and the virtual object analysis in `apps/js/src/virtual.ts` record that property. Without this information an unrelated optimization could conservatively discard facts about nearby objects when it encounters the new operation.

### Why the bailout resumes before equality

Suppose the function increments a visit counter and then compares its argument. A caller supplies a string computed at runtime with the same text as a literal but with another representation. Restarting the function would increment the counter twice. Continuing after the comparison without computing an answer would skip required work.

`bailoutState(null)` in `whole.ts:732` records the values live immediately before the comparison. A failed check transfers those values to the generic region. That region performs the ordinary strict comparison, using content equality where necessary. The visit counter remains incremented once.

The regression test in `apps/js/test/string-equality.test.ts` contains precisely this counter. The test trains on string inputs and executes six calls after resetting the counter. It expects `1 2 3 1 4 4 6`. The first six numbers are the results of the tag function. The last number is the visit count. A second output line, `2 3`, checks the bypass case. The test also inspects the intermediate representation and requires all three literal tests in the reduced example to consume the same checked value.

## 6. An experiment at two bytecode offsets

The previous report, [[PROJECT REPORT - CTK-JS-028 - From CPU samples to JavaScript bytecode with trace-repl|From CPU samples to JavaScript bytecode with trace-repl]], introduced a way to attach a native direct call to its source bytecode operation. The compiler marks the call with a local assembly label and retains its source origin. After linking, the address of that label identifies an edge in the Callgrind profile. The archived row contains the target, caller, program counter, executions and inclusive instruction count.

For CTK-JS-029 the experiment copied the earlier six-render archive and added a new compiler variant called `after`. The original native variant is `c` and the V8 capture is `v`. An operation is matched between variants by its function's bytecode key and instruction offset. The executable address belongs only to one binary.

The first two arms of `getChildFormatContext` compare the tag with `"noscript"` and `"select"`. Here are the relevant lines from the actual new `tjs` stage. The generic copies are shown separately.

```text
offset 10
  %20 = bailout_state getChildFormatContext#0f67a7df40d2@10 to resume3 (%16, %7)
  %21 = check_internalized_string %a1, %20
  %22 = string_identity %21, %17

offset 20
  %24 = string_identity %21, %23

generic region
  %289 = generic_compare strict_eq %a1, %288
  %357 = generic_compare strict_eq %a1, %356
```

The useful detail is the operand `%21`. It occurs in both identity comparisons. The second comparison does not need its own check or bailout state. The V8 graph likewise records `CheckInternalizedString` at the first site and `Word64Equal` at each. The earlier analysis followed the graph's value edges to verify that fourteen word comparisons use the checked result.

In the final CTK mid stage, offset 20 still has a call alongside an `i64.eq`. That static observation alone cannot tell us which path ran. The native stage resolves the ambiguity.

| Site | Before, active helper call | Before, executions | After, retained helper call | After, executions |
|---|---|---:|---|---:|
| 10 | `0x13117d` | 9,942 | `0x1335fe` | 0 |
| 20 | `0x131199` | 9,942 | `0x13361f` | 0 |

Before the change each site also had a cold call, so each supplied two native records. After the change only the generic call remains. Its zero count shows that this execution did not need it. The direct-call track does not count the comparison instruction itself. The whole-process instruction count below includes that work.

## 7. What happened to the other callers?

The compiler used the same rule throughout the program. For each of the four largest equality callers, the query counted static guards, static identity operations, and actual invocations of the general helper. These columns deliberately use different units.

| Direct caller | Guards | Identity tests | Helper calls before | Helper calls after |
|---|---:|---:|---:|---:|
| getChildFormatContext | 1 | 14 | 136,668 | 0 |
| pushStartInstance | 3 | 50 | 364,698 | 9,600 |
| pushAttribute | 5 | 76 | 205,212 | 13,200 |
| renderElement | 0 | 0 | 225,924 | 225,924 |
| **Total** | **9** | **140** | **932,502** | **248,724** |

The four callers executed 73.33% fewer calls to the helper. That fraction describes these four direct callers only. A static guard can execute thousands of times. Conversely, a fallback call can appear in the native program and never run.

The unchanged row is particularly informative. The recorded `tjs` function for `renderElement` contains 55 `catch_branch` operations. The existing compiler excludes functions with such exception edges from this form of speculation. It therefore generates no new identity comparisons there, even though its training profile saw many strings. The unchanged execution count of 225,924 and the unchanged inclusive cost of 19,636,536 instructions agree with that decision.

The remaining calls in the other functions need their own site analysis before assigning a cause. A generic call can represent an ineligible comparison or a path that reached generic code for another reason. It is incorrect to interpret every remaining execution as a failed string guard.

## 8. How much faster was the application?

The React workload renders a page of 200 products 200 times per process. The benchmark runs each engine for three rounds on uu, an AMD Ryzen 9 3950X host. Native code uses a separately trained profile. Compilation is outside the timed native process. Node 22.23.5 executes V8's own runtime optimization during its run. Both engines produced the expected final HTML length and hash, `51078 891038458`.

| Whole-process measurement | Before, r4699 | After, r4702 |
|---|---:|---:|
| Native PGO median | 1,639.68 ms | 1,425.69 ms |
| Native range | 1,637.50–1,641.91 ms | 1,425.20–1,433.48 ms |
| Node median | 343.81 ms | 354.64 ms |
| Node range | 341.96–349.51 ms | 342.60–359.75 ms |
| Ratio of medians | 4.77 | 4.02 |

The native median decreased by 213.99 ms, or 13.05%. Dividing by 200 gives an amortized process cost of 7.13 ms per rendered page, including each page's share of process startup. The benchmark does not measure individual request latency.

The denominator in the ratio changed too. Node's new median was about 3.15% higher. Using only the ratio change to describe the compiler gain would conflate those two effects. The new run's startup-adjusted comparison is 4.45 times Node. It answers a different question because native startup is much cheaper than Node startup in this workload.

A separate Callgrind experiment used six renders to limit instrumentation cost. The prior native capture counted 544,268,878 instructions. The new capture counted 475,004,274. The reduction is 69,264,604 instructions, or 12.73%. This count includes the extra map checks and any effects on register allocation or code layout. Its agreement in direction with wall time strengthens the interpretation. Instructions still have different cycle costs, and the measurements used different program lengths.

The gain has a cost. The reported native binary increased from 2,839,560 to 2,896,904 bytes, a 2.02% increase. The two builds took 33.07 and 33.37 seconds. A single build per revision gives too little evidence to infer a compile-time trend. The benchmark also says little about programs whose strings are routinely constructed at runtime and rarely internalized.

## 9. Reproducing the analysis

The implementation is in compiler-toolkit commit `7a4b46f` on `ctk-js-023/map-checks`. The regression test began at `e4cba72`. Commit `2782f04` records the joined trace and benchmark evidence. The trace-repl checkout at `/home/manuel/code/wesen/go-go-golems/trace-repl-wt/js-028` supplies commit `25bde37`.

The ticket directory is `ttmp/2026/12/12/CTK-JS-029--specialize-strict-string-equality`. Its script 01 copies the measured CTK-JS-028 archive, uses the same pinned source and training profile, captures the changed build, and starts a local server. Script 04 sends the JavaScript in script 03. The archived query result is `sources/comparison.json`. The two whole-program Ir fields were extracted separately from the original and changed compiler variants' Callgrind logs.

A reader with the archive open can inspect the dependency directly. The first expression selects both kinds of specialized operations. The second lists direct calls that still exist at the first instruction.

```js
const f = a.variant("after").function("getChildFormatContext")
q.run(f.stages("tjs").last().nodes()
  .where(n => n.op === "check_internalized_string" || n.op === "string_identity")
  .select("site.key", "label")).rows

q.run(f.native({site: 10})
  .select("attrs.pc", "attrs.target", "attrs.calls", "attrs.inclusiveIr")).rows
```

For the elapsed time comparison, inspect `sources/timing/js029-string-equality.csv` and the preceding ticket's `js027-forin.csv`. Read the `js/react-ssr` rows, whose raw units are nanoseconds. The reports also contain a separate startup workload. Subtracting an independently measured startup median from another rounded median need not reproduce the harness's adjusted result.

## 10. What the experiment established

A string literal supplies a compile-time representation guarantee. A dynamic operand requires a runtime proof. Dominance determines exactly where that proof can be reused. A bailout preserves full equality semantics on the other paths. The measured switch demonstrates all four properties in generated code and shows that none of its retained generic equality calls executed on the measured input.

The unresolved boundary is concrete. Functions with exception edges still use the general comparison path, and inputs dominated by noncanonical strings can repeatedly resume in generic code. Changing either behavior would require a separate evaluation. The result here is limited to the current guard and the measured workload.
