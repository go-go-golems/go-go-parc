---
title: "A precise copying collector for compiled JavaScript: roots reloaded after every call that may collect, visitors from the class declarations, and a collection at every allocation"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-005/collector
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/49
tickets: [CTK-JS-005]
tags: [compiler-toolkit, ctk-js, javascript, garbage-collection, cheney, gc-roots, write-barrier, card-table, heap-verifier, mid, rtq, project-report]
status: merged
---

# A precise copying collector for compiled JavaScript

apps/js compiles JavaScript to WebAssembly and to native code through mid, the toolkit's IR. Until this pull request a compiled program allocated every string, closure, context and boxed number from a bump pointer that never went back: the heap grew by `memory.grow` until memory was full. CTK-JS-005 adds a garbage collector. It is **precise**: every word it treats as a reference is known to be one. It is **moving**: it copies the live objects to a fresh space and updates every reference to them. The collector itself is written in rtq, apps/js's runtime language; the parts that depend on the target (where compiled code keeps its references) are handled by a new mode of a mid pass, so one mechanism serves mid's interpreter, WebAssembly and native code alike.

The pull request is [#49](https://github.com/go-go-golems/compiler-toolkit/pull/49), "CTK-JS-005: a precise copying collector for compiled JavaScript", branch `ctk-js-005/collector`, merged to `main` on 2026-12-09 as 4c4e716. Its range is `4c4e716^1..8b755f1`: 19 commits, of which 5 are merges (three of CTK-JS-003's branch while both were in progress, two of `main`). The net change is 29 files, +2,892 −84. The core is three files: `apps/js/runtime/gc.rtq` (483 lines: the allocator's slow path, the collection, the heap verifier), `apps/js/src/rtq/gc.ts` (469 lines: the memory layout, the marks, the write barrier, the code generated from class declarations) and the precise mode of `packages/mid/src/opt/gcroots.ts` (+280). This report explains why the collector is precise and moving and why it is Cheney's algorithm, what precision requires of compiled code and how mid's pass provides it, how object layouts and visitors come from the rtq class declarations, why the image needs a write barrier, how one collection proceeds on a small heap, what the heap verifier checks, what the stress mode proved, the bug a reviewer found, and the interaction found when `main` was merged. It makes no timing claims about the engine.

**Headline facts:**

| | |
|---|---|
| algorithm | Cheney's copying collector over two semispaces (4 MiB each at first), growing by `memory.grow`; forwarding by overwriting the map word; the old space filled with the byte 0xF1 after each collection |
| roots | the root stack (a region of linear memory every word of which is a tagged value or zero), the pending exception, the image's dirty cards |
| compiled code | `keepGcRoots(ir, { mode: 'precise', … })` in packages/mid: values the front ends mark as tagged are stored on the root stack before each call that may collect and reloaded after it, with an SSA repair; it runs before mid's optimizer |
| layouts | sizes and tagged-field visitors generated from the rtq class declarations: 18 concrete classes, 8 visitor cases |
| image | cards of 512 bytes, one byte each; `WriteBarrier(slot)` after every store of a tagged field into an existing object; a first-object table per card |
| verifier | `VerifyHeap`, six rules, before and after every collection with `--verify-heap` (by default under `TK_CHECKS`) |
| stress | `--gc-interval N --verify-heap`; with N = 1, 20 programs compiled whole and 10 run mixed print node's output on Wasm and native code: 60 runs per architecture, the gate suite `stress/js-gc` |
| tests | packages/mid `gcroots-precise.test.ts` (7, a mock moving collector); apps/js `gc.test.ts` (9: random graphs, growth, the review's case, broken heaps, a missing visitor field) |
| gates | `test` r2589 PASS; `checkpoint` r2646 PASS (`stress/js-gc` 60 on x64 and arm64); `pr` r2707 PASS on the final tree (section 13) |

> [!summary]
> - **Precise because WebAssembly cannot read its own stack.** A collector running in Wasm cannot see the values compiled code keeps in locals, and the native backends emit no stack maps. Compiled code therefore writes its live references to a root stack in linear memory before each call that may collect, and reads them back after it. The same code does this on every engine.
> - **Moving requires reloading, and reloading requires running first.** A copy of a reference saved before a collection is stale after it. mid's pass reloads every saved value after the call and rewrites every later use to the reload; it runs before the optimizer so that no derived address computed from the old value survives the call.
> - **Everything the collector knows about a class is generated.** Sizes and the offsets of tagged fields come from the rtq class declarations, so the regular-expression classes merged from PR #48 were covered without a change to the collector.
> - **The image does not move, so stores into it are recorded.** A card table marked by a write barrier tells the collector which image objects may point into the heap; a collection scans those cards instead of the whole image.
> - **Every collection is checkable.** The stress mode makes every allocation a collection and runs the heap verifier before and after each. Under it, every program that compiles today prints node's output on Wasm and native code on both architectures.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Milestone 1 - V8's Bytecode as an SSA IR, Integer Functions Compiled Through mid, and a Runtime Language With Its First Compiler - A Technical Deep Dive]] introduced ign, tjs, mid and rtq; [[PROJECT REPORT - compiler-toolkit - ctk-js After Milestone 1 - Cold Blocks, Overflow Branches, Seven Packages That Fail at Once, and a Plan to Compile All of ign - A Technical Deep Dive]] laid out the tickets CTK-JS-003 to CTK-JS-007, this one among them; [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46, CTK-JS-003) built the heap this collector manages and the root stack it scans; [[PROJECT REPORT - compiler-toolkit - The WASI Runners Move to apps-wasm - What a Host and an Engine Runner Are, and Why apps-js Stopped Reaching Through apps-c - A Technical Deep Dive]] (PR #47) and [[PROJECT REPORT - compiler-toolkit - ctk-js Regular Expressions in the Runtime - Patterns Compiled to Programs of Smis, a Backtracking Matcher That Never Allocates, and One Case Table From node - A Technical Deep Dive]] (PR #48) were merged into this branch before it landed; [[PROJECT REPORT - compiler-toolkit - gated's apps-js Jobs and Frozen Scenarios - Suites Sized From the Job Database, the Ladder on Every test, a Fixed Scheduler Workload - A Technical Deep Dive]] describes how the gate sizes a suite such as `stress/js-gc`.

## 1. The vocabulary

- A **tagged value** is a 64-bit word that is either a **Smi** (a small integer, stored in the upper 32 bits, with the lower 32 bits zero) or a **heap pointer** (the object's address plus 1, so its low two bits are 01). apps/js's runtime uses this i64 tagging; the collector supports only it.
- The **map** of a heap object is its first word, a tagged pointer to a `Map` object that holds the object's instance type and, for fixed-size classes, its size. Every map's own map is the **meta map**.
- A **root** is a tagged value outside the heap through which the program can reach heap objects. An object is **live** when a chain of references from some root reaches it.
- A collector is **precise** when it knows for every word it examines whether that word is a tagged value. A **conservative** collector treats any word that looks like a pointer as one, and so cannot move the object it points to (the word might be an integer).
- A **moving** collector relocates live objects and must update every reference to them. A **copying** collector moves every live object, from **from-space** to **to-space**; the two **semispaces** swap roles at each collection.
- A **forwarding word** replaces the map word of an object that has already been copied. It holds the copy's tagged address plus 2, so its low bits are 11, which no map word or Smi has.
- The **image** is the part of memory built at compile time: interned strings, shared function infos, the built-in objects, the global object. Compiled code refers to image objects by constant addresses, so the image never moves and is never collected. Below it is the **roots region** (maps, oddballs, the empty string and array), which never changes at run time.
- The **root stack** is a region of linear memory between the image and the heap, with its top in global 4 (`root_sp`) and its limit in global 5. CTK-JS-003 created it for call arguments; this ticket also puts compiled code's saved references there.
- A **collecting call** is a call that may reach `CollectGarbage`, directly or transitively. A value is **live across** a call when it is defined before the call and used after it.
- A **card** is a 512-byte slice of the image. The **card table** has one byte per card; a card is **dirty** when an image object in it may hold a pointer into the heap. The **write barrier** is the code that dirties a card after a store.
- **mid** is the toolkit's low-level SSA IR. Its values are typed `i32`, `i64`, `f64` or `ptr`; it has volatile loads and stores, globals, and block parameters in place of phi nodes. A **side table** attaches extra facts to values (`COLD`, and now `GC_ROOT`).
- **tjs** is apps/js's typed IR between V8's bytecode (ign) and mid; each tjs value has a representation, and `tagged` is one of them. **rtq** is apps/js's runtime language, modelled on V8's Torque: classes describe heap objects, builtins are functions, macros are inlined.
- A program is compiled **whole** (CTK-JS-003) when every function, the runtime and the image are one module started through WASI; it runs **mixed** (CTK-JS-002) when node's interpreter runs the program and calls compiled versions of its functions through boundary entries.

## 2. Why a precise, moving, copying collector

The design document (design-doc/01 §3) starts from three facts of the code, each confirmed in the source by the design agent (`log/01-diary-design.md`), and one fact about the test the roadmap asks for.

**WebAssembly cannot read its own stack.** A Wasm function's locals and its operand stack are not in linear memory. A collector that runs inside the module sees only linear memory, so it cannot find the references a compiled function holds in locals. Natively, values live in registers and in spill slots whose layout only the register allocator knows, and none of the toolkit's backends emits stack maps. A conservative scan of the native stack would still leave Wasm without an answer. The only mechanism that works on every engine is for compiled code itself to write its live references where the collector can read them. mid already had a pass that does this for MicroPython's collector (`keepGcRoots`, CTK-024), which is conservative and non-moving.

**A moving collector must also make the code use the updated references.** The existing pass stores every live `ptr`, `i32` and `i64` value into a frame slot before each collecting call and never reloads them (its header: "The GC does not move objects, so the values are only copied out, never reloaded"). That is correct for MicroPython. For a moving collector it fails twice: an `i64` holding a double's bits or a plain integer would be "updated" as if it were a pointer, and the code would go on using the old address after the call.

**mid frames hold raw data too.** `frame.enter` and `stack.slot` take space on a shadow stack in linear memory on every target, but CTK-JS-003's runtime keeps untagged words there. Nothing marks which frame words are tagged, so the collector cannot scan frames precisely.

**The test is a collection at every allocation.** The roadmap's acceptance check for this step is "output with a collection forced at every allocation". If a collection's cost grew with the image or the total heap, that test would be unaffordable; it must grow only with what is live.

These facts select the design. Precision comes from the front ends, which know which mid values are tagged and say so. The references live on a dedicated root stack where every word is tagged or zero, so the collector scans it as an array with no frame layouts to parse. Copying collection touches only live objects, keeps bump allocation (the inline fast path that compiled code already has), compacts the heap, needs no mark bits or free lists, and fits in a few hundred lines of rtq. The design's table of alternatives (§6):

| Chosen | Alternative | Why not |
|---|---|---|
| Cheney copying, two semispaces | mark-compact (mark, compute forwarding addresses, update, slide) | three passes over the heap and a forwarding table or field; its advantages (no space overhead, order preserved) do not matter yet |
| | mark-sweep, non-moving, with free lists | `gcroots` could stay as it was, but allocation needs free lists instead of a bump pointer, the heap fragments, and later steps (a generational young space, the optimizing tier's allocation folding) assume a moving young generation |
| | Bartlett's mostly-copying collector, conservative for the native stack | Wasm cannot scan its stack at all, so precise roots are needed anyway; it would be two mechanisms instead of one |
| a root stack | frame slot areas linked into a chain (LLVM's shadow-stack GC) | the same information with a frame header to parse; the root stack is a flat array |
| | stack maps from the backends | none of the backends emits them, and Wasm has no equivalent |
| the root pass before the optimizer, with reloads | after the optimizer, as the conservative mode runs | the optimizer may keep an address derived from a reference live across a call, which no reload can repair afterwards |
| card marking for the image | a store buffer of slot addresses | repeated stores to one slot fill a store buffer; a card is marked once |
| | scanning the whole image at each collection | a collection would cost the image's size, once per allocation under stress |

The costs of this choice are stated in the design: twice the memory of the live data, and large long-lived objects copied at every collection. Both matter when timing returns (CTK-JS-007 and later), which the user deferred: "we don't care about timing for any of this work, only once significantly bigger packages start working".

## 3. The memory of a module that collects

A module collects when it has a root stack: whole programs and CTK-JS-002's program modules (mixed mode). The runtime is lowered to mid before the memory is laid out, so `finishGc` (called at `RuntimeModule.finish`) places the collector's parts after the root stack and writes their addresses into a 32-byte **descriptor** at a fixed address just past the roots region (896 on the merged tree; the design's 832 moved when PR #48's two regexp maps lengthened the roots region), which the rtq code reads at run time. In a module without a collector the descriptor is zero, and `AllocateRawSlow` only grows memory, as before.

```mermaid
flowchart LR
  A["roots region<br/>16 .. 880<br/>maps, oddballs,<br/>empty string/array"] --> D["descriptor<br/>896, 32 bytes"]
  D --> I["image<br/>4096 .. image end<br/>strings, SFIs, built-ins,<br/>global object"]
  I --> R["root stack<br/>1 MiB (whole)<br/>64 KiB (mixed)"]
  R --> C["card table<br/>1 byte / 512 B of image"]
  C --> F["first-object table<br/>1 i32 / card"]
  F --> S["scratch<br/>256 B"]
  S --> X["semispace A<br/>4 MiB"]
  X --> Y["semispace B<br/>4 MiB"]
  Y --> G["grown regions<br/>memory.grow"]
  style R fill:#fde68a
  style X fill:#bbf7d0
  style Y fill:#bbf7d0
```

The collector's mutable state is five globals after CTK-JS-003's seven:

| Global | Name | Meaning |
|---|---|---|
| 0, 1 | `top`, `limit` | the bump pointer and the address the inline fast path allocates below |
| 2 | `pending_exception` | the exception being propagated (a root) |
| 3 | `gc_interval` | the stress interval (0: off) |
| 4, 5 | `root_sp`, `root_limit` | the root stack's top and end |
| 6 | `abort` | the reason of the last abort |
| 7, 8 | `gc_space`, `gc_space_end` | the current semispace |
| 9, 10 | `gc_other`, `gc_other_end` | the other semispace, the next to-space |
| 11 | `gc_countdown` | allocations left before the stress mode's next collection |

The test module used for the trace in section 7 shows a concrete layout. It has the runtime's image, a 4 KiB root stack and 64 KiB semispaces:

```text
image end 57360 root stack base 57360 gc layout {"interval":0,"verify":true,"imageStart":4096,"imageEnd":57360,
  "cards":61456,"cardCount":105,"firstObjects":61568,"scratch":61992,"space":62248,"semispace":65536}
```

The image spans 53,264 bytes, so 105 cards; the card table takes 105 bytes at 61456, the first-object table 420 bytes at 61568, the scratch area 256 bytes at 61992, and the first semispace starts at 62248.

## 4. Roots: what precision requires of compiled code

### 4.1 Which values are roots

| Root | Where the collector finds it |
|---|---|
| tagged values that compiled code holds across a collecting call | the root stack, written by the precise pass (4.3) |
| the arguments of calls in progress | the root stack: CTK-JS-003's uniform calls already reserve their argument areas there |
| the pending exception | global 2 |
| image objects that point into the heap | the dirty cards of the image (section 6) |
| the roots region | not a root: it never points into the heap |

Pointers from the heap into the image or the roots region are not followed: those objects never move and are never freed.

### 4.2 The root stack protocol

A function that holds tagged values across a collecting call reserves *n* words of the root stack, *n* being the largest number of tagged values live across any one of its collecting calls. Before each collecting call it stores the values live across that call into the first *k* words and zeros into the rest; after the call it loads them back. Before every way out (`ret`, tail calls, `exn.propagate`) it gives the words back. In outline (design-doc/01 §5.3):

```text
entry:    base = global.get root_sp;  top = base + 8n
          if top > root_limit: call RootStackOverflow(); unreachable
          global.set root_sp, top
call c:   i64.store volatile base + 8i, v_i      (i < k; words k..n-1 get 0)
          r = call ...
          v_i' = i64.load volatile base + 8i     (every later use of v_i uses v_i')
ret:      global.set root_sp, base
```

Every word below `root_sp` is therefore a tagged value or zero at any moment a collection can happen, which is what lets the collector treat the root stack as a plain array. The entry does not clear the area: every collecting call writes all *n* words before it is made, and a collection can happen only inside a collecting call, so no word is read before it is written ("As built (phase A)", design §5.3). Since compiled JavaScript's exceptions are ordinary returns of a sentinel (CTK-JS-003), every way out of a function restores `root_sp`; a trap ends the program.

### 4.3 Marks: the front ends say which values are tagged

The pass cannot tell from a mid value's type whether an `i64` is a tagged reference or a double's bits. The front ends can, so they mark. `tagged(v)` in `src/rtq/gc.ts` records the fact in mid's new side table `GC_ROOT`:

```ts
/** mark a mid value as a tagged value (a root for the precise pass); returns it */
export function tagged<T extends V>(v: T): T {
  GC_ROOT.set(v, true);
  return v;
}
```

Three lowerings call it. The tjs lowerings (`lower.ts` for mixed mode, `whole.ts` for whole programs) mark every value whose tjs representation is `tagged`, parameters included:

```ts
(f.params as V[]).forEach((p, i) => out.set(p, p.rep === 'tagged' ? tagged(params[i]) : params[i]));
// ...
if (r) out.set(v, v.rep === 'tagged' ? tagged(r) : r);
```

The rtq lowering marks every expression of a tagged rtq type, every tagged builtin parameter, and the value bound by a `catch`. The pass closes the marked set under block parameters and `select`: a block parameter one of whose incoming arguments is a root is a root, and so is a `select` of one. Front ends therefore mark only the values they create; the block parameters that mid's SSA builder introduces for their variables follow automatically. Constants are never saved: they do not move, and the code can rematerialize them.

The rtq lowering needed one ordering change. `a.objects[i] = f()` used to compute the element's address before evaluating `f()`. That address is an untagged `i32` derived from `a`; if `f` allocates and a collection moves `a`, the store goes into the old copy. The lowering now evaluates the stored value first:

```ts
// the value first: it may allocate, and an element's address is an untagged pointer into the object, which
// a collection would leave pointing into the old copy (the root pass rejects one live across a call)
const v = this.expr(s.value, f);
const where = this.element(t, f);
rt.store(where.at, where.type, v);
if (where.tagged) writeBarrier(rt, where.at);
```

### 4.4 A function before and after the pass

The corpus program `counter.js` makes a closure over a context slot:

```js
function makeCounter(start) {
  let n = start;
  return function next(step) {
    n = n + step;
    return n;
  };
}
```

The mid code of `next` (its uniform entry `next#call(closure, receiver, newTarget, argc, argv)`) is printed below before and after `keepRoots`, from a scratch copy of `compileWhole` with a hook before the pass (the copy changes nothing else). Before the pass:

```text
fn next#call(%0, %1, %2, %3, %4) {
  entry:
    %5 = i32.const 0
    %7 = i32.lt_s %5, %3
    br %7, have_argument2(), no_argument3()
  b0:
    %14 = i32.const 0
    %15 = i32.const 2
    %16 = call LoadContextSlot(%13, %14, %15)
    %17 = i64.const 53281
    %18 = call JSThrowIfHole(%16, %17)
    %19 = i64.const 817
    %20 = i64.eq %18, %19
    br %20, propagate(), ok1()
  argument1:
    %6 = arg
    %13 = call FunctionContext(%0)
    jump b0()
  have_argument2:
    ...
    %11 = i64.load %10 align=8
    jump argument1(%11)
  no_argument3:
    %12 = i64.const 657
    jump argument1(%12)
  ok1:
    %21 = call GenericAdd(%16, %6)
    %22 = i64.const 817
    %23 = i64.eq %21, %22
    br %23, propagate(), ok2()
  propagate:
    %30 = i64.const 817
    ret %30
  ok2:
    ...
    %26 = call StoreContextSlot(%13, %24, %25, %21)
    ...
    %29 = call LoadContextSlot(%13, %27, %28)
    ret %29
}
```

`%6` is `step` (the argument, or `undefined`, the tagged constant 657, when it is missing), `%13` the closure's context, `%16` the value of `n`. 817 is the tagged address of the `exception` root, the sentinel that a throwing call returns. After the pass:

```text
fn next#call(%0, %1, %2, %3, %4) {
  entry:
    %31 = global.get global=4, ty="i32"
    %32 = i32.const 24
    %33 = i32.add %31, %32
    %34 = global.get global=5, ty="i32"
    %35 = i32.gt_u %33, %34
    br %35, root_stack_overflow(), roots_reserved()
  b0:
    %14 = i32.const 0
    %15 = i32.const 2
    %16 = call LoadContextSlot(%13, %14, %15)
    %17 = i64.const 53281
    i64.store %31, %6 align=8 volatile
    i64.store %31, %13 offset=8 align=8 volatile
    i64.store %31, %16 offset=16 align=8 volatile
    %18 = call JSThrowIfHole(%16, %17)
    %36 = i64.load %31 align=8 volatile
    %37 = i64.load %31 offset=8 align=8 volatile
    %38 = i64.load %31 offset=16 align=8 volatile
    %19 = i64.const 817
    %20 = i64.eq %18, %19
    br %20, propagate(), ok1()
  ...
  ok1:
    i64.store %31, %37 align=8 volatile
    %39 = i64.const 0
    i64.store %31, %39 offset=8 align=8 volatile
    i64.store %31, %39 offset=16 align=8 volatile
    %21 = call GenericAdd(%38, %36)
    %40 = i64.load %31 align=8 volatile
    %22 = i64.const 817
    %23 = i64.eq %21, %22
    br %23, propagate(), ok2()
  propagate:
    %30 = i64.const 817
    global.set %31, 4
    ret %30
  ok2:
    ...
    %26 = call StoreContextSlot(%40, %24, %25, %21)
    ...
    %29 = call LoadContextSlot(%40, %27, %28)
    global.set %31, 4
    ret %29
  roots_reserved:
    global.set %33, 4
    %5 = i32.const 0
    %7 = i32.lt_s %5, %3
    br %7, have_argument2(), no_argument3()
  root_stack_overflow:
    call RootStackOverflow()
    unreachable
}
```

What to notice:

- The entry's original values moved to a new block, `roots_reserved`. The entry now computes the reservation (3 words, 24 bytes), branches to a cold overflow block past the limit, and otherwise sets `root_sp`. Both `ret`s give the words back with `global.set %31, 4`.
- `LoadContextSlot` and `StoreContextSlot` get no stores: they do not allocate, so they cannot reach `CollectGarbage`. Only `JSThrowIfHole` (which allocates a `ReferenceError` when `n` is still in its temporal dead zone) and `GenericAdd` (which may allocate a HeapNumber or a string) are collecting calls.
- Before `JSThrowIfHole`, three values are live across it: `step`, the context and `n`. They are stored, and after the call each is reloaded as a new SSA value (`%36`, `%37`, `%38`).
- `GenericAdd` is called with the reloads, `%38` and `%36`, not the originals. Across it only the context is live, so the pass stores the reload `%37` into word 0 and zeros into words 1 and 2; the stores before a later call are uses too, so they store the latest reload.
- After `GenericAdd`, the context is reloaded as `%40`, and both context-slot calls in `ok2` use `%40`. No use after a collecting call refers to a value defined before it.
- `%0`, the closure, is not saved: it is dead after `FunctionContext(%0)`. In `makeCounter`, the context passed to `CreateClosure` is not saved either, because it is dead after that call. A callee saves its own tagged parameters across its own collecting calls.

For the whole `counter` module, which includes the runtime's builtins before dead functions are removed, the pass reported `{"calls":578,"stores":1033,"functions":99,"maxBytes":64,"reloads":495}`: 99 of 217 functions reserve root-stack words, and the largest reservation is 8 words.

### 4.5 The SSA repair, and why the pass runs first

A reload is a new definition of the same logical variable, so after a call that is reached on only some paths, the code needs a merge. The pass uses mid's `SsaBuilder` as an updater: each saved value becomes a variable defined at its original definition and at each reload, and every use reads the definition that reaches it, with a new block parameter where paths with different definitions meet. The mid test "the SSA repair at a merge of a path with the call and one without" checks exactly that shape: `a` is used after a join of a path that collects and a path that does not, and after the pass the join block has one parameter carrying either `a` or its reload.

The pass runs right after lowering to mid and before the optimizer, the opposite of the conservative mode's "run it last". After it, every use dominated by a collecting call refers to a reload, which is a fresh SSA value. GVN cannot merge an address computed from the old value with one computed from the reload, because they are different values; volatile loads are neither forwarded from the volatile stores (`gvn.ts` skips volatile accesses) nor hoisted out of loops (`licm.ts` likewise); and an inlined callee brings its own reservation, saves, reloads and release, so the caller's values saved around the original call stay on the root stack while the inlined body runs. Run after the optimizer, the pass would face code where LICM or GVN had already kept an address derived from a reference live across a call, and a reload of the reference would not fix the address.

The one thing the pass cannot repair is an **untagged derived pointer** live across a collecting call: an `i32` computed from a root by `i32.wrap_i64`, `i32.add` or `i32.sub`. Under `TK_CHECKS` the pass rejects one, naming the function and the value. The element-store reordering in 4.3 removed the one case the rtq lowering produced.

### 4.6 Testing the pass without a real collector

packages/mid cannot reach the backends (they depend on it), so `gcroots-precise.test.ts` tests the pass on mid's interpreter with a mock moving collector written in mid. `collect` moves every cell of a toy heap's current half to the other half, writes the poison value `0xdead` into the old cell, and updates every root word on the root stack. A program that reads its cells after a collection computes the right result with the pass and reads the poison without it. The first version of the mock moved only the cells the roots named, so without the pass nothing moved and the "missed without the pass" assertion could not fail (`actual: 90n, expected: 90n, operator: 'notStrictEqual'`, diary step 2); it was rewritten to move every cell.

The seven tests cover two roots in a loop (before and after `optimizeMid`), the merge repair, a value live across two calls with roots reached through a block parameter and a `select`, an inlined callee, recursion with an overflow that calls the overflow function and traps, the derived-pointer check (only under `TK_CHECKS`), and calls that cannot reach the collector. Run for this report on the merged tree:

```text
ok 1 - precise: roots kept across collections in a loop, missed without the pass
ok 2 - precise: the SSA repair at a merge of a path with the call and one without
ok 3 - precise: a value live across two calls, roots through a block parameter and a select
ok 4 - precise: an inlined callee keeps its own reservation, saves and reloads
ok 5 - precise: recursion holds a word per frame, and an overflow calls the overflow function and traps
ok 6 - precise: under TK_CHECKS, an address derived from a root and live across a collecting call is an error
ok 7 - precise: calls that cannot reach the collector keep nothing; the mode needs a root stack
# tests 7
# pass 7
```

(7 of 7 with `TK_CHECKS=1` as well.) The inlining test found a bug while it was being written: a function's parameters are not values of any block in mid (`fn.params`), so the first `rootsOf` never saw them and the repair had no block for their definition (`570056n !== 56n`). Roots now include the parameters, defined where the entry begins.

## 5. Layouts and visitors from the class declarations

A copying collector needs two facts about every object: its size, to copy it and to step to the next object during the scan, and the offsets of its tagged fields, to evacuate them. Writing those by hand for each class is how collectors acquire bugs: a field added to a class and forgotten in the visitor leaves a stale pointer after the first collection. The design's principle 4 is that everything the collector knows about a class is generated from the rtq declaration.

The runtime's heap classes are declared in `runtime/base.rtq` (and `number.rtq`, `regexp.rtq`):

```text
@abstract class HeapObject { map: Map; }
@abstract class Name extends HeapObject { hashField: uint32; }
@abstract class String extends Name { length: int32; }
@abstract class OneByteString extends String {}
class SeqOneByteString extends OneByteString { chars[length]: uint8; }
class ConsOneByteString extends OneByteString { first: String; second: String; }
@abstract class FixedArrayBase extends HeapObject { length: int32; }
class FixedArray extends FixedArrayBase { objects[length]: Object; }
class Context extends FixedArray {}
@abstract class JSReceiver extends HeapObject { properties: FixedArray; }
class JSObject extends JSReceiver { elements: FixedArrayBase; }
class JSFunction extends JSObject { shared: SharedFunctionInfo; context: Context; code: int32; }
```

`classShapes()` walks every concrete class with its ancestors and records the offsets of its fields of tagged type, its indexed field (offset, element size, the offset of its length field, whether the elements are tagged) and whether it descends from `JSObject`. Printed from the merged tree:

```text
Map                        type   1 size  32 tagged [0,24]         indexed null
Oddball                    type   2 size  24 tagged [0]            indexed null
SeqOneByteString           type   3 size  16 tagged [0]            indexed {"offset":16,"elementSize":1,"length":12,"tagged":false}
ConsOneByteString          type   5 size  32 tagged [0,16,24]      indexed null
FixedArray                 type   9 size  16 tagged [0]            indexed {"offset":16,"elementSize":8,"length":8,"tagged":true}
ByteArray                  type  11 size  12 tagged [0]            indexed {"offset":12,"elementSize":1,"length":8,"tagged":false}
Context                    type  10 size  16 tagged [0]            indexed {"offset":16,"elementSize":8,"length":8,"tagged":true}
JSObject                   type  12 size  24 tagged [0,8,16]       indexed null JSObject
SharedFunctionInfo         type  15 size  32 tagged [0,8,16]       indexed null
JSFunction                 type  14 size  48 tagged [0,8,16,24,32] indexed null JSObject
HeapNumber                 type  16 size  16 tagged [0]            indexed null
RegExpData                 type  17 size  40 tagged [0,8,16]       indexed null
RegExpCompiler             type  18 size  88 tagged [0,8,16,24,32] indexed null
... (18 classes)
```

`ConsOneByteString`'s tagged fields are the map at 0 and `first` and `second` at 16 and 24; `hashField` (8) and `length` (12) are raw. A `Smi`-typed field such as `SharedFunctionInfo.formalParameterCount` is tagged and visited; the visitor passes Smis through unchanged. The last two rows are the regular-expression engine's classes from PR #48. They entered this branch with the merge of `main` in 8b755f1, and the collector covered them without a line changed in `gc.ts`: that is principle 4 working as intended.

Two generated functions use the shapes. `HeapObjectSize(a)` reads the map's `instanceSize`; when it is zero (a class with an indexed field) it dispatches on the instance type to the class's formula, header plus length times element size, rounded up to 8. `visitTaggedFields(rt, a, visit)` dispatches on the instance type and calls `visit` on the address of every tagged field. Classes with the same visiting behaviour share one case: the 18 classes produce 8 cases.

```text
visitor cases: 8 for 18 classes
  [[0,24],null,null] -> Map
  [[0],null,null] -> Oddball, SeqOneByteString, InternalizedOneByteString, SeqTwoByteString, InternalizedTwoByteString, ByteArray, HeapNumber
  [[0,16,24],null,null] -> ConsOneByteString, ConsTwoByteString
  [[0],{"offset":16,"elementSize":8,"length":8,"tagged":true},null] -> FixedArray, Context
  [[0,8,16],null,24] -> JSObject, JSGlobalObject
  [[0,8,16],null,null] -> SharedFunctionInfo, RegExpData
  [[0,8,16,24,32],null,48] -> JSFunction
  [[0,8,16,24,32],null,null] -> RegExpCompiler
```

The visitor is generated into the rtq code at each place gc.rtq uses one, through extern macros (`EvacuateObjectFields`, `EvacuateImageObjectFields`, `VerifyObjectFields`, `VerifyImageObjectFields`), each with a different `visit` callback. Here are two of its cases as generated into `CollectGarbage` for the dirty-card scan, where `visit` is a call of `EvacuateImageSlot`; `%340` is the object's address and `%419` its instance type:

```text
  not_Oddball109:
    %444 = i32.const 5
    %445 = i32.eq %419, %444
    %446 = i32.const 8
    %447 = i32.eq %419, %446
    %448 = i32.or %445, %447
    br %448, visit_ConsOneByteString110(), not_ConsOneByteString111()
  visit_ConsOneByteString110:
    call EvacuateImageSlot(%340)
    %449 = i32.const 16
    %450 = i32.add %340, %449
    call EvacuateImageSlot(%450)
    %451 = i32.const 24
    %452 = i32.add %340, %451
    call EvacuateImageSlot(%452)
    jump visited105()
  not_ConsOneByteString111:
    %453 = i32.const 9
    %454 = i32.eq %419, %453
    %455 = i32.const 10
    %456 = i32.eq %419, %455
    %457 = i32.or %454, %456
    br %457, visit_FixedArray112(), not_FixedArray113()
  visit_FixedArray112:
    call EvacuateImageSlot(%340)
    %458 = i32.load %340 offset=8 align=4
    %459 = i32.const 16
    %460 = i32.add %340, %459
    %461 = i32.const 3
    %462 = i32.shl %458, %461
    %463 = i32.add %460, %462
    jump visit_loop114(%460)
  ...
  visit_each115:
    call EvacuateImageSlot(%464)
    %466 = i32.const 8
    %467 = i32.add %464, %466
    jump visit_loop114(%467)
```

Instance types 5 and 8 (one-byte and two-byte cons strings) share a case that visits offsets 0, 16 and 24; 9 and 10 (`FixedArray`, `Context`) share a loop over the elements from offset 16 to 16 + 8·length. For a `JSObject` the visitor also visits every word from the class's size up to the map's `instanceSize`, the in-object properties CTK-JS-004 will add. An unknown instance type stores reason 7 in `abort` and traps.

A last consequence of generated visitors concerns new objects. rtq's `new` of a class with tagged indexed elements (`FixedArray`, `Context`) now fills the elements with Smi zero. The space it allocates from may have been zapped, and a collection between the `new` and the stores that initialize the elements would otherwise make the visitor read zap words as pointers.

## 6. The image, the card table and the write barrier

Image objects do not move, but they are mutable. The global object gains properties, built-in objects change, and the string table's array is replaced when it grows. When such a store puts a heap pointer into an image object, that field becomes a root: the heap object must survive, and the field must be updated when the object moves. Scanning the whole image at every collection would find those fields, but would make a collection cost the image's size (53 KiB in the test module above, larger in a whole program), once per allocation under the stress mode. The remedy is a write barrier that records which parts of the image may hold heap pointers.

The barrier is the function `WriteBarrier(slot)`, generated by `defineWriteBarrier`; the rtq lowering calls it after every store of a tagged field or element into an existing object, and mid's inliner takes it into its callers. It costs one unsigned comparison when the slot is not in the image:

```ts
m.define(WRITE_BARRIER, ['i32'], [], (rt, slot) => {
  const g = m.memory.gc;
  const b = rt.b as unknown as B;
  if (g && g.cardCount) {
    const d = b['i32.sub'](slot, rt.int32(g.imageStart));
    const out = rt.label('not_image');
    rt.branchOut(b['i32.ge_u'](d, rt.int32(g.imageEnd - g.imageStart)), out);
    b['i32.store8'](b['i32.shr_u'](d, rt.int32(9)), rt.int32(1), { offset: g.cards, align: 0 });
    rt.ret();
    rt.bind(out);
  }
  rt.ret();
});
```

The barrier does not look at the stored value: a Smi stored into an image object dirties its card too, which costs a little scanning and is harmless. Stores that initialize a fresh object (`new`) have no barrier, since a fresh object is in the heap.

At a collection, `ScanDirtyCards` visits each dirty card: it clears the byte, then evacuates the tagged fields of every object that intersects the card, through `EvacuateImageSlot`, which marks the card again if the field still points into the heap after evacuation. A card stays dirty exactly as long as it holds a heap pointer. To find the objects intersecting a card without walking the image from its start, `finishGc` writes a **first-object table**, computed at compile time from `Image.objects` (the address of every image object, recorded by a new line in `Image.alloc`): for each card, the address of the last object that starts at or before the card's start.

The design's pseudocode marked the card of the *object's start*. Building it showed why that is wrong. Under the stress mode, `strmethods.js` failed the verifier's rule 5: a store into a slot of the string table's array, whose card was clean (diary step 4). A `FixedArray` spans several cards; the barrier had marked the card where the array begins, while the collector re-marks and the verifier checks the card of the *field*. The barrier now marks the card of the slot written, so all three agree on one address. The design document records the change in §5.9 "As built".

The card table is also the first half of a generational collector, with the image in the role of the old generation (design §5.4). Its second half, a separate old-space collector, is deferred until timing matters.

## 7. One collection, traced

`CollectGarbage(request)` is Cheney's algorithm:

```text
builtin CollectGarbage(request: int32): void {
  if (VerifyHeapEnabled()) { VerifyHeap(0); }
  const from: int32 = GcSpace();
  const fromEnd: int32 = GcSpaceEnd();
  const to: int32 = GcOther();
  const toEnd: int32 = GcOtherEnd();
  SetHeapTop(to);
  let r: int32 = RootStackBase();
  const rootsEnd: int32 = RootStackTop();
  while (r < rootsEnd) { EvacuateSlot(r); r = r + 8; }
  SetPendingWord(Evacuate(PendingWord()));
  ScanDirtyCards();
  let scan: int32 = to;
  while (scan < HeapTop()) {
    const size: int32 = HeapObjectSize(scan);
    EvacuateObjectFields(scan);
    scan = scan + size;
  }
  SetGcSpace(to); SetGcSpaceEnd(toEnd); SetGcOther(from); SetGcOtherEnd(fromEnd);
  if (VerifyHeapEnabled()) { VerifyHeap(1); }
  MemoryFill(from, 241, fromEnd - from);
  PrepareNextSpace(HeapTop() - to, toEnd - to, request);
  ResetLimit();
}
```

`Evacuate(w)` does the work for one word. A Smi (low bit 0) and a pointer outside from-space are returned unchanged. A pointer to an object whose map word has low bits 11 has been copied already, and the forwarding word minus 2 is the copy's tagged address. Otherwise the object is copied to `top`, `top` advances by its size, and its map word in from-space is overwritten with the copy's tagged address plus 2:

```text
macro Evacuate(w: uint64): uint64 {
  if ((w & 1) == 0) { return w; }
  const a: int32 = WordToAddress(w) - 1;
  if (a < GcSpace() || a >= GcSpaceEnd()) { return w; }
  const map: uint64 = LoadWord(a);
  if ((map & 3) == 3) { return map - 2; }
  const size: int32 = HeapObjectSize(a);
  const copy: int32 = HeapTop();
  if (copy + size > GcOtherEnd()) deferred { HeapExhausted(); }
  SetHeapTop(copy + size);
  MemoryCopy(copy, a, size);
  const t: uint64 = AddressToWord(copy) + 1;
  StoreWord(a, t + 2);
  return t;
}
```

The scan needs no queue or stack: to-space itself is the queue. Every copy is appended at `top`, and `scan` walks to-space from its start; when `scan` catches up with `top`, every object reachable from the roots has been copied and every field in to-space updated.

The trace below was made for this report on mid's interpreter, with the test module of section 3. A scratch script builds a small heap from the host, then performs `CollectGarbage`'s steps one by one through the runtime's own builtins (`EvacuateSlot` for a root or field, `EvacuateImageSlot` for an image field), computing which slots to visit with `classShapes()`. It then runs the real `CollectGarbage(0)` on an identical heap and compares the results. The heap:

- a `FixedArray` of three elements, held by root-stack word 0: a HeapNumber 1.5, the string `"hello"`, and the same HeapNumber again (a shared object);
- a HeapNumber 99 that nothing references;
- the string `"image ref"`, stored into slot 2 of an image `FixedArray` (the "holder"), followed by `WriteBarrier(slot)`.

```text
from-space [62248, 127784), to-space [127784, 193320), top 62376
objects: array 62248 number 62288 dead number 62304 "hello" 62320 "image ref" 62344
root stack word 0: ptr 62248 (FixedArray) ; image slot 53192 : ptr 62344 (SeqOneByteString)
card of the slot: 95 byte 1 ; first object of that card (table): 52664 ; holder at 53160
-- from-space before [62248, 62376)
  @62248  map word 0x0000000000000131  FixedArray, 40 bytes
  @62288  map word 0x0000000000000031  HeapNumber, 16 bytes
  @62304  map word 0x0000000000000031  HeapNumber, 16 bytes
  @62320  map word 0x0000000000000071  SeqOneByteString, 24 bytes
  @62344  map word 0x0000000000000071  SeqOneByteString, 32 bytes
```

The map words are tagged pointers into the roots region (0x131 is the `FixedArray` map at 304, plus 1). The slot 53192 is the holder's address 53160 plus the 16-byte header plus 2·8; its card is (53192 − 4096) >> 9 = 95, and the barrier has set that card's byte. The first-object table says card 95 is reached from the object at 52664, which starts before the card (card 95 begins at 52736) and extends into it. The strings' sizes follow the formula: 16 + 5 rounded up is 24, 16 + 9 rounded up is 32.

```text
1. top := to-space start 127784
2. EvacuateSlot(root stack word 0): now ptr 127784 (FixedArray) ; top 127824
   from-space array map word now 0x000000000001f32b (low bits 11: forwarding)
3. pending exception word 0x0000000000000311 (below the spaces: Evacuate returns it unchanged)
4. card 95 cleared, holder's fields evacuated: slot now ptr 127824 (SeqOneByteString) ; card byte 1 ; top 127856
5. the scan
   scan @127784 FixedArray (40 B): 4 tagged slots; fields now [ptr 127856 (HeapNumber), ptr 127872 (SeqOneByteString), ptr 127856 (HeapNumber)]; top 127856 -> 127896
   scan @127824 SeqOneByteString (32 B): 1 tagged slots; fields now []; top 127896 -> 127896
   scan @127856 HeapNumber (16 B): 1 tagged slots; fields now []; top 127896 -> 127896
   scan @127872 SeqOneByteString (24 B): 1 tagged slots; fields now []; top 127896 -> 127896
   scan reached top 127896: 112 bytes live
   from-space map words: array 0x000000000001f32b number 0x000000000001f373 dead 0x0000000000000031 hello 0x000000000001f383
```

Reading the steps:

1. To-space is empty; `top` is its start.
2. The root is evacuated. Only the array is copied, not what it references: its fields still point into from-space. The array's old map word becomes 0x1f32b = 127784 + 1 + 2, the forwarding word.
3. The pending exception holds 0x311, the tagged address of the `the_hole` root at 784: not in from-space, so unchanged.
4. Card 95 is cleared and the holder's fields are evacuated; `"image ref"` is copied to 127824, and because the slot still points into the heap the card is marked again. The copy order is the order of discovery, not of allocation: the image's string lands before the array's elements.
5. The scan visits the array first: its map word (in the roots region, unchanged) and its three elements. The first element copies the HeapNumber to 127856; the second copies `"hello"` to 127872; the third finds the HeapNumber's forwarding word (0x1f373 = 127856 + 3) and takes the copy's address, so the sharing is preserved. The strings and the number have no tagged fields besides their maps. The scan reaches `top` at 127896. The dead HeapNumber was never reached; its map word is still the HeapNumber map.

The real collection on the same heap:

```text
CollectGarbage(0) on the same heap: root ptr 127784 (FixedArray), slot ptr 127824 (SeqOneByteString),
  space [127784, 193320), top 127896, other [62248, 127784), limit 193320
same result as the steps: true
old space after: word at 62248 0xf1f1f1f1f1f1f1f1 ; card byte 1
-- the space after [127784, 127896)
  @127784  map word 0x0000000000000131  FixedArray, 40 bytes
  @127824  map word 0x0000000000000071  SeqOneByteString, 32 bytes
  @127856  map word 0x0000000000000031  HeapNumber, 16 bytes
  @127872  map word 0x0000000000000071  SeqOneByteString, 24 bytes
```

The step-by-step result and the real one agree on the root, the image slot, `top` and every byte of to-space. The remaining steps are visible in the globals: the spaces swapped (the current space is now [127784, 193320) and the other [62248, 127784)), the verifier ran after the swap (the module was built with it), the old space was filled with 0xF1 bytes, `PrepareNextSpace` found the other space large enough (112 live bytes fill far less than half of 64 KiB), and `ResetLimit` set `limit` to the space's end. Every word of the old space now reads 0xF1F1F1F1F1F1F1F1: a tagged pointer (low bits 01) to an address beyond linear memory's 1 GiB maximum, so any code that still holds a pointer into the old space traps on its first use instead of reading stale data.

## 8. Allocation, growth and the stress mode

Compiled code allocates inline: `Rt.allocate` bumps `top` and compares it with `limit`, and only its cold path calls `AllocateRawSlow`. The slow path is where the collector enters:

```text
builtin AllocateRawSlow(size: int32): int32 {
  if (!CollectorEnabled()) { return AllocateByGrowing(size); }
  const interval: int32 = GcInterval();
  if (interval != 0) {
    const left: int32 = GcCountdown() - 1;
    if (left <= 0) { SetGcCountdown(interval); CollectGarbage(0); }
    else { SetGcCountdown(left); }
  }
  if (HeapTop() + size > GcSpaceEnd()) {
    CollectGarbage(size);
    if (HeapTop() + size > GcSpaceEnd()) {
      CollectGarbage(size);
      if (HeapTop() + size > GcSpaceEnd()) { HeapExhausted(); }
    }
  }
  const at: int32 = HeapTop();
  SetHeapTop(at + size);
  ResetLimit();
  return at;
}
```

The second collection exists because of growth. After every collection, `PrepareNextSpace(live, size, request)` decides how large the next to-space must be: at least the current space's size, twice that when the survivors fill more than half of it, and in any case at least twice the live bytes plus the pending request (a large allocation). If the other space is already that large, nothing changes. Otherwise a new region is taken from the end of memory with `memory.grow`, and the older regions are abandoned: WebAssembly memory cannot shrink, and reusing them would need a free-region list (open question 2). So when a collection finds the space too full, it prepares a larger to-space, and the second collection moves the survivors into it, after which the request fits. The test "the space grows when the copies fill more than half of it" holds live data of 3/4 of a semispace and checks that the next to-space is twice the size and that the graph survives the move into it.

The **stress mode** is the same machinery with one change. `ResetLimit` sets `limit` to `top` itself when `gc_interval` is non-zero, so the inline fast path fails on every allocation and every allocation takes the slow path; there the countdown decides when to collect. With `--gc-interval 1`, every allocation is a collection, and with `--verify-heap` the verifier runs before and after each. Nothing else changes, so the program's output must be node's. The CLI exposes both: `run --whole --engine wasm|native|mid` or `run --compiled` with `--gc-interval N --verify-heap`. Run for this report:

```text
$ npm run -s js -- run corpus/counter.listing --whole --engine wasm --gc-interval 1 --verify-heap
11 13 105 16 function next 1
$ npm run -s js -- run corpus/counter.listing --whole --engine native --gc-interval 1 --verify-heap
11 13 105 16 function next 1
```

which is `corpus/counter.stdout`.

What the stress mode catches, by construction (design §5.7): a tagged value the front end did not mark (after a move it reads the zap word and traps, or reads whatever was later copied over); a missing reload; a derived pointer across a call; a store into the image without the barrier (rule 5); a builtin that keeps a raw character pointer across an allocation; a visitor that misses a field (section 9).

## 9. The heap verifier

`VerifyHeap(phase)` walks the roots region, the image and the current space object by object and checks six rules (design §5.6):

1. Every object starts at an 8-byte boundary, and its map word is a tagged pointer to a `Map` whose own map is the meta map.
2. Every tagged field is a Smi or a pointer to the **start** of an object in the roots region, the image or the current space.
3. No field points into the other space, and no word anywhere has the forwarding tag.
4. Every object keeps its class's invariants: CTK-JS-003's `VerifyString` on a string, `VerifyDictionary` on a receiver's properties (CTK-JS-004's `VerifyObject` will join).
5. Every image field that points into the heap is on a dirty card.
6. Every word of the root stack below `root_sp` is a Smi, zero, or a valid pointer by rule 2; so is the pending exception.

Rule 2 needs to know where objects start, so the verifier makes three walks. The first records each object's start in two bitmaps, one bit per 8 bytes (one for addresses below the image's end, one for the current space), written into the other semispace, which is free before a collection and holds only garbage after one. The second checks every field against the bitmaps (rules 2, 3, 5, 6). The third checks the invariants (rule 4), only after rules 1 to 3 have held for every object, because the invariants follow fields. The verifier allocates nothing. When it finds a broken rule it writes `ctk-js: heap verifier: broken rule R at address A` to standard error through `RawMessage`, which assembles the line from image strings and digits in the 256-byte scratch area and calls `fd_write` directly, then stores abort reason 7 and traps. (CTK-JS-003's `ReportAbort` allocated when the collector was built; since PR #46 it does not, but it says only the reason, and the collector's messages carry the rule and the address.)

Rule 4 arrived late. When the collector was built (phases C to E), CTK-JS-003 had no `VerifyString` or `VerifyDictionary` yet; they came with PR #46, and step 7 added the third walk with a new builtin, `VerifyInvariants(o)`, a `typeswitch` over the object's class. The rule immediately rejected `gc.test.ts`'s own random graphs: they made cons strings whose second half was any object with a fixed length of 13, which are not strings. The generator now makes sound cons strings, with a string as the second half and the length the sum of the halves.

`gc.test.ts`'s test "the heap verifier finds each broken heap" builds a small sound heap (an array on the root stack holding a string), checks that it verifies, and then breaks it in one way at a time, expecting abort reason 7 each time:

| Broken heap | Rule |
|---|---|
| an array element pointing 8 bytes into a string | 2 |
| an array element holding a forwarding word (low bits 11) | 3 |
| an array element pointing into the other space | 2 (outside every valid area) |
| an image field pointing into the heap on a clean card; then the same store followed by `WriteBarrier`, which must verify | 5 |
| a root-stack word 12345 (neither Smi nor pointer) | 6 |
| a string's map word pointing to a `FixedArray` | 1 |
| a cons string whose length (22) is not its halves' sum (21) | 4 only |

The last case is the one no other rule sees: every pointer in it is valid. The test runs on mid's interpreter and on WebAssembly.

The verifier has a blind spot by construction, and building it found it. It walks fields with the same generated visitors as the collector, so a class whose visitor misses a field is invisible to rules 2 and 3: neither the collector nor the verifier looks at the field. The test "a class whose visitor misses a field" first failed with `Missing expected exception` (diary step 4). What catches such a mistake is the zap. The test now removes `ConsOneByteString.second` from the cached shapes, builds a module, collects, and checks that the moved cons string's `second` still points into the old space, which reads `0xF1F1F1F1F1F1F1F1`: under the stress mode its first use traps. Since step 7 it also checks that rule 4 rejects the heap, because the cons string's invariant reads the field the visitor missed.

## 10. What the stress runs found and proved

The stress column ran against real programs from the first build, and each failure it showed was a missing piece. In the order of the diary:

- **No collection ran at first.** `CollectorEnabled()` and the layout addresses were constants of the lowering, which runs before `finishGc` lays memory out, so the runtime was compiled believing it had no collector. The descriptor (section 3) replaced the constants with run-time loads; only `verify` and the message switch stay compile-time.
- **Rule 5 on `strmethods`:** the barrier marked the object's card, not the slot's (section 6).
- **The i32 tagging.** apps/js's rtq tests compile the runtime under both taggings. Under the i32 tagging `CollectGarbage` did not compile to Wasm, because the pending exception global is an i32 there and gc.rtq read it as an i64; `PendingWord`/`SetPendingWord` now extend and wrap by the tagging. The i32 tagging still never collects.
- **Mixed mode's boundary entry.** In mixed mode, `doubles` and `oddballs` printed node's output under stress, but the tier recorded aborts (`1× memory access out of bounds` for doubles, `2×` for oddballs) that it had absorbed by falling back to the interpreter. The boundary entry reset `root_sp` to the stack's base at its start, before the root pass's reservation in the same function; after an entry that had collected, reloads read words the reset had let another frame overwrite. The entry no longer resets `root_sp`; the tier calls a separate `#reset-roots` after a trap. The stress test now also asserts that no compiled call aborted.
- **mid's interpreter could not grow memory** in its context, so the growth test failed on the interpreter only. `interpreterContext` now grows its buffer.
- **A control run.** With the root pass disabled by a temporary local change, `counter` and `strmethods` trap under stress with "memory access out of bounds" (diary step 4). The collector really moves objects, and the pass is what keeps compiled code correct.

The result is the suite `stress/js-gc` (`apps/js/test/stress/gc-programs.test.ts`). It runs every corpus program that compiles whole and prints node's output, compiled with `{ interval: 1, verify: true }`, on Wasm and native code, and CTK-JS-002's ten numbers-only programs run mixed with their generic versions only, so that every call allocates its HeapNumbers in compiled code. After the merge of step 7 there were 20 programs whole (bailouts, coercions, counter, coverage, doubles, fib, format, gcd, logic, longjumps, mixed, nested, nullish, numtext, oddballs, overflow, strmethods, sum, throw, trycatch) and 10 mixed: 60 runs per architecture. `format` and `coercions` had at first been skipped because the column also required that no function lacked IR; whole.test.ts requires only that nothing is rejected (a closure of a function V8 never compiled aborts if called, and the output check catches that), and the column now uses the same criterion. A subset run for this report on the merged tree:

```text
ok 1 - counter.js whole, a collection at every allocation, the heap verified: wasm
ok 2 - counter.js whole, a collection at every allocation, the heap verified: native
ok 3 - strmethods.js whole, a collection at every allocation, the heap verified: wasm
ok 4 - strmethods.js whole, a collection at every allocation, the heap verified: native
ok 5 - trycatch.js whole, a collection at every allocation, the heap verified: wasm
ok 6 - trycatch.js whole, a collection at every allocation, the heap verified: native
ok 1 - sum mixed, generic versions only, a collection at every allocation, the heap verified: wasm
ok 2 - sum mixed, generic versions only, a collection at every allocation, the heap verified: native
ok 3 - doubles mixed, generic versions only, a collection at every allocation, the heap verified: wasm
ok 4 - doubles mixed, generic versions only, a collection at every allocation, the heap verified: native
```

mid's interpreter runs the column only when `CTK_JS_GC_ENGINES` names it: Wasm and native code execute the same root maps. By hand (diary step 6), every whole program that printed node's output at the time was correct under stress on the interpreter as well; `sum` took more than an hour there, because the verifier walks the heap at every allocation, and mixed `sum` stops on the interpreter's step limit (`out of fuel`) with or without the collector.

## 11. The review finding: a to-space too small for the survivors

Codex reviewed the PR at 2891654 and raised one P1 finding on `gc.rtq` line 191, "Check destination capacity before evacuating an object":

> When semispace growth succeeds once but a subsequent `MemoryGrow` fails, `PrepareNextSpace` leaves the older, smaller space as the next collection's destination. If the live graph subsequently exceeds that smaller space, this copy advances past `GcOtherEnd()` without checking capacity. With verification disabled, collection can finish with objects outside the new current-space bounds; later evacuation ignores those pointers and leaves references to abandoned objects.

The sequence is specific to growth. After a successful growth the current space is a new, large region and the other space is the previous, smaller one. When the survivors grow further, `PrepareNextSpace` asks for a larger region again; if `memory.grow` fails, it returns and leaves the smaller space as the next to-space. `AllocateRawSlow` checked only that the *request* fitted after a collection; nothing checked that the *survivors* fitted during one. `Evacuate` now checks before copying, and aborts with `heapExhausted` (reason 1) when a copy would end past the to-space's end (commit 066a576):

```text
  // the to-space can be smaller than the survivors when memory could not grow (PrepareNextSpace keeps the older, smaller
  // space then): abort as exhausted rather than copy past its end (PR #49 review)
  if (copy + size > GcOtherEnd()) deferred {
    HeapExhausted();
  }
```

The new test, on the interpreter and Wasm, uses a module without the verifier, live data of 3/4 of a semispace held by one root, and the next to-space cut to 1/4 of a semispace, the state a failed growth leaves. Before the fix the collection returned normally on both engines (`actual: 'collected', expected: 'abort 1'`, diary step 8). To see what "returned normally" meant, the same scenario was run for this report on the interpreter twice: once with an in-memory copy of gc.rtq with those four lines removed, once as merged.

```text
without the check: live 49552 bytes, to-space [127688, 144072) = 16384 bytes -> collected; top 177240, current space now [127688, 144072), copies end 33168 bytes past the to-space
as merged       : live 49552 bytes, to-space [127688, 144072) = 16384 bytes -> abort 1 (unreachable); top 143448, current space now [62152, 127688)
```

Without the check, 49,552 live bytes were copied into a 16,384-byte to-space and ran 33,168 bytes past its end. The collection then declared [127688, 144072) the current space with `top` beyond its end. In this test the overrun landed in memory that happened to be free; in a real heap it lands on whatever lies after the old region, or traps at the end of linear memory. Worse, the next collection's `Evacuate` treats every pointer beyond `GcSpaceEnd()` as outside from-space and leaves it alone, so those objects are never copied again and their space is never reclaimed or protected. With the check, the collection stops with reason 1 at the first object that does not fit, before writing past the end. The heap verifier would have caught the broken state too, but it is off by default outside `TK_CHECKS`; the fix makes the collector safe without it.

## 12. The merge with PRs #47 and #48: a harness that built its own runtime

Before the final verdict the branch merged `main`, which by then had PR #47 (the WASI host and runners moved to apps/wasm) and PR #48 (the regular-expression engine). Two files conflicted: `.gate.d/10-suites-packages.ts`, where apps/js's expected test count became 321 with checks off and 320 with checks on (main's 312/311 plus gc.test.ts's 9), and `tools/gate/test/plan.test.ts` case #26, where main had established that a change to apps/c alone no longer reaches apps/js, so `stress/js-gc` left that recorded plan.

The interaction that mattered had no conflict. After the merge, `test/regexp.test.ts` trapped on every engine: `wasm trap: memory access out of bounds`, exit 134 (diary step 8). The regexp tests do not use `compileWhole`. Their harness, `test/regexp-harness.ts`, assembles its own runtime module with an image and a root stack, a copy of `compileWhole`'s setup made in PR #48 when that setup had no collector. A module with a root stack now collects (`collects(m)` tests only that), and `RuntimeModule.gc` defaults to `{}`, so the harness's module got a working collector, but no root pass and no image for the card table. The regexp tests allocate enough to fill a semispace, and the first collection moved objects that compiled code still held only in locals. The trap is consistent with the zap design: a stale pointer into the old space reads 0xF1F1… words, whose address is beyond memory. The fix makes the harness do what `compileWhole` does: `m.gc` (with a new optional `gc` parameter to `regexpProgram` and `differences`), `m.gc.image`, and `keepRoots` after `finish`. regexp.test.ts and case.test.ts then passed in both modes.

The merge was also the first chance to run the regular-expression engine under the collector. PR #48's matcher was designed not to allocate while it runs, because it reads the subject's characters through a raw pointer (design §5.5). The diary records a scratch run, not a test: the census patterns with 8 subjects each, 20 error cases, the corner cases and a stack case of 200, with `interval: 1, verify: true`, gave `wasm: 144 cases, 921 subject lines, exit 0, 0 mismatches` and `native: 144 cases, 921 subject lines, exit 0, 0 mismatches`.

For this report a larger set was run the same way: all census subjects (seed 1) and the corner cases, 121 cases and 2,059 subject lines.

```text
wasm: 121 cases, 2059 subject lines, exit 0, 0 mismatches, stderr ""
native: 121 cases, 884 subject lines, exit 134, 13 mismatches, stderr ""
```

The native result needed a closer look, since a native trap with no message is what a collector bug would look like. Without the collector's options the same program on native code gave `121 cases, 2059 subject lines, exit 0, 0 mismatches`; with them, a second run stopped at 972 lines instead of 884, and its first mismatches are lines missing in the middle of a case (`census 49 (semver) /\d{1,256}/ on ">=1.2.3 <2.0.0" from 0: , node: 2-3`), with nothing on standard error. A collector abort writes a message and stops at the same place every time. The native runner (`runNative` in apps/wasm) kills the host after a default timeout of 60 seconds and reports the signal as exit 134. Compiling the same stress program once and running it with the runner's timeout set to 60 s and then to 900 s settled it:

```text
timeout 60 s: status -1, signal SIGTERM, stdout lines 738 of 2180, identical to node's: false, stderr ""
timeout 900 s: status 0, signal null, stdout lines 2180 of 2180, identical to node's: true, stderr ""
```

With the verifier walking the heap at every allocation, this case set does not finish within the runner's default timeout on the laptop; given the time, the native output is node's, line for line (2,180 lines: a line per case and 2,059 subject lines). The engine agrees with node under the collector on both Wasm and native code for these cases; the earlier exit 134 was the harness's timeout. A stress test of the regexp engine in the gate would need a smaller case set or a longer timeout.

## 13. The gates

All gate runs were native only, per the repository's rules. None measured the engine's time.

- **`test` r2589** (`--base 71681a1`, HEAD f2f5197 plus the diary): PASS, 826 items run. test/apps/js 313 of 313 in both modes on x64 and arm64, test/packages/mid 74 of 74, test/tools/gate 253 (5 skipped), ladder/js `interp 7` on both machines, spec/native and the benchmark checksums on both, every type-check (diary step 7; `gate status r2589` confirms PASS).
- **`checkpoint` r2646** (HEAD ef93d42): PASS, 105 items run, 821 already proven. `stress/js-gc` reported `checks-off 60 (30 skipped)` on x64 (uu) and arm64 (bling); test/apps/js 313 in both modes on both; the real-world native suites the plan took (doom, lua, sqlite, zstd) pass (diary step 7; `gate status r2646` confirms PASS). The 30 skipped are the other 15 of the corpus's 35 programs on both engines: they do not compile whole yet (arrays, constructors, `for-in`, `arguments` and the rest of CTK-JS-004).
- **`pr` r2707** on the final tree (8b755f1, tree 2573ec44fbc7, with the review fix and main's #47 and #48 merged in): PASS. The PR comment: "6,007 items, of which 5,999 ran and 8 were already proven. 6,004 required items: 5,859 passed; the 145 failures are the existing suites' allowed known ones." `gate status r2707`, run for this report:

```text
PASS after 28.1 min  pr ctk-js-005/collector on 2573ec44fbc73896 (r2707)
  5999 items run, 8 already proven; about 2.1 min of job time not spent
  corpus/c-testsuite engine=native @x64: 1 known failures (allowed; 219 passed, at least 219 required)
  corpus/torture engine=native @x64: 126 known failures (allowed; 1518 passed, at least 1518 required)
  realworld/micropython engine=native @x64: 9 known failures (allowed; 773 passed, at least 773 required)
  realworld-rt/micropython engine=native @x64: 9 known failures (allowed; 773 passed, at least 773 required)
  (by its suites' expectations; the scheduler's item verdict is fail)
```

The 145 failures are these four suites' known ones (1 + 126 + 9 + 9), each within what its suite allows; the verdict is by the suites' expectations. The per-suite lines of r2707 for `stress/js-gc` and `test/apps/js` could not be read for this report: `gate ledger r2707` and `gate wait r2707` lost their connection to the gate server (`read ECONNRESET`).

The gate configuration gained the suite in `.gate.d/37-suites-js-gc.ts`. It declares `jobs: 2, minutes: 4.5` from the job database's measurement of its first run (r2213: 264 s on uu, 115 s on bling, peak RSS about 1 GB; r2646's 149 s and 124 s fit the same declaration), runs on both architectures because "the root pass's reloads must survive each native backend's register allocation", and joins `checkpoint` with `when: 'reached'`: every change that reaches apps/js (packages/mid, the backends, the toolkit) gets it at checkpoint, and `pr` takes it as every reached suite. It is not in apps/js's `npm test`, which stays at seconds. Adding a suite changed nine recorded `checkpoint` plans in `tools/gate/test/plan.test.ts` and the list of added suites in `same-plans.test.ts`; the scheduler's scenarios were unaffected, since PR #45 made them simulate a frozen configuration. Before PR #45 merged, the suite had broken the merge-day scenario's claim (three of five pull requests earlier under gated instead of four, diary step 6), which the agent left to the coordinator; the frozen configuration resolved it.

## 14. What is left

- **CTK-JS-004's classes.** Objects with in-object properties, arrays, maps with transitions. Their visitors and sizes follow from their declarations; the `JSObject` in-object tail is already visited up to `instanceSize`, and `VerifyObject` joins rule 4.
- **The stress column beyond the corpus.** The design's done-when (§9) also names the ladder packages under stress and the stress column on mid's interpreter as a gate suite. Neither is built: the interpreter runs it by hand, and the ladder has no stress column.
- **The string table is strong** (open question 1): interned strings are never freed. A weak table needs a pass after Cheney's scan.
- **Abandoned semispaces are never reused** (open question 2), and large objects are copied at every collection (open question 4).
- **The root stack's size** (1 MiB for whole programs, 64 KiB for mixed modules) bounds recursion depth times live references per frame; React renders recursively (open question 3). Overflow aborts with reason 4.
- **Weak references** (`WeakMap`, `WeakRef`, `FinalizationRegistry`): none in the census; they need an ephemeron pass.
- **Generational collection** uses the card table as its first half; the second half waits for timing.

## 15. Observations for a reviewer

Reading the code and the ticket for this report turned up these points. None affects the correctness of what merged.

- The PR description's "apps/js expects **313** tests in both modes" was true before the final merge; after it the gate expects 321 with checks off and 320 with checks on (diary step 8).
- The ticket's `tasks.md` still lists "Rule 4 of the verifier" and "Merge origin/main" as TODO, though both were done (6828d84, 5e48b6a, 8b755f1); `changelog.md` stops at the phases C to E entry of 2026-12-08 and has nothing on the stress suite, rule 4 or the review fix.
- Three places assemble a module that collects: `compileWhole`, `lowerProgram`, and two test harnesses (`gc.test.ts`'s `gcModule` and `regexp-harness.ts`). The merge failure of section 12 came from a copy that predated the collector. A shared helper, or a check in `finish` that a module with a root stack has had its root pass, would make a future copy fail at build time instead of trapping at run time.
- Phase A's brief and design §8 said the toolkit guide's section on `keepGcRoots` changes in the same commit. The diary records that `packages/toolkit/docs/guide.md` has no section on mid's passes; the precise mode is documented in the module header of `packages/mid/src/opt/gcroots.ts`, which describes both modes.
- The regexp engine's census cases under the stress mode do not finish natively within `runNative`'s default 60-second timeout on the laptop, and the timeout is reported as exit 134 with an empty standard error, which looks like a trap (section 12). A distinct exit status or message for a timeout would separate the two.
- Under the i32 tagging gc.rtq compiles and never collects; a module built with that tagging and a root stack would have a collector it cannot use correctly. Nothing builds one today.

## 16. Key points

- A collector inside WebAssembly cannot see the module's locals, so precise roots must be written by compiled code into linear memory; a root stack in which every word is tagged or zero lets the collector scan them as a plain array.
- A moving collector requires more than saving references: every use after a call that may collect must read the reloaded value. Running the root pass before the optimizer, with reloads as fresh SSA values and volatile accesses, keeps the optimizer from reintroducing stale addresses.
- Front ends mark what is tagged; the pass closes the marks under block parameters and `select`. Precision comes from the front ends' knowledge, not from types.
- Generating sizes and visitors from class declarations makes a new class correct for the collector the moment it is declared, as the regular-expression classes showed.
- A non-moving image needs a write barrier; the barrier, the collector and the verifier must agree on one address per field, the slot's card, which a multi-card array exposed.
- Cheney's scan uses to-space as its own queue; forwarding words in from-space preserve sharing and cycles.
- A verifier that walks fields with the collector's own visitors cannot see a field they miss; zapping the old space makes that mistake trap at its first use.
- Under a collection at every allocation with the heap verified, every program apps/js compiles today prints node's output on WebAssembly and native code on x64 and AArch64.

## Sources

- Pull request: `gh pr view 49 --repo go-go-golems/compiler-toolkit` (title, description, state MERGED at 2026-12-09T18:18:18Z, the gate comment on r2707); `gh api repos/go-go-golems/compiler-toolkit/pulls/49/comments` (the Codex finding on `gc.rtq:191` and the reply).
- Repository: worktree `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-005`, branch `ctk-js-005/collector` at 8b755f1; merge commit 4c4e716 (parents b50fa0a, 8b755f1); `git log 4c4e716^1..8b755f1` (19 commits), `git diff --stat 4c4e716^1...8b755f1` (29 files, +2,892 −84).
- Ticket `ttmp/2026/12/08/CTK-JS-005--apps-js-a-precise-garbage-collector-for-compiled-javascript/`: `design-doc/01-a-precise-copying-collector-for-compiled-javascript.md` (§2–§12, especially §5.3, §5.6 and §5.9 "As built"); `log/01-diary-design.md`; `log/02-diary.md` steps 1–8 (the source of every failure, fix and gate result attributed to the diary above, and of the regexp stress numbers 144 cases / 921 lines); `tasks.md`; `changelog.md`.
- Code: `packages/mid/src/opt/gcroots.ts`, `packages/mid/test/gcroots-precise.test.ts`; `apps/js/runtime/gc.rtq`, `runtime/base.rtq`; `apps/js/src/rtq/gc.ts`, `src/rtq/lower.ts`, `src/rtq/lib.ts` (`allocate`, `GLOBAL`, `ABORT`), `src/lower.ts`, `src/whole.ts`, `src/boundary.ts`, `src/tier.ts`, `src/image.ts`, `src/cli.ts`; `apps/js/test/gc.test.ts`, `test/stress/gc-programs.test.ts`, `test/regexp-harness.ts`; `.gate.d/37-suites-js-gc.ts`; `apps/wasm/src/run/native.ts` (`runNative`'s default timeout).
- Outputs run for this report on 8b755f1, without changing the repository (scripts in `/tmp/claude-1000/s/183685462892/scratchpad/report49/`, node 22.23.5): `next#call` and `makeCounter#call` before and after `keepRoots` and the pass's statistics, from a copy of `whole.ts` with a hook before the pass (`roots-before-after.ts`); the class shapes and visitor groups (`shapes.ts`); `CollectGarbage`'s generated mid code (`visitor.ts`); the step-by-step collection and its comparison with `CollectGarbage` (`trace-collection.ts`); the review scenario with and without the check, on an in-memory copy of gc.rtq (`review-finding.ts`); the regexp census under stress (`regexp-stress.ts`, `regexp-stress2.ts`, `regexp-native-timeout.ts`); `npm run js -- run corpus/counter.listing --whole --engine wasm|native --gc-interval 1 --verify-heap`; `node --test test/gc.test.ts` and `packages/mid`'s `test/gcroots-precise.test.ts` with `TK_CHECKS` off and on; a subset of `test/stress/gc-programs.test.ts`; `npm run gate -- status r2589 r2646 r2707`.
