---
title: "Finding the first character that needs HTML escaping"
aliases: ["CTK-JS-039 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-039]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# Finding the first character that needs HTML escaping

The server renderer has to distinguish text that can pass through unchanged from text that requires substitutions. React's implementation first searches for a double quote, apostrophe, ampersand, less-than sign or greater-than sign. Only after the first match does it build the escaped text. If most strings contain none of these characters, optimizing the substitution loop alone misses an important part of the work.

This chapter studies a narrower question. Can the compiler recognize a particular use of the regular expression engine and replace its internal search with a scalar loop while preserving the visible behavior of JavaScript? CTK-JS-039 implements that choice behind the `scan` experiment.

> [!summary]
> The compiler makes a decision based on a literal in the program. The runtime independently checks the actual expression on each execution. These are different facts. Conflating them would let one expression in a bundle change the meaning of other searches.

## Start with the contract of the renderer

Open the pinned `react-ssr6.js` from CTK-JS-023 and find `escapeTextForBrowser` around lines 805–840. The essential structure is as follows. This abbreviated version leaves out the special handling of primitive values and the individual replacements.

```js
const matchHtmlRegExp = /["'&<>]/
function escapeTextForBrowser(text) {
  text = "" + text
  const match = matchHtmlRegExp.exec(text)
  if (match) {
    // Copy unchanged spans and substitute from match.index.
  }
  return text
}
```

The five symbols form a positive character class. In the supported expression each symbol stands for one UTF-16 code unit. A JavaScript string is indexed by these units. A character outside the basic multilingual plane, such as the emoji in `"😀a&<"`, occupies two units. The first match starts at index three. Returning a count of Unicode code points would give two. Returning the location of the final less-than sign would also be wrong.

The regular expression returns more information than the renderer happens to need. Program code can read the matched substring, the index, the input and capture fields. Other expressions can have state such as `lastIndex`. Even property lookup of `exec` can be replaced by user code. The implementation must identify a boundary where all those decisions are already settled.

## The runtime boundary

`apps/js/runtime/regexp-object.rtq` separates the JavaScript behavior of regular expression objects from the search implementation. The builtin `RegExpBuiltinExec` obtains the starting position, calls `RegExpExecRaw` and converts its result into the JavaScript result. The raw operation returns either the runtime null object or a heap array of alternating start and end positions. Each position is a tagged small integer. Capture zero denotes the entire match.

```text
source call     expression.exec(text)
                         |
                 JavaScript method dispatch
                         |
              RegExpBuiltinExec(re, subject)
                         |
       raw request(data, flat or composite text, start)
                   /                       \
       guarded five-unit scan        RegExpExecRaw
                   \                       /
                    null or capture bounds
                              |
               existing construction of JS result
                              |
                original HTML substitution loop
```

In `apps/js/runtime/regexp.rtq`, the general matcher flattens the subject, allocates register and backtracking storage, and tries the pattern at candidate positions. It can grow that storage. This machinery is valuable for alternation, repetitions and captures. A search for one member of a fixed set needs only the subject, its length and the current position.

The runtime construction and result handling are common to both paths. The shortcut cannot remove the original JavaScript coercion or change how many times the renderer observes it. An overridden `exec` can still bypass the builtin entirely.

## Give the search a small representation

The compiler imports a regular expression literal as an Ign operation. In the typed JavaScript graph (TJS), `whole.ts` lowers the literal to a runtime call named `JSCreateRegExpLiteral` with constant pattern and flag arguments. This gives the application enough information to find a likely use of the specialization. It provides no guarantee about the value of a future call's receiver.

In `apps/js/src/ssr-scan.ts`, `htmlScanPlan` constructs a local graph using the toolkit's `tk.ir` and its control-flow fragment. The graph records a small subset of pattern semantics. A unit node represents one numeric UTF-16 unit. A variadic `one_of` combines these units. A `first_match` node records a search over the subject using that set. Its result denotes capture bounds, including the no-match case.

```text
subject ────────────────────────────┐
unit(34) ─┐                         |
unit(39) ─┤                         v
unit(38) ─┼─> one_of ─────────> first_match ─> return
unit(60) ─┤
unit(62) ─┘

subject ─────────────────────> html_bounds ─> return
```

The recognizer accepts a seven-unit spelling including the opening and closing brackets. The five interior units must match the implemented order. This is deliberately more restrictive than semantic character-class equivalence. Rearranging the alternatives would describe the same set but would require changing the runtime guard as well. Negations, ranges, backslash escapes and flags do not enter the selected subset.

After replacement, dead-code elimination removes the old pure class description. SSA verification checks that uses have valid definitions. The application checks that the remaining search consumes the original subject parameter and that its result reaches the return. This graph describes an algorithm choice. It does not compile a general regular expression into a new matcher.

## From the plan to an actual execution

When a suitable literal exists, `selectScan(tjs, ir)` examines the Mid function for `RegExpBuiltinExec`. Mid is the machine-oriented representation shared by the toolkit's compilers. Its direct calls refer to entries in a module-specific function table. The selector resolves both targets, checks that they share the signature interned by `RuntimeModule.typeIndex`, and retargets the raw call. Rewriting only this caller keeps the helper's own fallback intact.

The specialized builtin in `apps/js/runtime/ssr-scan.rtq` checks the compiled pattern's source, flags, capture count and starting position. The following pseudocode describes its complete behavior for the supported input.

```text
if the runtime expression differs or start is nonzero:
    return ordinary raw match(data, subject, start)
s = Flatten(subject)
for each position i from 0 to length(s) - 1:
    c = SeqCharAt(s, i)
    if c belongs to the five-unit set:
        return tagged capture bounds [i, i + 1]
return null
```

`SeqCharAt` handles both one-byte and two-byte sequential strings. Flattening is shared with the original raw matcher. There is no allocation for a missed capture array. A successful search allocates a two-element fixed array in the existing representation. The caller continues to build the ordinary result and the renderer still chooses its replacement strings.

The tradeoff is a guard paid by other expressions that reach the same raw call. This includes patterns unrelated to HTML in a program that contains the target literal. Keeping the fallback and counting its executions are important parts of the evaluation.

## Testing the boundaries

The focused case runs a script directly in Node and compares its complete printed output with the native program. It covers the empty string, a plain string, a surrogate pair, all five special units and a two-byte prefix. A global expression begins at a nonzero last index. A different class matches the letter x. An overridden method returns 17. These cases exercise both the raw matcher and the decision to call it.

The compiler-side probe accepts the literal and declines another class and a flagged pattern. The runtime type checker accepts the new builtin. None of these observations alone demonstrates that the full renderer used it. The measurement examines the incoming and fallback edges separately.

## Measured result for the six-render workload

The native comparison uses the pinned React SSR program and training profile from CTK-JS-023. Both builds selected the separate enumeration implementation from CTK-JS-033. The experimental build alone also enabled `ssrExperiments: ["scan"]`. Each printed Node's length and checksum, `51078 891038458`.

| Measurement | Baseline | scan |
|---|---:|---:|
| Callgrind instructions | 432,447,193 | 406,655,062 |
| Shared object bytes | 2,896,952 | 2,897,024 |

The change in executed instructions was **-5.96%**. Callgrind counts work performed under instrumentation. This experiment does not measure elapsed time. The compiler ticket tree under `ttmp/2026/12/12` contains the shared reproduction scripts in CTK-JS-035. Its `sources` directory records the cost comparison and caller edges.

The scan policy retargeted one raw call in `RegExpBuiltinExec`. It executed 13,279 times in this benchmark. The helper fell back 1,222 times, leaving 12,057 requests for the specialized loop. That count is larger than the old trace's 8,445 calls from `escapeTextForBrowser` to `CallFunction`. The runtime edge can include inlined code and other callers. Its count alone does not distinguish them. A single caller's call count is not the denominator for a shared runtime optimization.

The generic engine made 84,651 calls to `RegExpMatchAt` before selection and 1,241 afterward. Its self cost fell from 17,068,852 to 610,478 instructions. The number of calls from `RegExpExecRaw` to `AllocateWords` fell by exactly 12,057. This supports the prediction that each specialized search avoids setting up the generic matcher. The collector ran four times instead of five, another reason to keep whole-process savings separate from any one helper's cost.

## Which abstraction should survive?

The runtime supplied most of the benefit. A literal equality test in the compiler would be sufficient to select this particular hand-written implementation. The local IR earns its cost only if the compiler goes on to generate or verify a family of scanners. A useful second case would be a parser's fixed delimiter set. It would require an explicit rule for the first matching position and the same distinction between code units and code points. A shared instruction for React escaping has no demonstrated use outside this project.

A SIMD implementation would also need to identify the earliest lane, bound every tail load by the string length and respect one-byte and two-byte layouts. This experiment first establishes the opportunity with the simpler scalar loop. The published numbers describe that implementation alone.
