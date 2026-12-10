---
title: "Unboxed doubles and string fast paths in compiled JavaScript: boxes owned by their fields, elements that hold float64, built-ins called behind a compare, and number to string without division"
date: 2026-12-10
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-015/doubles-strings
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/61
tickets: [CTK-JS-015]
tags: [compiler-toolkit, ctk-js, javascript, v8, double-fields, elements-kinds, inline-caches, strings, ryu, rtq, project-report]
status: in-review
---

# Unboxed doubles and string fast paths in compiled JavaScript

apps/js compiles JavaScript to WebAssembly and to native code: node prints the program's V8 bytecode, apps/js translates it to its own typed IR (tjs), lowers it to mid (the toolkit's SSA IR) and links it with a runtime written in rtq, apps/js's runtime language. CTK-JS-008's benchmark set measures the result against node. Five of its kernels were far behind V8 on uu at the start of this ticket, with our native run time divided by node's (without a profile, then with a training profile): nbody 19.6 and 16.1, strbuild 8.2 and 6.9, arrays 6.6 and 3.7, strsearch 4.7 and 4.8, numstr 3.2 and 2.9. The ticket's design document traced each of them to a cost V8 does not pay. Every double stored into an object field or an array element was a new 16-byte HeapNumber. Calls of `Math.sqrt`, `String.fromCharCode`, `indexOf` and the other built-ins went through the generic call path with their arguments on the root stack. String search dispatched on both strings' widths at every character, `s += c` took GenericAdd's slow path, and number to string executed hardware divisions by 10.

CTK-JS-015 removes those costs in six phases: double fields, elements kinds, known built-ins called directly, one-byte search loops, string `+`, and number to string without division. This report explains each change as it was built, the code-size problem the second phase created and how it was solved, the measurements before and after on uu (x86-64) and bling (AArch64), and what is left for later tickets.

The pull request is [#61](https://github.com/go-go-golems/compiler-toolkit/pull/61), "CTK-JS-015: unboxed doubles in object fields and array elements, and string fast paths", branch `ctk-js-015/doubles-strings`: six implementation commits (803ae80, 25e0ecb, 2e71604, cd1bf65, e7e8002, 650b0c7) on origin/main e8172b7, with the ticket's design, diary and timing records.

**Headline facts:**

| | |
|---|---|
| nbody allocation (Wasm, with a profile) | 1520 bytes per step → **0** |
| arrays allocation (Wasm, with a profile) | 15 992 bytes per unit → **0** |
| timing on uu, ours-pgo ÷ node, geometric mean of the kernels | ours-pgo 1.977 → 1.784, ours-pgo-wasm 2.034 → 1.798, ours 2.489 → 2.385 |
| timing on bling, ours-pgo ÷ node, geometric mean | ours-pgo 1.695 → 1.503, ours-pgo-wasm 2.238 → 1.988, ours 2.052 → 2.000 |
| React rung, mid values before mid's optimizer | 457 861 → 534 078 (+16.6%); 631 331 (+38%) at first |
| corpus | 3 new programs (fieldreps, elementkinds, strfast); coverage 386/91/127 → 434/97/142 (functions / with an int32 version / with a generic version) |
| bug found and fixed | `Object.freeze` of an array left its `length` writable (it predates this ticket) |
| gate | narrowed checkpoint on x86-64, r3542 PASS (367 of 367 items) |

> [!summary]
> - **A double field owns its box.** The slot holds a Smi or a HeapNumber that nothing else references. Stores write into the box; loads copy it or read its double. The only representation change that touches maps, Double to Tagged, happens in place: no map deprecation and no object migration.
> - **Arrays have V8's elements kinds.** A double array stores raw float64 in a FixedDoubleArray with V8's hole NaN, and compiled keyed access dispatches on the kind.
> - **Inline code is measured on React and on every kernel.** Inlining every double path at every site grew the React rung's mid by 38%. Letting the profile choose brought it to 10%, but the timing showed code without a profile three times slower on nbody; the final tree inlines the own-field and keyed double paths everywhere and keeps the rest profile-driven, at +16.6%.
> - **Strings and numbers lose their generic detours.** Eleven built-ins are called directly behind a compare of the callee, search loops dispatch once on the widths, `s + t` allocates its cons string inline, and number to string multiplies where it divided.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js The Object Model in Compiled Code - Maps With Transitions, Elements That Change Kind Before They Change, and node's Inspector to the Byte - A Technical Deep Dive]] (CTK-JS-004) built the maps, transitions and elements this ticket extends; [[PROJECT REPORT - compiler-toolkit - ctk-js A Benchmark Set Against node - Twelve Kernels at V8's Tiers, Run Time Less Each Build's Startup, and a Workspace of Their Own - A Technical Deep Dive]] (CTK-JS-008) is the benchmark protocol; [[PROJECT REPORT - compiler-toolkit - ctk-js Profiles and Guarded Code - Training-Run Profiles Checked Against V8, Guards That Resume in a Cold Generic Copy, and Built-ins a Program Cannot Reach Left Out - A Technical Deep Dive]] (CTK-JS-014) made the training profiles whose result kinds decide the inline paths here; [[PROJECT REPORT - compiler-toolkit - ctk-js A Precise Copying Collector - Roots Reloaded After Every Call That May Collect, Visitors From the Class Declarations, and a Collection at Every Allocation - A Technical Deep Dive]] (CTK-JS-005) is the collector whose root spilling explains section 5's largest size reduction. CTK-JS-007 (inline caches, PR #59) has no report of its own; this report describes the parts of its caches that it changes.

## 1. The vocabulary

- A **Smi** is a small integer stored in a tagged word: apps/js uses i64 tagging, with the integer in the upper 32 bits and the lower 32 bits zero. A **HeapNumber** is a 16-byte heap object, a map word and an f64, that holds every other number.
- A **map** describes the layout of the objects that share it. Its **descriptor array** lists, per property, the key, the **details** (attributes, kind, location, field index) and a value. A **field** is a slot of the object, in the object or in its PropertyArray.
- An **inline cache (IC)** site compares the receiver's map with entries in the program's **feedback vector**. An entry's **handler** is a Smi that encodes where the property is: bits for an own field, a holder, a constant, a transition and a field in the properties store, and the field's offset.
- A **training profile** (CTK-JS-014) records, per bytecode slot, the kinds of values seen (`smi`, `heapnumber`, `string`, …), the receivers' maps and the call targets. **Narrowing** turns a value the profile saw only as numbers into an unboxed f64 in compiled code, behind a guard (`untag_float64`) that bails out to a generic copy of the function when the value turns out to be something else.
- **ours** is apps/js's native build without a profile, **ours-pgo** the native build with a training profile; **ours-wasm** and **ours-pgo-wasm** are the same programs run as WebAssembly in V8. **ours ÷ node** is our run time divided by node's (node 22.23.5 with all its tiers); lower is better and 1.0 is parity.

## 2. What the ticket measured before it changed anything

The design began with evidence. `scripts/01-alloc-count.ts` compiles a kernel whole with the collector on and a semispace large enough that nothing collects, runs it at N = 100 and N = 200, and prints the bytes allocated; the difference is the allocation per unit of work.

| kernel | bytes per unit, no profile | bytes per unit, profile | what they are |
|---|---:|---:|---|
| nbody | 2240 | 1520 | 95 HeapNumbers per step: 75 doubles stored into fields, 20 from `Math.sqrt` |
| arrays | 19 992 | 15 992 | 999.5 HeapNumbers per unit: the non-integral doubles stored into `xs` |
| strbuild | 12 562 | 6528 | 188 cons strings, twelve short copies and the flat copy per string |
| numstr | 90.2 | 90.2 | three strings and a double |
| strsearch | 48 | 48 | two short strings |

V8, captured with trace-repl under node 22.23.5, allocates nothing in nbody's `advance`: its TurboFan graph has 75 `LoadField`, 18 `StoreField` and no `Allocate`. Each double field load is two loads, the field's box and then its value, and each store writes the new value into the box already in the field. V8 12.4 has no `unbox_double_fields` flag any more: its double fields are mutable boxes that the field owns. In the arrays kernel, TurboFan's `sums` stores `kRepFloat64` elements with no write barrier and its `sieve` stores Smi elements with no barrier. Those two observations are the designs of sections 3 and 4.

## 3. Double fields

### 3.1 The representation

A field's details gain bit 5, **Double**. A Double slot holds either a Smi or a HeapNumber that no other reference reaches, its **owned box**. Unlike V8 there is no Smi representation and no None representation. A field becomes Double when the first value stored into it is a number.

The slot may hold a Smi so that the change from "only integers so far" to "a double" happens without changing the map. V8 has a Smi representation and deprecates the map on Smi to Double: in nbody, the second body's `this.x = 4.84` deprecated seven maps, and V8 migrated the first body's object when `advance` first touched it. Here the same change is one store that allocates one box.

Stores and loads follow one table:

```text
store a number v into a Double slot:
  the slot holds a box b        → b.value = Float64(v)               (in place: no allocation, no barrier)
  the slot holds a Smi, v a Smi → slot = v
  the slot holds a Smi, v not   → slot = new HeapNumber(Float64(v))  (a fresh box, never v itself)
store a non-number into a Double slot:
  generalize the field to Tagged, then store as Tagged
load from a Double slot:
  a Smi                          → the Smi
  a box, the value wanted as f64 → b.value
  a box, the value wanted tagged → Float64ToNumber(b.value)          (a copy: the box is never handed out)
```

The runtime has one implementation of each, in `runtime/maps.rtq`:

```text
builtin StoreField(o, e, v):
  details = descriptor e of o.map
  if details is Double:
    if v is a number: StoreDoubleField(o, field(details), v); return
    GeneralizeField(o.map, e)
  StoreFieldWord(o, field(details), v)
```

### 3.2 Generalization in place

Double to Tagged happens when a non-number is stored into a Double field or the field is reconfigured. Existing objects keep their slots, because a Smi or a box is a valid Tagged value. Two things change:

1. Every map that has the field. `GeneralizeField` follows the back pointers to the field's owner (the map that added it), clears the bit in the owner's transition subtree, and clears it in the receiver's own map (a prototype map has no back pointer).
2. Every IC entry whose handler has the Double bit. `ClearDoubleICEntries` scans the feedback vector, whose address is a new RuntimeState slot. A cleared entry misses once and is refilled with a Tagged handler.

After that, the boxes left in slots are ordinary immutable HeapNumbers. Nothing writes into them again: every runtime writer checks the bit, and every compiled path that could write was disabled when its entry was cleared.

### 3.3 Compiled code

The IC handler gains bit 32, Double. Compiled loads and stores take two shortcuts:

- A **narrowed load**, one that speculation followed by an `untag_float64` guard because the profile saw only numbers, is fused with its guard at mid lowering. A Double entry's word goes straight to the guard's f64 result: a Smi converted, a box read at offset 7. nbody's field loads allocate nothing and test no HeapNumber map.
- A **narrowed double that is stored**, a `float64_to_tagged` whose only uses are stores, is not boxed before the store. The store takes the f64 and writes it into the box, and boxes it only on the paths that need a tagged value.

The design first proposed new tjs attributes for these representations. The build found that a narrowed load's bailout state takes the load's own tagged value, so a load whose guard was part of the load would refer to its own state. Fusing the existing pair at mid lowering needed no new IR.

### 3.4 The invariant and its check

Everything above depends on one invariant: a box is reached only from its slot. If a load handed out the box, a later in-place store would change a value the program already holds. The heap verifier (`--verify-heap`, and every run under `TK_CHECKS`) gained rule 7, **one reference per box**. After a collection, a first pass marks every box in a bitmap; a second counts references to marked objects over every tagged slot of the heap, the image, the root stack and the pending exception; a second reference fails.

The check was tested with a planted fault, `LoadField` changed to return the box instead of a copy. `corpus/fieldreps.js` then printed `9.75 9.75 2.25 9.75 -1.5 -1.5` where node prints `1.25 9.75 2.25 9.75 2.5 -1.5`, because an alias changed with a later store, and under `--gc-interval 1 --verify-heap` the verifier stopped with "broken rule 7 at address 172168".

## 4. Elements kinds

### 4.1 The lattice

Arrays get V8's six fast elements kinds and dictionary mode, with V8's numbers:

| kind | value | store | elements |
|---|---:|---|---|
| PACKED_SMI | 0 | FixedArray | Smis |
| HOLEY_SMI | 1 | FixedArray | Smis and the_hole |
| PACKED | 2 | FixedArray | any values |
| HOLEY | 3 | FixedArray | any values and the_hole |
| PACKED_DOUBLE | 4 | FixedDoubleArray | f64 |
| HOLEY_DOUBLE | 5 | FixedDoubleArray | f64 and the hole NaN |
| DICTIONARY | 6 | NumberDictionary | any |

With this numbering, `kind < 2` is a Smi kind, 4 and 5 are the double kinds, and bit 0 means holey among the fast kinds. Transitions only generalize: Smi to double to tagged, packed to holey, anything to dictionary. `GeneralElementsKind(a, b)` is the join: the higher rank of Smi (0), double (1), tagged (2) and dictionary (3), and holey if either kind is. The image holds an array map per kind (`ArrayMaps`, a FixedArray indexed by kind), each with transitions to every more general kind.

A FixedDoubleArray holds raw f64s. The hole is V8's NaN bit pattern `0xFFF7FFFF_FFF7FFFF`, compared as an i64, and every NaN is replaced by the canonical quiet NaN before it is stored: WebAssembly may propagate NaN payloads, and without the canonicalization a computed NaN could equal the hole.

### 4.2 Stores, transitions and literals

| kind | a Smi | another number | a non-number |
|---|---|---|---|
| Smi | store, no barrier | allocate a FixedDoubleArray of the same capacity, convert, store | the map only: the same FixedArray |
| double | its f64 | its f64, NaN canonical | allocate a FixedArray, each f64 through `Float64ToNumber`, the hole NaN to the_hole |
| tagged | store | store | store |

A transition that allocates does so before it changes anything, and then switches the map and the store together. CTK-JS-004 established that an object must be valid at every allocation, because the collector can run at any of them and verify what it copies; the same rule shapes this table. It also forced a detail: `AllocateJSArray(capacity, length, kind)` fills a packed array's slots below its length with 0, 0.0 or undefined, so that a literal under construction is a valid packed array when one of its nested literals allocates.

An array literal's kind is chosen at compile time from its elements: tagged if any element is not a number constant (a computed element included), double if a number constant is not a Smi, Smi otherwise, and holey if it has a hole. Section 5 explains why a computed element makes the literal tagged.

### 4.3 Compiled keyed access

`lowerKeyedLoad` and `lowerKeyedStore` (`apps/js/src/ics.ts`) keep CTK-JS-007's structural test (a JSObject of a fast kind, an index below the store's length, not a hole) and then dispatch on the kind. A stored value reaches a named or keyed store in one of four forms, `StoredValue`:

| form | meaning | what it saves |
|---|---|---|
| `{ tagged }` | any value | nothing |
| `{ f64 }` | a narrowed double | the box, on the double paths |
| `{ smi }` | an int32 tagged, or a Smi constant | the write barrier |
| `{ other }` | statically not a number: a string, an oddball, a closure, a fresh object | every Double field's and double element's path |

A keyed load fused with its `untag_float64` guard reads a double element's f64 directly, as a narrowed field load does.

## 5. The size problem, and how it was solved

The first complete version of phase 2 inlined every path at every site: each named store handled Tagged fields, a Double field's box, a Double field's Smi and an addition's new box, and each keyed access handled the Smi, tagged and double kinds. CTK-JS-007 had already found that React's compiled size is sensitive to IC code, so the design required React's ladder rung to be measured before and after. `scripts/03-react-size.ts` bundles the rung, captures it, compiles it whole without a profile, counts mid values before and after mid's optimizer, compiles it natively, runs it and compares its output with node's.

The first measurement was 631 331 values before the optimizer against 457 861 at the start (+38%), and a native compile of 123 s against 59 s. Five changes brought it down, each measured:

| step | change | mid values |
|---|---|---:|
| start | origin/main | 457 861 |
| 0 | every double path at every site | 631 331 |
| 1 | double paths only at sites whose profile saw HeapNumbers (`IC_KINDS.double`, the keyed ops' `doubles` attribute) or for a narrowed double; elsewhere a box or a double element is the miss handler's | 524 901 |
| 2 | `{ other }`: a value statically not a number takes no double path | 519 684 |
| 3 | a tagged load tests the Double bit once and handles the Double field in a cold block of its own; a store computes its base with `select` instead of a join | 517 481 |
| 4 | an array literal with a computed element is tagged, so `JSStoreLiteralElement` never transitions | 513 061 |
| 5 | a narrowed double at a site that saw no HeapNumber is boxed once, before the site | **503 849** |

Step 3 came from comparing per-function sizes between a worktree of the base and the branch. React's module function (`react-dom-server-legacy…#direct`) had grown from 27 698 to 36 797 lines of mid text, and a normalized diff showed each load's Double check duplicated on both of its paths, each in a block of its own. In a function that large every block carries the live values as parameters, so a block costs far more than its instructions.

Step 4 is the most instructive. After step 3 the module function still had 3 700 more volatile root-stack stores than the base, and as many reloads. A histogram of the spill runs before each call showed 234 more calls spilling their live values, and 234 is exactly the number of `JSStoreLiteralElement` calls in that function. Phase 2 had made that builtin store through `FastElementStore`, which can change the kind and therefore allocate. CTK-JS-005's precise collector requires every value live across a call that may collect to be stored to the root stack before the call and reloaded after it, so each literal element store, a plain call before, now spilled 16 values. Choosing the literal's kind so that no store needs a transition made the builtin allocation-free again, and the spills disappeared. The runtime's own `[key, value]` pairs (`Object.entries`, Map iteration, an array's `entries()`) had relied on the transitioning store; they became tagged arrays.

After the five changes, mid's optimizer left 457 502 values (420 398 at the start, +9%), and the native compile took 59.2 s against 59.0 s (laptop, same script, `sources/react-before-phase2.txt` and `react-after-phase2.txt`). That was not the end: step 1 made code without a profile slow, which the timing of section 8.2 showed, and the final tree puts some double paths back inline at 534 078 values (+16.6%, `react-after-phase7.txt`).

## 6. Known built-ins, called directly

CTK-JS-007 made one call direct: `s.charCodeAt(i)` compares its callee with `String.prototype.charCodeAt`'s JSFunction, an image constant, and does the work inline. This ticket generalizes the compare into a table, `apps/js/src/known.ts`:

| key | loaded as | work |
|---|---|---|
| `sqrt` | `Math.sqrt` | `f64.sqrt` of the unboxed argument |
| `fromCharCode` | `String.fromCharCode` | `StringFromCharCodeDirect(c)` |
| `String`, `Number`, `parseInt` | globals | `StringConstructorDirect`, `NumberConstructorDirect`, `GlobalParseIntDirect` |
| `indexOf`, `lastIndexOf`, `includes`, `startsWith`, `slice`, `charAt` | methods of the receiver | `StringPrototype…Direct(receiver, …)` |

A call whose callee is loaded by one of these keys becomes `known_call(callee, receiver, ...args) { work }`. The lowering compares the callee with the built-in's JSFunction. If they are equal, it calls the work builtin with the arguments as values, padded with undefined and cut to its arity; otherwise it makes the original call with the original arguments, so `arguments.length` is unchanged for any other callee. Each `…Direct` builtin is the old JS-callable builtin's body with `GetArgument` replaced by parameters, and the JS-callable builtin now calls it, so the work has one implementation.

Three rules keep the direct form correct:

- `Math.sqrt` is direct only when its argument has a Number type. Converting another value to f64 could run user code (`valueOf`) before the callee is known to be `Math.sqrt`.
- `String()` is `""` but `String(undefined)` is `"undefined"`, so each entry lists the argument counts it accepts; `String.fromCharCode` takes exactly one.
- A profile can only remove the compare: a site whose profile saw call targets, none of them the built-in, keeps the plain call.

`Math.sqrt` followed by its `untag_float64` guard is fused as a narrowed load is. nbody's last 20 HeapNumbers per step disappear: with its profile it allocates 4 800 bytes in total, at N = 100 and at N = 200 alike.

## 7. Strings and numbers

### 7.1 Search

`FlatIndexOf`, `FlatLastIndexOf` and a new `FlatMatchAt` (the test of `startsWith` and `endsWith`) dispatch once on the two strings' widths, outside the loop. Two one-byte strings go to a byte loop that scans for the pattern's first byte and then compares the rest. A two-byte pattern in a one-byte subject is -1 at once: the runtime's invariant 1 says a string is one-byte exactly when all its code units are at most 0xFF, so a two-byte pattern has a code unit that a one-byte subject cannot contain. The other width pairs keep the old `SeqCharAt` loop, which dispatched on both maps at every character.

### 7.2 String `+`

1. GenericAdd's typeswitch handles string + string, string + number and number + string before its slow label, with no `ToPrimitive` and no `ToString` call. This helps code without a profile too.
2. An add whose profile saw only strings as results becomes `string_add`. Its lowering tests that both operands are strings and then that both are one-byte, and when neither side is empty and the sum has 13 or more code units (StringAdd's `ConsMinLength`) it allocates the 32-byte `ConsOneByteString` inline: map, hash 0, length, first, second. Other strings call StringAdd and anything else GenericAdd, so a wrong profile costs the tests, never a bailout.
3. `WriteToFlat` copies a sequential leaf with `MemoryCopy` when the widths agree (both widths' characters start at offset 16), and copies a sequential shorter half of a cons string in place instead of recursing into it. A left-deep chain built by `s += c` flattens as a loop over its spine with one block copy per node.

### 7.3 Number to string without division

mid strength-reduces division only by powers of two, so Ryu's digit removal and `WriteDecimalDigits` executed 64-bit hardware divisions: the x86-64 code of `Float64ToString` had 37 `div` instructions. They are replaced by `Div10(x) = UMulHigh64(x, 0xCCCCCCCCCCCCCCCD) >> 3`, exact for every uint64 and the form Ryu's reference implementation uses where division is slow. `Int32ToString` writes two digits per step: the quotient by 100 is `(x × 0x51EB851F) >> 37` in uint64 arithmetic, exact for every uint32, and the tens digit of the remainder r is `(r × 205) >> 11`, exact for r < 1029. The design had proposed a 200-byte "00".."99" table in the image; the multiply and shift need no new image object, extern or root, and the design document was changed before the code.

The constants were checked with BigInt in node before they were used: `(r × 205) >> 11` against `floor(r / 10)` for every r < 1029; the quotient by 100 on the boundaries and on 2 million random uint32s; `Div10` on the boundaries and on 300 000 random uint64s. There were no mismatches.

## 8. Results

### 8.1 Allocation

| kernel | before, no profile | before, profile | after, no profile | after, profile |
|---|---:|---:|---:|---:|
| nbody, bytes per step | 2240 | 1520 | 5440 | **0** |
| arrays, bytes per unit | 19 992 | 15 992 | 35 984 | **0** |

The profiled columns are the point of the ticket. The unprofiled columns grew: without a profile, a tagged load of a Double field cannot hand out the box, so it copies it (`CopyDoubleBox`), and a double element read as a tagged value is boxed. The base handed out shared immutable HeapNumbers instead, which is exactly what in-place stores forbid. V8's unoptimized tiers make the same copy.

### 8.2 Timing on uu (x86-64)

CTK-JS-008's protocol: `tools/bench-js/uu.sh LABEL --rounds 5 --builds node,node-sparkplug,ours,ours-pgo,ours-wasm,ours-pgo-wasm`, a gate `timing` request that runs on uu's reserved CPU 15 while the rest of the machine keeps to its quiet cores. Before: r3401 on 53fc3a5 (origin/main plus the ticket's documents). After: r3550 on a820da5, the final tree, clock 3770 to 3792 MHz over the rounds. The table gives run time ÷ node 22.23.5 (each build's startup subtracted), median of five rounds.

| kernel | ours | ours-pgo | ours-wasm | ours-pgo-wasm |
|---|---:|---:|---:|---:|
| arrays | 6.61 → 7.42 | 3.65 → 2.97 | 5.79 → 6.55 | 2.88 → 2.40 |
| closures | 6.89 → 6.93 | 5.24 → 5.13 | 9.28 → 9.25 | 5.87 → 5.83 |
| collatz | 3.09 → 3.05 | 0.86 → 0.90 | 2.90 → 2.95 | 1.84 → 1.88 |
| fib | 0.90 → 0.93 | 0.86 → 0.90 | 0.85 → 0.85 | 0.85 → 0.85 |
| gcd | 1.02 → 1.05 | 0.67 → 0.69 | 1.04 → 1.05 | 0.71 → 0.71 |
| loop | 0.38 → 0.38 | 0.38 → 0.38 | 0.55 → 0.55 | 0.54 → 0.55 |
| mandel | 0.94 → 0.89 | 0.94 → 0.92 | 1.30 → 1.27 | 1.33 → 1.33 |
| nbody | 19.64 → 34.14 | 16.08 → 13.47 | 18.02 → 31.57 | 13.11 → 6.85 |
| numstr | 3.24 → 1.78 | 2.89 → 1.54 | 1.74 → 1.69 | 1.44 → 1.41 |
| primes | 1.06 → 1.06 | 1.04 → 1.04 | 1.05 → 1.04 | 1.04 → 1.04 |
| props | 26.92 → 32.63 | 24.59 → 28.52 | 30.99 → 33.35 | 23.48 → 26.11 |
| sched | 25.97 → 28.65 | 17.66 → 21.31 | 22.91 → 26.57 | 14.38 → 16.41 |
| series | 0.81 → 0.75 | 0.81 → 0.78 | 0.88 → 0.85 | 0.88 → 0.93 |
| strbuild | 8.24 → 7.49 | 6.85 → 5.45 | 9.33 → 7.77 | 8.52 → 6.14 |
| strsearch | 4.74 → 1.86 | 4.76 → 1.88 | 4.01 → 1.26 | 3.84 → 1.22 |
| trycatch | 0.03 → 0.03 | 0.03 → 0.03 | 0.03 → 0.04 | 0.03 → 0.03 |
| **geometric mean** | **2.489 → 2.385** | **1.977 → 1.784** | **2.517 → 2.446** | **2.034 → 1.798** |

There were two timings after. The first, r3483 on 650b0c7 (the end of phase 6, `sources/timing/ctk-js-015-uu-after.*`), had the profile-only inline policy of section 5 step 1, and it showed three regressions:

| kernel | before | r3483 (650b0c7) | r3550 (a820da5) |
|---|---:|---:|---:|
| nbody, ours | 19.64 | 58.23 | 34.14 |
| arrays, ours | 6.61 | 14.17 | 7.42 |
| props, ours-pgo | 24.59 | 27.54 | 28.52 |
| sched, ours-pgo | 17.66 | 19.63 | 21.31 |

Without a profile, every load of a Double field's box had gone through the miss handler (a call, a scan of the site's entries, then the copy), every HeapNumber stored into a Double field had missed, and every double element had been read by `JSGetKeyed`. And because a field becomes Double when its first value is any number, Smis included, every integer field was Double, and step 3's cold block put every integer field's load on the cold path. a820da5 changed three things. A tagged load reads the word on one path (the base chosen by a `select`) and tests `double && !smi` once, copying a box in a cold block with `CopyDoubleBox`, a call that is never inlined. A named store handles an own Double field inline at every site, and the profile decides only an addition's new box. Keyed sites inline the double paths when there is no profile. React's rung became 534 078 values (+16.6% over the start) and 486 611 after the optimizer; an inline copy instead of the `CopyDoubleBox` call was tried and measured at 569 026 (+24%), and not kept.

The remaining regressions have three explanations. Unprofiled nbody and arrays copy a box per tagged load or double element read, which the base did not do because it handed out shared immutable HeapNumbers; the copy is what keeps in-place stores correct. props and sched pay a Double test on every integer field; V8 avoids it with a Smi representation, which is the follow-up. And the native ours-pgo nbody gains less than its WebAssembly build (16.08 → 13.47 against 13.11 → 6.85) because the toolkit's x86-64 backend evaluates each combined condition as a chain of `setcc`, `movzx`, `and` and `test` before its branch (`npm run js -- asm … 'advance#direct'`), which V8's WebAssembly compiler fuses; that backend is outside apps/js.

### 8.3 Timing on bling (AArch64)

The same protocol on bling (`01-bling-bench-detached.sh`, which starts the timed run only when the one-minute load is below 1.5; CTK-JS-016's gate jobs kept bling loaded for two hours). Before on 53fc3a5, after on a820da5, load 1.07 → 1.00 during the run.

| kernel | ours | ours-pgo | ours-wasm | ours-pgo-wasm |
|---|---:|---:|---:|---:|
| arrays | 4.71 → 4.98 | 3.05 → 2.44 | 5.14 → 5.58 | 3.04 → 2.70 |
| closures | 6.30 → 6.42 | 4.30 → 4.07 | 11.35 → 11.18 | 6.52 → 6.54 |
| collatz | 3.00 → 2.99 | 1.05 → 1.06 | 3.52 → 3.51 | 2.56 → 2.57 |
| fib | 0.65 → 0.65 | 0.65 → 0.65 | 0.74 → 0.74 | 0.74 → 0.74 |
| gcd | 0.88 → 0.88 | 0.61 → 0.61 | 1.01 → 1.01 | 0.62 → 0.62 |
| loop | 0.29 → 0.30 | 0.29 → 0.29 | 0.98 → 0.97 | 0.98 → 0.97 |
| mandel | 0.78 → 0.77 | 0.81 → 0.76 | 1.35 → 1.28 | 1.37 → 1.30 |
| nbody | 18.26 → 27.84 | 15.33 → 10.75 | 21.20 → 34.92 | 15.45 → 8.52 |
| numstr | 3.45 → 2.01 | 3.09 → 1.68 | 2.34 → 2.30 | 1.80 → 1.84 |
| primes | 1.07 → 1.07 | 1.04 → 1.04 | 1.92 → 1.92 | 1.09 → 1.09 |
| props | 16.68 → 19.55 | 14.63 → 16.26 | 26.81 → 28.77 | 20.59 → 21.84 |
| sched | 16.91 → 19.79 | 11.70 → 14.71 | 22.13 → 24.00 | 11.46 → 13.66 |
| series | 1.19 → 1.25 | 1.23 → 1.23 | 1.91 → 1.90 | 1.88 → 1.96 |
| strbuild | 6.92 → 6.77 | 6.20 → 5.35 | 9.56 → 8.18 | 8.94 → 7.20 |
| strsearch | 1.84 → 0.89 | 1.99 → 0.87 | 2.20 → 0.66 | 2.20 → 0.66 |
| trycatch | 0.03 → 0.03 | 0.03 → 0.03 | 0.05 → 0.05 | 0.05 → 0.05 |
| **geometric mean** | **2.052 → 2.000** | **1.695 → 1.503** | **2.881 → 2.747** | **2.238 → 1.988** |

AArch64 shows the same shape: strsearch is now faster than node (0.87 with a profile), nbody with a profile goes from 15.33 to 10.75 natively and 15.45 to 8.52 as WebAssembly, and props and sched regress by 11 to 26%.

## 9. Correctness

- **Three new corpus programs**, captured under node 22.23.5. `fieldreps.js` covers fields that go from Smi to double in place, Double to Tagged with IC entries filled before it, aliasing after `const t = a.x; a.x += 1`, `-0`, `NaN` and `Infinity`, normalization, freezing, spread, `Object.assign`, JSON and inspection. `elementkinds.js` covers every transition, holes, `NaN` and `-0` with `indexOf` and `includes`, each array method on each kind, `length` set down and up, and literals of each kind. `strfast.js` covers the eleven built-ins and calls of the same names that are not them, 400 seeded searches over five alphabets with `from` from -3 to past the end, cons chains with a two-byte character in the middle, `+` of strings with -0, NaN, 1e21, objects and arrays, and number to string at 0, -0, ±2^31, 2^32 ± 1, 1e21, 1e-7, 5e-324, `Number.MAX_VALUE` and 3 000 seeded values.
- Each program was checked against node on WebAssembly with and without inline caches, with its own profile, with the profile made wrong (`smi`, `heapnumber`, a seeded shuffle), under `--gc-interval 1 --verify-heap` (a collection at every allocation, each followed by the heap verifier), natively, and with `TK_CHECKS=1`.
- Coverage of the corpus went from 386 functions (91 with an int32 version, 127 with a generic version) to 434/97/142. The whole difference is the three new programs: lowered alone they account for 48/6/15.
- `elementkinds.js` found a bug that predates the ticket: `Object.isFrozen(Object.freeze([1.5, 2.5]))` printed `false`. `SetIntegrityLevel` made only data properties read-only, and an array's `length` is a native accessor whose writability `ArrayLengthWritable` reads from the same bit. Freezing now sets it for such accessors.
- In passing: `Number.prototype.toFixed` does not exist in the runtime (a program calling it stops with "uncaught TypeError: undefined is not a function"). It is outside this ticket.

**The gate.** On 2026-12-10 the user asked to minimize test burden ("things will be tested in full at integration time"), so testing during the build was focused tier-0 runs, and the final verdict is one checkpoint narrowed to the seven suites the change reaches (test/apps/js, test/tools/bench-js, typecheck/apps/js, typecheck/tools/bench-js, ladder/js, bench-js, stress/js-gc), on x86-64 only. The checkpoint command has no architecture filter, so a ticket gate script (`gate/95-x64-only.ts`, linked for that request only) kept those suites' x64 column. The verdict is r3542, PASS on tree 062b1b82 (a820da5) after 72 minutes: 367 of 367 items, with test/apps/js at 517 tests checks on (14 skipped) and 618 checks off, the package ladder at 7 of 7 on interp, mid, wasm and native, bench-js at 17 kernels per build, and stress/js-gc at 120 programs. An earlier checkpoint on 650b0c7, r3473, was superseded by it after the inline-policy revision of section 8.2, with 197 of 367 items passed and none failed.

## 10. Compatibility breaks

The user allowed breaking compatibility where that makes the design more consistent, and the design document's §12 lists each break. `LoadField` and `StoreField` take a descriptor; `CopyAddField` takes a representation; details bit 5 and RuntimeState slot 3 are new. The elements kinds are renumbered to V8's values; `AllocateJSArray` and `JSAllocateArrayLiteral` take a kind; the `PackedArrayMap` and `HoleyArrayMap` externs are replaced by `ArrayMaps`; `FixedDoubleArray` is a root map; `JSStoreLiteralElement` no longer transitions; `CopyDoubleBox`, introduced in phase 1, is gone again. `IcContext.charCodeAt` became `IcContext.functionOf(builtin)`, and the String methods, `String.fromCharCode`, `String`, `Number` and `parseInt` have `…Direct` builtins.

## 11. What is left

- **A Smi representation** (V8's): fields that have held only Smis would need no Double test, which would remove the props and sched regressions when the test is also compiled only at sites whose profile saw HeapNumbers.
- **Code without a profile.** A tagged load of a Double field copies its box through a call. An inline copy removes the call but measured +24% on React. Handing the box to an operation that provably does not let it escape would remove the copy, but a generic operation can run `valueOf` of its other operand, which may write the field in place before the box is read; the design rejected such "borrowed" boxes for that reason.
- **sched:** polymorphic direct calls and inlining. The kernel allocates nothing; its time is in calls.
- **props:** allocation sinking, for objects that do not escape a loop iteration.
- **mid:** division by an arbitrary constant in the optimizer, which would make section 7.3's hand-written multiplications unnecessary and help every program that divides by a constant.
- **The x86-64 backend:** fusing a combined condition into its branch instead of materializing it with `setcc`.

## 12. Key points

- A double field that owns a mutable box removes the allocation of every double store without V8's map deprecation: the change that matters, Smi to double, happens inside the slot, and the one that must touch maps, Double to Tagged, is rare and done in place.
- The invariant "one reference per box" is what makes in-place stores safe, and the heap verifier checks it; it caught the planted fault.
- Inline IC code is paid for in every function that has the site, profiled or not. Measuring React's rung found the costs (one block per check, and 234 literal stores that had become calls that may collect, each spilling 16 values), and the timing found what code without a profile cannot give up; the final tree sits between them at +16.6%.
- A representation change aimed at doubles also touches every integer field. Timing on all kernels, not only the targeted ones, is what showed it.
- Comparing the callee with a known built-in's JSFunction needs no profile to be safe, and it turns `Math.sqrt` into one instruction on an unboxed double.

## Sources

- Ticket: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/10/CTK-JS-015--apps-js-unboxed-doubles-in-object-fields-and-array-elements-and-string-fast-paths/`: `design-doc/01-…md` (the design and its as-built notes, §3.7, §4.5, §5.1, §6.2, §12), `log/02-build-diary.md`, `sources/timing/`, `scripts/01-alloc-count.ts`, `scripts/03-react-size.ts`, `gate/95-x64-only.ts`.
- Code: `apps/js/runtime/maps.rtq`, `elements.rtq`, `ics.rtq`, `gc.rtq`, `strmethods.rtq`, `strings.rtq`, `generic.rtq`, `conversions.rtq`, `builtins.rtq`, `objectlib.rtq`; `apps/js/src/ics.ts`, `whole.ts`, `known.ts`, `tjs.ts`, `builtins.ts`, `rtq/heap.ts`.
- Pull request: https://github.com/go-go-golems/compiler-toolkit/pull/61.
