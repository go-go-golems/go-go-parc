---
title: "The library in compiled code: symbol keys, ordered hash tables with forwarded iterators, and every ladder rung compiled"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-011
branch: ctk-js-011/library
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/58
merge: 968ee80
tickets: [CTK-JS-011]
tags: [compiler-toolkit, ctk-js, javascript, v8, symbols, iteration, hash-tables, json, uri, regexp, util-inspect, rtq, testing, gated, project-report]
status: merged
---

# The library in compiled code

apps/js compiles JavaScript ahead of time. node prints the V8 bytecode of a program; apps/js translates that bytecode into its own SSA form (ign), translates ign into a typed IR (tjs), lowers tjs to mid (the toolkit's SSA IR), and links the result with a runtime written in rtq, apps/js's runtime language, into one module that runs on mid's interpreter, as WebAssembly, or as native x86-64 or AArch64 code. A **whole program** compiled this way has no JavaScript engine in its process: every built-in function it calls (`Math.max`, `String.prototype.indexOf`, `console.log`) is an rtq function in that module, and every object it touches has the layout the runtime gives it.

Before this pull request, that runtime had no `Symbol`, no `Map` or `Set`, no `JSON`, no URI functions, and none of the string methods that take a regular expression (`match`, `matchAll`, `replace`, `replaceAll`, `search`, and `split` with a RegExp separator). Iteration worked for arrays and strings through a switch on the value's type, because there was no `Symbol.iterator` to look up. The consequence was measurable on the **package ladder**, apps/js's seven pinned npm packages from `ms` to React's `renderToString`: all seven ran on the ign interpreter, and three ran compiled. CTK-JS-011 builds the missing library in rtq and makes all seven run compiled on mid, Wasm and native code, each printing exactly what node 22.23.5 prints.

The pull request also changes how apps/js's tests are laid out. The gate (`gated`, the repository's test scheduler) runs a workspace's tests one file per process since CTK-JS-010 (PR #56), so a test file is the smallest unit it can schedule. apps/js's largest files took between 4 and 13 minutes each with checks on, and the whole suite waited for them. The ticket split those files by corpus share and by engine, so that no file is a long pole.

The pull request is [#58](https://github.com/go-go-golems/compiler-toolkit/pull/58), "CTK-JS-011: the library in compiled code (Symbol, iteration, Map/Set, JSON, URI, regex string methods); every ladder rung compiled; tests split", branch `ctk-js-011/library`, merged to `main` on 2026-12-10 at 04:08:35Z as 968ee80 (local time 2026-12-09, 23:08 EST). Its range is `968ee80^1..968ee80^2`: 24 commits, of which 5 are merges (CTK-JS-004's branch once, then `main` four times, the last bringing in PR #57). The net change is 151 files, +12,181 −788; without the ticket folder (`ttmp/`) it is 143 files, +10,930 −788, of which 6,561 lines are the six new corpus programs with their captured bytecode listings and expected outputs. The runtime grew by six rtq files or large additions: `json.rtq` (864 lines), `regexp-methods.rtq` (619), `collections.rtq` (512), `uri.rtq` (174), `symbols.rtq` (141), and `iterate.rtq` (+169 changed), with the object model's key handling (`objects.rtq`, `maps.rtq`, `keys.rtq`, `objectlib.rtq`) changed so that a property key may be a symbol. No toolkit, mid or backend code changed.

This report explains, in order: the vocabulary; how the ticket found which built-in stopped each rung when the error message named none; symbols, and why they are a kind of property name rather than a second key type; the iteration protocol and its guarded array fast path; Map and Set as V8's ordered hash tables, with a step-by-step trace of an iterator surviving a deletion, a rehash and a clear; JSON with V8's messages; the URI functions; the string methods that dispatch through `Symbol.replace` and its siblings; the inspector; the ladder before and after; the test split, with the per-file times and why compile time per program dominates them; the gate requests; the merge with PR #57, whose pruning of unreachable built-ins broke five library programs through symbol-keyed lookups; and the two review findings. Every figure is marked as quoted from the ticket's diary, the pull request or a gate run, or as measured for this report. No timing run was made for this report. One behaviour (section 16) was checked for this report by compiling three small programs in a scratch copy of the merged tree.

**Headline facts:**

| | |
|---|---|
| ladder, compiled | 3 of 7 rungs → 7 of 7 on mid, Wasm and native (cookie, semver, acorn, React added); r3349: `interp 7, mid 7, wasm 7, native 7` on uu and bling |
| blockers found | cookie: `JSON`, then the URI functions; semver: `String.prototype.match`, then `split` with a RegExp; acorn: `String.prototype.replace` with regexes; React: `Symbol.for`, then `Map` and `Set` |
| symbols | `class Symbol extends Name { flags; description }`: a symbol is a property name like an internalized string; its hash is fixed at birth from a counter; the 13 well-known symbols are image objects; the built-in table names their keys `@@iterator` etc. |
| Map and Set | V8's ordered hash tables (chained buckets, entries in insertion order, deletion leaves a hole); a rehashed or cleared table stays behind as a forwarding record that a live iterator follows; receivers hashed by an identity hash stored in the PropertyArray's slot 0 or the dictionary's slot 4 |
| JSON, URI | recursive-descent `JSON.parse` with V8's 17 message forms and positions; `stringify` with gaps, replacers, `toJSON`, V8's circular-structure message; the four URI functions with UTF-8 validation and `URIError` |
| string methods | `match`, `matchAll`, `replace`, `replaceAll`, `search`, `split` call the argument's `@@match` … `@@split`; `RegExp.prototype[@@…]` call `exec` observably through RegExpExec; `$` patterns, function replacements, `lastIndex`, sticky splitting |
| corpus | six new programs (symbols, iterators, collections, json, regexpstrings, uri); five older ones that waited for the library now compile whole; coverage 294/70/98 → 385/91/127 functions compiled / with an int32 version / with a generic one (diary, after the review fixes) |
| tests split | `whole.test.ts` → `whole-mid-1…6`, `whole-wasm-1…16`, `whole-native-1…7`, `whole-other`; `interp.test.ts` → `interp-ign-1…4`, `interp-wasm-1…4`; `generic.test.ts` → 13 files; stress/js-gc → 30 files run per file |
| job times (r3349) | apps/js 795 s on uu, 1,296 s on bling (about 19 minutes on uu before); stress/js-gc 398 s on uu, 446 s on bling (599 s and 442 s before) |
| merge with #57 | pruning dropped built-ins under well-known symbol keys; json, uri, regexpstrings, boilerplates and literals aborted in `PrunedBuiltin`; fixed by `Image.symbolKeyAt` |
| review | Codex P2: `@@iterator` read twice by `Array.from` and the Map/Set constructors (984cfbe); `Function.prototype[@@hasInstance]` shortcut threw on a non-callable (ae7a281) |
| verdict | narrowed checkpoint r3349 PASS on 3760f54 (864 items, x86-64 and AArch64); the merge with #57 and the review fixes were checked locally, not by the gate; GitHub Actions on 589fd5b passed, on the three later heads still running when this report was written |

> [!summary]
> - **Each blocker was found by measurement, then removed in the order of rungs unblocked.** A census wrapped every built-in under node and listed what each bundle called that apps/js's table lacked. The string methods with regular expressions unblocked two rungs and needed symbols first; JSON and the URI functions unblocked cookie; `Symbol.for`, Map and Set unblocked React.
> - **A symbol is a name, not a second kind of key.** Descriptor arrays, dictionaries and transitions already compare keys by identity and hash them by a field in the key; a symbol carries both. Retyping every key parameter from `String` to `Name` made one lookup path serve both, as in V8.
> - **Map and Set follow V8's ordered hash tables, forwarding included.** Entries keep insertion order; a deletion leaves a hole; a rehash or a clear leaves the old table pointing at the new one with the list of holes it removed, so a live iterator can move its index and still visit exactly the entries the specification requires.
> - **A test file is the gate's smallest unit, so the files were cut to fit it.** The cost of a whole-program test is the compilation of each program, not the engine that runs it; cost-balanced shares per engine brought apps/js's job on uu from about 19 to 13.3 minutes. The merge with #57 then showed that pruning by string constants misses built-ins reached through well-known symbols.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Real npm Packages on the ign Interpreter - Literals Recovered From the Source, Exceptions as Edges, and a Seven-Rung Ladder From ms to React - A Technical Deep Dive]] (PR #39) built the package ladder this ticket completes; [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46) built whole-program compilation and the function table; [[PROJECT REPORT - compiler-toolkit - ctk-js Regular Expressions in the Runtime - Patterns Compiled to Programs of Smis, a Backtracking Matcher That Never Allocates, and One Case Table From node - A Technical Deep Dive]] (PR #48) is the regular-expression engine whose matcher the string methods of section 8 call; [[PROJECT REPORT - compiler-toolkit - ctk-js A Precise Copying Collector - Roots Reloaded After Every Call That May Collect, Visitors From the Class Declarations, and a Collection at Every Allocation - A Technical Deep Dive]] (PR #49) is the collector, its stress mode and heap verifier; [[PROJECT REPORT - compiler-toolkit - ctk-js The Object Model in Compiled Code - Maps With Transitions, Elements That Change Kind Before They Change, and node's Inspector to the Byte - A Technical Deep Dive]] (PR #50) is the object model and inspector this ticket started from (it ended with three rungs compiled and a semver abort it did not trace); [[PROJECT REPORT - compiler-toolkit - gated's Workspace Tests per File and Checks Mode - Grants Up to the Host's Free Cores, Longest Files First, and Job Keys Without Scheduling Fields - A Technical Deep Dive]] (PR #56) is the per-file runner the test split is shaped for; [[PROJECT REPORT - compiler-toolkit - ctk-js Numbers Without a Profile - Types the Operators Promise, Direct Entries That Pass Doubles, and the Test Playbook Applied First - A Technical Deep Dive]] (PR #54) carries the test playbook this ticket followed; [[PROJECT REPORT - compiler-toolkit - ctk-js Profiles and Guarded Code - Training-Run Profiles Checked Against V8, Guards That Resume in a Cold Generic Copy, and Built-ins a Program Cannot Reach Left Out - A Technical Deep Dive]] (PR #57) is the pruning that section 13 meets.

## 1. The vocabulary

The rest of the report uses these terms without further explanation.

- **rtq.** apps/js's runtime language, modelled on V8's Torque: classes with declared fields (from which the collector's visitors and the heap verifier's walk are generated), `macro`s that are inlined, `builtin`s that are functions in the module, and `transitioning` for code that may run JavaScript (a getter, a callback). `deferred` marks a block the compiler lays out cold. `UnsafeCast<T>(x)` is unchecked in a normal build and a trapping test under `TK_CHECKS`.
- **Image.** The heap objects that exist before a program starts: the built-in objects (`Object.prototype`, `Math`, `JSON` after this ticket), their maps (hidden classes), the internalized strings the runtime names, and, after this ticket, the thirteen well-known symbols. The image is built in TypeScript (`src/image.ts`) and laid into the module's data.
- **The built-in table.** `src/builtins.ts`: for each built-in object, its properties, and for a function-valued property, which rtq builtin implements it. A key written `@@iterator` names a well-known symbol (new in this ticket).
- **Function table.** Every function a JavaScript call may reach indirectly, including every built-in function of the image, has a slot in one table; an image function object holds its slot index as its code.
- **Name.** The base class of property keys in V8 and in apps/js: an internalized string is a Name; after this ticket, so is a Symbol. A Name has a `hashField`.
- **Corpus program.** A JavaScript file in `apps/js/corpus/` with its bytecode listing and its expected output, both captured under node 22.23.5. Whole-program tests compile it and compare its output with node's byte for byte.
- **The package ladder.** Seven rungs, each a driver bundled with a pinned npm package: ms, fast-deep-equal, cookie, semver, picomatch, acorn, React `renderToString`. A rung passes on an engine when the program prints node's output. The gate's suite `ladder/js` runs it interpreted (`interp`) and compiled (`mid`, `wasm`, `native`).
- **Stress mode.** A build with a collection at every allocation and the heap verified around each (`--gc-interval 1 --verify-heap`); the gate's suite `stress/js-gc` runs the corpus that way.
- **Checks modes.** apps/js's tests run twice: with `TK_CHECKS` off, and with it on, where the toolkit verifies IR after each pass and rtq's casts become traps.
- **Coverage.** Three counts over the corpus: functions compiled, functions with an int32 version, functions with a generic version (the two compiled tiers of CTK-JS-002).
- **gated, r and j numbers.** The test scheduler that serves every agent; a request is `rNNNN`, a job within it `jNNNN`. uu is the x86-64 gate host, bling the AArch64 one. A **narrowed checkpoint** runs the suites a change reaches, named explicitly.

## 2. Where it started

### 2.1 The ladder compiled, at the branch's start

The branch started from CTK-JS-004's branch (PR #50, the object model) when it was about to merge. The diary's step 2 ran the ladder (`npm run ladder -- --work $S/ladder`) on that tree. Every rung ran on the interpreter. Compiled, the result was the same on mid, Wasm and native (quoted from the diary):

```
ms: pass   fast-deep-equal: pass   picomatch: pass
cookie:  exit 0, line 1: printed "uncaught ReferenceError: JSON is not defined"
semver:  exit 134, line 1: printed "" … ctk-js: abort: a feature this build does not support yet / wasm trap: unreachable
acorn:   exit 0, line 1: printed "uncaught TypeError: undefined is not a function"
react:   exit 0, line 1: printed "uncaught ReferenceError: Symbol is not defined"
```

Two of the four failures name their cause. Two do not. acorn's `undefined is not a function` says that some property read gave `undefined` and was then called, which could be any of hundreds of calls. semver's abort is the runtime's own `Abort(5)` for a feature that is deliberately missing; the PR #50 report recorded that it "did not trace which call semver makes".

### 2.2 Finding the blocker when the message names nothing

The ticket measured from the other side: instead of asking the compiled program which call failed, it asked node which built-ins each bundle uses, and compared that list with the built-in table. Two scripts in the ticket's `scripts/` do it:

- `01-builtin-census.cjs <bundle.js>` wraps every function-valued own property of the built-in objects, every accessor, and every other configurable own property (globals such as `JSON` and `Symbol`, constants such as `Symbol.iterator`) with a counting wrapper or getter, requires the bundle under node 22.23.5, and counts the uses whose caller's file is the bundle.
- `02-missing.ts <census.json>…` prints the labels that `BUILTIN_OBJECTS` in `src/builtins.ts` does not have.

Its output (quoted from the diary, step 2):

```
acorn: globalThis.Symbol 2, String.prototype.replace 20
cookie: globalThis.decodeURIComponent 1, globalThis.encodeURIComponent 1, globalThis.JSON 1, JSON.stringify 1
fast-deep-equal: nothing missing
ms: nothing missing
picomatch: nothing missing
react: globalThis.Map 9, globalThis.Set 8, globalThis.Symbol 33, Map.prototype.forEach 2, Map.prototype.get 6, Map.prototype.set 4, Set.prototype.add 1, Set.prototype.clear 10, Set.prototype.delete 1, Set.prototype.forEach 11, Set.prototype.size 1, Symbol.for 31
semver: globalThis.process 3, String.prototype.match 25, String.prototype.replace 19
```

A census of missing names does not see a function that exists but refuses a case. `String.prototype.split` existed and aborted for a RegExp separator; semver calls `split` 248 times, one of them `range.split(/\s*\|\|\s*/)` in `new Range`. Two listed names turned out not to matter: semver reads `process` only under `typeof process === 'object'`, and acorn reads `Symbol` only under `typeof Symbol !== "undefined"`. acorn's only missing function that it calls is `String.prototype.replace`, which is therefore the `undefined` that was called.

semver's path to the abort is worth following, because the abort is not where the first failure happens. `SemVer`'s constructor calls `String.prototype.match`, which did not exist, so the call threw a TypeError. semver's `parse` wraps the constructor in a `try` and returns `null` on any error, so `valid(…)` returned `null` silently. The driver went on to `new Range`, where `split` with a regular expression reached the deliberate abort. The visible failure (exit 134, nothing printed) was the second failure.

### 2.3 The blockers and the order of work

| Rung | Compiled at the start | What stops it first | What it needs after that |
|---|---|---|---|
| ms, fast-deep-equal, picomatch | pass | — | — |
| cookie | `ReferenceError: JSON is not defined` | the global `JSON` (`JSON.stringify(cookie.parse(…))` loads its callee before it parses) | `decodeURIComponent` (parse: `E%3Dmc%5E2`), `encodeURIComponent` (serialize) |
| semver | abort (exit 134), nothing printed | `String.prototype.match` (missing; the TypeError is caught by `parse`), then `split` with a RegExp (Abort 5) | `String.prototype.replace` (19 calls) |
| acorn | `TypeError: undefined is not a function` | `String.prototype.replace` (20 calls, with regular expressions) | — |
| React | `ReferenceError: Symbol is not defined` | `Symbol.for` (31 calls at module level) | `Map` (9 made; get, set, forEach), `Set` (8 made; add, clear, delete, forEach, size) |

The order of work followed the number of rungs each item unblocks:

1. **The string methods with regular expressions**, which unblock semver and acorn. Each of them dispatches through a well-known symbol (`String.prototype.replace` calls its argument's `Symbol.replace` method), so **symbols** came first, as their base.
2. **JSON and the URI functions**, which unblock cookie, and three corpus programs that stopped at `JSON is not defined` (strings, exceptions, boilerplates).
3. **`Symbol.for`, Map, Set, and iteration through `Symbol.iterator`**, which unblock React, and the corpus program construct (`Set is not defined`).

The design document (`design-doc/01-…`) was written after this measurement and before the code, as the user's standing rule requires. It builds on CTK-JS-006's design, whose sections 5.2–5.7 described this library while that ticket built only the regular-expression engine.

## 3. Symbols

### 3.1 A symbol is a Name

A property key in the object model before this ticket was always an internalized string: `GetProperty(receiver, key: String)`, `LookupOwn`, descriptor arrays, NameDictionaries, `ToName(x): String`, `OwnPropertyKeys` (strings only), and the image's `Property.key: string`. Adding symbols could have meant a second key type with its own lookup. The design rejects that (§7, "Alternatives considered"), for a reason that comes from how the existing structures compare keys. A descriptor array is searched by comparing the key pointer for identity, since internalized strings are unique; a NameDictionary is probed by the key's `hashField`, then compared by identity. A symbol is unique by construction and can carry a hash field. If it carries one in the same bit layout as a string's, every existing lookup already works for it.

So the ticket declares the class as V8 does, in `runtime/base.rtq`:

```
class Symbol extends Name { flags: int32; description: Object; }
//  Name: map @0, hashField @8; flags @12: bit 0 private, bit 1 well-known, bit 2 registered (Symbol.for)
//  description @16: a String, or undefined. 24 bytes, one root map for every symbol.
```

and retypes every key parameter and field of the object model from `String` to `Name` (`objects.rtq`, `maps.rtq`, `keys.rtq`, `objectlib.rtq`, `js.rtq`, and the named fallbacks of `elements.rtq`). Code that needs the key as text asks for it explicitly: messages call `KeyText(key)`, which returns a string as it is and a symbol as `Symbol(description)`, and a function defined under a symbol key is named by `FunctionNameForKey` (`[description]`).

`ToName`, which turns a computed key into a property name, now returns a symbol unchanged (`runtime/values.rtq`):

```
transitioning builtin ToName(x: Object): Name {
  typeswitch (x) {
    case (s: Symbol): return s;
    case (s: String): return Internalize(s);
    case (r: JSReceiver): return ToName(ToPrimitive(r, 2));
    case (Object): return Internalize(ToString(x));
  }
}
```

The retyping had one failure on the way (diary, step 3). A `sed` that wrapped `key` in `KeyText(key)` in the message-building calls of `objects.rtq` (`sed '500,840s/, key, /, KeyText(key), /'`) also rewrote six calls that were not messages: `SetThroughAccessor`, `AddDataProperty`, `DictionaryAdd`, `DefineDataProperty`. Those stored symbol keys as the strings `Symbol(desc)`. They were reverted by hand. The type system did not catch it, because `KeyText` returns a `String`, which is a `Name`.

### 3.2 A hash fixed at birth

A string's hash is computed from its characters. A symbol has no characters to hash, and the collector moves objects (CTK-JS-005's collector is a copying one), so its address cannot be the hash either. The hash is therefore assigned once, when the symbol is made, from a counter in the runtime's state object, and never changes (`runtime/symbols.rtq`):

```
// the next value of the runtime's counter (RuntimeState slot 1; the image's symbols took the first ones), hashed:
// a symbol's hash, or a receiver's identity hash (never 0)
macro NextHash(): uint32 {
  const state: FixedArray = RuntimeState();
  const n: int32 = SmiUntag(UnsafeCast<Smi>(state.objects[1])) + 1;
  state.objects[1] = SmiTag(n);
  const h: uint32 = IntegerHash(n);
  if (h == 0) {
    return 1;
  }
  return h;
}

builtin NewSymbol(description: Object, flags: int32): Symbol {
  return new Symbol{hashField: (NextHash() << 2) | 1, flags: flags, description: description};
}
```

The shift and the `| 1` place the hash in the bits a string's hash uses: bit 0 says the hash is computed, bit 1 (a string's "is an array index" bit) is clear, the hash is in bits 2–31. `KeyHash`, which dictionaries use, reads a name's hash field and so needs no case for symbols. The image's symbols take the first values of the counter, and the image records how many it used so that the runtime continues after them; a run is therefore deterministic, which matters because the order of entries in a dictionary depends on the hashes and would otherwise vary between runs. The same counter later provides the identity hashes of section 5.3.

### 3.3 The well-known symbols and the `@@` keys

The thirteen well-known symbols (`asyncIterator`, `hasInstance`, `isConcatSpreadable`, `iterator`, `match`, `matchAll`, `replace`, `search`, `species`, `split`, `toPrimitive`, `toStringTag`, `unscopables`) are image objects, named `SymbolIterator`, `SymbolReplace` and so on, and rtq code reaches them through extern macros:

```
extern macro SymbolIterator(): Symbol;
extern macro SymbolReplace(): Symbol;
...
```

The design considered making them roots (fixed slots the collector always scans) and chose image objects (§7): roots would add thirteen slots to every program's fixed region, while an image object costs nothing until code names it. The list itself lives in `src/rtq/symbols.ts`, a module of its own, because keeping it in `externs.ts` produced a circular import between `heap.ts` and `externs.ts` and `rtq check` failed with `ReferenceError: Cannot access 'WELL_KNOWN_SYMBOLS' before initialization` (diary, step 3).

The built-in table needed a way to write a symbol-keyed property. It uses the key string `@@<name>`, and the image builder resolves it to the well-known symbol wherever a key goes (a dictionary, a descriptor array, a function's `name`):

```ts
// src/builtins.ts
{ key: '@@iterator', value: { fn: 'ArrayPrototypeValues', length: 0, name: 'values' }, attrs: DE },
...
method('@@match', 'RegExpPrototypeMatch', 1),
method('@@matchAll', 'RegExpPrototypeMatchAll', 1),
method('@@replace', 'RegExpPrototypeReplace', 2),
method('@@search', 'RegExpPrototypeSearch', 1),
method('@@split', 'RegExpPrototypeSplit', 2),
```

Note that `Array.prototype[@@iterator]` is declared with the builtin of `values`, so that it is the same function object, as the specification requires; `Map.prototype[@@iterator]` is `entries` and `Set.prototype[@@iterator]` is `values` in the same way. Section 13 returns to these `@@` keys, because the pruning of PR #57 recognised keys only as strings.

`Symbol.for` keeps its registry in a dictionary-mode object with a null prototype in the image (`SymbolRegistry`), keyed by internalized strings. The design chose an object over a bare dictionary in the runtime state because the object's dictionary operations exist already and grow the table themselves:

```
transitioning builtin SymbolFor(closure: Object, receiver: Object, newTarget: Object, argc: int32, argv: int32): Object {
  const key: String = Internalize(ToString(GetArgument(argc, argv, 0)));
  const registry: JSObject = SymbolRegistry();
  const e: int32 = DictionaryFind(registry.properties, key);
  if (e >= 0) {
    return registry.properties.objects[EntrySlot(e) + 1];
  }
  const s: Symbol = NewSymbol(key, 4);
  DictionaryAdd(registry, key, s, 0);
  return s;
}
```

### 3.4 Key order and own-key filters

`OwnPropertyKeys(o, filter)` takes a bit set after this ticket (design §8 item 1): 1 enumerable only, 2 strings (with the integer indices), 4 symbols. The specification's order is integer indices, then strings in insertion order, then symbols in insertion order; a private symbol (flag bit 0) is never listed. The callers ask for what they need: `Object.keys`, `values`, `entries`, for-in and JSON ask for strings; `Object.assign` and object spread ask for both; `getOwnPropertyNames` for strings; `getOwnPropertySymbols` for symbols. The corpus program `symbols.js` checks the visible result, for example

```js
const keyed = {};
keyed[Symbol('one')] = 1;
keyed[Symbol.for('two')] = 2;
keyed.three = 3;
console.log(Object.keys(keyed), Object.getOwnPropertySymbols(keyed).map(k => k.toString()).join(' '), JSON.stringify(keyed));
```

which prints, under node and under each compiled engine, `[ 'three' ] Symbol(one) Symbol(two) {"three":3}`.

### 3.5 The hooks the object model had left open

CTK-JS-004 had left four places where the specification consults a well-known symbol. With symbols they are filled in: `ToPrimitive` calls `@@toPrimitive` when an object has one; `instanceof` calls `@@hasInstance` when the right-hand side has one (section 14.2 is a review finding in exactly this code); `Object.prototype.toString` reads `@@toStringTag`; and `Array.prototype.concat` reads `@@isConcatSpreadable`. `symbols.js` exercises the first three:

```js
const money = {};
money[Symbol.toPrimitive] = function (hint) { return hint === 'number' ? 42 : hint === 'string' ? 'forty-two' : 'default'; };
console.log(+money, `${money}`, money + '', money * 2);          // 42 forty-two default 84
const Even = {};
Object.defineProperty(Even, Symbol.hasInstance, { value: n => n % 2 === 0 });
console.log(2 instanceof Even, 3 instanceof Even);               // true false
```

## 4. Iteration

### 4.1 GetIterator through `@@iterator`

Before this ticket, `GetIterator` was a type switch: an array, an arguments object, a string or its wrapper, and the two iterator kinds were iterable, and anything else threw. With symbols it is the protocol (`runtime/iterate.rtq`):

```
// GetIterator(x): x[Symbol.iterator](), which must be an object
transitioning builtin GetIterator(x: Object): Object {
  return GetIteratorFromMethod(x, GetIteratorMethod(x));
}

// GetIteratorFromMethod(x, method): method called on x, for a caller that has read x[Symbol.iterator] already (an
// accessor runs once: Array.from, the Map and Set constructors)
transitioning builtin GetIteratorFromMethod(x: Object, method: Object): Object {
  if (!IsCallable(method)) deferred {
    ThrowTypeError(StringAdd(ToStringForMessage(x), " is not iterable"));
  }
  const it: Object = Call0(method, x);
  if (!Is<JSReceiver>(it)) deferred {
    ThrowTypeError("Result of the Symbol.iterator method is not an object");
  }
  return it;
}
```

(The split into two builtins is the fix of section 14.1; before it, `GetIterator` was one function.) The bytecode that V8 generates for `for-of` and destructuring calls `next` and, on an early exit, `return` itself, so those constructs need nothing more from the runtime than `GetIterator`. The built-in iterables gained their `@@iterator` as node has them: arrays, strings, the iterator prototype (which returns `this`), Map, Set, and the arguments object, which has an own, non-enumerable `@@iterator` in a second in-object field of its map. The iterator prototypes gained their `@@toStringTag` (`Array Iterator`, `String Iterator`, `Map Iterator`, `Set Iterator`, `RegExp String Iterator`).

One message cannot match V8's. V8 names a non-iterable value by its source text (`notFn is not iterable`), and compiled code does not have the source text. Compiled code prints the value as `ToStringForMessage` shows it (`#<Object> is not iterable`), and the corpus prints only the end of that message (design §8 item 2). The Map and Set constructors use V8's built-in form, `number 5 is not iterable (cannot read property Symbol(Symbol.iterator))`, which needs no source text and matches node.

### 4.2 The guarded array fast path

Spreading an array, `[...a]` or `f(...a)`, through the protocol allocates an iterator result object per element. Under the collector's stress mode, every allocation is a collection, so a spread of n elements would be n collections. The design keeps a by-index path for arrays (principle 2: "a fast case is a guarded copy of it"), taken only when the protocol would do exactly the same thing:

```
// whether iterating a is what reading its elements by index gives: no own @@iterator, Array.prototype its prototype
// with its own @@iterator, and %ArrayIteratorPrototype%.next, the image's (V8's array iteration protector)
transitioning macro IsArrayIterationUnchanged(a: JSArray): bool {
  if (PrototypeOf(a) != ArrayPrototype() || LookupOwn(a, SymbolIterator()) >= 0) {
    return false;
  }
  return GetOwnProperty(ArrayPrototype(), SymbolIterator()) == ArrayPrototypeValuesFunction() && GetOwnProperty(ArrayIteratorPrototype(), "next") == ArrayIteratorNextFunction();
}
```

V8 keeps a "protector" cell that is invalidated once when any of these properties changes. apps/js checks the four conditions on each use instead, which costs two lookups and two comparisons per spread and needs no invalidation logic.

This fast path exposed a property of the ign interpreter during testing (diary, step 7). The first version of `iterators.js` replaced `Array.prototype[Symbol.iterator]` to show that the protocol is followed. `tjs.test.ts` then failed with `RangeError: Maximum call stack size exceeded`. The ign interpreter runs a program's objects as node's own objects, so replacing `Array.prototype[Symbol.iterator]` in the program replaced it in node's realm; node's own `new Map(array)` inside the interpreter then ran the replaced function, which ran in the interpreter, which called `new Map`, recursively. The corpus program now gives one array its own `@@iterator` instead, which tests the fast path's other guard.

### 4.3 `Array.from` and IteratorClose

`Array.from(items, mapFn, thisArg)` is new: an iterable through the protocol, otherwise an array-like by index. `IteratorCloseOnThrow` calls an iterator's `return` method when a built-in stops early because of an exception, as when `mapFn` throws or a Map constructor's `set` throws, and drops `return`'s own errors because the original exception wins:

```
transitioning macro IteratorCloseOnThrow(it: Object): void {
  try {
    const ret: Object = GetProperty(it, "return");
    if (ret != UndefinedConstant() && ret != NullConstant()) {
      Call0(ret, it);
    }
  } catch (e: Object) {
  }
}
```

## 5. Map and Set

### 5.1 The table layout

Map and Set use V8's OrderedHashMap and OrderedHashSet layout, chosen because it gives the specification's iteration order (insertion order) without a separate list and because V8's forwarding scheme (section 5.4) needs nothing from the collector. A table is a FixedArray (`class OrderedHashTable extends FixedArray {}`) with this layout:

```
slot 0          live entries (Smi)
slot 1          deleted entries (Smi); in an obsolete table: the number of holes it removed, or -1 if cleared
slot 2          buckets B (Smi, a power of 2)
slot 3          the next table (undefined unless this one is obsolete)
slots 4…4+B-1   the first entry of each bucket (Smi), or -1
then 2B entries of S slots each, in insertion order:
                a Map's entry (key, value, chain), S = 3; a Set's (key, chain), S = 2
                a deleted entry's key is the_hole
```

The "chain" slot of an entry holds the index of the next entry in the same bucket. Lookup hashes the key, starts at the bucket's head, and follows chains comparing keys by SameValueZero:

```
builtin TableFindEntry(t: FixedArray, key: Object, entrySize: int32): int32 {
  const b: int32 = Int32(CollectionHash(key) & Uint32(TableBuckets(t) - 1));
  let e: int32 = SmiUntag(UnsafeCast<Smi>(t.objects[4 + b]));
  while (e >= 0) {
    const at: int32 = EntryAt(t, e, entrySize);
    if (SameValueZero(t.objects[at], key)) {
      return e;
    }
    e = SmiUntag(UnsafeCast<Smi>(t.objects[at + entrySize - 1]));
  }
  return -1;
}
```

An insertion appends an entry and links it at the head of its bucket's chain. A deletion overwrites the key (and a Map's value) with `the_hole` but keeps the chain slot, so later entries of the same bucket stay reachable. A new table has 2 buckets and 4 entries. When the entries area is full, the table is rehashed into a new one: with twice the buckets when fewer than half the entries are holes, otherwise with as many buckets (the deletions alone make room).

The JavaScript objects are small: `class JSMap extends JSObject { table: Object; }`, and the same for `JSSet`. The design first had two iterator classes, one per collection; the build uses one, `JSCollectionIterator { table; index; kind }`, whose map (`MapIteratorMap` or `SetIteratorMap`) says which collection it iterates (design §8 item 3), because two classes of one layout would only double the generated visitors.

### 5.2 Hashing and SameValueZero

Keys compare by SameValueZero: `NaN` equals `NaN`, `-0` equals `+0`, everything else as `===`. The hash function must agree with that equality, so every value SameValueZero calls equal must hash alike (`runtime/collections.rtq`):

```
builtin CollectionHash(key: Object): uint32 {
  typeswitch (key) {
    case (s: Smi): return IntegerHash(SmiUntag(s));
    case (h: HeapNumber): {
      const d: float64 = h.value;
      if (d != d) {
        return 1048573;
      }
      if (d == 0.0) {
        return IntegerHash(0);
      }
      const bits: uint64 = Float64ToBits(d);
      return IntegerHash(TruncateInt64ToInt32(Signed(bits ^ (bits >> 32))));
    }
    case (s: String): return StringHash(s);
    case (y: Symbol): return y.hashField >> 2;
    case (o: Oddball): return IntegerHash(o.kind + 7);
    case (r: JSReceiver): return Uint32(GetIdentityHash(r));
    case (HeapObject): return 0;
  }
}
```

Three cases deserve a remark. Every NaN hashes to one constant, whatever its bit pattern. A HeapNumber never holds a value a Smi could hold (the runtime keeps that invariant), so a HeapNumber `0.0` can only be `-0.0`, and it hashes as the Smi 0; `TableAdd` also stores `-0` as the Smi 0, as the specification requires (`new Map([[-0, 1]]).keys()` yields `0`). And a string hashes by its hash field, which is the same for a one-byte and a two-byte representation of equal text.

### 5.3 Identity hashes without a header field

An object used as a key needs a hash that survives the collector moving it. The design considered three places for it (§7): a header field on every JSReceiver (8 more bytes on every object, for a hash few objects need), a side table keyed by address (which the collector would have to rehash at every collection), and normalising the object to dictionary mode at its first hash (unobservable, but every object used as a Map key would become a dictionary, which CTK-JS-007's inline caches would then miss). It chose V8's arrangement: the hash lives in the object's property storage.

```
builtin GetIdentityHash(o: JSReceiver): int32 {
  if (MapIsDictionary(o.map)) {
    if (o.properties.length < 5) {
      o.properties = AllocateNameDictionary(4);
    }
    const h: int32 = SmiUntag(UnsafeCast<Smi>(o.properties.objects[4]));
    if (h != 0) {
      return h;
    }
    const n: int32 = Int32(NextHash());
    o.properties.objects[4] = SmiTag(n);
    return n;
  }
  if (Is<PropertyArray>(o.properties)) {
    const h: int32 = SmiUntag(UnsafeCast<Smi>(o.properties.objects[0]));
    if (h != 0) {
      return h;
    }
    const n: int32 = Int32(NextHash());
    o.properties.objects[0] = SmiTag(n);
    return n;
  }
  const n: int32 = Int32(NextHash());
  const p: PropertyArray = new PropertyArray{length: 1};
  p.objects[0] = SmiTag(n);
  o.properties = p;
  return n;
}
```

In dictionary mode the NameDictionary's header slot 4, reserved for this and never written before, holds it. In fast mode, slot 0 of the PropertyArray (the out-of-object fields) holds it, so out-of-object fields now start at slot 1; an object whose properties were the shared empty fixed array gets a one-slot PropertyArray. V8 stores the hash in the PropertyArray's length word; a slot is the same idea without a second integer field in a FixedArray. The consequence is spread through `maps.rtq`: `LoadField` and `StoreField` index from 1, the growth of a PropertyArray copies slot 0, `NormalizeProperties` carries the hash into the dictionary's slot 4, and `GrowNameDictionary` copies slot 4. `LoadField` shows the offset:

```
builtin LoadField(o: JSObject, f: int32): Object {
  const m: Map = o.map;
  const n: int32 = InObjectProperties(m);
  if (f < n) {
    return LoadTaggedField(o, InObjectOffset(m, f));
  }
  return o.properties.objects[f - n + 1];
}
```

`collections.js` tests every transition an object key can go through after it is hashed: one hundred fresh objects as keys, an object that goes to dictionary mode by a `delete` and then gains 21 properties, and an object whose property array grows by 20 properties after it became a key. Each must still be found: the program prints `true dict grown 19 19 20`.

### 5.4 Rehash, clear, and forwarding records

The specification requires that an iterator visits entries added during iteration and skips entries deleted before it reaches them, and that this holds across any number of insertions and deletions. A table that compacts itself on rehash moves entries to new indices, and an iterator that holds an index into the old table would then point at the wrong entry. V8's answer, used here, is that the old table is not discarded. It stays as a **forwarding record**: slot 3 points at the new table, slot 1 holds the number of holes the rehash removed, and the indices of those holes are written, in ascending order, after the buckets. An iterator holds (table, index); before each step it follows slot 3 from table to table until it reaches the live one, and at each step lowers its index by the number of removed holes below it. A `clear` makes a new empty table and marks the old one with -1 in slot 1, which moves any iterator to index 0 of the new table.

```
builtin CollectionIteratorStep(it: JSCollectionIterator, entrySize: int32): int32 {
  if (it.table == UndefinedConstant()) {
    return -1;
  }
  let t: FixedArray = UnsafeCast<FixedArray>(it.table);
  let index: int32 = SmiUntag(it.index);
  while (t.objects[3] != UndefinedConstant()) {
    const removed: int32 = SmiUntag(UnsafeCast<Smi>(t.objects[1]));
    if (removed < 0) {
      index = 0;
    } else {
      const base: int32 = 4 + TableBuckets(t);
      let below: int32 = 0;
      while (below < removed && SmiUntag(UnsafeCast<Smi>(t.objects[base + below])) < index) {
        below = below + 1;
      }
      index = index - below;
    }
    t = UnsafeCast<FixedArray>(t.objects[3]);
  }
  it.table = t;
  const used: int32 = TableUsed(t);
  while (index < used) {
    if (t.objects[EntryAt(t, index, entrySize)] != TheHoleConstant()) {
      it.index = SmiTag(index + 1);
      return index;
    }
    index = index + 1;
  }
  it.table = UndefinedConstant();
  it.index = SmiTag(index);
  return -1;
}
```

The rehash writes the hole list into the old table's own entries area while it is still reading that area. That is safe because hole number h is written at slot h of the entries area, and the entry being read is entry e ≥ h, which starts at slot e × S ≥ h; the comment in `TableRehash` states this. The design rejected the alternative of never compacting a table while an iterator is live, because the runtime would then need to know which iterators are live, which only the collector could tell it.

`forEach` uses the same mechanism: it makes an internal `JSCollectionIterator` over the holder's table and steps it, so entries the callback adds are visited and entries it deletes are not. Every operation that allocates (a rehash, an iterator result, a `[key, value]` pair) re-reads the table from its holder afterwards, and `forEach` re-reads it after each callback, because the callback may have replaced the table.

### 5.5 A trace: one iterator across a delete, two rehashes and a clear

`collections.js` contains this loop:

```js
const it = new Map([[1, 'a'], [2, 'b'], [3, 'c']]);
const seen = [];
for (const [k] of it) {
  seen.push(k);
  if (k === 1) { it.delete(2); it.set(4, 'd'); }
  if (k === 4) for (let i = 10; i < 30; i++) it.set(i, i);
  if (k === 15) it.clear();
}
console.log(seen.join(','));
```

node and every compiled engine print `1,3,4,10,11,12,13,14,15`. Following the table through the code above shows why.

| Step | Table T0 (2 buckets, 4 entries) | Iterator | Visits |
|---|---|---|---|
| constructor | entries 0:1, 1:2, 2:3; used 3 | (T0, 0) | |
| first `next` | | returns entry 0, index → 1 | 1 |
| `delete(2)` | entry 1 becomes a hole; deleted 1 | | |
| `set(4)` | used 3 < 4: appended as entry 3 | | |
| `next` | | entry 1 is a hole, entry 2 is live; index → 3 | 3 |
| `next` | | entry 3; index → 4 | 4 |
| `set(10)` | used 4 ≥ 2 × 2: rehash. Deleted 1 < 2 buckets, so T1 has 4 buckets. Live entries 1, 3, 4 copied to T1's entries 0, 1, 2; 10 appended as entry 3. T0: slot 3 → T1, slot 1 = 1, hole list [1] | still (T0, 4) | |
| `set(11)` … `set(29)` | T1 fills at 8 entries and rehashes into T2 (8 buckets, no holes), which fills at 16 and rehashes into T3; each old table forwards to the next with an empty hole list | still (T0, 4) | |
| `next` | | T0 → T1: one hole (index 1) below 4, so index 3. T1 → T2 → T3: no holes, index stays 3. Entry 3 of T3 is 10 | 10 |
| … | | entries 4 to 8 of T3 | 11 … 15 |
| `clear()` at 15 | T3: slot 1 = −1, slot 3 → T4 (empty) | | |
| `next` | | T3 is cleared: index 0 of T4; T4 has no entries: done | |

Key 2, deleted before the iterator reached it, is never visited. Keys 10 to 15, added during iteration, are visited at the right positions even though they were added to a table the iterator had never seen. Keys 16 to 29 are not visited, because `clear` removed them. This is the specification's behaviour, produced without the iterator ever being registered anywhere.

### 5.6 What the collector and the heap verifier needed

All the new heap classes are rtq classes, so the collector's visitors and sizes are generated from their declarations (CTK-JS-005 §5.9). A table is a FixedArray of tagged values (Smis, keys, values, `the_hole`, `undefined`) and is visited as one. Two things still had to change by hand, and the stress mode found the first (diary, step 5):

```
run … --whole --engine wasm --gc-interval 1 --verify-heap --check   (on sym1.js)
ctk-js: heap verifier: broken rule 4 at address 10224
wasm trap: unreachable
```

`VerifyMap` and `VerifyDictionary` accepted only internalized strings as keys, so a symbol key in a descriptor array broke the verifier's rule 4. Both accept symbols now, and `VerifyObject` checks that a PropertyArray's slot 0, the identity hash, is a Smi and counts fields from slot 1 (design §8 item 7). After that, the scratch programs for collections, JSON, URI, regular expressions and symbols passed under stress.

## 6. JSON

### 6.1 `JSON.stringify`

`JSON` is an image object with `parse`, `stringify` and a `@@toStringTag` of `"JSON"`. `stringify` follows the specification's SerializeJSONProperty, SerializeJSONObject and SerializeJSONArray: `toJSON` is read and called, then the replacer function with the holder as `this`, then Number, String and Boolean wrappers are unwrapped; a replacer array gives the property list; the gap is a number clamped to 0–10 spaces or a string's first 10 code units; strings are quoted with lone surrogates escaped as `\udXXX`; numbers go through `NumberToString`, non-finite ones become `null`; `undefined`, functions and symbols are left out of objects and become `null` in arrays.

The part with the most detail is the message for a circular structure. node does not say only "circular structure"; it describes the path:

```
TypeError: Converting circular structure to JSON
    --> starting at object with constructor 'Object'
    |     property 'n' -> object with constructor 'Object'
    |     property 'next' -> object with constructor 'Object'
    |     ...
    |     property 'next' -> object with constructor 'Object'
    --- property 'back' closes the circle
```

That message is V8's `CircularStructureMessageBuilder`: the start, at most two steps after it, an ellipsis if more were left out, the last step, and the key that closes the circle. The serializer keeps a stack of the objects being serialized with the key that reached each; `JsonEnter` scans it and, on a repeat, builds the message from the stack:

```
transitioning builtin JsonThrowCircular(st: FixedArray, start: int32, closingKey: Object): never {
  const stack: JSArray = JsonStack(st);
  const keys: JSArray = JsonStackKeys(st);
  const size: int32 = ArrayLengthInt(stack);
  let m: String = Concat3("Converting circular structure to JSON\n    --> starting at object with constructor '", JsonConstructorName(UnsafeCast<JSReceiver>(ListAt(stack, start))), "'");
  let index: int32 = start + 1;
  let prefixEnd: int32 = index + 2;
  if (prefixEnd > size) {
    prefixEnd = size;
  }
  while (index < prefixEnd) {
    m = Concat5(m, "\n    |     ", JsonCircleKey(ListAt(keys, index)), " -> object with constructor '", JsonConstructorName(UnsafeCast<JSReceiver>(ListAt(stack, index))));
    m = StringAdd(m, "'");
    index = index + 1;
  }
  if (size > index + 1) {
    m = StringAdd(m, "\n    |     ...");
  }
  ...
  m = Concat5(m, "\n    --- ", JsonCircleKey(closingKey), " closes the circle", "");
  ThrowTypeError(m);
}
```

The constructor name follows V8's `JSReceiver::GetConstructorName` as far as the messages show it (design §8 item 8): a string `@@toStringTag` along the prototype chain first, then a `constructor` function's name other than `""` and `"Object"`, else the class name (`Object`, `Array`, `Function`). It reads data properties only, so no getter runs while an error message is being built. An array element is named `index n`, as in `index 0 -> object with constructor 'Object'`.

The scan of the stack is linear in its depth, which makes serialization quadratic in the nesting depth. V8 does the same scan; JSON nesting is shallow in practice.

### 6.2 `JSON.parse`

`parse` is a recursive-descent parser over the flattened text, as V8's JsonParser is. It builds objects through CreateDataProperty, so the objects are in fast mode and share map transitions with object literals of the same shape; `__proto__` is an ordinary key. Numbers go through CTK-JS-003's `StringToNumber` of the token. With a reviver, `InternalizeJSONProperty` walks the result bottom-up, and a reviver returning `undefined` deletes the property.

The reason a hand-written parser was preferred to the regular-expression engine (design §7) is the error messages. node 22 reports the position, line and column of the error, and an excerpt of the text whose shape depends on the text's length and the position. `JsonReportUnexpectedToken` reproduces that shape:

```
  const c: String = Concat3("Unexpected token '", StringFromCharCode(SeqCharAt(s, pos)), "', ");
  const n: int32 = s.length;
  if (n < 21) {
    ThrowSyntaxError(Concat5(c, "\"", s, "\" is not valid JSON", ""));
  }
  if (pos < 10) {
    ThrowSyntaxError(Concat5(c, "\"", SubString(s, 0, pos + 10), "\"... is not valid JSON", ""));
  }
  if (pos < n - 10) {
    ThrowSyntaxError(Concat5(c, "...\"", SubString(s, pos - 10, pos + 10), "\"... is not valid JSON", ""));
  }
  ThrowSyntaxError(Concat5(c, "...\"", SubString(s, pos - 10, n), "\" is not valid JSON", ""));
```

`json.js` parses 28 malformed texts and prints each message. A sample of node's output, which every compiled engine reproduces:

```
SyntaxError: "Expected property name or '}' in JSON at position 1 (line 1 column 2)"
SyntaxError: "Unexpected token ']', \"[1,]\" is not valid JSON"
SyntaxError: "Unexpected non-whitespace character after JSON at position 7 (line 1 column 8)"
SyntaxError: "Bad control character in string literal in JSON at position 2 (line 1 column 3)"
SyntaxError: "\"undefined\" is not valid JSON"
SyntaxError: "Unexpected token 'x', \"\n\n  [1,\r\n  x]\" is not valid JSON"
SyntaxError: "Unexpected token 'x', ...\"aaaaaa\": tx}\" is not valid JSON"
```

The line and column computation counts `\r\n` as one line break and `\r` or `\n` alone as one each (`JsonPositionText`). node 22's third argument to a reviver (`{ source }`, from the JSON.parse source text access proposal) and `JSON.rawJSON` are left out: no package uses them (design §8 item 9).

### 6.3 What building JSON found

Four failures from the diary show the kinds of error this ticket's tests caught, and where.

- **A doubled suffix.** The first run of a table of 28 bad texts against node printed `Unexpected non-whitespace character after JSON in JSON at position 7`. The implementation appended `" in JSON"` to every message, and node's template for this one already ends in "JSON"; the message number 12 now takes no suffix (step 4).
- **An unchecked cast that was wrong.** Under `TK_CHECKS`, four programs aborted with `ctk-js: abort: an internal error`. To find the site, the ticket temporarily numbered every checked `UnsafeCast` at compile time and printed the number on abort; reason 567 was `json.rtq:273`, `let keys: JSArray = UnsafeCast<JSArray>(st.objects[4])`, evaluated before the test for `undefined`. A second one, found by reading, cast a Map to `JSCollectionIterator` to initialise a variable in the inspector. Both casts now happen only where the type holds (step 7). With checks off, both were harmless, which is why only the checks-on run saw them.
- **A carriage return in an expected output.** `git commit` warned `CRLF will be replaced by LF` for `json.stdout`: the program printed a message containing `\r\n`, and with `core.autocrlf=input` the committed blob lost the `\r`, so a fresh checkout would have failed `json.js`. The program now prints each parse error's message through `JSON.stringify`, which escapes the `\r` (commit 518c03b).
- **A heap with no collector.** `library-builtins.test.ts` compares `QuoteJSONString`, `URIEncode` and `URIDecode` with the host on random strings, on Wasm. Raising its case count from 400 to 2,000 exhausted the test harness's 64-page heap, which has no collector, and r3108 failed on uu with `RuntimeError: unreachable at AllocateRawSlow … at URIEncode`. The test now moves the allocation pointer back before each case (step 8). The test had been run locally only with a planted fault (JsonHex4's hex digits made upper case), which it caught; the larger count was not run before submitting.

## 7. The URI functions

`encodeURIComponent`, `encodeURI`, `decodeURIComponent` and `decodeURI` (ECMA-262 §19.2.6) encode each code point not in the function's unescaped set as the `%XX` escapes of its UTF-8 bytes, in upper case, and decode with UTF-8 validation. Encoding pairs surrogates into code points and rejects a lone one:

```
    let cp: int32 = c;
    if (c >= 56320 && c <= 57343) {
      URIMalformed();
    }
    if (c >= 55296 && c <= 56319) {
      if (k + 1 >= s.length) {
        URIMalformed();
      }
      const d: int32 = SeqCharAt(s, k + 1);
      if (d < 56320 || d > 57343) {
        URIMalformed();
      }
      cp = (c - 55296) * 1024 + (d - 56320) + 65536;
      k = k + 1;
    }
```

Decoding rejects truncated sequences, overlong forms (`%c0%80`), encoded surrogates (`%ed%a0%80`), code points above U+10FFFF (`%f4%90%80%80`) and stray continuation bytes (`%80`); `decodeURI` keeps reserved characters escaped (`decodeURI('%2f')` stays `%2f`). Every failure is V8's `URIError: URI malformed`, and `URIError` joins the error constructors. `uri.js` covers ASCII, two-byte and astral text, the reserved sets and nine malformed inputs; its last line,

```
A/日 A%2f日%23 URIError URIError: x
```

shows `decodeURIComponent` decoding `%2f` while `decodeURI` keeps `%2f` and `%23` escaped.

## 8. The string methods with regular expressions

### 8.1 Dispatch through the argument's symbol method

The specification does not let `String.prototype.replace` look at whether its argument is a RegExp. It reads the argument's `Symbol.replace` method and, if there is one, calls it; only otherwise does it treat the argument as a string. RegExp objects have that method on their prototype, and so may any other object. The same holds for `match`, `matchAll`, `search` and `split`. The runtime follows that structure (`runtime/regexp-methods.rtq`):

```
transitioning builtin StringPrototypeReplace(closure: Object, receiver: Object, newTarget: Object, argc: int32, argv: int32): Object {
  RequireCoercible(receiver, "replace");
  const searchValue: Object = GetArgument(argc, argv, 0);
  let replaceValue: Object = GetArgument(argc, argv, 1);
  if (searchValue != UndefinedConstant() && searchValue != NullConstant()) {
    const replacer: Object = GetMethod(searchValue, SymbolReplace());
    if (replacer != UndefinedConstant()) {
      return Call2(replacer, searchValue, receiver, replaceValue);
    }
  }
  const s: String = Flatten(ToString(receiver));
  const search: String = Flatten(ToString(searchValue));
  const functional: bool = IsCallable(replaceValue);
  if (!functional) {
    replaceValue = ToString(replaceValue);
  }
  const pos: int32 = FlatIndexOf(s, search, 0);
  if (pos < 0) {
    return s;
  }
  const replacement: String = StringReplacement(s, search, pos, replaceValue, functional);
  return Concat3(SubString(s, 0, pos), replacement, SubString(s, pos + search.length, s.length));
}
```

`RegExp.prototype[@@replace]` and its siblings then call `exec` through RegExpExec, which reads the object's `exec` property and calls it, so a program that replaces `exec` on a regular expression sees its replacement called. They also read `flags`, `lastIndex` and `constructor` through ordinary property access. V8 has fast paths for unmodified regular expressions that skip those reads; the design leaves them out as speed-only (§6). `regexpstrings.js` makes the observable parts visible:

```js
const fake = { [Symbol.replace](str, r) { return `replaced ${str} with ${r}`; } };
console.log('abc'.replace(fake, 'x'), …);                          // replaced abc with x …
const custom = /b/;
custom.exec = function (str) { console.log('exec called'); return null; };
console.log('abc'.replace(custom, 'x'), custom.test('abc'), …);  // exec called / exec called / abc false …
```

`replaceAll` and `matchAll` with a regular expression without the `g` flag throw `TypeError: String.prototype.replaceAll called with a non-global RegExp argument`.

### 8.2 GetSubstitution

The replacement string's `$` patterns are interpreted by `GetSubstitution`, shared by the string and the regular-expression forms of `replace`: `$$` is a dollar sign, `$&` the match, `` $` `` the text before it, `$'` the text after it, `$n` and `$nn` captures. The two-digit rule is the subtle one: `$10` is capture 10 if there are at least ten captures, otherwise capture 1 followed by a literal `0`.

```
    } else if (c >= 48 && c <= 57) {
      let digits: int32 = 1;
      let index: int32 = c - 48;
      if (i + 2 < template.length) {
        const d: int32 = SeqCharAt(template, i + 2);
        if (d >= 48 && d <= 57) {
          digits = 2;
          index = index * 10 + (d - 48);
          if (index > m) {
            digits = 1;
            index = c - 48;
          }
        }
      }
      if (index >= 1 && index <= m) {
        ...
        consumed = 1 + digits;
      }
```

A reference to a capture that does not exist is left as literal text. `'abc'.replace(/b/, "[$`|$&|$'|$$|$0|$1]")` prints `a[a|b|c|$|$0|$1]c`: `$0` is never a capture, and `$1` refers to a capture the pattern does not have. `$<name>` is literal too, because the engine refuses named groups (CTK-JS-006 §5.1.5); it is interpreted only when a regexp-like object's `exec` returns a `groups` object.

### 8.3 `@@split` with a sticky copy

`RegExp.prototype[@@split]` is the most involved of the five. It constructs a new regular expression from the species constructor with the original's flags plus `y` (sticky), and tries a match at each position q by setting `lastIndex = q` and calling `exec`; a sticky expression matches only at `lastIndex`. A match that ends where the previous piece ended (`e == p`, an empty match at the same place) advances q by one instead of producing an empty piece; otherwise the text from p to q is a piece, the captures are spliced in after it, and both are subject to the limit:

```
  while (q < size) {
    SetProperty(splitter, "lastIndex", SmiTag(q));
    const z: Object = RegExpExec(splitter, s);
    if (z == NullConstant()) {
      q = AdvanceStringIndex(s, q, unicode);
    } else {
      let e: int32 = LastIndexLength(GetProperty(splitter, "lastIndex"));
      if (e > size) {
        e = size;
      }
      if (e == p) {
        q = AdvanceStringIndex(s, q, unicode);
      } else {
        ListPush(a, SubString(s, p, q));
        if (ChangeInt32ToFloat64(ArrayLengthInt(a)) == lim) {
          return a;
        }
        p = e;
        ... the captures, each checked against the limit ...
        q = p;
      }
    }
  }
  ListPush(a, SubString(s, p, size));
```

This is the function whose absence was semver's abort. `'a1b2c3'.split(/(\d)/)` gives `['a','1','b','2','c','3','']`, and `'abc'.split(/(?:)/)` gives `['a','b','c']` because each empty match at the current end advances by one character.

### 8.4 The tests

A scratch program (`re1.js`: `$` patterns, function replacements, split with captures and limits, sticky and global `lastIndex`, a user `exec` and a user `@@replace`) printed node's output on Wasm before the corpus program existed. Then `npm run ladder -- --offline --work $S/ladder semver acorn literals` passed semver and acorn compiled on mid, Wasm and native (diary, step 4). The corpus program `regexpstrings.js` keeps those cases.

## 9. The inspector

`console.log` of a Map, a Set or an iterator goes through apps/js's port of node's `util.inspect` (`runtime/inspect.rtq`, from CTK-JS-004), which had hooks for these and printed none of them. It now prints node's `formatMap` and `formatSet` forms with node's line breaking, depth limit and circular references, and node's iterator previews:

```
Map(3) { 'a' => 1, { x: 1 } => [ 1, 2 ], 3 => Set(1) { 1 } }
Set(2) { 'a', { b: 2 } }
Map(0) {} Set(0) {}
[Map Entries] { [ { x: 1 }, [ 1, 2 ] ], [ 3, Set(1) { 1 } ] } [Map Iterator] { 'a', { x: 1 }, 3 } [Map Iterator] { 1, [ 1, 2 ], Set(1) { 1 } } [Set Entries] { [ 1, 1 ], [ 2, 2 ] } [Set Iterator] { 5 }
```

The design first left the iterator preview out (§6), because printing an iterator's remaining entries must not advance it. The build does it anyway (design §8 item 4): `FormatCollection` makes a new `JSCollectionIterator` with the same table, index and kind, and steps that copy. The forwarding scheme of section 5.4 makes this correct even if the table has been rehashed since the original iterator last stepped, because the copy follows the same forwarding records.

`Symbol.toStringTag` changed the inspector's prefixes (design §8 item 5). node's `getPrefix` prints a tag that differs from the constructor's name, so `JSON` prints as `Object [JSON] {}`, an array iterator with no preview as `Object [Array Iterator] {}`, and a boxed symbol as `[Symbol: Symbol(q)]`. Testing the inspector found one bug: the cap of 100 entries used `if (n == 100)`, which skipped only the 101st entry; with `n >= 100` the output matches (diary, step 5).

One inspector form is not in the corpus. node 24's `util.inspect` prints a symbol key as `Symbol(a): 1`, node 22's as `[Symbol(a)]: 1` (checked in the diary: `node -e 'console.log({[Symbol("a")]:1})'` on v24.18.0 and v22.23.5). The interpreter tests (`interp-*`) print through the host's node, which is node 24 on the hosts, and compare with node 22's capture, so a corpus program that printed an object with symbol keys would fail those tests for a reason unrelated to apps/js. The compiled inspector's `[Symbol(…)]: v` form is checked only by the scratch program `sym1.js` (diary, step 7).

## 10. The ladder and the corpus after

### 10.1 The ladder, rung by rung

| Rung | Before (compiled) | First blocker | Library pieces that removed it | After |
|---|---|---|---|---|
| ms | pass | — | — | pass |
| fast-deep-equal | pass | — | — | pass |
| picomatch | pass | — | — | pass |
| cookie | `ReferenceError: JSON is not defined` | `JSON` | JSON (§6), then `decodeURIComponent`, `encodeURIComponent` (§7) | pass |
| semver | abort, exit 134 | `String.prototype.match` (caught silently), then `split` with a RegExp | symbols (§3), `@@match`, `@@split`, `@@replace` (§8) | pass |
| acorn | `TypeError: undefined is not a function` | `String.prototype.replace` with regexes | symbols, `@@replace` and GetSubstitution (§8) | pass |
| React `renderToString` | `ReferenceError: Symbol is not defined` | `Symbol.for` | symbols and the registry (§3), Map and Set (§5), iteration (§4) | pass |

The order of the diary's steps is visible in the table: after step 4 (string methods, JSON, URI), `npm run ladder -- --offline … cookie` passed; after step 5 (Map and Set), `… react cookie` passed (both on mid, Wasm and native, quoted from the diary). The gate's `ladder/js` suite expects 7 compiled rungs on each engine since commit 66df091, with its `failuresAllowed` removed; checkpoint r3349 reported `interp 7, mid 7, wasm 7, native 7` on uu and bling.

### 10.2 The corpus

Six corpus programs came from the scratch programs of steps 3–5: `symbols.js`, `iterators.js`, `collections.js`, `json.js`, `regexpstrings.js` and `uri.js`. Five older corpus programs that had stopped at the missing library now compile whole and print node's output: strings, exceptions and boilerplates (`JSON is not defined`), construct (`Set is not defined`) and literals (`s.replace(/o/g, '0')`). One remains outside: conversions stops at `BigInt is not defined`, and BigInt is left out (§6). Coverage over the corpus, functions compiled / with an int32 version / with a generic one, went from 294 / 70 / 98 to 361 / 81 / 116 at the pull request, and to 385 / 91 / 127 after the merge with #57 (which added `profiles.js`) and the review fixes (quoted from the PR and the diary's steps 14–15).

Capturing the new programs had its own failure (diary, step 6). `npm run corpus -- symbols iterators …` ignores its arguments and recaptures every program, and under npm it ran the host's node v24.18.0: every existing listing changed. Running the capture script under node 22.23.5 itself still rewrote every listing, now with only addresses changed (`- shared_info: 0x0c8ff19bca31` → `0x20c98f47ca41`). Both times the existing listings were reverted with `git checkout`, so the branch adds the new captures only, each with the header `under node v22.23.5`. The same procedure was repeated for every later recapture, including the review fixes'.

### 10.3 What was left out

The design's §6 table, with the changes §8 made to it:

| Left out | Why |
|---|---|
| `WeakMap`, `WeakSet`, `WeakRef`, `FinalizationRegistry` | no ladder package calls them; weak tables need the collector to clear entries (CTK-JS-005's open question 5) |
| generators, async iteration | no package's run code has `function*` or `for await`; `Symbol.asyncIterator` exists and nothing uses it |
| `BigInt` | only conversions.js uses it (`BigInt(5)`) |
| `Symbol.species` for Array methods, `Symbol.unscopables` | species matters for subclasses of Array, which no package makes; unscopables for `with`, absent from strict code. `RegExp[@@species]` is built, for split and matchAll |
| `Reflect`, `Proxy` | in no probe's census of run code |
| named capture groups, the `u`, `v` and `d` flags | the engine refuses them with a named SyntaxError |
| V8's fast paths for unmodified regexps | speed only |
| `normalize`, `localeCompare`, `Intl` | in no package's run code |
| Map and Set subclasses | `new Map` and `new Set` ignore `new.target` (§8 item 6) |
| JSON's reviver `{ source }` argument, `rawJSON`, `isRawJSON` | no package uses them (§8 item 9) |

The iterator preview, first in this table, was built (section 9).

## 11. The test split

### 11.1 Why a test file is the unit

Since CTK-JS-010 (PR #56), the gate runs a workspace's tests as one item per test file: each file is a node test runner process of its own, scheduled on the host's free cores, longest files first. That makes a job's duration the longer of two quantities: the total work divided by the cores it is granted, and the longest single file. If one file takes 13 minutes, the job takes at least 13 minutes on any number of cores. The brief noted that apps/js's suite "already takes about 19 minutes at 4 workers on uu and about 2.7 GB in whole.test.ts", and asked for new tests to be proportionate.

The request to split came in three stages, from the coordinator at the user's direction: `generic.test.ts` first (about 400 s under `TK_CHECKS`, on one core), then the long files r3213 showed, then a split by engine as well as by share with a stated limit, "no file above about 60–90 s checks off or about 2 min checks on" (diary, steps 10–12).

### 11.2 Where the time goes: per program, not per engine

Before cutting, the ticket measured what the cost of a file is proportional to. The first cut of `generic.test.ts` by kind of test gave five files (measured one at a time on the laptop, quoted from the diary, step 10):

| file | checks off | checks on |
|---|---|---|
| generic-tjs (tjs against ign) | 3 s | 5 s |
| generic-engines (mid, Wasm, before the optimizer) | 70 s | 241 s |
| generic-optimized (mid, Wasm, native, after it) | 92 s | 388 s |
| generic-programs (numbers-only programs, Wasm and native) | 38 s | 152 s |
| generic-int32-off (int32 off, a function with no return, coverage) | 64 s | 273 s |

A second cut by engine, measured under checks, gave mid alone 196 s, Wasm alone 228 s, and mid after the optimizer 283 s. If the cost were in running the program on an engine, one engine alone would take a fraction of all of them; it took nearly the same. The cost is per program: the lowering, mid's optimizer and its verifier under `TK_CHECKS`, and the ign interpreter's reference answers. A split by engine would compile every program once per file and multiply that cost, so `generic` was split instead into shares of the corpus: `engineTest(optimize, engines, part, parts)` in `test/generic.ts` takes every parts-th program. The result is 13 files with 13 tests per mode where there were 8 (commit 68d8073).

The whole-program files have the same structure of cost. A measurement in the diary (step 11) of the setup a process pays before its first test, and of one compilation:

```
checks off: import 536 ms, checkedRuntime 333 ms, first compileWhole 2047 ms, second 1571 ms
checks on:  import 525 ms, checkedRuntime 268 ms, first compileWhole 6399 ms, second 6202 ms
```

and the coordinator's figures, quoted in `whole-helpers.ts`'s header: a program costs about 23 s on three engines in one process (compileWhole 2.8 s, mid 5.3 s, Wasm 6.9 s, native 7.8 s), and mid's optimizer alone 17.2 s under `TK_CHECKS`. Setup per process is about a second, so splitting into more processes adds little. Compilation per program is several seconds, and it is paid again by every file that compiles the same program. At the time of these measurements every whole program carried all 504 runtime functions, before and after mid's optimizer (diary, step 12, recorded at the coordinator's request), and each engine's runner optimized the program separately. Those two facts are why compilation dominated, and they are what PR #57's pruning and "optimize once" address (section 13).

### 11.3 Shares balanced by cost

`whole.test.ts` became one file per engine and share. A share is computed, not listed, so that adding a corpus program needs no edit to the files:

```ts
/** share k (1 … n) of these corpus programs: by cost, each to the share with the least so far (a program's cost: 1000
 * for the runtime it carries, plus its listing's lines). The stress column's files share WHOLE the same way */
export function balanced(names: readonly string[], k: number, n: number): string[] {
  const cost = (p: string): number => 1000 + readFileSync(join(CORPUS, `${p}.listing`), 'utf8').split('\n').length;
  const loads = Array.from({ length: n }, () => ({ cost: 0, names: [] as string[] }));
  for (const p of [...names].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const least = loads.reduce((m, l) => (l.cost < m.cost ? l : m));
    least.cost += cost(p);
    least.names.push(p);
  }
  return loads[k - 1].names;
}
```

This is the longest-processing-time-first heuristic: sort by cost descending and assign each item to the least-loaded share. The constant 1,000 stands for the runtime every program carries, which costs the same whatever the program; a listing's line count stands for the program's own size. Each test file is three lines:

```ts
// whole-wasm-3.test.ts — share 3 of the whole programs on WebAssembly (whole-helpers.ts)
import { wholeTests } from './whole-helpers.ts';

wholeTests('wasm', 3);
```

The number of shares per engine is `SHARES = { mid: 6, wasm: 16, native: 7 }`. Wasm has the most because it is the only engine that runs under `TK_CHECKS` (the runtime's checks are compiled into the program, so one engine suffices to run them), where a program costs the most. The first per-engine measurement with 12 Wasm shares gave 104–162 s checks on, above the two-minute limit for shares 4–6, so Wasm went to 16 shares, about three programs a file. The `generic-coverage` count was split into three shares as well, each file checking its share's counts and that the shares add up to the total. `interp.test.ts`'s corpus loops became `interp-ign-1…4` and `interp-wasm-1…4`.

### 11.4 A file without tests counts as a pass

Running one checks-on mid file through the gate's runner gave (diary, step 12):

```
{"item":"checks-on/test/whole-mid-1.test.ts","key":"checks-on","outcome":"pass","ms":502,"passed":1,...}
```

The file had no tests in that mode, since only Wasm runs under checks. node's test runner counts a file with no tests as one passed test, and the gate takes node's count. A file whose engine is not selected would therefore report a pass that tested nothing. Each such file now registers one skipped test that says why:

```ts
  if (!engines.includes(engine)) {
    test(`whole programs on ${engine}`, { skip: CHECKS ? 'under TK_CHECKS only Wasm runs the whole programs' : `not among the engines (${engines.join(',') || 'none'})` }, () => {});
    return;
  }
```

That is the origin of r3349's `checks-on 431 (14 skipped)`: the 13 mid and native whole files, and the regular-expression engine's mid test.

### 11.5 stress/js-gc per file, and a time limit

The stress suite (`.gate.d/37-suites-js-gc.ts`) became 30 files: `gc-wasm-1…14`, `gc-native-1…14` (WHOLE balanced the same way) and `gc-mixed-wasm`, `gc-mixed-native` (the ten numbers-only programs run mixed). It runs through the same per-file runner as the workspace suites:

```ts
    argv: ['node', '../../tools/gate/node-tests.ts', '--script', 'test:gc-stress', '--jobs', '{jobs}'],
    list: ['node', '../../tools/gate/node-tests.ts', '--script', 'test:gc-stress', '--list-items'],
    report: 'records',
    jobs: 2,
    upTo: 30,
    batch: 1,
    minutes: 9,
    timeout: 25,
```

Measured on the laptop after the split, three files at a time at load average 7–9 (an upper bound, quoted from the diary): 25–74 s per file, 1,089 s in all, peak RSS 0.9–2.1 GB per file (the highest 2,093 MB for gc-native-10). `minutes: 9` comes from 1,089 s at two jobs.

The first checkpoint after the split, r3341, failed on one item: `checks-off/test/stress/gc-native-2.test.ts`, `numbers.js whole, a collection at every allocation, the heap verified: native (106900ms)`, an assertion failure with standard output cut off and standard error empty (diary, step 13). The cause was in `runNative` (`apps/wasm/src/run/native.ts`): it ran the program with `spawnSync(…, { timeout: opts.timeout ?? 60000 })`, and a process killed by a signal was reported as a trap with nothing on standard error. `numbers.js` natively under stress took over 60 s on uu while many stress files ran at once (the same file passed in 74 s and then 46 s on the laptop). The fix gives `runWhole` a `timeout` option, passes 10 minutes from the stress tests, and says on standard error when a signal stopped the program; checked by hand, `runWhole(sum, 'native', { timeout: 1 })` returned `{"code":134,"stdout":"","stderr":"native: stopped by SIGTERM (the time limit)\n"}` (commit 3760f54). Splitting the suite into more concurrent processes is what exposed this: each process got less of the host, and a fixed wall-clock limit inside a test is a function of the host's load.

### 11.6 What the split bought, and what is still slow

From r3349's job records (quoted from the diary, step 13):

| job | before the split | r3349 |
|---|---|---|
| test/apps/js on uu | about 19 minutes (brief) | 795 s (13.3 min) |
| test/apps/js on bling | — | 1,296 s |
| stress/js-gc on uu | 599 s (r2930, CTK-JS-004) | 398 s |
| stress/js-gc on bling | 442 s (r2930) | 446 s |

The slowest files in r3349 were, on uu: `gc.test.ts` with checks on 258 s, `generic-engines-2` 196 s and `generic-optimized-2` 186 s with checks on, `whole-native-4…6` 175–185 s with checks off; in the stress suite `gc-wasm-2` 267 s, `gc-native-2` 258 s, `gc-mixed-wasm` 235 s. On bling, `gc.test.ts` took 109 s and the generic files 88–92 s, and no stress file more than 45 s. uu ran these files many at a time beside other agents' items, so its per-file times are several times what the laptop measured with the same files alone; they are not comparable to section 11.2's laptop figures.

Three things remain slow, and the measurements say why. `gc.test.ts` (CTK-JS-005's collector unit tests on random graphs) was not split by this ticket and is now the tail. The generic files' shares are by index, not cost, and are uneven: 162–318 s under contention on the laptop (step 11), where a cost-balanced share as in `balanced` would even them. And every remaining file is dominated by compiling its programs: a whole-program test compiles the runtime with each program, so the floor of any file is its programs' compile times, not the engines' run times. With bling's stress suite barely changing (442 s → 446 s), the split helped where files had been long poles and did nothing where the host was already busy with other work.

## 12. The gate requests

| request | what | result |
|---|---|---|
| r3108 | `test --base origin/main` | test/apps/js @x64 failed: `URIEncode` exhausted the harness heap (§6.3), and the count 378 left out tests the new programs add to `interp` and `import` (uu counted 413); cancelled and resubmitted |
| r3134 | narrowed `checkpoint` on f0e067f, 19 suites | PASS after 49:18, 232 items; apps/js 413 / 412; ladder 7 on each engine; stress/js-gc 110 |
| r3184 | `test` after merging #56 | cancelled at the user's word, so the gate server could be redeployed with #56's code |
| r3213 | `test` | cancelled by the coordinator after 13.7 min: the apps/js job's tail was one process on one core (whole.test.ts 588 s checks off and over 800 s checks on, interp.test.ts 468 s checks on); the user's direction then was no more full `test` requests while working |
| r3341 | narrowed `checkpoint` on 9f10710, 35 suites, 864 items | failed on gc-native-2's 60 s limit (§11.5); superseded |
| r3349 | narrowed `checkpoint` on 3760f54, the same 35 suites | **PASS** after 21:36, 864 items (579 run, 285 already proven); apps/js 524 / 431 (14 skipped); stress/js-gc 112; ladder 7 on each engine; bench-js 13 per build |

(All quoted from the diary's steps 8–13.) The pull request reaches no shared compiler code, so its final verdict is a narrowed checkpoint rather than `pr`, as AGENTS.md prescribes for such changes.

After r3349, two more changes landed on the branch without a gate run: the merge of `main` with PR #57 (section 13) and the two review fixes (section 14). The coordinator asked for light testing for the merge, listed in section 13; the review fixes were checked by their own tests and the corpus programs on each engine. After the merge, the expected counts moved to apps/js 588 / 493 and stress/js-gc 114 (47 programs × 2 + 20), computed from #57's job records and the added programs, not measured by a gate run. GitHub Actions passed on 589fd5b, the head before the merge with #57 (run 48465421144, 35 min 30 s); the runs on a599729, 8763d3d and the merge commit 968ee80 were still in progress when this report was written.

## 13. The merge with #57: pruning and symbol-keyed built-ins

PR #57 (CTK-JS-014) merged into `main` first, as 369a3a1. Among other things it added `src/prune.ts`, which leaves out of a whole program the built-in functions it cannot reach. Before #57, every built-in function was in the function table, and the table is a root for mid's dead-function removal, so every program carried the whole runtime. #57's rule is that a program reaches a built-in only by a property key that reachable code names, by the built-in's function object being a constant of reachable code, or by enumeration (only enumerable built-ins); if the program reads a property by a computed key that may be a string, or can reach `getOwnPropertyDescriptor(s)`, every built-in stays. An unreachable built-in's table slot is pointed at `PrunedBuiltin`, which aborts, so that a wrong analysis stops loudly instead of computing something else.

The merge (a599729) had conflicts in `engines.ts` (#57's `optimizedOnce`/`irFor` and this branch's `timeout`), `image.ts` (both new fields), `interp.test.ts` and `tjs.test.ts`, and in `generic.test.ts` and `whole.test.ts`, which #57 had modified and this branch had deleted; #57's changes to those moved into the helpers. Then the library programs were compiled whole on Wasm with a scratch script, `lib6.ts`, printing each verdict and `p.pruned`. Five failed (diary, step 14):

```
json, uri, regexpstrings, boilerplates, literals:
ctk-js: abort: a built-in function the build found unreachable was called
wasm trap: unreachable   (code 134)
```

symbols, iterators and collections passed only because each contains a keyed load whose key may be a string, which kept every built-in.

The coordinator had suspected the cause before the merge: symbol-keyed lookups. `prune.ts` collected keys from reachable code's 64-bit constants, and recognised a constant as a key only when it was the pointer of an image string (`image.stringAt(t)`). The built-ins under a well-known symbol key, `RegExp.prototype[@@replace]` and the others, are reached through the symbol: `StringPrototypeReplace` calls `GetMethod(searchValue, SymbolReplace())`, and `SymbolReplace()` compiles to the pointer of the image's symbol, which is not a string. The pruning therefore saw that `String.prototype.replace` was reachable, but not that the key `@@replace` was, and pointed `RegExpPrototypeReplace`'s slot at the abort. The fix adds the inverse lookup to the image:

```ts
  /** the property key `@@<name>` when t is a well-known symbol of the image (prune.ts: a symbol reachable code names is
   * a key it can use, as a string is), else undefined */
  symbolKeyAt(t: number): string | undefined {
    for (const n of WELL_KNOWN_SYMBOLS) if (this.named.get(wellKnownSymbolName(n)) === t) return `@@${n}`;
    return undefined;
  }
```

and the pruning's walk takes either:

```ts
      else if (v.kind === 'i64.const') {
        const t = Number(v.attrs.value);
        const fn = image.builtinFunctions.get(t);
        if (fn !== undefined) want(fn);
        const s = image.stringAt(t) ?? image.symbolKeyAt(t);
        if (s !== undefined && !keys.has(s)) {
          keys.add(s);
          for (const b of byKey.get(s) ?? []) want(b);
        }
      }
```

Since the built-in table already writes those keys as `@@replace` (section 3.3), `byKey` finds the built-ins under them with no further change. The five programs then printed node's output, with 144–155 built-ins pruned each. `prune.test.ts` gained a test on `regexpstrings`: every built-in under `@@replace`, `@@split` and `@@match` stays. With the rule reverted it fails with `AssertionError [ERR_ASSERTION]: RegExpPrototypeReplace (key @@replace)`.

The two tickets were each correct alone. #57's rule was written for a runtime in which every key was a string, and its header comment named the runtime's own lookups (`toString` in ToPrimitive, `next` in iteration) as keys reachable code names. This ticket added keys that are not strings, and the runtime's own lookups of them (`@@iterator` in GetIterator, `@@replace` in `String.prototype.replace`). The merged comment in `prune.ts` lists both kinds. The failure mode #57 chose, an abort rather than a silent wrong result, is what made the gap visible on the first run.

The checks after the merge, quoted from the diary (laptop, checks off): `npx tsc -p apps/js` clean; `lib6.ts` on Wasm over WHOLE's 47 programs, every one node's output, and natively over the six library programs; `node --test test/whole-wasm-15.test.ts test/whole-native-1.test.ts` 9 pass; `profile.test.ts` and `guards.test.ts` 19 pass; the ladder offline, all 7 rungs on every engine; `plans:update` and `plans.test.ts` 2 pass.

## 14. The review findings

Codex reviewed 589fd5b and reported two P2 findings; each was fixed in its own commit with a test that failed before the fix, and checked on mid, Wasm, native, the stress mode and the ign interpreter (diary, step 15).

### 14.1 `@@iterator` read twice

`Array.from(items)` read `items[Symbol.iterator]` to decide between the iterable path and the array-like path, then called `AppendIterated`, which called `GetIterator`, which read `items[Symbol.iterator]` again. `AddEntriesFromIterable`, used by the Map and Set constructors, did the same. When `@@iterator` is an accessor, its getter ran twice, and the method called was the second read's. The specification reads it once (GetMethod, then GetIteratorFromMethod). Spread, for-of and destructuring were correct, because they go through `GetIterator` alone.

The fix (984cfbe) splits `GetIterator` into the read and the call, as section 4.1 shows, and splits `AppendIterated` into `AppendUnchangedArray` (the array fast path, which runs no user code) and `AppendFromIterator`. `Array.from` now reads once and passes what it read:

```
  // read once: an accessor's getter runs once, and its method is the one called
  const method: Object = GetProperty(items, SymbolIterator());
  if (method != UndefinedConstant() && method != NullConstant()) {
    if (mapFn != UndefinedConstant() || !AppendUnchangedArray(a, items)) {
      AppendFromIterator(a, GetIteratorFromMethod(items, method), mapFn, thisArg);
    }
    return a;
  }
```

The test added to `iterators.js` is an object whose `@@iterator` getter counts its reads and returns the method only on the first:

```js
function readOnce(values) {
  const box = { reads: 0, o: {} };
  Object.defineProperty(box.o, Symbol.iterator, {
    get() {
      box.reads++;
      return box.reads === 1 ? function () { return values[Symbol.iterator](); } : undefined;
    },
  });
  return box;
}
```

passed through `Array.from` with and without a map function, `new Map`, `new Set`, spread and for-of. node prints each result with one read:

```
1,2,3 1
10,20,30 1
b 1
2 1
6,7 1
17 1
```

Before the fix, Wasm and native printed `uncaught TypeError: #<Object> is not iterable` at the first `Array.from`: the second read returned `undefined`. A getter that returns a different value each time is unusual in real code, but the double read is also observable through any side effect of a getter, and through Proxy traps once Proxy exists.

### 14.2 `Function.prototype[@@hasInstance]` on a non-callable

`InstanceOf` had a shortcut: when the right-hand side's `@@hasInstance` is the default one, `Function.prototype[@@hasInstance]`, skip calling it and run `OrdinaryHasInstance` directly, since that is what the default handler does. That is true only when the right-hand side is callable. The default handler checks `IsCallable(this)` first and returns `false` for a non-callable; `OrdinaryHasInstance` throws `TypeError: Right-hand side of 'instanceof' is not callable`. An object that borrows the default handler, `{ [Symbol.hasInstance]: Function.prototype[Symbol.hasInstance] }`, is not callable, so `({}) instanceof borrowed` must be `false`; the shortcut threw.

The fix (ae7a281) takes the shortcut only for a callable right-hand side:

```
  const h: Object = GetProperty(c, SymbolHasInstance());
  if (h != UndefinedConstant() && h != NullConstant() && (h != FunctionPrototypeHasInstanceFunction() || !IsCallable(c))) {
    if (!IsCallable(h)) deferred {
      ThrowTypeError(StringAdd(ToStringForMessage(h), " is not a function"));
    }
    return SelectBooleanConstant(ToBoolean(Call1(h, c, o)));
  }
  return OrdinaryHasInstance(c, o);
```

`symbols.js` gained the case and ordinary `instanceof` with a constructor function and with `Array`; node prints `false false true false true`. The first version of the test used `class Shape {}`, and the ign interpreter stopped with `not translated: main @1432: LdaConstant [54]: the constant is a constant V8 prints only the kind of`, a limit of the bytecode importer (a class's constant that node's listing prints only by kind), so the test uses `function Shape() {}`.

Both review fixes changed corpus programs, so both were recaptured under node 22.23.5 with the other listings reverted as before, and the counts that follow the corpus moved: tjs's integer functions to 91, coverage to 385 / 91 / 127.

## 15. What is open

- **Gate verdict on the merged tree.** r3349 passed on 3760f54. The merge with #57, the pruning fix and the two review fixes were checked locally on the laptop with checks off; the expected counts (apps/js 588 / 493, stress/js-gc 114) were computed, not measured by a gate run. GitHub Actions on the final heads had not finished when this report was written.
- **The test tail.** `gc.test.ts` with checks on (258 s on uu in r3349) is the longest file and was not split; the generic shares are by index and uneven; a cost-balanced share would even them.
- **Messages that need source text.** `#<Object> is not iterable` where V8 names the expression. Compiled code has no source text; CTK-JS-003's open question 8 stands.
- **The symbol-key inspector form** is checked only by a scratch program, because the hosts' node 24 prints it differently from node 22 in the interpreter tests.
- **Left out by design**: weak collections, generators and async iteration, BigInt (which keeps conversions.js out of WHOLE), Reflect and Proxy, named groups and the `u`, `v`, `d` flags, `normalize`, `localeCompare`, Intl, Map/Set subclasses, JSON's `rawJSON` and the reviver's source argument.
- **Front-end limits met along the way** (CTK-JS-001's, unchanged here): sloppy-mode mapped `arguments` is not translated, some nested array and object literals cannot be recovered from the source in whole compilation, and some class constants are printed by node only by kind.

## 16. Observations for a reviewer

- **A `TK_CHECKS` abort that the corpus does not reach.** `NormalizeProperties` in `runtime/maps.rtq` still casts each descriptor's key with `UnsafeCast<String>(DescriptorKey(d, i))` before adding it to the dictionary. A fast-mode object with a symbol key that is then normalised (for example by a `delete`) passes a Symbol through that cast. With checks off the cast is unchecked and the result is correct, because `DictionaryAddEntry` takes any key. With checks on it traps. This was checked for this report in a scratch copy of 968ee80 (`git archive`, with the js-011 worktree's `node_modules` copied, run under node 22.23.5): the program

  ```js
  'use strict';
  const k = Symbol('k');
  const o = { a: 1, b: 2 };
  o[k] = 3;
  delete o.a;
  console.log(o.b, o[k], Object.getOwnPropertySymbols(o).length);
  ```

  run with `src/cli.ts run norm.js --whole --engine wasm --check` printed `2 3 1` and `same output as node` with checks off, and `ctk-js: abort: an internal error` / `wasm trap: unreachable` / `DIFFERENT from node` with `TK_CHECKS=1`. The same program without the `delete`, and the same program with a string key in place of the symbol, both print node's output with checks on. Removing the cast in the scratch copy made the first program print node's output with checks on. It affects only checks-on builds; the fix is to cast to `Name` or not cast. No corpus program deletes a property from an object with a symbol key, which is why the suites did not see it.
- **`runWhole`'s `timeout`** has no dedicated test (the PR says so); it was checked by hand with a 1 ms limit.
- **`IsArrayIterationUnchanged`** checks four conditions per spread rather than keeping a protector cell. That is correct by construction and costs a few lookups per spread; whether it shows in a benchmark has not been measured (feature tickets do no timing).
- **`JsonEnter`'s cycle check** is a linear scan of the stack per object, as in V8. JSON nested thousands deep would be quadratic.
- **The forwarding chain** of a Map that is rehashed many times while an old iterator is alive is walked by that iterator on its next step; each old table stays reachable from the iterator until it steps. That is V8's behaviour and bounded by the number of rehashes, which is logarithmic in the table's size.
- **Pruning and new key kinds.** `prune.ts` now recognises string and well-known-symbol constants as keys. A future key kind reached by a constant (a private symbol the runtime uses as a key, for instance) would need the same treatment; the loud `PrunedBuiltin` abort will report it.

## 17. Key points

- Measuring which built-ins a bundle calls under node, against the runtime's table, finds the blocker when the compiled program's error names nothing; a census does not see a built-in that exists but refuses a case, which the second blocker of semver was.
- A symbol is a `Name` with a hash field fixed at birth from a counter, so every lookup structure that compares names by identity and hashes them by their field holds symbols without a second path.
- The well-known symbols are image objects, and the built-in table writes their keys `@@name`; a tool that enumerates keys by string (as PR #57's pruning did) misses them unless it knows that form.
- Iteration is the protocol (`@@iterator`, `next`, `return`), with an array fast path taken only when the protocol's result is provably the same; the conditions are checked on each use.
- Map and Set are ordered hash tables whose obsolete tables forward to their successors with the list of holes they removed; an iterator follows the chain and adjusts its index, which yields the specification's visiting rules without registering iterators anywhere.
- A receiver's identity hash lives in its property storage (PropertyArray slot 0 or the dictionary's slot 4), so objects keep their fast-mode maps and nothing depends on addresses the collector changes.
- JSON's and the URI functions' error messages are V8's byte for byte, positions and excerpts included, because corpus outputs are compared with node's.
- A test file is the gate's smallest unit, and the cost of a whole-program test is the compilation of each program; files were therefore split into cost-balanced shares of programs per engine, not into per-engine copies of the same programs.
- A file with no tests counts as one pass in node's summary; files that skip an engine register one skipped test saying why.
- Two correct changes can combine into a wrong one: pruning by string keys was sound until keys could be symbols, and the abort it puts in pruned slots is what made the gap visible immediately.

## Sources

- Pull request: `gh pr view 58 --repo go-go-golems/compiler-toolkit` (title, description, head `ctk-js-011/library`, merged 2026-12-10T04:08:35Z as 968ee80); `gh api repos/go-go-golems/compiler-toolkit/pulls/58/comments` (the two Codex findings and the replies naming 984cfbe and ae7a281); `gh api repos/go-go-golems/compiler-toolkit/issues/58/comments` (the Codex review summary of 589fd5b); `gh run list --branch ctk-js-011/library`, `gh run list --branch main`, `gh run view 48465421144|48467942994|48468967062|48469715031 --json headSha,status,conclusion`.
- Repository, after `git fetch origin`: `git log 968ee80^1..968ee80^2` (24 commits, 5 merges), `git diff --stat 968ee80^1 968ee80` (151 files, +12,181 −788; without `ttmp/` 143 files, +10,930 −788; `apps/js/corpus` 18 files, +6,561), `git show a599729` (the merge with #57 and its message), `git diff a599729^1 a599729 -- apps/js/src/prune.ts apps/js/src/image.ts`, `git show 369a3a1:apps/js/src/prune.ts` and `git diff 369a3a1 968ee80 -- apps/js/src/prune.ts` (#57's header and walk before the fix), `git show 984cfbe`, `git show ae7a281`.
- Code read in an extracted copy of 968ee80 (`git archive`) under `/tmp/claude-1000/s/183685462892/scratchpad/r5758/`: `apps/js/runtime/{symbols,iterate,collections,json,uri,regexp-methods,values,maps,keys,inspect,base}.rtq`, `apps/js/src/{prune,builtins,image}.ts`, `apps/js/src/rtq/symbols.ts`, `apps/js/test/{whole-helpers.ts,whole-wasm-3.test.ts,prune.test.ts,stress/gc-helpers.ts}`, `apps/js/package.json`, `apps/js/corpus/{symbols,iterators,collections,json,regexpstrings,uri}.{js,stdout}`, `.gate.d/37-suites-js-gc.ts`, `.gate.d/10-suites-packages.ts`.
- Ticket `ttmp/2026/12/09/CTK-JS-011--apps-js-the-library-in-compiled-code-json-map-set-symbol-and-iterators-the-string-and-regexp-methods-and-ladder-rungs/`: `design-doc/01-the-library-in-compiled-code-…md` (§1–§8, including §6 what was left out and §8 the changes made while building), `log/01-diary.md` steps 1–15 (the source of every attributed measurement, failure, gate result and count not run for this report).
- Earlier vault reports for PRs #39, #46, #48, #49, #50, #54 and #56 (the wikilinks above), read for context and links.
- Run for this report, read-only, in a second scratch copy of 968ee80 (`git archive` without `ttmp/`, with `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-011/node_modules` copied) under `/tmp/claude-1000/s/183685462892/scratchpad/r58full/`, with node 22.23.5 from `~/.cache/ctk-js/`: `node --conditions=ctk-source src/cli.ts run <program>.js --whole --engine wasm --check` for the three probe programs of section 16, with `TK_CHECKS` off and on, and once with the cast in line 350 of `runtime/maps.rtq` removed in that copy (restored after). These were correctness checks; no timed run was made, and no figure in this report comes from them except the outputs quoted in section 16. Nothing in the repository, its worktrees or the gate hosts was changed.
