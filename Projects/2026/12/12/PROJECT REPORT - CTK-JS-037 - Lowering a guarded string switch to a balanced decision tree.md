---
title: "Lowering a guarded string switch to a balanced decision tree"
aliases: ["CTK-JS-037 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-037]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# From a JavaScript string switch to a balanced decision tree

React needs to know the enclosing HTML element while it renders its children. A table, a select box and a general container require different handling. In `getChildFormatContext`, the renderer identifies the context by comparing the element name with a sequence of string literals. Even when each comparison is inexpensive, an unrecognized name may reach the end of the sequence.

The JavaScript compiler already specializes comparisons between internalized strings. These are strings with a single canonical representation for a given sequence of code units. After the compiler has checked that the dynamic operand is internalized, equality with an internalized literal reduces to comparing their tagged identities. CTK-JS-029 found fourteen such comparisons sharing one guard in this function. CTK-JS-037 asks what can be done with the group.

> [!summary]
> The experiment changes the shape of control flow. A local intermediate representation records the identity and destination of each case. The compiler emits a balanced partition over numeric identities and checks equality at the selected leaf. The ordering is private to the compiled image. It has no connection to the alphabetical order of strings.

## Follow one case

A basic block is a sequence of operations executed in order until a transfer of control. A conditional branch has two outgoing edges. In the original program a successful comparison transfers control to a case body. A failed comparison transfers to another block that loads a literal and repeats the test. A final failed comparison reaches the default path.

```text
checked = check_internalized_string(name, resume_state)
isFirst = string_identity(checked, "noscript")
if isFirst go to noscript_body
otherwise go to next

next:
    lit = string_constant("select")
    isSecond = string_identity(checked, lit)
    if isSecond go to select_body
    otherwise go to following
```

The archived TJS from CTK-JS-029 names the checked value `%21`. The first two equality results are `%22` and `%24`. Static single assignment gives each definition a unique value. When both comparisons refer to `%21`, the compiler knows that they test exactly the same checked result. Simply seeing the same source variable twice would not establish this. A source variable can be reassigned.

The guard has an important role. Consider a string produced by appending `"v"` to `"di"`. Its contents equal `"div"` even if its storage is separate. On a failed representation check the existing bailout resumes the generic program before equality. The tree only sees the successful result. The experiment does not move or remove that guard.

## What ordering can the compiler use?

`apps/js/src/image.ts` builds the initial heap image. Its `Image.string` method returns a stable tagged address for the internalized literal. Repeated requests for the same text reuse the address. The empty string has a permanent root object. The addresses fit the signed comparison used by this runtime's tagged representation. The tree does not subtract pointers or infer a length from their difference.

Imagine that a small function tests five literals with these assigned identities. The numbers come from the isolated graph test in this ticket. They are chosen to make source order different from numeric order.

| Source order | Literal | Test identity |
|---:|---|---:|
| 0 | p | 51 |
| 1 | a | 11 |
| 2 | b | 91 |
| 3 | c | 31 |
| 4 | d | 71 |

The numeric order is 11, 31, 51, 71, 91. Partitioning a half-open interval at its middle gives the following tree. Each leaf compares for equality before transferring to an original case body.

```text
                         x < 51
                        /      \
                    x < 31     x < 71
                   /     \     /    \
                  11     31   51   x < 91
                                    /   \
                                   71   91

    At a leaf k: if x == k use its original case, else use the miss edge.
```

An input of 61 reaches the leaf for 51. It fails the final equality test and takes the miss edge. Omitting that last comparison is incorrect because the tested literals need not exhaust the possible values. The tree is also correct for a dynamic string allocated outside the static image. It can fall into any interval, yet only an exact canonical identity can match.

## Extracting a region without changing the program

`apps/js/src/ssr-dispatch.ts` starts from the current conditional branch in `lowerWholeBody`. The extraction procedure inspects successive false edges. The first block can perform work because it will still execute before the new branch. A subsequent block that the tree bypasses must satisfy stronger conditions.

- It has one predecessor and contains a literal, one identity test and a branch. An additional operation could represent an observable effect.
- The identity test consumes the same checked subject. Each intermediate literal and test has a single use. This prevents a bypassed value from disappearing while a later computation still expects it.
- The two edges carry no block arguments. Forwarding a value across a new edge would require an additional mapping proof.
- The literal cannot repeat within the group. JavaScript selects the first matching case. The current extractor declines a group for which sorting could change that rule.

When the next block is outside this shape it becomes the miss destination. It may contain arbitrary further computation. This lets the compiler improve a prefix without interpreting the remainder of the function.

The local representation uses `tk.ir('literal-dispatch')` and the control-flow fragment. An `arm` operation has the checked subject as its input and carries two integer attributes, an image address and an exit index. The `choose` operation collects the arms. Its return describes a control-flow choice. The application retains the original edge objects outside the temporary graph, indexed by the exit number. No Mid instruction or backend needs to recognize the words `arm` or `choose`.

The compiler verifies the region's structure and checks each arm against its original literal and exit. It requires a complete set of distinct exits. This second verification matters. A sorted list that repeats a valid exit and omits another one may still satisfy ordinary graph validation.

## Deriving the selection rule

For n different cases the existing linear sequence executes at most n equality tests. Balanced partitioning executes at most `ceil(log2(n))` ordering tests followed by one equality test. The implementation selects a tree only when that bound is strictly smaller. With three cases, both bounds are three. With four cases the tree requires at most three. With fourteen cases its bound is five.

The bound concerns comparisons on the longest path. It does not predict how frequently a case is reached. A program in which the first case is almost always taken can pay considerably more tests after balancing. A generated tree also has more static branch instructions. The experimental decision therefore requires a profile of actual execution. A size increase and a runtime reduction are compatible.

## Emission and observability

During TJS to Mid lowering the compiler creates blocks for the left and right partitions. Each internal decision uses the middle arm as its pivot. The right interval retains that pivot because an equal subject must eventually reach its equality test. An interval of length one emits an equality test and the two original exit choices. New operations use the originating comparison's location. An ordering test attributed to a source comparison is still a compiler-generated operation. It should not be interpreted as an extra JavaScript comparison.

A set records the tests already covered so the lowering does not emit a second tree for every suffix. The ordinary dead-block cleanup discards the original intermediate blocks that are no longer reachable. The existing optimizer can then discard unused pure operations. There is no runtime dispatch table to search or update.

The focused graph test uses the five artificial addresses above and checks every hit plus misses below, between and above them. It executes the lowered numeric graph, which isolates tree construction from the JavaScript runtime. The native fixture trains the compiler on a miss and then tries each literal, a two-byte string, the empty string, another miss, a separately constructed equal string, null and an integer. This second check exercises the original guard and its continuation.

## Measured result for the six-render workload

The native comparison uses the pinned React SSR program and training profile from CTK-JS-023. Both builds selected the separate enumeration implementation from CTK-JS-033. The experimental build alone also enabled `ssrExperiments: ["dispatch"]`. Each printed Node's length and checksum, `51078 891038458`.

| Measurement | Baseline | dispatch |
|---|---:|---:|
| Callgrind instructions | 432,447,193 | 431,377,426 |
| Shared object bytes | 2,896,952 | 2,896,952 |

The change in executed instructions was **-0.25%**. Callgrind counts work performed under instrumentation. This experiment does not measure elapsed time. The compiler ticket tree under `ttmp/2026/12/12` contains the shared reproduction scripts in CTK-JS-035. Its `sources` directory records the cost comparison and caller edges.

Three chains were selected in the pinned renderer. The self instruction counts isolate the functions where changes occurred.

| Direct function | Original self Ir | Tree self Ir |
|---|---:|---:|
| getChildFormatContext | 3,522,345 | 3,318,766 |
| pushStartInstance | 3,498,767 | 2,925,227 |
| pushAttribute | 2,331,304 | 2,038,646 |

Together the three functions account for a reduction of 1,069,777 instructions. The process difference is 1,069,767. This close agreement explains why the large relative change inside one switch has a small whole-program effect. The baseline already uses the representation checks from CTK-JS-029. Replacing the remaining equality sequence is a smaller opportunity.

## Choosing the right representation

A list of pairs could encode the same mapping. In the prototype the application still performs the sorting and emits the tree. The graph makes the subject, the exit mapping and source origins inspectable, but it does not by itself prove the branch bodies safe to bypass. The enclosing TJS analysis does that work. I would retain a local plan and compare a frequency-ordered chain only if new profile data warrants another lowering strategy. Neither lexical string order nor a general-purpose switch instruction needs to be added to shared Mid for this experiment.
