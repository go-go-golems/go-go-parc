---
title: "CTK-JS-TEMPLATES-001 – Why a tagged template needs an identity in the compiler"
aliases: ["CTK-JS-TEMPLATES-001 report"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-async-await
tickets: [CTK-JS-TEMPLATES-001]
tags: [project, compiler-toolkit, javascript, patchos]
---

# Why a tagged template needs an identity in the compiler

A JavaScript template can supply a function with a sequence of text segments and a sequence of values. That function can compile the fixed text once, remember the result and reuse it for subsequent calls. Correct caching depends on a guarantee supplied by the JavaScript implementation. Each evaluation of the same tagged literal must provide the same array of text segments within one program instance.

## What the tag actually receives

Suppose a view object formats a row. The tag is a method, and the substitution is an object whose identity matters to the view.

```js
const viewer = {
  tag(parts, row) {
    return { owner: this, parts, row }
  }
}
const show = row => viewer.tag`row\n${row}`
const item = { id: 7 }
const first = show(item)
const again = show({ id: 8 })
const other = viewer.tag`row\n${item}`
```

The tag receives two segments and one value. The second segment is the empty string following the substitution. The first cooked segment contains a newline. The corresponding raw segment retains the backslash and the letter n. The tag's return value can be any JavaScript value. Here it is an object whose properties let us examine the invocation.

| Expression | Expected result | What it establishes |
| --- | --- | --- |
| `first.owner === viewer` | true | Lookup kept the method receiver. |
| `first.row === item` | true | The argument retained its original identity. |
| `first.parts === again.parts` | true | Two evaluations reached one source site. |
| `first.parts === other.parts` | false | Equal source text occurred at different sites. |

An ordinary template expression computes text. That operation would convert `item` to a string before a tag could inspect it. Tagged syntax requires a call and a representation of the original text segments.

## Reusing the call emitter

Acorn represents a tagged expression with a tag expression and a template containing fixed segments and substitutions. Each fixed segment carries a raw value and a cooked value. In `src/front/generate.ts` the compiler constructs an internal first argument called `TemplateObject`. It sends the tag and the resulting argument list to the same code that handles an ordinary call.

```text
callee = tag expression
arguments = [TemplateObject(segments), ...substitution expressions]
emit ordinary call with callee and arguments
```

This division matters when evaluating the tag has an effect. A getter may choose a different function each time it runs. The compiler evaluates the object once, retains it as receiver and loads the function before processing any substitution. The first argument triggers `GetTemplateObject`. The remaining arguments proceed left to right. A test records `get, first, call` and separately verifies the original object argument.

The assembler already pools identical scalar strings and numbers while allocating independent entries for structured constants. A template record therefore gets a separate constant entry for each occurrence. The emitted bytecode holds a constant index and a feedback operand. The record holds only the fixed segments. A closure, receiver or formatting function would be inappropriate in a constant that must travel between a compiler worker and a UI process.

## An invalid escape through the PatchOS codec

An invalid escape in tagged text is a useful test because two different representations are necessary. The parser can describe the source text even when there is no cooked string. The function must receive `undefined` at the corresponding index. A JSON array cannot directly distinguish an undefined entry from a serialized null.

The following program was compiled, encoded with the workbench's `bytecode.ts`, converted to JSON, parsed, decoded and executed again. The probe used esbuild to resolve the codec's compiler imports to the implementation worktree. The consumer's pinned checkout stayed unchanged.

```js
const tag=(parts,x)=>[parts[0] === undefined, parts.raw[0], x]; return tag`\unicode${7}`
```

The JSON string measured 1,602 characters for this exact source and package. The recovered instruction was at byte offset 10, with source offset 74. The following listing is the decoded data, with the two segment arrays aligned.

```text
10  GetTemplateObject [1], [0]
    kind      template
    raw       ["\\unicode", ""]
    cooked    [null,       ""]
```

The parser uses null for the absence of a valid cooked segment. The compiler preserves that marker through the wire format. The verifier requires two arrays of the same positive length, with strings in the raw array and strings or null in the cooked array. The host converts the marker when it constructs the actual JavaScript array. The result contained the boolean true, the literal backslash followed by `unicode` and the number 7.

```mermaid
flowchart LR
  A[Acorn segments] --> C[Template constant]
  C --> W[JSON wire record]
  W --> V[Decode and verify]
  V --> I[GetTemplateObject]
  I --> H{Site cached}
  H -->|yes| T[Invoke tag]
  H -->|no| F[Build and freeze arrays]
  F --> T
```

## Choosing the cache key and lifetime

`src/translate.ts` lowers the instruction to `template_object` with a site key made from the function identifier and instruction offset. Function identifiers are unique within the compiled program. The module compiler qualifies them by filename. The runtime owns a map from this key to the finished array.

A cache belonging to a particular closure would fail when a factory produced two closures from one function definition. A map keyed by raw text would merge independent sites. A global map keyed by a short function name and offset could mix unrelated installations. Placing the map on `HostRuntime` gives it the lifetime of a program instance. The test obtains a second closure by running the wrapper again, then constructs a different runtime over the same translated module. The first operation preserves identity and the second creates a new array.

The host copies the raw strings into an array and freezes it. It constructs the cooked array, defines a non-enumerable `raw` property and freezes the cooked array as well. A tag can safely retain a reference as a cache key. Mutating an earlier invocation's segments cannot change the arguments of a later invocation.

## What the evidence covers

The focused cases check same-site reuse, separation between sites, instance isolation, receiver preservation, value identity, a missing cooked value and rejection of a malformed segment count. The ticket's `scripts/02-patchos-wire.mjs` exercises the real consumer codec with this compiler. It runs from `apps/js/src` and accepts an absolute path to `workbench/bytecode.ts`. The experiment covers the serialized script format. A complete application upgrade would also need to move the consumer's compiler revision and expose any new module package records to its worker.

## A browser package that uses all six features

The bundled test in `test/browser.test.ts` joins these features in three files. A base class produces two integers through a synchronous generator. A subclass adds a private offset and exposes an asynchronous sequence. The entry file loads the formatter dynamically, consumes that sequence and invokes the formatter as a tag. The following excerpt shows the body of the test application.

```js
// source.js
class Base { *items() { yield 1; yield 2 } }
export class Source extends Base {
  #start = 40
  async *read() {
    for (const n of super.items()) yield await (this.#start + n)
  }
}

// main.js
import {Source} from "./source.js"
export async function collect() {
  const {format} = await import("./view.js")
  const rows = []
  for await (const n of new Source().read()) rows.push(format`row ${n}`)
  return rows.join(", ")
}

// view.js
export const format = (parts, n) => parts[0] + n
```

The test builds the browser entry with esbuild, runs it in a fresh JavaScript context and clones the compiled package before creating a session. Calling `collect()` returned `row 41, row 42` in both toolkit checking modes. The combined test entered the branch at `f382a88`. The host here is a VM running the browser bundle. It does not exercise a mounted desktop window.

## Reproducing the study

The implementation checkpoint is `beb816e` in `compiler-toolkit` on the local branch `ctk-js-async-001/async-await`. The ticket's design, host observations and diary are under `ttmp/2026/12/12/CTK-JS-TEMPLATES-001--tagged-template-literals`. Paths in this article refer to `apps/js`. Run the focused examples from that directory with installed workspace dependencies.

```sh
node --conditions=ctk-source --test test/language.test.ts
TK_CHECKS=1 node --conditions=ctk-source --test test/language.test.ts
```

These tests exercise the source compiler and host interpreter exposed through `@go-go-golems/ctk-js/browser`. The measurements describe this worktree. Deploying the compiler in a PatchOS window requires updating the consumer separately.

## Related chapters

- [[PROJECT REPORT - CTK-JS-ASYNC-ITER-001 When an asynchronous loop may leave its producer - A Technical Deep Dive|When an asynchronous loop may leave its producer]]
