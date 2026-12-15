---
title: "A Common Lisp reader for a persistent compiler"
aliases:
  - CTK-CL-009 Reader and printer
tags:
  - article
  - project
  - compiler-toolkit
  - common-lisp
  - garbage-collection
status: active
type: article
created: 2026-12-14
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# A Common Lisp reader for a persistent compiler

The Common Lisp expression `#1=(x . #1#)` describes a list cell whose second field points back to the same cell. The source has a beginning and an end. The object has a cycle. A compiler must be able to show the source location of the reference, pass the object to later compilation stages, keep it alive during allocation and print it again without following the cycle forever.

CTK-CL-009 implements these operations in the Common Lisp application of compiler-toolkit. Each complete expression at the file level is called a top-level form. The input to a read is a character stream represented by a string and a cursor. Its result is a Lisp object accompanied by a finite record of the expressions that created it. Following the two representations through a complete read explains why package lookup, temporary roots and the printer have different responsibilities.

> [!summary]
> - The reader resolves names using the package active when the form is read. Compiler diagnostics retain a separate range for each use.
> - An iterative printer detects repeated identities and prints explicit labels only where sharing matters.
> - The pinned registry yielded 21,181 successful reads and graph-preserving round trips across 21,829 names. Of 17,015 verified original expressions, 16,795 succeeded. No runtime conformance count follows from this measurement.

## Why the loader must control when a read happens

A **world** owns the objects, packages and definitions shared by successive operations in a running Lisp system. A **package** maps names to symbols. A symbol has an identity that can survive changes to its value or function definition. To **intern** a name in a package is to find the corresponding symbol or create it if no accessible symbol exists. There may be several different symbols named X in one world.

Suppose a loader encounters a top-level instruction selecting a new package, followed by a definition of X. The loader must first read the package instruction, then apply it, then ask the reader for the definition. A parser that interns every symbol token in the file in advance would already have selected a symbol for X. The intervening instruction could then change the current package without changing the stored definition.

The older closed compiler in `apps/common-lisp/src/read.ts` and `atoms.ts` reads a whole file, retains uppercase names and builds an image of constants during resolution. Its decoder can recover shared list cells from that image. A persistent compiler needs access to live objects earlier, including inside reader extensions. The new cursor takes a world and consults it during each read.

```ts
import { World, reader, printer } from '@go-go-golems/ctk-common-lisp'

const world = new World()
const input = reader(world, '(x x) x', 'session.lisp')
try {
  const first = input.read()!
  const [a, b] = first.children
  console.log(a.value === b.value, a.start, b.start) // true 1 3
  console.log(printer(world).print(first.value))    // (X X)

  world.current = world.makePackage('OTHER')
  console.log(input.read()!.value === a.value)      // false
} finally {
  input.close()
}
```

This example changes the package directly through the host API. It isolates the reader's responsibility from the eventual loader's responsibility for executing the package instruction. The symbol in the first call remains available through its package after the reader advances. A heap object needs a separate lifetime argument.

## One identity can have several source ranges

The runtime represents a value as a **word**, a signed 64-bit quantity held by TypeScript as a bigint. Small integers and characters carry their information directly. Symbols identify entries in the world's symbol table. A managed object such as a string or a pair has a stable handle into the heap. A pair has a first field called the car and a second field called the cdr. A proper list consists of pairs joined through successive cdr fields and terminated by NIL.

The expression `(x x)` constructs two pairs with the same car value. The interned X has two distinct source uses. A diagnostic about the second use should identify offset 3 even if the symbol was first created in a different file. The reader represents these facts separately.

```mermaid
flowchart TD
    O["List occurrence [0,5)"] --> A["First X [1,2)"]
    O --> B["Second X [3,4)"]
    O -->|value| P["Pair 1"]
    P -->|cdr| Q["Pair 2"]
    Q -->|cdr| N["NIL"]
    A -->|value| X["Interned X"]
    B -->|value| X
    P -->|car| X
    Q -->|car| X
    style X fill:#b9dfca,color:#111
    style O fill:#d5e8fc,color:#111
```

`Occurrence` in `apps/common-lisp/src/world/reader.ts` holds a word, file name, beginning and ending offsets, child occurrences and an optional dotted tail. Ranges use zero-based UTF-16 units with the end excluded, so a JavaScript editor can recover a source segment with `text.slice(start, end)`. An astral character occupies two units even though the reader consumes it in a single call to `take()`. Retaining the original string also preserves both characters of a CRLF sequence.

A source occurrence describes written components. The vector `#4(A B)` has two written elements and four runtime slots because the final value fills the remaining slots. The word tells the compiler what an evaluated literal contains. Its children tell the compiler where the two source operands came from. Synthesizing two extra source locations would misrepresent the input.

## Character syntax is programmable

The **readtable** determines how characters behave. A terminating macro character stops a token and can consume more input when it begins the next object. A nonterminating macro character can appear within a token. In standard syntax `#` introduces dispatch at a token boundary. For `#16rFF` the reader consumes the optional decimal prefix 16 and dispatches on R. The number's digits are then interpreted in hexadecimal. The [Common Lisp reader algorithm](https://www.lispworks.com/documentation/HyperSpec/Body/02_b.htm) and [sharpsign syntax](https://www.lispworks.com/documentation/HyperSpec/Body/02_dh.htm) specify this distinction.

`Readtable` in `world/readtable.ts` is an application of the toolkit's documented, mutable component API. The following extension is local to a reader. It uses the same world as the first example. Its ordinary callback delegates to the next object and its dispatch callback returns the numeric prefix as a Lisp integer.

```ts
const table = world.readtable.copy()
  .macro('@', r => r.next())
  .dispatch('!', (r, _ch, n) => r.world.heap.integer(BigInt(n ?? 0)))
  .doc(({params}) => ({summary: 'Syntax in ' + params.caseMode + ' mode'}))

const syntax = table.describe()
const documentation = table.help()
const extended = reader(world, '@#7!').using(table)
try {
  console.log(printer(world).print(extended.read()!.value)) // 7
} finally {
  extended.close()
}
```

The snapshot and help calls consume no characters. When the read begins, the scanner consumes @ and invokes the first callback. Its call to `next()` starts at the sharpsign using the same temporary roots and label map. The dispatch callback receives 7 after the cursor has passed the exclamation mark. The outer occurrence spans all four characters.

The callbacks are trusted synchronous host code. A default read does not evaluate source text. Active `#.` reports that read-time evaluation is disabled. Under feature suppression the scanner consumes the skipped object's syntax without evaluating it or looking up its package. For example, reading `#+missing no-package:foo 42` in a world without that feature returns 42. Rejecting the missing package would cause a reader to fail on code meant only for a different implementation. The [feature conditional specification](https://www.lispworks.com/documentation/HyperSpec/Body/02_dhq.htm) distinguishes the keyword environment of the feature expression from the suppressed input.

### Token classification needs the escape history

Case conversion and package interpretation happen after the scanner has determined which characters were escaped. Looking only at the decoded name would discard evidence needed to distinguish `|123|` from `123`, or a colon inside a name from the separator in `p:|a:b|`.

| Written text | Reader action |
| --- | --- |
| `p:|a:b|` | Look up the exact external name a:b in package P. |
| `p::x` | Find or intern X in P. |
| `:x` | Intern the self-valued keyword X. |
| `#:x` | Create a new symbol without a home package. |
| `#16r10000000000000001` | Accumulate exactly 2⁶⁴ + 1 and ask the heap to encode the integer. |
| `#x9/c` | Construct the rational 9/12 and reduce it to 3/4. |

The number parser uses bigint arithmetic for integer and rational digits. Floating literals choose the runtime's single or double representation. The heap owns rounding, reduction and promotion. A source such as `#C(4/2 0)` can produce the integer 2 because the imaginary component is rational zero. The written argument list remains part of the source evidence, which has consequences for collection.

## Construction across garbage collection

A **root** is a value the collector must consider live because some owner outside the heap still needs it. A bigint held in a JavaScript variable does not register itself with the Lisp collector. Stable handles solve the problem of locating a moved object. They do not prevent reclamation.

The reader registers a provider for its current set of protected words. Each occurrence places its word in that set. When building a list from right to left, the heap constructor also protects its arguments during allocation. This matters because collection can occur between reading the first component and allocating the final list cell. The observation that `#C(4/2 0)` produces an integer gives an additional reason to protect occurrence words. Keeping only the final integer would make the written argument list unreachable.

The next top-level read, an exception or `close()` releases the reader's registration. A consumer that needs the result beyond the next read can use `world.retain(value)` and eventually release that handle, or use `heap.scope` for a synchronous operation. A compiler retaining a complete occurrence tree must protect any words that are only reachable through syntax as well. The test suite requests collection before every allocation for the numeric and graph cases, then checks the fields and verifies reclamation after close.

The following fragment retains just the value while the cursor advances. The caller releases it once printing has completed.

```ts
const pairInput = reader(world, '(A B) 99')
const retained = world.retain(pairInput.read()!.value)
try {
  pairInput.read()
  world.heap.collect()
  console.log(printer(world).print(retained.get())) // (A B)
} finally {
  retained.release()
  pairInput.close()
}
```

### Resolving a circular object

Return to `#1=(x . #1#)`. The definition `#1=` reserves label 1 for the current top-level read. The reference `#1#` occurs before the pair can be allocated. The reader gives an unfinished label a temporary heap cell on its first early use. It records the replacement when the defining operand finishes. A label used only after completion needs no temporary.

```text
reserve 1
read X
read #1#                    temporary H
allocate P                  car(P) = X, cdr(P) = H
complete definition         replace H with P
repair occurrence tree      root.tail.value = P
repair heap graph           cdr(P) = P
release H                   P stays live
```

The two repair walks have different termination rules. The occurrence for `#1#` has no children, so the source walk ends there. The heap walk uses a visited set because repairing the cdr creates a back edge. In the test `#1=(x . @#1#)` the custom macro also participates in this repair. After an explicit collection the heap contains one live pair. Advancing to end of input and collecting again leaves zero managed objects.

A reference before a label is introduced has no definition. A definition consisting of its own reference has no concrete object. These restrictions follow the [label reference rules](https://www.lispworks.com/documentation/HyperSpec/Body/02_dhp.htm). A reader that expands every reference by copying the defining syntax would break the identity requirement even on acyclic inputs.

## Printing shared graphs

The printer in `world/printer.ts` performs two iterative walks. The first discovers which objects have more than one incoming use, counting the initial reference to the root. The second assigns labels as it first emits shared objects. Later uses emit references. This ordering makes the first printed use of a shared object carry its definition without requiring the printer to rewrite an output stream.

```text
scan(root)
    on first encounter, remember identity and enqueue traversable fields
    on repeated encounter, mark the identity and stop descending there

emit(value)
    if already labeled, emit the reference and stop
    if marked, assign and emit the label definition
    print ordinary list tails in list syntax
    print a repeated pair tail after a dot
    emit remaining fields in order
```

The dot is essential for a shared list tail. In `((A . #1=(B C)) #1#)` the reader must reconstruct the second list as the very same pair that forms the cdr of the first list. Flattening the first argument into `(A B C)` would leave no place for the label on that cdr.

A small experiment compared the number of printed definitions with the number required by a printer that labels every pair. The final column counts characters in the actual output.

| Input graph | Pairs | Labels emitted | Characters |
| --- | ---: | ---: | ---: |
| `(A B C D)` | 4 | 0 | 9 |
| `((A . #1=(B C)) #1#)` | 5 | 1 | 20 |
| `#1=(A . #1#)` | 1 | 1 | 12 |

The self loop yields no reduction in labels. The two-pass design spends an extra traversal and a set of visited identities on every graph. The experiment measures representation size only. It makes no claim about relative speed.

## What the registry replay establishes

The earlier Common Lisp inventory in CTK-CL-006 assigned a first blocker to each of 21,829 named expressions from the [pinned ANSI test registry](https://github.com/sbcl/ansi-test/tree/b9536e286dcff1c221c8aa8aa235e45d1cfc4b4b). Its 7,429 reader-related rows included 3,720 with an ambiguous dispatch-or-function classification. The new replay reads 6,781 of those 7,429, including 3,713 from the ambiguous group. To distinguish improvements in reading from changes in the compiler, it does no code generation.

The ticket script `scripts/02-replay.mjs` checks the archive digest and calls the existing SBCL registration helper with an empty list of test bodies approved for evaluation. Registration runs the pinned suite loader. The script chooses verified source text when earlier work established a match between the named test, its chapter and the registered expression. Otherwise it uses SBCL's printed form. These two sources have different evidentiary value.

For each accepted form, the script requires that a second call reaches end of input. It then prints the first object, reads the resulting text with a fresh cursor and compares the two graphs. A forward map catches copying a shared object into several distinct ones. A reverse map catches merging distinct objects into one. The comparison checks tags, fields, symbol identity, fresh names, text, exact numbers and floating formats. All 21,181 accepted forms survived this check.

| Input origin | Registered | Round trips | Pathnames | Arrays | Unreadable text | Missing packages |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Verified original | 17,015 | 16,795 | 84 | 130 | 0 | 6 |
| Generated or unlocated | 4,792 | 4,370 | 159 | 0 | 225 | 38 |
| Unverified literal | 22 | 16 | 0 | 0 | 6 | 0 |
| Total | 21,829 | 21,181 | 243 | 130 | 231 | 44 |

All 231 unreadable forms came from fallback text. A form beginning `#<` can describe an object for diagnostic display without supplying enough data to reconstruct it. A real improvement for these entries would recover better source evidence. The original expressions identify a different priority. Multidimensional array syntax accounts for 130 of their 220 refusals. The remaining 90 divide between 84 pathnames and six package lookups.

A successful round trip can reproduce an initial misinterpretation. This experiment does not compare every datum with an independently decoded SBCL value, and it does not execute the expressions. A useful next experiment would compare portable values against an independent reader, retaining separate denominators for original and generated text.

## Evidence and implementation boundaries

The local x64 Gate request on tree `57109e6f58c31931` passed the application typecheck and 163 tests in each checks mode. Thirteen of those tests exercise the reader and printer directly. A deliberately wrong dispatch callback returned the encoded integer zero where the fixture required 8. Both modes caught the wrong word, 0 instead of 16. The separate reader-only Gate request on tree `56ce4fee41dd9086` confirmed the registry results. These are local application observations.

A small source can request a large vector through a decimal prefix. The default reader limits implicit padding per form to 8,192 slots, one linear-memory page of 64-bit payload, subject to any smaller heap limit. Parser recursion is bounded at 256 simultaneous object reads. A boundary case exercised 255 nested macro calls with one leaf and rejected a further nested call. The largest delivered occurrence depth in the registry was 33. Callers must still limit source size and install only trusted reader callbacks.

The project lives in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`. The implementation and evidence are organized as follows.

- `apps/common-lisp/src/world/world.ts` and `heap.ts` define package ownership, symbol identity, roots and managed storage.
- `apps/common-lisp/src/world/readtable.ts`, `reader.ts` and `printer.ts` implement the three application components. They use the toolkit's `Documented` base for author help.
- `apps/common-lisp/test/reader.test.ts` contains the field checks, stress collections, bounds tests and output measurements.
- `ttmp/2026/12/14/CTK-CL-009--common-lisp-reader-and-printer` contains the design guide, diary, Gate suite, replay script, JSON totals and negative-test record.

The reusable compiler boundary is the handoff from a stateful reader to finite source occurrences with stable runtime values. The next stage can reason about bindings and control flow while treating a quoted circular object as one constant. The reader retains ownership of character syntax, and the runtime retains ownership of identity and liveness.
