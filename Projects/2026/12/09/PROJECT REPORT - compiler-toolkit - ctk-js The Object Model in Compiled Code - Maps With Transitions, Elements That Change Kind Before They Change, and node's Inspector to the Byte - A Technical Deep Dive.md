---
title: "The object model in compiled JavaScript: maps with transitions, elements that change kind before they change, and node's inspector to the byte"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-004/objects
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/50
tickets: [CTK-JS-004]
tags: [compiler-toolkit, ctk-js, javascript, v8, hidden-classes, maps, transitions, elements-kinds, util-inspect, fdlibm, rtq, project-report]
status: merged
---

# The object model in compiled JavaScript

apps/js compiles JavaScript to WebAssembly and to native code: node prints the program's V8 bytecode, apps/js translates it to its own typed IR (tjs), lowers it to mid (the toolkit's SSA IR), and links it with a runtime written in rtq, apps/js's runtime language, into one module that runs as a WASI command. Before this pull request a compiled program had strings, closures, contexts, exceptions and output, and objects whose properties lived in a hash table. It had no arrays, no prototypes it could create, no `new` of its own functions, no getters, no `for-in`, no `Object.keys` and no way to print an object. CTK-JS-004 gives compiled code the rest of JavaScript's object model, in the shape V8 uses: objects described by **maps** shared among objects built the same way, properties at fixed offsets, **transitions** from map to map, prototypes, accessors, **elements** of three kinds, and a first library on top of them, from `Object.keys` to node's `util.inspect`.

The pull request is [#50](https://github.com/go-go-golems/compiler-toolkit/pull/50), "CTK-JS-004: the object model in compiled code — every corpus program compiles whole; fast-deep-equal runs compiled", branch `ctk-js-004/objects`, merged to `main` on 2026-12-09 as 10e9f8e. Its range is `10e9f8e^1..10e9f8e^2`: 28 commits, of which 4 are merges (main twice, the Math helper's branch, and the collector's branch with PRs #47 and #48 inside it). The net change is 69 files, +14,811 −331. Most of it is rtq: `maps.rtq` (490 lines), `objects.rtq` (rewritten, 917), `elements.rtq` (639), `keys.rtq` (294), `objectlib.rtq` (726), `arrays.rtq` (803), `inspect.rtq` (837), `iterate.rtq` (194), `regexp-object.rtq` (334), `date.rtq` (120) and, from a helper agent, `math.rtq` (2,022). This report explains what a map is and how the runtime builds and shares them, showing the real map tree a corpus program leaves in memory; how a property is found on fast and dictionary objects; how elements grow and change kind, and why the order of those two steps mattered once the collector ran at every allocation; how key order and `for-in` work; why `console.log` had to be a port of node's inspector and `Math` a port of fdlibm; how RegExp objects sit on PR #48's engine; what the integration with PR #49's collector required; the three review findings and the specification rule each one restores; coverage, the package ladder, and the gate runs from r2681 to r2965. It makes no timing claims about the engine.

**Headline facts:**

| | |
|---|---|
| maps | 72-byte `Map` (11 fields after the map word); per-map descriptor arrays of (key, details, value) triples; transitions in a `TransitionArray`; back pointers; in-object slots at the end of the object (`instanceSize - 8 × (n - f)`); a `PropertyArray` grown by 3 slots |
| dictionary mode | a non-last delete, more than 128 out-of-object fields, an accessor pair, `Object.freeze`/`seal`/`preventExtensions`, `Object.create(null)`; deleting the last-added property rolls the map back to its back pointer |
| elements | packed, holey, dictionary (a `NumberDictionary`); growth to `n + n/2 + 16` with `n = index + 1`; a store more than 1,024 past the capacity normalizes; indices up to 2^31 − 2 |
| library | `Object.*`, `Function.prototype.apply`/`bind`, `Array.prototype.*` with a stable merge sort, array and string iteration, `Date` (time values), RegExp objects with `exec` and `test`, `Math` (fdlibm, bit-exact with node 22.23.5), node 22.23.5's `util.inspect` |
| coverage | corpus programs compiling whole 19 → **40 of 40**; functions compiled 195 → **294**; refused 45 → **0** |
| corpus output | 34 of 40 programs print node's output on mid's interpreter, WebAssembly and native x86-64 and AArch64; 6 stop at library still to come (`JSON`, `Set`, `Symbol`, string methods with regular expressions) |
| ladder | 3 of 7 packages run compiled (fast-deep-equal, ms, picomatch), up from 0 |
| collector | `StoreTaggedField` calls the write barrier; generated visitors cover the new classes; `VerifyMap` and `VerifyObject` join the heap verifier's rule 4; `stress/js-gc` 88 runs per architecture |
| review | three Codex findings (inherited elements, `ArraySetLength` against non-configurable elements, read-only `length`), fixed in 067f6b4, covered by `corpus/indexed.js` |
| gates | `checkpoint` r2681 PASS (first milestone); r2918 FAIL, r2930 FAIL, r2956 superseded; narrowed `checkpoint` **r2965 PASS** on the final tree (section 15) |

> [!summary]
> - **V8's object model, minus what exists only for speed.** Maps, descriptor arrays, transitions, in-object fields, dictionary mode, elements kinds and the hole are V8's, because the inline caches of CTK-JS-007 and a later optimizing tier are designed against them. Field representations, slack tracking, descriptor sharing and enum caches exist in V8 for speed and are left out.
> - **Every property operation has one generic path**, written in rtq from the specification's abstract operations, with fast mode, dictionary mode and elements as cases inside it. The three review findings were each a place where a case skipped a step of the specification's algorithm.
> - **Output must be node's, byte for byte.** A compiled program is correct when it prints what node printed. That made `console.log` a function-by-function port of node 22.23.5's `util.inspect` and `Math` a port of V8's fdlibm, checked bit for bit against a fixture recorded under node 22.23.5.
> - **An object must be valid at every allocation.** With the collector running at every allocation and verifying each object it copies, a builtin that changes an object and then allocates exposes a half-changed object. Three such orderings were found and fixed; the rule is now "make the new map first, then change the object with no allocation in between".

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js After Milestone 1 - Cold Blocks, Overflow Branches, Seven Packages That Fail at Once, and a Plan to Compile All of ign - A Technical Deep Dive]] laid out CTK-JS-003 to CTK-JS-007, this ticket among them; [[PROJECT REPORT - compiler-toolkit - ctk-js Real npm Packages on the ign Interpreter - Literals Recovered From the Source, Exceptions as Edges, and a Seven-Rung Ladder From ms to React - A Technical Deep Dive]] introduced the package ladder; [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46, CTK-JS-003) built the heap, dictionary-mode objects and whole programs this ticket extends; [[PROJECT REPORT - compiler-toolkit - ctk-js Regular Expressions in the Runtime - Patterns Compiled to Programs of Smis, a Backtracking Matcher That Never Allocates, and One Case Table From node - A Technical Deep Dive]] (PR #48) is the engine the RegExp objects of section 10 run on; [[PROJECT REPORT - compiler-toolkit - ctk-js A Precise Copying Collector - Roots Reloaded After Every Call That May Collect, Visitors From the Class Declarations, and a Collection at Every Allocation - A Technical Deep Dive]] (PR #49) is the collector of section 11; [[PROJECT REPORT - compiler-toolkit - ctk-js A Benchmark Set Against node - Twelve Kernels at V8's Tiers, Run Time Less Each Build's Startup, and a Workspace of Their Own - A Technical Deep Dive]] (PR #51) is the benchmark suite whose Wasm runner this branch had to extend (section 15).

## 1. The vocabulary

- A **heap object** begins with its **map word**, a tagged pointer to a `Map`. apps/js uses i64 tagging: a **Smi** (small integer) is a 64-bit word with the integer in the upper 32 bits and the lower 32 bits zero; a pointer is the address plus 1.
- A **map** (V8's name for what other engines call a hidden class or shape) describes an object's layout: its instance type and size, its prototype, which properties it has and where their values are, and its elements kind. Objects built by the same sequence of property additions share one map.
- A **descriptor** is one property of a map: its key, its **details** (attributes, kind, location, field index) and, for a constant, its value. A **descriptor array** lists a map's descriptors in the order they were added.
- A **field** is a property whose value is stored in the object. An **in-object** field is in the object's own words; an **out-of-object** field is in its `PropertyArray`.
- A **transition** is a recorded edge from one map to the map an object gets when a given property is added (or its elements change kind). A map's **back pointer** is the map it was reached from.
- An object is in **fast mode** when its map has descriptors, and in **dictionary mode** when its properties live in a `NameDictionary` (a hash table) and its map is a *dictionary map* without descriptors.
- **Elements** are the integer-indexed properties of an object, stored apart from the named ones. Their **elements kind** says how: **packed** (a `FixedArray` with no hole below the length), **holey** (a `FixedArray` where the **hole**, `the_hole`, marks an absent index) or **dictionary** (a `NumberDictionary`).
- An **accessor** property has a getter and a setter instead of a value. An **AccessorPair** holds two callables; an **AccessorInfo** is a *native accessor*, a Smi id dispatched by one rtq builtin (an array's `length`, a function's `name`).
- A **prototype map** is the map of an object used as some other map's prototype; it is never shared, so a `PrototypeInfo` hung on it belongs to that one object.
- The **image** is the memory built at compile time (interned strings, built-in objects, their maps); below it, the **roots region** holds the fixed maps and the oddballs. The image never moves; the collector tracks pointers from it into the heap with a card table and a **write barrier** (PR #49).
- **Whole compilation** (CTK-JS-003) compiles every function of a program, the runtime and the image into one module whose `_start` runs the program. A program compiles whole when no function is *refused* (an op the lowering does not handle). The **stress mode** makes every allocation a collection and verifies the heap before and after each.
- **rtq** is modelled on V8's Torque: classes declare heap layouts, `builtin`s are functions, `macro`s are inlined, `transitioning` marks code that may call JavaScript, `deferred` marks a cold block.

## 2. What the ticket asked for, and the principle that shaped it

The design (the ticket's design-doc/01, written before the code) starts from evidence. Nine corpus programs needed the object model and nothing later: closures, text, bits, machine, arrays, objects, shapes, forin, strict. Between them they grow arrays by `push` and by assignment past the end, make a hole (`holes[3] = 'd'`, then `1 in holes`), truncate with `cut.length = 4`, add the same properties in different orders, construct with `this.x =`, call methods on `Vec.prototype`, delete, iterate own and inherited keys with `for-in`, read `arguments`, and print `{ b: 2 }`. The ticket's done-when also named one npm package: **fast-deep-equal** from the package ladder, compiled whole, printing node's output natively. Its source needs `Array.isArray`, `Object.keys`, `a.constructor` read through a prototype, `Object.prototype.hasOwnProperty.call`, two `Date` objects and two regular-expression literals (compared by `source` and `flags`, never matched). Every esbuild bundle on the ladder starts with `var __getOwnPropNames = Object.getOwnPropertyNames;` and an object literal whose method is named by a string key, so those were needed by all seven packages.

The user's instruction for this round of work was "we don't care about timing for any of this work, only once significantly bigger packages start working". The design turned that into its first principle:

> **V8's object model, minus what exists only for speed.** Maps, descriptor arrays, transitions, in-object and out-of-object fields, dictionary mode, elements kinds and the hole are V8's, because CTK-JS-007's inline caches and the later optimizing tier are designed against them. Field representations (Smi/Double/HeapObject), unboxed double fields, slack tracking, descriptor-array sharing, the enum cache, the descriptor lookup cache and Smi/double elements kinds are left out; each can be added later without changing the object header.

The reasoning deserves a moment. A simpler engine could keep every object in dictionary mode forever; CTK-JS-003 did. The object model is built in V8's shape now, before anyone measures it, because the next tickets consume its structure, not its speed. An inline cache (CTK-JS-007) stores a map and a field index and checks `o.map == cached` before loading at a fixed offset; that only works if objects built alike share a map and keep their fields at fixed offsets. Building the structure first and the optimizations later means the optimizations change no layout.

The second principle is that **every property operation has one generic path**, written from the specification's abstract operations (OrdinaryGet, OrdinarySet, OrdinaryDefineOwnProperty, OrdinaryDelete, OrdinaryHasProperty, OrdinaryOwnPropertyKeys), with the representations as cases inside it. Compiled code calls the generic path; inline caches will later add fast paths in front of it. The third is that **the library is rtq**, not JavaScript compiled by this pipeline (section 7.1). The fourth is that **node is the reference**: every program's output is compared with what node 22.23.5 printed.

The build went in five phases (design §8): A, maps and fast properties; B, accessors, functions and `construct`; C, elements and arrays; D, keys, `for-in` and literals; E, the library and the inspector. The design was then changed eighteen times while building, each change written into its §13 before the code. Section 12 of this report lists them.

## 3. Maps

### 3.1 The Map object

The map grew from CTK-JS-003's five fields to eleven. Its declaration in `runtime/base.rtq`:

```text
class Map extends HeapObject {
  instanceType: int32; instanceSize: int32; bitField: int32; bitField2: int32; prototype: Object;
  ownDescriptors: int32; numberOfFields: int32; descriptors: FixedArray; transitions: Object; backPointer: Object;
  prototypeInfo: Object;
}
```

| Offset | Field | Meaning |
|---|---|---|
| 0 | map | the meta map |
| 8 | `instanceType` | the class, numbered by the rtq checker |
| 12 | `instanceSize` | bytes, in-object slots included |
| 16 | `bitField` | bit 0 callable, 1 constructor, 2 dictionary map, 3 extensible, 4 prototype map, 5 deprecated |
| 20 | `bitField2` | bits 0–3 the elements kind; bits 8–15 the number of in-object slots |
| 24 | `prototype` | a receiver or `null` |
| 32 | `ownDescriptors` | how many entries of `descriptors` belong to this map |
| 36 | `numberOfFields` | how many of them are fields: the index the next field gets |
| 40 | `descriptors` | a `DescriptorArray`, or the empty fixed array |
| 48 | `transitions` | `undefined` or a `TransitionArray` |
| 56 | `backPointer` | the map this one was reached from, or `undefined` |
| 64 | `prototypeInfo` | a `PrototypeInfo` (prototype maps only), or `undefined` |

The map is 72 bytes. Two fields differ from the design. `unusedFields` became `numberOfFields` (§13.3): the map records the next field's index, and whether the property array must grow is decided per object from its length, because two objects with one map may have property arrays of different lengths after a delete rolled one back. The single-transition encoding (a `Map` stored directly in `transitions`) became a `TransitionArray` or nothing (§13.4): the direct encoding saves memory and nothing else.

### 3.2 Descriptors and their details

A `DescriptorArray` is a `FixedArray`: slot 0 the count, then a (key, details, value) triple per descriptor. The details are a Smi:

```text
bits 0-2   attributes: 1 read-only, 2 not enumerable, 4 not configurable
bit  3     kind: 0 data, 1 accessor
bit  4     location: 0 field (the value is in the object), 1 descriptor (the value is the descriptor's own: an AccessorInfo)
bits 8-23  the field index
```

Lookup is a linear scan of the first `ownDescriptors` entries, comparing keys by pointer, which is correct because every key is an internalized string:

```text
builtin DescriptorLookup(m: Map, key: Object): int32 {
  const d: FixedArray = m.descriptors;
  const n: int32 = m.ownDescriptors;
  let i: int32 = 0;
  while (i < n) {
    if (d.objects[1 + 3 * i] == key) {
      return i;
    }
    i = i + 1;
  }
  return -1;
}
```

Each map has its own descriptor array. V8 shares one array along a transition chain, with ownership rules for which map may append to it; that is a memory optimization, and principle 1 leaves it out.

### 3.3 Where a field lives

The design first placed in-object field `f` at offset `24 + 8f`, directly after the JSObject header (`map`, `properties`, `elements`). The collector changed that (§13.2). PR #49's generated visitor for a JSObject visits every word from the *class's* size up to the *map's* `instanceSize`, so a subclass such as `JSRegExp` (which has its own `data`, `source` and `flags` fields at 24, 32, 40) must keep its in-object slots after its fields. The formula became V8's own `GetInObjectPropertyOffset`:

```text
macro InObjectOffset(m: Map, f: int32): int32 {
  return m.instanceSize - (InObjectProperties(m) - f) * TaggedSize();
}
```

A field index at or past the in-object count is slot `f - n` of the object's `PropertyArray`, which grows three slots at a time (V8's `kFieldsAdded`). rtq's `new` allocates a class's declared size, which knows nothing of in-object slots, so an object of a map with slots is made by an extern macro that allocates the map's size and fills every word after the map with Smi zero, a value the collector can visit safely:

```text
AllocateFromMap: (rt, [map]) => {
  const size = rt.loadInt32Field(map, fieldOffset('Map', 'instanceSize', rt.tagging));
  const at = rt.allocate(size);
  rt.store({ addr: at, offset: 0 }, rt.module.tagged, map);
  rt.fillWords(b['i32.add'](at, rt.int32(rt.tagging.fieldSize)), b['i32.add'](at, size), rt.taggedConst(0));
  return rt.tagPointer(at);
},
```

Every field holds a tagged value. A double stored in a field is a HeapNumber, and storing a new double stores a new HeapNumber, so a HeapNumber is never mutated. V8 stores unboxed doubles in fields with a "Double" representation and migrates maps when a field's representation widens; that machinery exists for the optimizing tier and is left out.

### 3.4 Transitions and back pointers

Adding a property to a fast-mode object looks for a transition from its map by the key and the attributes. If there is one, the object takes the target map; if not, `CopyAddField` makes a map with the descriptors copied plus the new one, the next field index, the back pointer set to the old map, and records the transition:

```text
builtin CopyAddField(m: Map, key: String, attrs: int32): Map {
  const f: int32 = m.numberOfFields;
  const d: FixedArray = CopyDescriptorsAppend(m.descriptors, m.ownDescriptors, key, FieldDetails(attrs, f), TheHoleConstant());
  if (MapIsPrototypeMap(m)) {
    return new Map{… ownDescriptors: m.ownDescriptors + 1, numberOfFields: f + 1, descriptors: d,
                   transitions: UndefinedConstant(), backPointer: UndefinedConstant(), prototypeInfo: m.prototypeInfo};
  }
  const r: Map = new Map{… ownDescriptors: m.ownDescriptors + 1, numberOfFields: f + 1, descriptors: d,
                         transitions: UndefinedConstant(), backPointer: m, prototypeInfo: UndefinedConstant()};
  AddTransition(m, key, attrs, r);
  return r;
}
```

(The `…` elides the fields copied unchanged from `m`.) A prototype map is not shared, so its successor is a prototype map too and no transition is recorded: the object keeps its `PrototypeInfo`. The transition from the first object built a given way is reused by every later one, which is the whole mechanism of sharing.

### 3.5 A real map tree

`corpus/maps.js` builds objects in several orders and prints node's `%HaveSameMap` for pairs where V8's rules and this runtime's agree:

```js
function P(x, y) { this.x = x; this.y = y; }
const a = {}; a.x = 1; a.y = 2;
const b = {}; b.x = 3; b.y = 4;
const c = {}; c.y = 1; c.x = 2;
const e = {}; e.x = 1;
const f = {}; f.x = 1; f.y = 2; delete f.x;
const g = {}; g.x = 'string'; g.y = {};
const p1 = new P(1, 2);
const p2 = new P('a', 'b');
const h = {}; h.x = 1; h.y = 2; h.z = 3;
const i = {}; i.x = 1; i.y = 2; i.w = 3;
```

Compiled whole and run on WebAssembly it prints node's output (`npm run js -- run corpus/maps.listing --whole --engine wasm --check`):

```text
same order true
other order false
delete first false
other values true
constructor true
constructor vs literal false
branch false
prefix false
packed arrays true
same output as node
```

To see the maps behind those answers, a scratch probe for this report (`mapchain.ts`, run on the PR's head without changing the repository) compiles `maps.js` whole, runs it on WebAssembly, and then walks the module's memory: every word equal to the meta map's address starts a `Map`, whose descriptors, back pointer and transitions it prints, and every object whose map word points to one of those maps is printed with its in-object slots. The relevant part of its output, unedited:

```text
JSObject map @17872 (image ObjectFunctionMap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 0 numberOfFields 0 []
    backPointer undefined  transitions ["x" -> @1179768; "y" -> @1180224; "constructor" -> @1181192]
JSObject map @1179768 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 1 numberOfFields 1 ["x"{attrs 0, field 0}]
    backPointer @17872  transitions ["y" -> @1179952]
JSObject map @1179952 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 2 numberOfFields 2 ["x"{attrs 0, field 0}, "y"{attrs 0, field 1}]
    backPointer @1179768  transitions ["z" -> @1182032; "w" -> @1182296]
JSObject map @1180224 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 1 numberOfFields 1 ["y"{attrs 0, field 0}]
    backPointer @17872  transitions ["x" -> @1180432]
JSObject map @1180432 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 2 numberOfFields 2 ["y"{attrs 0, field 0}, "x"{attrs 0, field 1}]
    backPointer @1180224  transitions []
JSObject map @1180904 (heap) size 56 inobject 4 kind 1 bits 12 proto ObjectPrototype
    ownDescriptors 0 numberOfFields 0 []
    backPointer undefined  transitions []
JSObject map @1181192 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 1 numberOfFields 1 ["constructor"{attrs 2, field 0}]
    backPointer @17872  transitions []
JSObject map @1181352 (heap) size 56 inobject 4 kind 1 bits 8 proto @1181088
    ownDescriptors 0 numberOfFields 0 []
    backPointer undefined  transitions ["x" -> @1181528]
JSObject map @1181528 (heap) size 56 inobject 4 kind 1 bits 8 proto @1181088
    ownDescriptors 1 numberOfFields 1 ["x"{attrs 0, field 0}]
    backPointer @1181352  transitions ["y" -> @1181712]
JSObject map @1181712 (heap) size 56 inobject 4 kind 1 bits 8 proto @1181088
    ownDescriptors 2 numberOfFields 2 ["x"{attrs 0, field 0}, "y"{attrs 0, field 1}]
    backPointer @1181528  transitions []
JSObject map @1182032 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 3 numberOfFields 3 ["x"{attrs 0, field 0}, "y"{attrs 0, field 1}, "z"{attrs 0, field 2}]
    backPointer @1179952  transitions []
JSObject map @1182296 (heap) size 56 inobject 4 kind 1 bits 8 proto ObjectPrototype
    ownDescriptors 3 numberOfFields 3 ["x"{attrs 0, field 0}, "y"{attrs 0, field 1}, "w"{attrs 0, field 2}]
    backPointer @1179952  transitions []
---- plain objects in the heap
object @1179664 map @1179952 … in-object [Smi 1, Smi 2, Smi 0, Smi 0]
object @1180064 map @1179952 … in-object [Smi 3, Smi 4, Smi 0, Smi 0]
object @1180120 map @1180432 … in-object [Smi 1, Smi 2, Smi 0, Smi 0]
object @1180544 map @1179768 … in-object [Smi 1, Smi 0, Smi 0, Smi 0]
object @1180600 map @1180904 properties @1180656 … in-object [Smi 0, Smi 0, Smi 0, Smi 0]
object @1180976 map @1179952 … in-object ["string", JSObject@1181032, Smi 0, Smi 0]
object @1181088 map @1181192 … in-object [JSFunction@1179608, Smi 0, Smi 0, Smi 0]
object @1181424 map @1181712 … in-object [Smi 1, Smi 2, Smi 0, Smi 0]
object @1181824 map @1181712 … in-object ["a", "b", Smi 0, Smi 0]
object @1181880 map @1182032 … in-object [Smi 1, Smi 2, Smi 3, Smi 0]
object @1182144 map @1182296 … in-object [Smi 1, Smi 2, Smi 3, Smi 0]
```

(In the object lines, `…` replaces the `properties empty_fixed_array elements empty_fixed_array` columns, identical on every line but `f`'s.) Matching the objects to the program's variables by their values gives this tree:

```mermaid
flowchart LR
  R["ObjectFunctionMap @17872<br/>(image) the map of {}<br/>4 in-object slots"] -- "x" --> M1["@1179768<br/>[x]<br/>e"]
  M1 -- "y" --> M2["@1179952<br/>[x, y]<br/>a, b, g"]
  M2 -- "z" --> M3["@1182032<br/>[x, y, z]<br/>h"]
  M2 -- "w" --> M4["@1182296<br/>[x, y, w]<br/>i"]
  R -- "y" --> N1["@1180224<br/>[y]"]
  N1 -- "x" --> N2["@1180432<br/>[y, x]<br/>c"]
  R -- "constructor" --> PP["@1181192<br/>[constructor]<br/>P.prototype"]
  IM["P's initial map @1181352<br/>proto P.prototype<br/>(a root: no back pointer)"] -- "x" --> Q1["@1181528<br/>[x]"]
  Q1 -- "y" --> Q2["@1181712<br/>[x, y]<br/>p1, p2"]
  D["@1180904<br/>dictionary map<br/>f"]
  style R fill:#fde68a
  style IM fill:#fde68a
  style D fill:#fecaca
```

Each line of the program's output can be read off the tree:

- **same order true**: `a` and `b` both went `{}` → `x` → `y` and sit at @1179952.
- **other order false**: `c` went `{}` → `y` → `x`; its map @1180432 has the same keys in the other order, and its in-object slots `[Smi 1, Smi 2]` mean field 0 (`y`) is 1 and field 1 (`x`) is 2.
- **delete first false**: deleting `x`, which is not the last property added, sent `f` to dictionary mode: map @1180904 has bits 12 (dictionary and extensible), no descriptors, and `f`'s `properties` points to a NameDictionary at @1180656.
- **other values true**: `g` holds a string and an object in the same two fields as `a`'s integers. With every field tagged, a value's type never changes a map here. node prints `true` for this pair too, but in V8 whether objects with values of different types share a map depends on its field representations, which this runtime leaves out; that is why the design's open question 1 keeps only pairs where both engines' rules agree.
- **constructor true** and **constructor vs literal false**: `new P` allocates with P's *initial map* @1181352, a root map whose prototype is `P.prototype` (@1181088). It has 4 in-object slots: the compiler counted `expectedProperties = 2` distinct `this.x =` stores in P's bytecode, and `InitialMap` takes at least 4 and at most 32.
- **branch false** and **prefix false**: `h` and `i` share the prefix map @1179952 and then branch; `@1179952` has two transitions.

Two more facts are visible in the dump. `P.prototype`, created on the first read of `P.prototype` (the `FunctionPrototype` native accessor), is a plain `{}` object with one non-enumerable field, `constructor` (`attrs 2`). And the root of the tree, `ObjectFunctionMap`, is at 17872, inside the image, while every map it transitions to is in the heap at about 1.18 MB. An image object that points into the heap is exactly what PR #49's card table and write barrier exist for; section 11 returns to this.

### 3.6 Normalization and the delete that goes back

An object goes to dictionary mode when a property other than the last added is deleted, when it would get more than 128 out-of-object fields, when it is given an accessor pair (§13.5), when it is frozen, sealed or made non-extensible (§13.9), or when `Object.create(null)` makes it. `NormalizeProperties` copies each descriptor into a new NameDictionary in descriptor order, so that the dictionary's enumeration indices keep insertion order, and gives the object a fresh dictionary map with the same prototype and elements kind. The in-object slots are zeroed, because nothing reads them afterwards.

Deleting the *last* property added is cheaper: the object returns to its map's back pointer, as V8's rule says.

```text
if (e == m.ownDescriptors - 1 && DetailsIsField(details) && Is<Map>(back) && UnsafeCast<Map>(back).numberOfFields == m.numberOfFields - 1) {
  StoreField(o, DetailsFieldIndex(details), UndefinedConstant());
  o.map = UnsafeCast<Map>(back);
  return TrueConstant();
}
NormalizeProperties(o);
```

This is the one pair `maps.js` leaves out (§13.14). node 22.23.5 does not apply the rule here. A scratch program for this report, captured under node 22.23.5:

```js
'use strict';
const f = {}; f.x = 1; f.y = 2; delete f.y;
const e = {}; e.x = 1;
console.log('delete last', %HaveSameMap(f, e));
```

```text
$ npm run js -- run dellast.listing --whole --engine wasm --check
delete last true
DIFFERENT from node, which printed:
delete last false
```

Map identity is not observable by JavaScript itself, so the difference changes no program's behaviour; it is a difference in which objects share a map, recorded as an open question.

### 3.7 Prototype maps and `Object.create`

When an object becomes another object's prototype through `Object.create(proto)`, `MakePrototypeMap` gives it a copy of its map with bit 4 set, so that later additions to the prototype do not extend the transition tree that ordinary objects share. The copy can carry a `PrototypeInfo`, whose `objectCreateMap` caches the root map of the objects `Object.create(proto)` makes, so that they share maps too. Its `validityCell` is reserved for CTK-JS-007, whose prototype-chain inline caches will be invalidated through it.

### 3.8 Why the roots stopped holding mutable maps

§13.1 is a consequence of the collector. PR #49's card table covers only the image, `[allocationStart, image end)`; the roots region below 4096 must never point into the heap. A map that may gain a transition or a PrototypeInfo at run time can therefore never be a root. The `{}` map, the array maps, the closures' function map and every built-in object's own map became image objects; the roots keep only maps that never change (the strings', `FixedArray` and its subclasses', the dictionary maps `ObjectMap` and `NullPrototypeObjectMap`, the built-in functions' `BuiltinFunctionMap`). With the map at 72 bytes, the roots no longer fit below 2048, so the host space moved to 4096 and the image to 8192. `MakePrototypeMap` checks `IsRootMap` and leaves a root map alone.

## 4. Finding a property

### 4.1 One lookup for both modes

Every named operation starts with the same two steps: a key that is an array index goes to the elements (section 5), and otherwise `LookupOwn` returns a descriptor number (fast mode) or a dictionary entry (dictionary mode), or −1:

```text
builtin LookupOwn(o: JSReceiver, key: String): int32 {
  const m: Map = o.map;
  if (MapIsDictionary(m)) {
    return DictionaryFind(o.properties, key);
  }
  return DescriptorLookup(m, key);
}
```

`OwnDetails`, `OwnRawValue` and `SetOwnRawValue` take that number and hide the representation: a fast-mode field is read with `LoadField` (in-object or property array), a dictionary value from its entry. `GetProperty`, the OrdinaryGet that compiled code calls for `o.key`, is then a loop over the prototype chain:

```text
while (true) {
  const o: JSReceiver = UnsafeCast<JSReceiver>(holder);
  const e: int32 = LookupOwn(o, key);
  if (e >= 0) {
    return PropertyValue(o, e, receiver);
  }
  holder = PrototypeOf(o);
  if (holder == NullConstant()) {
    return UndefinedConstant();
  }
}
```

`PropertyValue` returns a data property's value, or calls a getter with the *original receiver*, not the holder. Before the loop, a string receiver answers `length` itself and continues at `String.prototype`, and a number or boolean continues at its prototype; `undefined` and `null` throw V8's text, `Cannot read properties of undefined (reading 'x')`.

### 4.2 Native accessors

Five properties are computed rather than stored, each an `AccessorInfo` id dispatched in `NativeAccessorGet` and `NativeAccessorSet`:

| Id | Accessor | On | Getter | Setter |
|---|---|---|---|---|
| 0 | `FunctionName` | the function map | `shared.name` | read-only |
| 1 | `FunctionLength` | the function map | `shared.formalParameterCount` | read-only |
| 2 | `FunctionPrototype` | the function map | `FunctionPrototypeGet`: made on first read | stores `prototypeOrInitialMap` |
| 3 | `ArrayLength` | the array maps | `a.length` | `ArraySetLength` |
| 4 | `StringWrapperLength` | the String wrapper map | the wrapped string's length | read-only |

They replace CTK-JS-003's hard-wired `length` and `name` case in `GetOwnProperty`. The probe shows the closures' map in the image with its three descriptors, each with location "descriptor" (bit 4) and no field:

```text
JSFunction map @17944 (image FunctionMap) size 56 inobject 0 kind 1 bits 11 proto FunctionPrototype
    ownDescriptors 3 numberOfFields 0 ["length"{attrs 3, descriptor}, "name"{attrs 3, descriptor}, "prototype"{attrs 6, descriptor}]
```

`bits 11` is callable, constructor and extensible; `attrs 3` is read-only and not enumerable (configurable, as the specification says for `length` and `name`); `attrs 6` is not enumerable and not configurable (writable, as for `prototype`). An AccessorInfo shows to JavaScript as a data property whose value is read through its getter, as V8 shows its own.

### 4.3 Accessor pairs live in dictionary mode

A getter defined in a literal (`get x() {}`), by `Object.defineProperty` or by `Object.defineProperties` normalizes a fast-mode object first (§13.5). Descriptors of fast maps hold only fields and the image's native accessors. V8 keeps AccessorPairs in descriptors and has accessor transitions for them; those exist so that inline caches can call a known getter, which is speed. The cost here is that acorn's `Parser.prototype`, whose getters acorn installs with `Object.defineProperties`, is a dictionary. The built-in prototypes stay in dictionary mode as CTK-JS-003 built them (§13.6); V8 makes them fast after bootstrapping, which is unobservable.

### 4.4 Assignment along the chain

`SetProperty` (OrdinarySet) first looks for an own property. A read-only data property refuses; so does a native accessor whose entry is read-only, before its setter runs (the case §13.18 added for a read-only array `length`). A writable own data property is updated in place. Otherwise the chain is walked: a read-only property on a prototype refuses the assignment, an AccessorPair on a prototype has its setter called with the original receiver, and anything else breaks the walk. Only then is a new own property added, through a transition, if the object is extensible. A refusal is a TypeError in strict code with V8's text and nothing in sloppy code:

```text
macro FailReadOnly(key: String, o: Object): void
// "Cannot assign to read only property 'k' of object '#<Object>'" ('[object Array]' for an array)
```

Section 13's first review finding is the elements path missing exactly this walk.

### 4.5 Construction

`Construct(callee, newTarget, …)` throws `x is not a constructor` unless the map's constructor bit is set. A built-in constructor allocates for itself. A compiled function gets its receiver from `newTarget`'s initial map, is called with it, and returns the receiver unless it returned an object, which is the rule of `[[Construct]]` for ordinary functions:

```text
const receiver: JSObject = AllocateJSObjectFromMap(InitialMap(nt));
const r: Object = CallCode(f.code, f, receiver, newTarget, argc, argv);
if (Is<JSReceiver>(r)) {
  return r;
}
return receiver;
```

## 5. Elements

### 5.1 The three kinds

Integer-indexed properties are kept apart from named ones, on every JSObject (`o[7] = 'seven'` is an element, and the inspector prints `{ '7': 'seven' }`):

| Kind | Store | Meaning |
|---|---|---|
| packed (0) | `FixedArray` | indices 0 to length − 1 all present |
| holey (1) | `FixedArray` with `the_hole` | some indices absent; a hole reads through the prototype chain |
| dictionary (2) | `NumberDictionary` | sparse, or elements with attributes or accessors |

Transitions between kinds go only toward the more general kind, packed to holey to dictionary, each a map transition under the key Smi(kind) with details −1 (§13.4). The image holds the three array maps already linked. From the probe:

```text
JSArray map @18192 (image PackedArrayMap) size 32 inobject 0 kind 0 bits 8 proto ArrayPrototype
    ownDescriptors 1 numberOfFields 0 ["length"{attrs 6, descriptor}]
    backPointer undefined  transitions [Smi 1 -> @18328; Smi 2 -> @18448]
JSArray map @18328 (image HoleyArrayMap) size 32 inobject 0 kind 1 bits 8 proto ArrayPrototype
    ownDescriptors 1 numberOfFields 0 ["length"{attrs 6, descriptor}]
    backPointer @18192  transitions [Smi 2 -> @18448]
JSArray map @18448 (image DictionaryArrayMap) size 32 inobject 0 kind 2 bits 8 proto ArrayPrototype
    ownDescriptors 1 numberOfFields 0 ["length"{attrs 6, descriptor}]
    backPointer @18328  transitions []
```

An array's `length` is a field of `JSArray` at offset 24 and, to lookup, a native accessor that is writable, not enumerable and not configurable (`attrs 6`). V8's Smi and double kinds (six fast kinds in all) exist for unboxed speed and are left out; the four-bit kind field has room for them.

An integer index is an element when it is in [0, 2^31 − 2] and stored as a Smi (§13.8). An array index from 2^31 − 1 to 2^32 − 2 is stored as a named property and does not extend an array's `length`: a known difference from the specification, for indices no corpus program or ladder package uses.

### 5.2 Growth

A store at index `i` past the capacity grows the backing store to `n + n/2 + 16` with `n = i + 1`, unless the gap is 1,024 slots or more (V8's `kMaxGap`), in which case the elements become a dictionary:

```text
} else if (i - capacity < MaxGap() && i < MaxFastElements()) {
  const n: int32 = i + 1;
  const grown: FixedArray = new FixedArray{length: n + (n >> 1) + 16};
```

The design spells out why the rule is applied to `i + 1` and not to the old capacity: V8 applies `JSObject::NewElementsCapacity` to the length the store needs, so from `a = []`, `a[100] = 1` grows the capacity to 167, which holds index 100; growing from the old capacity of 0 would give 16 and store outside the backing store. A scratch program for this report checks the rule on real arrays:

```js
'use strict';
const a = []; a[100] = 1;
const b = [1, 2, 3]; b.push(4);
const c = [1, 2, 3]; delete c[1];
const d = []; d[5000] = 1;
const e = []; for (let i = 0; i < 20; i++) e.push(i);
console.log(a.length, b.length, c, d.length, e.length);
```

It prints node's output whole on WebAssembly (`101 4 [ 1, <1 empty item>, 3 ] 5001 20`, `same output as node`), and the probe reads the five arrays' maps and backing stores from memory:

```text
object @1179176 map @18328 [elements FixedArray of 167 slots] … field@24 Smi 101
object @1180600 map @18192 [elements FixedArray of 22 slots] … field@24 Smi 4
object @1180864 map @18328 [elements FixedArray of 3 slots] … field@24 Smi 3
object @1180896 map @18448 [elements FixedArray of 17 slots] … field@24 Smi 5001
object @1181080 map @18192 [elements FixedArray of 43 slots] … field@24 Smi 20
```

| Array | What happened | Map | Store |
|---|---|---|---|
| `a` | `a[100] = 1` on an empty array: n = 101, 101 + 50 + 16 | holey | 167 slots |
| `b` | a literal of exactly 3, then `push`: n = 4, 4 + 2 + 16 | packed | 22 slots |
| `c` | `delete c[1]` | holey | 3 slots, a hole at 1 |
| `d` | `d[5000] = 1`: a gap of 5,000 ≥ 1,024 | dictionary | a NumberDictionary (5 header slots + 4 entries × 3) |
| `e` | 20 pushes: 17 slots at the first, 43 at the 18th (n = 18: 18 + 9 + 16) | packed | 43 slots |

Array literals allocate their exact length; `new_array` and `[]` allocate none (the empty fixed array).

### 5.3 Element stores and the order of operations

`AddElement`, which every new element goes through, now begins with a comment that records what the collector taught the branch:

```text
builtin AddElement(o: JSObject, i: int32, v: Object): void {
  let length: int32 = 0;
  const isArray: bool = Is<JSArray>(o);
  if (isArray) {
    length = ArrayLengthInt(UnsafeCast<JSArray>(o));
    // holey first: the transition may allocate, and the array is valid then (§13.16)
    if (i > length) {
      TransitionElementsKind(o, HoleyElements());
    }
  }
```

A kind transition is a map lookup that may *allocate*: when the object's map has no transition for the new kind yet, `MapWithElementsKind` copies the map and adds a `TransitionArray`. Under the stress mode every allocation is a collection, and the collector verifies every object it copies with `VerifyObject`, one of whose rules is "no hole below the length of a packed array". If a builtin first stores the hole and then transitions, the collection inside the transition sees a packed array holding a hole. Section 11.3 shows the failure this produced.

### 5.4 Truncation

`ArraySetLength` is the `ArrayLength` accessor's setter. A shorter length deletes from the end; a longer one makes the array holey; a non-integer or a value past 2^32 − 1 throws `RangeError: Invalid array length`. Its handling of non-configurable and read-only cases is the subject of the second and third review findings (section 13).

## 6. Key order and for-in

### 6.1 One function for every key list

OrdinaryOwnPropertyKeys orders keys as integer indices ascending, then string keys in the order they were added (symbols, after them, come with CTK-JS-006). `OwnPropertyKeys(o, enumerableOnly)` implements it once, and `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `assign`, object spread, `for-in` and the inspector all call it:

- elements: a string wrapper's character indices, then a dictionary's keys sorted by index, or a fast store's present indices up to the length;
- named properties: a dictionary's entries sorted by enumeration index, or a fast map's descriptors in order.

A dictionary is a hash table, so its iteration order is not insertion order; `SortedDictionaryEntries` sorts the live entries by their enumeration index (from bit 8 of the details) or, for elements, by key. `corpus/order.js` is the test of the order of observable operations the design asked for (§7.3): getters that log their reads, passed to `Object.assign`, `Object.values`, `Array.prototype.map`, `join`, `sort`, `for-in` and spread. Some of its lines and the source lines that make them:

```js
Object.assign({}, logged('a', ['x', 'y']), logged('b', ['2', '1', 'z']));            // assign a.x a.y b.1 b.2 b.z
Object.values(logged('v', ['p', '10', 'q', '3']));                                   // values v.3 v.10 v.p v.q
console.log(Object.keys({ b: 1, 10: 1, a: 1, 2: 1, [-1]: 1, '01': 1 }).join(','));   // 2,10,b,a,-1,01
Array.prototype.map.call(arrayLike, (x, i) => { log.push('cb' + i); … });            // map get0 cb0 get1 cb1 get2 cb2
```

`b.1 b.2` before `b.z`: the keys `'2'` and `'1'` were added in that order but are integer indices, so they come first and ascending. `-1` and `'01'` are not canonical array indices, so they stay in insertion order among the strings. `get0 cb0 get1 cb1` shows `map` reading element *k* and calling the callback before reading element *k + 1*, as the specification's loop does. The whole program prints node's 21 lines on mid, WebAssembly and native code.

### 6.2 for-in

`ForInEnumerate(o)` builds the list `for-in` visits: the object's own enumerable string keys, then each prototype's, skipping a key any earlier object in the chain had, enumerable or not (a non-enumerable own property shadows an enumerable inherited one). `for-in` over `null` or `undefined` yields nothing; over a string, its indices. `ForInNext` returns the key only if the object still has it, so a key deleted during the loop is skipped:

```text
transitioning builtin ForInNext(o: Object, i: Object, keys: Object): Object {
  const k: Object = GetElement(keys, SmiUntag(UnsafeCast<Smi>(i)));
  if (HasProperty(Internalize(UnsafeCast<String>(k)), o) == TrueConstant()) {
    return k;
  }
  return UndefinedConstant();
}
```

`corpus/forin.js` prints `own=2 other=3 inherited=1  ac 3 0 0 0=h 1=i`: own keys before inherited ones; `b` deleted during the loop and skipped, `z` added during it and not visited; zero iterations for `null` and `undefined`; a string's indices. V8 keeps an *enum cache* on the map that skips the `HasProperty` test when the receiver's map is unchanged; that is speed, and left out.

## 7. The library

### 7.1 Why rtq and not self-hosted JavaScript

*Self-hosted* means library functions written in JavaScript and compiled by the same pipeline, as V8 once wrote its natives and as SpiderMonkey and JavaScriptCore still write parts of theirs. It is attractive for higher-order functions (`map` calls back into JavaScript on every element) and for algorithms node already has in JavaScript (`util.inspect`). The design (§6.1) chose rtq for all of it, for four reasons. A self-hosted `map` that calls `arr.push` or reads `Array.prototype` can be changed by a program that monkeypatches them, while rtq code calls only what it names. apps/js's only front end is node's bytecode, captured by running a program, so a self-hosted library would need the pinned node at build time for every library change. Calling JavaScript from rtq is cheap to provide: `Call(callable, receiver, args…)` is one macro over the uniform calling convention, so higher-order builtins are loops with a call in them, as in Torque. And V8 itself moved from self-hosted JavaScript to Torque and CSA for the first two reasons. The cost is the size of the port, largest for the inspector.

### 7.2 What was built

| File | Contents |
|---|---|
| `objectlib.rtq` | `Object()`, `keys`, `values`, `entries`, `assign`, `create`, `freeze`/`isFrozen`, `seal`/`isSealed`, `preventExtensions`/`isExtensible`, `getPrototypeOf`/`setPrototypeOf`, `getOwnPropertyNames`, `getOwnPropertyDescriptor`, `defineProperty`, `defineProperties`, `hasOwn`, `is`, `fromEntries`; `Function.prototype.apply` and `bind` (a `JSBoundFunction`) |
| `arrays.rtq` | `Array()`, `isArray`, `of`; `push`, `pop`, `shift`, `unshift`, `slice`, `splice`, `concat`, `join`, `toString`, `reverse`, `indexOf`, `lastIndexOf`, `includes`, `forEach`, `map`, `filter`, `reduce`, `reduceRight`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `fill`, `sort`, `flat`, `flatMap`, `at`; `String.prototype.split` with a string separator |
| `iterate.rtq` | array and string iterators, `GetIterator`, spread calls and `new`, `for-of`, without symbols (§13.12) |
| `keys.rtq` | `OwnPropertyKeys`, `for-in`, `CopyDataProperties`, `CloneObject`, object rest, rest parameters, unmapped `arguments` |
| `values.rtq` | `Construct`, bound functions, `ToObject` and the wrappers, `instanceof` |
| `date.rtq` | `new Date()`, `new Date(number)`, `Date.now()`, `valueOf`, `getTime`: the time value, no fields or time zones |
| `regexp-object.rtq` | RegExp objects on PR #48's engine (section 10) |
| `math.rtq` | `Math`, by a helper agent (section 9) |
| `inspect.rtq` | node 22.23.5's `util.inspect` (section 8) |

`sort` is a stable bottom-up merge sort: for any consistent comparator it gives the order V8's TimSort gives, in a quarter of the code; an inconsistent comparator gives an engine-specific order in node anyway. `Date.now()` added the only new host import of the ticket, WASI's `clock_time_get`, which all three WASI hosts already implement, and which a fourth runner did not (section 15).

Iteration over arrays and strings (§13.12) came forward from CTK-JS-006, because "every corpus program compiles whole" needed the ops `get_iterator`, `array_from`, `call_spread` and `construct_spread`. Without symbols, `GetIterator` is a type switch: an array, an arguments object, a string or its wrapper, and the two iterator kinds are iterable as `Symbol.iterator` would make them; anything else throws `… is not iterable`. CTK-JS-006 replaces the switch with the `Symbol.iterator` lookup.

On the compiler side, `whole.ts` lowers every op that was refused before, each to a runtime call: `new_array`, array and object literals (nested literals first, then each element or property defined in order), `clone_object`, `instance_of`, `to_object`, the five `for_in_*` ops, `rest_args`, `arguments_object`, `define_own_keyed` with `set_name`, spread calls, `get_iterator`, `array_from` and `regexp`. Literals are lowered to the stores the specification defines them by, not copied from a prebuilt boilerplate as V8 does: boilerplates would need the image builder to build maps by its own code, a second implementation of transitions.

## 8. The inspector, and why it must match node to the byte

### 8.1 The requirement

The repository's gates require *correct output, not identical output* of the compiler: generated assembly, Wasm and binaries may change freely. For a JavaScript engine, what "correct" means is fixed by the program: its standard output must be what node printed. Every corpus program has a `.stdout` recorded under node 22.23.5; `npm run js -- run … --check` and `whole.test.ts` compare a compiled program's output with it byte for byte, and the ladder compares a package's output with node's. When a program calls `console.log(obj)`, node prints `util.inspect(obj)`, so the bytes the test compares are the inspector's. A single misplaced space in a grouped array or a different quote character is a failing program.

That rules out a simpler formatter. `util.inspect` decides line breaks by measuring the entries (80 columns, `breakLength`), groups arrays of more than six short entries into aligned columns, chooses single, double or back quotes by the string's contents, prints `[Object]` past depth 2, numbers circular references, and prints class instances by the constructor name it finds through the prototype. The design's answer (§5.8) was a port "function by function" from node 22.23.5's `lib/internal/util/inspect.js`, which the agent extracted from the pinned node with `process.binding("natives")`. `inspect.rtq` follows node's own names: `FormatValue`, `FormatRaw`, `FormatPrimitive`, `StrEscape`, `GetConstructorName`, `GetPrefix`, `FormatProperty`, `FormatArray`, `FormatSpecialArray`, `GroupArrayElements`, `ReduceToSingleString`.

### 8.2 One function, side by side

node's `groupArrayElements` (node 22.23.5, as `process.binding('natives')` returns it) decides the number of columns:

```js
if (actualMax * 3 + ctx.indentationLvl < ctx.breakLength &&
    (totalLength / actualMax > 5 || maxLength <= 6)) {
  const approxCharHeights = 2.5;
  const averageBias = MathSqrt(actualMax - totalLength / output.length);
  const biasedMax = MathMax(actualMax - 3 - averageBias, 1);
  const columns = MathMin(
    MathRound(MathSqrt(approxCharHeights * biasedMax * outputLength) / biasedMax),
    MathFloor((ctx.breakLength - ctx.indentationLvl) / actualMax),
    ctx.compact * 4,
    15,
  );
```

The rtq port, with the default options folded in (`breakLength` 80, `compact` 3, so `compact * 4` is 12 and the cap of 15 never applies):

```text
if (actualMax * 3 + indentation < 80 && (ChangeInt32ToFloat64(totalLength) / ChangeInt32ToFloat64(actualMax) > 5.0 || maxLength <= 6)) {
  const averageBias: float64 = Float64Sqrt(ChangeInt32ToFloat64(actualMax) - ChangeInt32ToFloat64(totalLength) / ChangeInt32ToFloat64(ArrayLengthInt(output)));
  let biasedMax: float64 = ChangeInt32ToFloat64(actualMax) - 3.0 - averageBias;
  if (biasedMax < 1.0) {
    biasedMax = 1.0;
  }
  let columns: int32 = TruncateFloat64ToInt32(Float64Floor(Float64Sqrt(2.5 * biasedMax * ChangeInt32ToFloat64(outputLength)) / biasedMax + 0.5));
  const fit: int32 = TruncateFloat64ToInt32(Float64Floor(ChangeInt32ToFloat64(80 - indentation) / ChangeInt32ToFloat64(actualMax)));
  if (fit < columns) { columns = fit; }
  if (columns > 12) { columns = 12; }
```

The arithmetic is floating point on purpose, including JavaScript's `Math.round` written as `floor(x + 0.5)`. For `corpus/inspect.js`'s array of the first 30 squares, the entries are 4 of one digit, 6 of two and 20 of three: the sum of lengths is 76, `totalLength` (each plus 2) 136, `maxLength` 3, `actualMax` 5. Then `averageBias = √(5 − 136/30) = 0.683`, `biasedMax = 5 − 3 − 0.683 = 1.317`, and `√(2.5 × 1.317 × 30) / 1.317 = 7.55`, which rounds to 8; `⌊80 / 5⌋ = 16` and 12 do not bind. Eight columns, right-aligned because every entry is a number, is what node printed and the compiled program prints:

```text
[
    0,   1,   4,   9,  16,  25,  36,  49,
   64,  81, 100, 121, 144, 169, 196, 225,
  256, 289, 324, 361, 400, 441, 484, 529,
  576, 625, 676, 729, 784, 841
]
```

### 8.3 What the 60 values cover

`corpus/inspect.js` (§7.6) prints 60 values. Among its 91 lines of output: `-0`; `[ "it's" ]` and `` [ `both ' and "` ] `` (the quote choice); `[ '\x07bell' ]`; `{ a: { b: { c: [Object] } } }` (depth 2); `{ '7': 2, 'a-b': 1, _ok: 3, '$no': 4 }` (an element first, keys quoted unless they are identifiers, and `$no` quoted because node's identifier test excludes `$`); `[Object: null prototype] { x: 1 }`; `[ 1, <1 empty item>, 3 ]`; `[ 1, 2, label: 'x' ]`; an array of 105 entries ending `... 5 more items`; `[Function (anonymous)]` and `[Function: withProps] { p: 1 }`; `Point { x: 1, y: 2 }` and `Point {}` for `Object.create(Point.prototype)`; `[Number: -0]`; dates as ISO strings and `Invalid Date`; `/a\/b/m`; `{ g: [Getter], s: [Setter], gs: [Getter/Setter] }`; `<ref *1> { name: 'self', me: [Circular *1] }`; and a string over 80 columns split at its line breaks with `' +'`. The program printed node's output on its first run; under `--engine native --check` on this report's run, `same output as node`.

Two of the eighteen design changes are about what the inspector prints. An anonymous function first printed `[Function: console.log.Object.assign.a]` (§13.10): V8's bytecode listing prints a function's *debug name*, which for an anonymous function is the name its parser inferred from the context, while the function's `name` property is `''`. Whole compilation now treats a name of identifiers joined by dots as inferred and gives the function an empty name. A real name containing a dot (a computed key `['a.b']() {}`) would be misread; no corpus program or ladder package has one. And an error prints as `[Name: message]` (§13.11): node prints an error's stack, whose frames compiled code does not have.

## 9. Math, bit for bit

### 9.1 Why bit-exact

A program that prints `Math.cos(1)` prints the shortest decimal string that round-trips the double. A result one unit in the last place away prints a different string. So `Math` must compute exactly the double node computes, and the way to do that is to compute it the same way. A helper agent, on its own branch (`ctk-js-004/math`, diary `log/03-diary-math.md`), first established which code node 22.23.5 runs. V8's `ieee754.h` uses the C library's `sin` and `cos` only under `V8_USE_LIBM_TRIG_FUNCTIONS`, which node's gyp files never define, so every Math function in node 22.23.5 is V8 12.4's port of fdlibm in `src/base/ieee754.cc`, the same in the builtins and in TurboFan's reducers. One rtq port therefore matches every tier.

`runtime/math.rtq` ports `ieee754.cc` function by function: `__kernel_rem_pio2` with its large-argument path, `__ieee754_rem_pio2`, the sine, cosine and tangent kernels, `asin`, `acos`, `atan`, `atan2`, `exp`, `expm1`, `log`, `log1p`, `log2`, `log10`, `cbrt`, `sinh`, `cosh`, `tanh`, and also `acosh`, `asinh` and `atanh`, which node's `Math` has. The kernel of `sin`, beside fdlibm's constants and their hexadecimal words:

```text
macro KernelSin(x: float64, y: float64, iy: int32): float64 {
  const half: float64 = 5.00000000000000000000e-01;
  const S1: float64 = -1.66666666666666324348e-01; // 0xBFC55555, 0x55555549
  const S2: float64 = 8.33333333332248946124e-03;  // 0x3F811111, 0x1110F8A6
  …
  const ix: int32 = HighWord(x) & 0x7FFFFFFF;
  if (ix < 0x3E400000) {
    // |x| < 2^-27
    if (CInt(x) == 0) {
      return x;
    }
  }
  const z: float64 = x * x;
  const v: float64 = z * x;
  const r: float64 = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  if (iy == 0) {
    return x + v * (S1 + z * r);
  }
  return x - ((z * (half * y - v * r) - y) - v * S1);
}
```

rtq has no local arrays, so the reduction's arrays (`y[2]`, `tx[3]`, `f[20]`, `fq[20]`, `q[20]`, `iq[20]`) live in one 640-byte image `ByteArray`, `MathScratch`; the tables `two_over_pi[66]`, `npio2_hw[32]` and `PIo2[8]` are image objects checked against the fetched `ieee754.cc`. C's mixed signed and unsigned expressions needed care: `(lx | -lx) >> 31` on a `uint32` is `>>> 31`.

### 9.2 Even `Math.random`

V8's `Math.random` is xorshift128+ handing out a cache of 64 doubles from its end, seeded by MurmurHash3 of `--random-seed` when one is given. The port uses seed 42, so its sequence is node's under `--random-seed=42`. A scratch program for this report shows all of it, and one more thing:

```js
'use strict';
console.log(Math.pow(0.5, -2.5), Math.sin(1e22), Math.cos(1), Math.exp(1), Math.cbrt(27));
console.log(Math.random(), Math.random(), Math.random());
```

```text
node22 --random-seed=42:
5.65685424949238 -0.8522008497671888 0.5403023058681398 2.718281828459045 3
0.7939112874678715 0.5254990606499601 0.3518347850388237
node24 --random-seed=42:
5.656854249492381 -0.8522008497671888 0.5403023058681398 2.718281828459045 3
0.7939112874678715 0.5254990606499601 0.3518347850388237
compiled wasm:
5.65685424949238 -0.8522008497671888 0.5403023058681398 2.718281828459045 3
0.7939112874678715 0.5254990606499601 0.3518347850388237
compiled native:
(the same two lines)
compiled mid:
(the same two lines)
```

The laptop's node 24.18.0 computes `pow(0.5, -2.5)` one unit differently from node 22.23.5. The helper found the same difference (8 explicit cases, and the `pow` hash) when it compared the host node against its fixture, which is why the tests never take the host's `Math` as the oracle. `Math.sin(1e22)` exercises the large-argument reduction.

### 9.3 The fixture and the check that it can fail

The ticket script `scripts/02-math-against-node22.ts` generates the inputs, runs node 22.23.5 (each case through the builtin and through a function TurboFan optimized after 10^5 warm-up calls), runs the port on WebAssembly, and compares:

```text
$ node --conditions=ctk-source scripts/02-math-against-node22.ts 100000
node v22.23.5: 7801 explicit cases, 29 × 100000 generated inputs; the builtin and optimized code disagree on 0
explicit: 0 of 7801 differ
generated: 0 of 29 functions differ on 100000 inputs each
random: 0 of 256 differ from node 22 --random-seed=42
```

The explicit grid holds ±0, ±∞, NaN, subnormals, multiples of π, the thresholds of every fdlibm branch and their predecessors. The generated inputs are hashed inside the engine (FNV over the result bits, NaNs canonical), so 2.9 million native results cost 29 host calls. The fixture, `test/math-node22.ts` (89 KB), holds the explicit results, hashes at 100, 1,000 and 100,000 inputs, and the 256 random values. To show the comparison can fail, the helper changed one coefficient of `KernelSin` and one of `Float64Exp` and reran: `explicit: 183 of 7801 differ`, `DIFF cos(1): port 0.5403023053956892, node 22 0.5403023058681398`. On AArch64 the result stays the x86-64 one because the native backends do not fuse multiply-adds on floats (there is no `fmadd` in `packages/backend`), and mid's interpreter and WebAssembly have none.

## 10. RegExp objects on PR #48's engine

At first this branch had its own `runtime/regexp.rtq` with RegExp *objects* and no matching. PR #48 merged a regular-expression engine (a parser, a compiler to programs of Smis, a backtracking matcher) under the same file name. At the merge (§13.15) the engine kept the name and this branch's objects moved to `runtime/regexp-object.rtq`. A `JSRegExp`'s `data` is now the engine's `RegExpData`, compiled by `RegExpCompile(pattern, flags)` when the object is made, so a literal and `new RegExp` throw the engine's `SyntaxError` with V8's message for a bad pattern or bad flags. `exec` is RegExpBuiltinExec on the engine's `RegExpExecRaw`:

```text
transitioning builtin RegExpBuiltinExec(re: JSRegExp, s: String): Object {
  const data: RegExpData = UnsafeCast<RegExpData>(re.data);
  let last: int32 = LastIndexLength(GetProperty(re, "lastIndex"));
  const globalOrSticky: bool = (data.flags & 9) != 0;
  if (!globalOrSticky) {
    last = 0;
  }
  let m: Object = NullConstant();
  if (last <= s.length) {
    m = RegExpExecRaw(data, s, last);
  }
  if (m == NullConstant()) {
    if (globalOrSticky) {
      SetProperty(re, "lastIndex", SmiTag(0));
    }
    return NullConstant();
  }
  …
  const a: JSArray = ArrayFromFixedArray(el);
  DefineDataProperty(a, "index", raw.objects[0], 0);
  DefineDataProperty(a, "input", s, 0);
  DefineDataProperty(a, "groups", UndefinedConstant(), 0);
  return a;
}
```

`lastIndex` is the RegExp map's in-object field 0 (writable, not enumerable, not configurable), read with ToLength, used and written back only with the `g` (1) or `y` (8) flag. `test` is RegExpExec, which calls an own callable `exec` first. `corpus/regexps.js`, captured under node 22.23.5, covers captures with `index`, `input` and `groups`, `lastIndex` with `g` and `y`, a custom `exec`, five SyntaxError texts and `source`/`flags`/`toString`. It printed node's output on its first run and under the stress mode on WebAssembly and native code. Its fifth line:

```text
SyntaxError: Invalid regular expression: /a(b/: Unterminated group SyntaxError: Invalid flags supplied to RegExp constructor 'gg' …
```

With `exec` and `test` in place, two more ladder packages ran compiled: ms and picomatch (section 14). The string methods that take a regular expression (`replace`, `match`, `split`, `search`) remain CTK-JS-006's.

## 11. The collector over the object model

### 11.1 What had to change, and what did not

PR #49's collector reached this branch through a merge (9371132) of `ctk-js-005/collector`, which contained main's #47 and #48. Its design made most of the integration free. Sizes and visitors are generated from the rtq class declarations, so `DescriptorArray`, `TransitionArray`, `PropertyArray`, `AccessorPair`, `AccessorInfo`, `PrototypeInfo` and the JSObject subclasses were covered the moment they were declared, and a JSObject's in-object slots, from its class's size to its map's `instanceSize`, are visited as tagged words because `AllocateFromMap` fills them with Smi zero. The collector reads the memory layout from `LAYOUT`, so moving the host space to 4096 and the image to 8192 (§13.1) needed no change in it. `MathScratch` and `MathRandomState` are `ByteArray`s: untagged bytes the collector does not visit and that need no barrier.

Three things did change.

**The write barrier in `StoreTaggedField`.** rtq's lowering calls PR #49's `WriteBarrier` after every store of a tagged field into an existing object. The one tagged store it does not see is the extern macro that stores at an offset computed at run time, which the in-object fields need. Its binding now calls the barrier itself:

```text
StoreTaggedField: (rt, [o, offset, v]) => {
  const at = { addr: rt.b['i32.add'](rt.address(o), rt.b['i32.sub'](offset, rt.int32(1))), offset: 0 };
  rt.store(at, rt.module.tagged, v);
  // the one tagged store rtq's lowering does not see: the collector's write barrier (gc.ts)
  writeBarrier(rt, at);
  return undefined;
},
```

The map tree of section 3.5 is the case it guards: `ObjectFunctionMap` is an image object, and `AddTransition` stores a heap `TransitionArray` into its `transitions` field. Without the barrier marking the image card, the next collection would not know that the image points to that array, would not copy it, and the image would keep a pointer into abandoned from-space.

**`VerifyMap` and `VerifyObject` in rule 4.** The heap verifier's rule 4 checked `VerifyDictionary(r.properties)` on every receiver. A fast-mode object's `properties` is a `PropertyArray` or the empty fixed array, so the first stress run after the merge failed on every program that builds an object: `tests 96, pass 80, fail 4, skipped 12`, with `ctk-js: heap verifier: broken rule 4 at address 5374352` for closures.js and inspect.js on WebAssembly and native code. Rule 4 now dispatches by class:

```text
builtin VerifyInvariants(o: int32): void {
  typeswitch (ObjectAt(o)) {
    case (s: String): { … }
    case (m: Map): {
      if (!VerifyMap(m)) {
        VerifyFailed(4, o);
      }
    }
    case (x: JSObject): {
      if (!VerifyObject(x)) {
        VerifyFailed(4, o);
      }
    }
    case (r: JSReceiver): { … VerifyDictionary(r.properties) … }
```

`VerifyMap` checks that the descriptors are a `DescriptorArray` holding at least `ownDescriptors` entries keyed by internalized strings with Smi details, that every field index is below `numberOfFields` and every accessor value an `AccessorInfo` or `AccessorPair`, that the in-object slots fit in `instanceSize`, that `transitions` is `undefined` or a `TransitionArray` of triples whose third element is a `Map`, and that the back pointer is `undefined` or a `Map`. `VerifyObject` (design §7.1) checks that the map is not deprecated, the fast-mode field indices against the in-object slots plus the property array's length, a dictionary-mode object's dictionary, the elements against the kind (no hole below the length of a packed array; a `NumberDictionary` exactly when the kind says dictionary), and that no element is at or past an array's length. Neither allocates, because the verifier runs inside a collection.

**Test harnesses that collect.** `test/math-probes.ts` builds a module with a root stack, so it collects; it now sets `m.gc.image` and runs the root pass as `compileWhole` does.

### 11.2 The rule the stress mode imposed

With rule 4 checking objects, the stress mode (a collection at every allocation, the heap verified before and after) turns a precondition of the verifier into a rule for every builtin: *an object must be valid at every allocation*, because any allocation may be a collection that verifies it. A builtin that changes an object in two steps with an allocation between them leaves a half-changed object visible.

### 11.3 What the stress runs found

The PR description lists the bugs the stress mode found. The diary (step 7) records them in the order they appeared:

1. **The verifier's own rule**, above: rule 4 assumed CTK-JS-003's all-dictionary objects.
2. **A packed array literal held holes while its nested literals allocated.** fast-deep-equal's bundle under stress trapped: `ctk-js: heap verifier: broken rule 4 at address 1180176` / `wasm trap: unreachable`. A scratch script instantiated the stressed module, read the object at that address after the trap, and found a packed `JSArray` of length 3: the driver's `[1, 2, { b: 'x' }]`. `JSAllocateArrayLiteral` made a packed array of holes and stored the elements one by one; the nested literal `{ b: 'x' }` allocated while slot 2 was still a hole. A packed literal's slots now start as `undefined`:

   ```text
   builtin JSAllocateArrayLiteral(n: int32, holey: bool): Object {
     const a: JSArray = AllocateJSArray(n, n, holey);
     if (!holey) {
       // a packed literal's elements are undefined until stored, not holes: the array is a valid packed array while its
       // elements are made (a nested literal allocates, and a collection's heap verifier checks it then)
       …
         el.objects[i] = UndefinedConstant();
   ```

3. **Elements changed before their map.** After that fix `indexed.js` still broke rule 4, at address 1181000, in `d.pop()`. `DeleteElement` stored the hole and then transitioned the map to holey, and the transition allocated a map while the packed array held a hole. The same window existed in `AddElement` (an element past the length stored before the holey transition) and in `NormalizeElements` (dictionary elements installed before the map said so). Each now makes the map first and changes the object after, with no allocation between:

   ```text
   // the map first (it may allocate), then the elements and the map together: the object is valid at every allocation
   // (the collector's heap verifier checks it then, §13.16)
   let m: Map = o.map;
   if (MapElementsKind(m) < DictionaryElements()) {
     m = MapWithElementsKind(m, DictionaryElements());
   }
   o.elements = d;
   o.map = m;
   ```

To show the third bug is real and the fix is what removes it, this report's scratch copy of the PR's head had the two lines of `DeleteElement` swapped back (the hole stored, then the transition) and `indexed.js` run under stress:

```text
$ npm run js -- run corpus/indexed.listing --whole --engine wasm --check --gc-interval 1 --verify-heap
…
TypeError: Cannot assign to read only property 'length' of object '[object Array]' TypeError: Cannot assign to read only property 'length' of object '[object Array]' [ 1, 2 ] 2
ctk-js: heap verifier: broken rule 4 at address 1181000
wasm trap: unreachable
DIFFERENT from node, which printed:
…
```

The same address as the diary's, at the same statement: the program's tenth line is printed and the eleventh, `attempt(() => d.pop())`, traps. With the file restored, the same command ends `same output as node`.

The window is narrow in practice and wide under stress. Without the stress mode the transition allocates at most once per map (the transition is then recorded and reused), and a collection would have to fall on exactly that allocation; the verifier would then have to be on. A collector that only moves objects would not even notice the hole, because the hole is a valid tagged value. The bug's damage would come later, from a packed array that holds a hole: code that trusts the kind and skips the prototype-chain lookup for holes would read `the_hole` as a value.

### 11.4 The stress suite

`stress/js-gc` runs every corpus program that compiles whole and prints node's output, plus the ten mixed programs of CTK-JS-002, on WebAssembly and native code, each compiled with a collection at every allocation and the heap verified: 34 + 10 programs on 2 engines, **88 runs**, with 12 skipped (the six programs still waiting for library, on both engines). The gate runs it on x86-64 and AArch64. fast-deep-equal compiled under stress printed node's output once by hand (`true false false true true` / `same output as node` on Wasm and native); the ladder has no stress column yet.

## 12. Eighteen changes made while building

The design was written before the code; §13 records every place the code departed from it, each written before the code that implements it ("design first", the user's rule for mid-ticket design changes). The text they supersede is left as it was written.

| § | Change | Why |
|---|---|---|
| 13.1 | Roots immutable; mutable maps are image objects; image at 8192 | the card table covers only the image |
| 13.2 | In-object slots at the end; `AllocateFromMap`; `LoadTaggedField`/`StoreTaggedField` | the collector visits from the class size to `instanceSize`; subclasses keep their fields |
| 13.3 | `unusedFields` → `numberOfFields` | property-array growth decided per object |
| 13.4 | Transitions: a `TransitionArray` or nothing | the single-transition encoding is a memory optimization |
| 13.5 | Accessor pairs only in dictionary mode | accessor transitions exist for speed |
| 13.6 | Built-in objects stay dictionaries | making them fast is unobservable |
| 13.7 | Function maps with three native accessors | replaces a hard-wired case |
| 13.8 | Element indices are Smis up to 2^31 − 2 | a known difference for larger indices |
| 13.9 | Integrity levels are dictionary mode | V8's frozen/sealed transitions exist for speed |
| 13.10 | Inferred function names are empty | V8's listing prints debug names |
| 13.11 | Errors print as `[Name: message]` | no stack frames in compiled code |
| 13.12 | Array and string iteration here, without symbols | needed for every program to compile whole |
| 13.13 | The library's limits (Date, `split` with a RegExp, `%j`/`%o`/`%O` abort) | built as far as the corpus and census need |
| 13.14 | `maps.js` omits "delete the last property" | this runtime rolls back; node prints `false` |
| 13.15 | RegExp objects on CTK-JS-006's engine | PR #48 merged |
| 13.16 | The collector over the object model | PR #49 merged |
| 13.17 | Inherited elements consulted | review finding 1 |
| 13.18 | `length` against non-configurable elements and `writable: false` | review findings 2 and 3 |

Changes 13.17 and 13.18 reverse part of 13.8, which had said that "indexed accessors and read-only indexed properties on prototypes are not consulted by element stores (V8's 'no elements' protector assumes the same…)". The design doc marks the reversal: "The last sentence of §13.8 no longer holds."

## 13. The three review findings

Codex reviewed the PR when it was opened (at 8185cd8) and left three findings, all on the elements path, each a case where a builtin skipped a step of the specification's algorithm. The agent wrote one strict-mode corpus program for all three, `corpus/indexed.js`, checked node 22.23.5's output on it first, captured it, and then fixed the runtime (067f6b4). Before the fix, compiled whole on WebAssembly, the program printed (the diary, step 9):

```text
[] [ '0' ] 7 true
mine mine true
own true q
4 [] [ '3' ]
0 0 [] 0 true false false
true 0 [] []
true [] 0 true false false
2 true false false false false
…
uncaught TypeError: Cannot assign to read only property '0' of object
```

node printed:

```text
[ true, 7 ] [] inherited false
TypeError: Cannot assign to read only property '1' of object '#<Object>' p false
own true q
0 [ true, 7, 'array', 'x' ] []
TypeError: Cannot delete property '2' of [object Array] 3 [ 1, 2, 3 ] 3 true false false
TypeError 1 [ 'k' ] TypeError: Cannot delete property '0' of [object Array]
TypeError [ 1, 2 ] 2 false false false
2 false false false false false
…
```

### 13.1 Inherited elements before a new own element

**The finding** (on `elements.rtq` `SetElement`): when the receiver has no own element `i`, `SetElement` went directly to the extensibility check and `AddElement`, without looking at the prototype chain. `const p = { set 0(v) { … } }; const o = Object.create(p); o[0] = 7;` created an own element instead of calling the setter.

**The rule.** ECMA-262's OrdinarySetWithOwnDescriptor: when the object has no own property for the key, take its prototype and, if it is not null, return `parent.[[Set]](P, V, Receiver)` with the *original* receiver. Only at the end of the chain does the property become a new writable, enumerable, configurable data property of the receiver. Along the way a data property that is not writable makes the assignment return false (a TypeError in strict code), and an accessor calls its setter with the receiver. Integer keys are not exempt: the same algorithm runs for `"0"` as for `"x"`.

**The fix** is `SetInheritedElement`, called from `SetElement` before `AddElement`, the elements counterpart of the walk `SetProperty` already did for names:

```text
transitioning builtin SetInheritedElement(o: JSObject, i: int32, receiver: Object, value: Object): bool {
  let holder: Object = PrototypeOf(o);
  while (holder != NullConstant()) {
    const h: JSObject = UnsafeCast<JSObject>(holder);
    if (HasDictionaryElements(h)) {
      … an accessor element: SetThroughAccessor(…, receiver, …); return true
      … a read-only element: FailReadOnlyElement(i, receiver); return true
      … a writable data element: return false
    } else {
      … a present fast element: return false
      … a string wrapper's character: FailReadOnlyElement(i, receiver); return true
    }
    holder = PrototypeOf(h);
  }
  return false;
}
```

Indexed accessors and read-only elements can only exist in dictionary elements (attributes other than the defaults normalize), so a fast store is checked only for presence. V8 skips the walk with its "no elements" protector, a global flag that stays valid until a program defines an indexed property on a prototype; that is a speed-up, left out (§13.17). The cost is a few loads per prototype on every store that adds an element. After the fix, line 1 is `[ true, 7 ] [] inherited false`: the setter ran with `this === child`, and `child` has no own key.

### 13.2 A shorter length stops at a non-configurable element

**The finding** (on `ArraySetLength`): shrinking deleted every dictionary element at or past the new length, configurable or not. After `Object.defineProperty(a, '2', { value: 3, configurable: false })`, `a.length = 0` left `a` empty with length 0.

**The rule.** ECMA-262's ArraySetLength deletes the array-index properties at or past the new length "in descending numeric index order"; when a delete fails (a non-configurable element), it sets the length to that index plus one, makes the length read-only if that was requested, and returns false. An assignment that returns false is a TypeError in strict code; `Object.defineProperty` throws.

**The fix** scans the dictionary for the highest non-configurable index at or past the new length, raises the new length to just above it, deletes the rest, and returns that index so the caller can report the failure. The function's result encodes three outcomes: −1 for success, `ArrayLengthReadOnly()` (−2), or the index that stopped it:

```text
let stop: int32 = -1;
… for each Smi key `index` with index >= n, index > stop and DontDelete set: stop = index
if (stop >= 0) {
  n = stop + 1;
}
… delete every entry whose index >= n
a.length = SmiTag(n);
return stop;
```

`NativeAccessorSet` turns a stop into V8's text in strict code, `Cannot delete property '2' of [object Array]`. Fast elements are always configurable, so the scan runs only on dictionary elements. Line 5 is now node's: `TypeError: Cannot delete property '2' of [object Array] 3 [ 1, 2, 3 ] 3 true false false`.

### 13.3 A read-only length

**The finding** (on `objectlib.rtq`'s `defineProperty`): for `Object.defineProperty(a, 'length', { writable: false })`, the special case for an array's `length` set the value if one was given and returned success without applying `writable: false`. Later length assignments and stores past the end succeeded, and `getOwnPropertyDescriptor(a, 'length').writable` stayed true.

**The rules.** ArraySetLength makes the length non-writable after the deletions when the descriptor asks for it. Once it is non-writable, OrdinarySet refuses any assignment to `length` (the property is a non-writable data property, whatever the value), and the array exotic object's `[[DefineOwnProperty]]` for an index returns false "if index ≥ length and lengthDesc.[[Writable]] is false". So `push`, a store past the end and a definition past the end must all fail, and `pop`, which sets the length, must fail after deleting.

**The fix** (§13.18) keeps `length` the native accessor and records its writability in the property's attributes. An array whose length becomes read-only is normalized (attributes other than the defaults are dictionary mode, §13.9), and the `length` entry of its dictionary gets the read-only bit:

```text
// an array's length stays the native accessor: its value through ArraySetLength, then its writability (§13.18)
if (key == "length" && Is<JSArray>(o)) {
  const a: JSArray = UnsafeCast<JSArray>(o);
  let done: bool = true;
  if ((flags & 16) != 0) {
    done = ArraySetLength(a, value) == -1;
  }
  if (!writable && ArrayLengthWritable(a)) {
    MakeArrayLengthReadOnly(a);
  }
  return done;
}
```

`SetProperty` refuses a store to an own AccessorInfo whose entry is read-only before the setter runs (section 4.4), and `GrowsReadOnlyLength` refuses an element past a read-only length in `SetElement`, `DefineDataElement` and `DefineAccessorElement`. A fast array's length is always writable, so on the common path the check is one map-bit test (`MapIsDictionary`). Lines 8 to 14 now match node's, from `2 false false false false false` (the descriptor: value 2, not writable) to `TypeError: Cannot assign to read only property 'length' of object '[object Array]' [ 1, <1 empty item> ] 2` (`pop` deleted element 1, then failed to set the length).

### 13.4 The texts

A first run after the fixes still differed in one line: splice's delete printed `Cannot delete property '0' of object` where node prints `of [object Array]`. Failed assignments and deletes now name the object as V8 does, `'[object Array]'` for an array and `'#<Object>'` for any other object (`FailReadOnly`, `DeleteTargetText`). The interpreter (apps/js's ign interpreter, which runs the same program from the bytecode) had its own texts for these failures, and `indexed.js` failed there too; its strict assignment and delete are now the host's own strict operations, so their TypeErrors carry V8's texts (368f090).

The agent replied on each thread with the fix commit, the design section, what `indexed.js` covers, and the before and after lines. `indexed.js` prints node's output on mid, WebAssembly and native code, and under the stress mode.

## 14. Coverage and the package ladder

### 14.1 Coverage

The ticket's coverage script (`scripts/01-whole-coverage.ts`, copied from CTK-JS-003's) compiles every corpus program whole and counts functions compiled and refused, and which op refused them. At the branch's base (baa5b07, the diary step 1): `19 programs compile whole; functions compiled 195, refused 45`, `refused by: new_array 24, array_literal 4, to_object 4, argv 4, array_from 3, clone_object 2, regexp 2, instance_of 1, define_own_keyed 1`. At the PR's head, run for this report:

```text
arrays.js          compiled   5  refused   0
…
indexed.js         compiled  17  refused   0
inspect.js         compiled   3  refused   0
…
order.js           compiled  18  refused   0
regexps.js         compiled   4  refused   0
…
40 programs compile whole; functions compiled 294, refused 0
refused by:
```

| | programs compiling whole | functions compiled | refused |
|---|---|---|---|
| before (CTK-JS-003) | 19 | 195 | 45 |
| after the first cut (step 3, inspector commit) | 32 | 243 | 7 (`array_from` 3, `regexp` 2, `get_iterator` 1, `construct_spread` 1) |
| step 4 (38 programs in the corpus) | 38 | 273 | 0 |
| after (PR head, with `regexps.js` and `indexed.js`) | **40 of 40** | **294** | **0** |

Of the 40, 34 print node's output on every engine and are gated (`whole.test.ts` lists them; `stress/js-gc` runs them). The other six compile whole and run to an uncaught error, reported and not gated. Run for this report on WebAssembly:

| Program | Where it stops | Needs |
|---|---|---|
| boilerplates, exceptions, strings | `uncaught ReferenceError: JSON is not defined` | `JSON` (CTK-JS-006) |
| construct | `uncaught ReferenceError: Set is not defined` | `Set` |
| conversions | `uncaught ReferenceError: Symbol is not defined` | `Symbol`, a minimal `BigInt` |
| literals | `uncaught TypeError: undefined is not a function` | string methods with regular expressions (`replace`) |

### 14.2 The ladder: 3 of 7

The package ladder runs seven npm packages, bundled by esbuild with a driver, on the ign interpreter and compiled whole on mid, WebAssembly and native code. Before this PR the interpreter column passed all seven and no compiled column passed. At the end (gate r2965, both architectures): **interp 7; mid 3, wasm 3, native 3**.

This report ran the ladder offline on the PR's head (`npm run ladder -- --offline --work …`). Every rung translates every function (`ms 10/10`, `fast-deep-equal 6/6`, `cookie 13/13`, `semver 58/58`, `picomatch 36/36`, `acorn 130/130`, `react 65/65`), every interpreter column prints node's output, and the compiled columns end as follows (identical on mid, Wasm and native):

| Rung | Compiled on mid, Wasm, native | Where it stops |
|---|---|---|
| ms | `pass, node's output` (since RegExp `exec`/`test`) | — |
| fast-deep-equal | `pass, node's output` | — |
| picomatch | `pass, node's output` (since RegExp `exec`/`test`) | — |
| cookie | `fail, exit 0` | `uncaught ReferenceError: JSON is not defined` |
| semver | `fail, exit 134` | `ctk-js: abort: a feature this build does not support yet` |
| acorn | `fail, exit 0` | `uncaught TypeError: undefined is not a function` |
| react | `fail, exit 0` | `uncaught ReferenceError: Symbol is not defined` |

fast-deep-equal first passed compiled at step 3; ms and picomatch joined at step 10, once RegExp objects ran on the engine. semver's exit 134 is the runtime's own abort for a feature it does not support yet (the abort §13.13 describes for library calls left out, such as `split` with a RegExp separator), which ends in a deliberate `unreachable`; this report did not trace which call semver makes. The ladder suite `ladder/js` expects all seven on the interpreter and at least 3 per compiled engine, with the rest allowed as known failures until CTK-JS-006 and CTK-JS-011.

## 15. The gates

All gate runs were native only, as the repository's rules say; none measured the engine's time. `gate status` for the five runs, queried for this report, matches the diary.

### 15.1 The first milestone: r2681

The first gate run, r2628 (`test --base 71681a1`), found two things. A cast `UnsafeCast<JSArray>(TheHoleConstant())` in `ArrayIterate` aborted under `TK_CHECKS` (fixed in 6132a2d). And the ladder's compiled columns had never been judged at all: the gate server keeps the first record line of each item, and the ladder wrote its compiled records under the rung's item, so `ladder/js/mid` had "no record with key "mid" … the records have keys: interp". CTK-JS-003's compiled keys had never reached a verdict. The ladder now lists one gate item per compiled column, `<rung>/<engine>` (fff7b9f). The next run, r2667, then saw 36 compiled columns fail honestly (ms, cookie, semver, picomatch, acorn and react on both architectures), and `ladder/js` became `failuresAllowed` with minimums (b9e7822).

The apps/js test job had also grown from 400–640 s to 1,061–1,200 s, because every whole program ran on three engines in both modes. Under `TK_CHECKS` the whole-program tests now run on WebAssembly alone: the runtime's checks are compiled into the program, so one engine exercises them (6a71b44).

**r2681** (`checkpoint --base 71681a1`, b9e7822): PASS, 73 items, 37 run, 36 already proven; apps/js 340 tests in both modes on both architectures; `ladder/js` interp 7, mid, wasm and native 1 each (fast-deep-equal), six known failures each.

### 15.2 After the integration: r2918 and CI's four failures

After the collector merge, the RegExp objects and the review fixes, **r2918** (`test --base b50fa0a`, 7c957e0) failed `test/apps/js` on both architectures with `checks-off 326 (4 failed)` and no checks-on record. Everything else passed, and `ladder/js` already showed three compiled rungs per engine. GitHub Actions on 7c957e0 (run 48378383472) failed the same four tests:

```text
not ok 33 - coverage of the corpus: functions with an int32 version, with a generic version, refused
not ok 135 - indexed.js: interpreted from node's bytecode, it prints what node printed
not ok 178 - indexed.js: with its functions compiled (WebAssembly), it still prints what node printed
# FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
not ok 21 - test/whole.test.ts
  signal: 'SIGABRT'
```

| Failure | Cause | Fix (368f090) |
|---|---|---|
| coverage count | `[294, 70, 98]` against `[273, 70, 98]`: two new programs | the count |
| `indexed.js` interpreted | the interpreter's own failure texts (`… of object`) | the interpreter's strict assignment and delete are the host's own strict operations |
| `indexed.js` with its functions compiled | the same texts, on the interpreter's side of the boundary | the same |
| `whole.test.ts` | every compiled program kept in one map: the test process passed its 4 GB heap (3,990 MB after 463 s locally) | each program dropped after its last use; only three kept for the no-optimizer test |

After the fix, `whole.test.ts` alone peaked at 2,717,824 KB maximum resident set (`/usr/bin/time -v`), 36 of 36 passing.

### 15.3 The narrowed checkpoint: r2930, r2956, r2965

Mid-task the coordinator changed the final verdict for JavaScript PRs from `pr` to a *narrowed checkpoint*: plan with `npm run gate -- plan checkpoint --base origin/main`, then submit with `--suites` listing exactly the suites the plan reaches (AGENTS.md since PR #53). After merging main again (2b2d114, with #49, #51 and #53), the plan reached 24 suites, 232 items, no real-world C suite: the tests of apps/js and of every workspace it reaches, `ladder/js`, `bench-js` and `stress/js-gc` on both architectures.

**r2930** (d567f88): FAIL after 37.5 min. apps/js, the ladder and the stress suite passed. `bench-js` failed `ours-wasm` on all 13 kernels on both architectures, and `test/tools/bench-js` 4 of 5: PR #51's WebAssembly runner, `tools/bench-js/js/wasm-run.mjs`, supplied only `fd_write`, and a whole program now also imports `clock_time_get` for `Date`, so `new WebAssembly.Instance(…)` threw at instantiation. CI on d567f88 failed the same test (`js/fib ours-wasm: exit 1: … wasm-run.mjs:28 const instance = new WebAssembly.Instance(…, { wasi_snapshot_preview1: { fd_write } })`). The fix (8aac064) adds the import, the realtime clock from `Date.now` and the others from `hrtime`:

```js
function clock_time_get(id, _precision, time) {
  const ns = id === 0 ? BigInt(Date.now()) * 1000000n : process.hrtime.bigint();
  new DataView(memory.buffer).setBigUint64(time, ns, true);
  return 0;
}
```

r2930 also showed the apps/js job outgrowing its limit. The job database recorded j2942 on uu `stopped SIGTERM … stop_reason timeout` at 1,200 s, the 20-minute timeout every test suite had; its rerun j2955 took 1,050 s at a 7,282 MB peak, and the arm64 job 1,189 s. 3b9d3dd gave `TestSpec` a `timeout` (default 20) and sized three suites from r2930's jobs: apps/js `minutes: 19, timeout: 35`, `ladder/js` `minutes: 5.5, timeout: 15`, `stress/js-gc` `minutes: 10`.

**r2956** was submitted with those sizes. While it ran, the coordinator asked for apps/js's timeout to be 40 minutes with a one-line reason, because a job estimated at 19 minutes against a fixed 20 leaves no margin. 0b821ab set it ("365 tests, both modes in one job, measured about 19 minutes at 4 workers"). A suite's timeout is part of its definition, and so of its fingerprint, the hash the gate uses to decide whether an earlier result proves an item. The resubmission therefore could not reuse r2956's apps/js result: **r2965 superseded r2956** (`SUPERSEDED by r2965 after 10.5 min … 108 items run, 16 already proven, 108 not run`) and ran apps/js again.

**r2965** (0b821ab, tree dfe424dea6b5): `PASS after 22.6 min checkpoint ctk-js-004/objects … 15 items run, 111 already proven, 106 from jobs other requests had asked for`:

- `test/apps/js`: checks-off 365, checks-on 364 (1 skipped: the engine's mid test under checks), on x64 (j2966) and arm64 (j2967);
- `ladder/js`: interp 7; mid, wasm, native 3 each, 4 known failures each, on both;
- `bench-js`: 13 of 13 on every build, both architectures; `test/tools/bench-js` 5;
- `stress/js-gc`: checks-off 88 (12 skipped), on both;
- `tools/gate`'s tests and every reached workspace's tests.

The head, eb7e973, adds only the diary entry for that verdict. GitHub Actions passed on 8aac064, 3b9d3dd, 0b821ab and eb7e973.

## 16. The decision not to cache the lowered runtime

The integration brief asked the agent to cache the lowered runtime "if simple". Every whole program lowers the entire rtq runtime to mid again, and the apps/js suite compiles dozens of programs. The agent measured where a whole program's compile goes (diary step 10, a scratch profile with checks off): `compileWhole` takes 1.0–2.1 s (412–432 functions after dead-function removal), of which the runtime's lowering is a part; then, per engine, the clone of the IR, mid's optimizer and the backend, and the run itself, 10–20 s in all per program. The slowest tests of the suite were not `whole.test.ts`'s but `generic.test.ts`'s.

The decision, recorded in the diary and the PR, was **not to cache**, because it is not simple:

- the runtime's lowering writes into the program's own image: the strings and image objects it names are interned and allocated as it lowers, so their addresses are compiled into the lowered code and differ with what the program itself adds to the image;
- it bakes in the program's strict mode (`StrictMode()`), the collector's options (`VerifyHeapEnabled`, the stress interval) and the module's function-table indices;
- it marks values in side tables (`GC_ROOT`) keyed by value identity, which a copy would have to carry.

A cache would need a fixed image prefix for the runtime and a module copy that carries its side tables, and it would save at most the lowering's part of 1–2 s out of 10–20 s per program. The larger costs are mid's optimizer, run once per engine, and the backends. The test-time problem went to CTK-JS-010, which runs apps/js's tests per file, elastically.

## 17. What is left

- **The library of CTK-JS-006**: `JSON`, `Symbol` (and `Symbol.iterator` in place of `GetIterator`'s type switch), `Set` and `Map`, the string methods with regular expressions, a minimal `BigInt`. Six corpus programs and four ladder rungs wait on it.
- **The delete-last rollback** differs from node's `%HaveSameMap` (§13.14).
- **Literal recovery** fails on V8's natives syntax, which is why `maps.js` builds its arrays with `Array.of`.
- **`ObjectForMessage`** prints `'#<Object>'` for every non-array object, where V8 prints `'#<Ctor>'` for class instances.
- **Regex literals** compile their pattern at every evaluation; CTK-JS-006's design caches it per literal site. The engine refuses the `u`, `v` and `d` flags, so such a literal throws a SyntaxError when evaluated.
- **An assignment to an index on a primitive receiver** does not walk the prototype chain.
- **Mapped `arguments`** (sloppy functions with simple parameters): the elements kind is reserved; none of the ladder's run code needs it.
- **Date beyond the time value**: fields, parsing, time zones.
- **Indices from 2^31 − 1 to 2^32 − 2** are named properties (§13.8).
- **The ladder under stress**: fast-deep-equal was run under stress by hand once; the ladder has no stress column.

## 18. Observations for a reviewer

Reading the code and the ticket for this report turned up these points. None affects the correctness of what merged.

- The PR description says the design's "§13 lists 14 changes made while building"; on the merged tree §13 has 18 (13.15–13.18 were added during the integration). The rest of the description is current.
- The PR description lists "three bugs the stress mode found" as two bullets: the packed literal, and the ordering in `DeleteElement`, `AddElement` and `NormalizeElements`. The diary's first stress failure, rule 4 rejecting every fast-mode object, was a bug in the verifier's rule rather than in the object model; section 11.3 counts it as the first of three.
- `ArraySetLength`'s fast path for an unchanged length (`d == old`) returns success before checking writability. That is the specification's behaviour for `defineProperty` with the same value, and an assignment is refused earlier by `SetProperty`'s read-only check, so the order is correct; it is easy to misread as a missed check.
- Plain objects' maps carry the holey elements kind (`kind 1` in the probe), so a plain object's first element never causes a kind transition; arrays start packed.
- `ObjectFunctionMap` accumulates every transition any plain object takes from `{}`, including `"constructor"` for every function prototype created. With per-map descriptor arrays and linear `FindTransition` scans, a program with many object shapes grows that one `TransitionArray`; this is a speed concern for later, not a correctness one.

## 19. Key points

- A map is a description of layout shared by objects built the same way; transitions make the sharing automatic, because the first object built a given way records the path and every later one follows it.
- In-object fields sit at the end of the object, `instanceSize - 8 × (n - f)`, because a collector that visits the class's fields and then the slots needs subclasses to keep their own fields first.
- Every property operation is one generic path from the specification's algorithm, with fast mode, dictionary mode and elements as cases; the three review findings were each an elements case that skipped a step the named case already took.
- Elements grow to `n + n/2 + 16` from the length the store needs, become a dictionary past a gap of 1,024, and change kind only toward the general.
- An object must be valid at every allocation. A collector that runs and verifies at every allocation turns "make the map, then change the object" from a style into a correctness rule, and found three places that did it the other way round.
- Correctness for a JavaScript engine is node's output byte for byte, so the formatter is a port of node's inspector and `Math` a port of V8's fdlibm, checked against a fixture recorded under the pinned node rather than whatever node the host has.
- A suite's timeout is part of its fingerprint; changing it reruns the suite.

## Sources

- Pull request: `gh pr view 50 --repo go-go-golems/compiler-toolkit` (title, description, state MERGED at 2026-12-09T21:27:36Z, the gate comment on r2965); `gh api repos/go-go-golems/compiler-toolkit/pulls/50/comments` (the three Codex findings on `elements.rtq` and `objectlib.rtq`, and the replies); GitHub Actions runs 48378383472 (7c957e0, failure), 48387044242 (d567f88, failure), 48390752815, 48394965130, 48397029907, 48401730546 (success), via `gh run view` and `gh run view --log-failed`.
- Repository: merge commit 10e9f8e (parents 032d0b0, eb7e973); `git log 10e9f8e^1..10e9f8e^2` (28 commits, 4 merges); `git diff --stat 10e9f8e^1 10e9f8e` (69 files, +14,811 −331); commits fc53034, 62a1ad8, 7b60d49, c8447ec, 9371132, 45744ea, 5d1347c, 067f6b4, 7c957e0, 368f090, fff7b9f, b9e7822, 6a71b44, 6132a2d, 8aac064, 3b9d3dd, 0b821ab.
- Ticket `ttmp/2026/12/08/CTK-JS-004--apps-js-the-object-model-in-compiled-code-maps-properties-prototypes-elements-a-first-library/`: `design-doc/01-…` (§1–§12 and §13.1–13.18); `log/02-diary.md` steps 1–11 (the source of every failure, fix, job size and gate result attributed to the diary); `log/03-diary-math.md` steps 1–3 (the Math port, its fixture, the mutation check, the host-node comparison); `scripts/01-whole-coverage.ts`, `02-math-against-node22.ts`, `04-capture-corpus-program.ts`.
- Code at eb7e973: `apps/js/runtime/base.rtq`, `maps.rtq`, `objects.rtq`, `elements.rtq`, `keys.rtq`, `values.rtq`, `objectlib.rtq`, `arrays.rtq`, `iterate.rtq`, `regexp-object.rtq`, `math.rtq`, `inspect.rtq`, `js.rtq`, `gc.rtq`; `apps/js/src/whole.ts`, `src/builtins.ts`, `src/rtq/externs.ts`, `src/rtq/heap.ts`, `src/engines.ts`; `apps/js/corpus/maps.js`, `order.js`, `indexed.js`, `inspect.js`, `regexps.js`, `forin.js`; `apps/js/test/whole.test.ts`, `objects-builtins.test.ts`, `stress/gc-programs.test.ts`; `.gate.d/10-suites-packages.ts`; `tools/bench-js/js/wasm-run.mjs`. node 22.23.5's `internal/util/inspect` (`groupArrayElements`) read from the pinned binary with `process.binding('natives')`.
- Outputs run for this report on a `git archive` of eb7e973 under `/tmp/claude-1000/s/183685462892/scratchpad/report50/`, with the js-004 worktree's `node_modules` linked and nothing in the repository changed: `npm run js -- run corpus/maps.listing --whole --engine wasm --check`; the map and object dump of `maps.js` and of a scratch `elements.js` (`probes/mapchain.ts`); the scratch `dellast.js` and `math.js` programs, captured under node 22.23.5 (`probes/capture.ts`) and run whole on Wasm, native and mid; `corpus/inspect.listing` on native, `order.listing` on Wasm, `regexps.listing` and `indexed.listing` under `--gc-interval 1 --verify-heap`; `indexed.listing` under stress with `DeleteElement`'s two lines swapped (the file restored and compared with `git show eb7e973:apps/js/runtime/elements.rtq` afterwards); the six programs that stop at library still to come; the coverage script; the package ladder offline (`npm run ladder -- --offline`, the third-party ladder packages linked from the worktrees' `_third_party`); `npm run gate -- status r2681 r2918 r2930 r2956 r2965`.
- Not verified here: the "before" coverage numbers at baa5b07 (taken from the diary and the PR description, not rerun); the Math script's 10^5-input comparison (taken from the helper's diary); the job durations and memory figures (from the diary's job-database queries); the per-suite lines of r2965 beyond what `gate status` prints (from the diary and the PR comment).
