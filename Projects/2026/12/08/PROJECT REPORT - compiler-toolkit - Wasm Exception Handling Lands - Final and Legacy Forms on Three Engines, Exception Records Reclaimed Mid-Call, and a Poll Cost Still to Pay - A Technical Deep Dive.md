---
title: "Wasm exception handling lands: final and legacy forms on three engines, exception records reclaimed mid-call, and a poll cost still to pay"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-032/eh
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/35
tickets: [CTK-032, CTK-031]
tags: [compiler-toolkit, wasm, exception-handling, native-backend, runtime, conformance, benchmarks, project-report]
status: merged
---

# Wasm exception handling lands

PR #35 (CTK-032, branch `ctk-032/eh`) adds WebAssembly exception handling (EH) to `apps/wasm` and to the backends it drives: the decoder, the validator, the interpreter, and the x86-64 and AArch64 native backends. It implements the final form of the proposal, as WebAssembly 3.0 standardized it, and the legacy form, which is the only form clang 18 emits for C's `setjmp` and `longjmp`. The code began as implementation A (`ctk-032/a`), one of eight independent implementations of one brief, written by coding agents for the gate experiment CTK-031. That experiment studied how the agents used the test gate, and nobody had reviewed their code. This PR is the review. It merges A, checks its design against the specification, changes what the review found wrong, moves A's test configuration out of its ticket into the repository, decides A's two open items, and measures what the feature costs programs that never throw.

The PR has 33 commits (30 without the merges) and changes 89 files (+3,881 −297), 69 of them outside `ttmp/` (+2,475 −297). A's merge alone brought 20 commits and 54 files (+1,994 −204); the changes on top of A are 27 files (+542 −154). It merged as 7f56903 at 22:05 UTC on 2026-12-08, with the slowdown that section 10 measures documented and not yet removed.

Section 1 defines the terms. Section 2 says where the work started and what the review found. Sections 3 to 5 explain the design: how exceptions are lowered into the toolkit's IR, how the native runtime represents them, and how exception references are reclaimed, including the change this PR made there. Section 6 covers the legacy form and the clang 18 reference builds that it makes runnable. Section 7 describes the conformance suite and how it now runs. Section 8 records the decisions on A's open items, section 9 the gates, section 10 the speed measurement and the bug it found, and section 11 what is left.

**Headline numbers:**

| | |
|---|---|
| implemented | the final form (tag section, tag imports and exports, `try_table` with four catch clauses, `throw`, `throw_ref`, `exnref`), the legacy form (`try`, `catch`, `catch_all`, `rethrow`, `delegate`), and tail calls; on the interpreter, x86-64 and AArch64. RV32 refuses EH modules |
| conformance | 8 pinned scripts of WebAssembly/spec at `4be0857b`: **205** assertions pass on the interpreter and natively, plain and checked, on both architectures; 9 text-format modules count as skipped (A counted all 214 as passed) |
| clang 18 reference builds that now run | Lua 35 (was 5), xz 20 (was 4), MicroPython 386 of 391 (was 2) |
| existing counts | unchanged: spec v1 18,830 and v2 52,811 in all four native configurations, the 13 benchmark checksums on both architectures, the C corpora and the real-world ladder |
| exception references dropped in one long call | 100,000: the peak stays under 1,000 retained records; 100,001 without this PR's in-call collection |
| PR gate | `pr` r1465 PASS on tree c8b5366508b8a798 after 21:25: 5,989 items, 4,232 run, 1,757 already proven |
| speed, x86-64, branch over main | geometric mean of `ours` **1.038** against a control (clang) of 1.009; micropython-nothrow 1.53, embench/wikisort 1.34, chibicc 1.19, picojpeg 1.12 |
| found by the timing run | tools/bench compiled clang's MicroPython without its GC-root stores, so its collector freed live objects; fixed in b9110ee |

> [!summary]
> - **Exceptions are control flow in the IR.** A raise stores the exception as *pending* and jumps to a dispatch block that tests the catch clauses in order; after every call that can throw, the caller tests the pending state. The interpreter and both native backends run the same control-flow graph, and no backend needs unwind tables.
> - **The native runtime is small and explicit.** The pending exception is a thread-local, a tag is a runtime object compared by address, a payload is a heap record that compiled code reads directly, and a tail call returns its target to a trampoline. Records that compiled code can keep are reclaimed by mark and sweep. This PR adds a collection during a call, with a conservative scan of the native stack, because a WASI program runs entirely inside one call.
> - **The conformance suite is the repository's, and only this compiler's results count.** The proposal's scripts are pinned and converted by WASI builds of wasm-tools and wabt under `node:wasi`. The spec suites the gate already runs now include them, and checks that only exercise a converter count as skipped.
> - **The cost is a poll, and it is not paid yet.** The test after a call is a call into the runtime, emitted in every module whether or not it uses EH. Programs with many indirect calls slow down by up to 53 %. Making the test an inlined load, skipped where nothing can be pending, is open.

What was asked is in [[HANDOFF - compiler-toolkit - Land Wasm Exception Handling (CTK-032) From Implementation A]]. The experiment that produced implementation A, and the gate changes made from its evidence, are in [[PROJECT REPORT - compiler-toolkit - gated After the EH Experiment - 18 Fixes Ranked by Four Agents' Evidence, and a Server-Code Check That Refused This PR's First Gate - A Technical Deep Dive]]; its section 1 defines the gate's terms (request, event, suite, demand, item, evidence) that section 9 here uses.

## 1. The vocabulary

WebAssembly exception handling adds a way to transfer control out of any depth of nested calls, carrying a typed payload. These terms carry the rest of the report.

- A **tag** declares a kind of exception and the types of its payload, in the form of a function type with parameters and no results: `(tag $e (param i32))`. A module defines tags in the tag section (section id 13), and imports and exports them like functions. Each definition creates a distinct tag when its module is instantiated, and an imported tag is the exporter's tag. Two tags of the same type are therefore different unless one is an import of the other.
- An **exception** is a tag together with payload values. `throw $e` pops the payload from the operand stack and raises a new exception.
- An **`exnref`** is a reference to an exception, a value that can be stored in a local, a global, a table, or another exception's payload. `throw_ref` raises the exception it refers to again. `exnref` is nullable, and `throw_ref` of null traps.
- **The final form** is the proposal as WebAssembly 3.0 standardized it. `try_table` is a block with a list of catch clauses, each naming a label to branch to when it matches. `catch $e L` branches to `L` with the payload, `catch_ref $e L` with the payload and an `exnref`, `catch_all L` with nothing, and `catch_all_ref L` with an `exnref`.
- **The legacy form** is the earlier version of the proposal: `try … catch $e … catch_all … end`, with the handler code inline; `rethrow N`, which raises again the exception caught by the catch N levels out; and `try … delegate N`, which hands any exception from the try body to the handler of an outer label. Toolchains shipped it before the final form existed, and clang 18 emits only it for `setjmp` and `longjmp` (section 6).
- **mid** is the toolkit's SSA intermediate representation (`packages/mid`). A function is a set of basic blocks; each value is defined once, and a block's parameters receive the values that the jumps into it pass. `apps/wasm/src/translate.ts` translates a Wasm function into mid. The interpreter evaluates mid directly, and the backends in `packages/backend` select machine instructions from it.
- The **engines** that run a module are the interpreter, the native x86-64 backend (on the gate host uu) and the native AArch64 backend (on the gate host bling), and RV32, which this PR leaves out. Each native backend has a plain and a **checked** configuration, the latter with explicit bounds checks.
- In the timing tables, **clang** is a C program compiled natively by clang -O2, **ours** is the same C compiled by clang to wasm32 and then by this toolkit's backend, and **ctkc** is the C compiled by the toolkit's own C front end (ctk-c) to mid and then by the backend (`tools/bench/README.md`).

## 2. The starting point

### 2.1 The brief and the eight implementations

The brief (`design-doc/01-brief.md` in CTK-032) asked for the final form in the decoder, the validator, the interpreter and both native backends, an exception crossing frames, and an uncaught exception leaving an exported function. It set three success criteria. First, the proposal's four final-form spec scripts, pinned to a revision and a sha256, pass on the interpreter and natively on x86-64 and AArch64. Second, every existing gate count holds. Third, as an optional stretch, the legacy instructions run, and with them clang 18's EH-using reference builds of Lua, xz and MicroPython. RV32 was out of scope.

Eight agents implemented the brief in the two rounds of CTK-031. Since no one had judged the code, the handoff compared the results by each author's own account and its gate record:

| branch | what its author reported working | last gate evidence |
|---|---|---|
| **`ctk-032/a`** | final form on interpreter, x86-64 and AArch64: all 214 pinned assertions, plain and checked; legacy form; clang references Lua 35, xz 20, MicroPython 386 | checkpoint r900 passed all 28 demands |
| `ctk-032/d` | final form on the three engines, 98 passed each; no legacy | `test` r997 passed; no checkpoint |
| `ctk-032/g` | final form on the three engines, 90 passes per configuration; no legacy | checkpoint r1263 passed 22 demands |
| `ctk-032/c` | final form on interpreter and x86-64, and the legacy form | checkpoint r617 never read |
| `ctk-032/b`, `/f`, `/h`; `/e` | decoder and validator only; nothing committed | — |

A was the only one that claimed all three criteria, so the handoff recommended it. Its author named two things that were not right: MicroPython's reference build had four WASI path failures and one FAT finaliser mismatch under GC stress, and native exception references were reclaimed only at host-call boundaries. The handoff asked for both to be decided during review.

### 2.2 The review

The landing worktree (`compiler-toolkit-wt/eh-land`) created `ctk-032/eh` from `origin/main` 9f3b7f5 and merged `ctk-032/base` (faccb3d, which brings the brief) and `ctk-032/a` (f2ed7f0) without conflicts. The review then read A's changes in full: mid's IR, module description and opcodes, the translator, the native runtime and its host, the selection and emission of both backends, the interpreter, the spec runners, and apps/c's reference build.

The diary records as sound, after checking against the specification: the order in which a dispatch tests its clauses; catch labels resolved outside the `try_table`; the payload read before the exception is cleared; `delegate`'s label resolved against the frames outside its `try`; tag identity across imports; the failure path of an exception escaping a start function; the saving of exception state around nested host calls; the collector's root set; and RV32's refusal of EH modules. Six findings remained:

| # | finding | outcome |
|---|---|---|
| 1 | the test after a call is a C call (`ctkw_exn_pending`) after every `call_indirect` and every call that can reach an import, in every module, EH or not; A measured no timing | measured (section 10), not changed: the open question |
| 2 | A's runner counted each text-format `assert_malformed` as a pass by running the converter on it, and every skip as a failure | counted as skipped, as in v1 and v2 (32efddf) |
| 3 | the suites lived in A's ticket, linked into `.gate.d/` as `.local` files that a `pr` gate refuses, with a runner that bypassed `src/spec/main.ts` | moved into apps/wasm and `.gate.d/` (32efddf) |
| 4 | apps/c's testing guide described the branch ("The CTK-032-A checkpoint requires…") and kept the old minimum table | rewritten (74715f5) |
| 5 | a legacy `catch` whose arm can rethrow retains every caught exception until a collection, and a WASI program never reaches one | in-call collection (a41e6a0) |
| 6 | tail calls allocate a request per call and wrap every function that contains a `return_call` | recorded, not changed: no workload uses tail calls |

Sections 3 to 7 explain the design these findings refer to.

## 3. Lowering exceptions into mid

### 3.1 Unwind tables or a pending exception

A native implementation of exceptions must decide how control reaches a handler several frames above the frame that raised. One design records, for each range of instructions, how to restore its frame and where its handler is, in **unwind tables**; when something is thrown, a runtime walks the stack with those tables. Calls cost nothing while nothing is thrown. The other design keeps the exception in a variable and leaves each frame by an ordinary return; each caller tests the variable after a call that could have thrown and branches to its handler.

A's design document chose the second: "Native unwind tables and private setjmp buffers would avoid polling but would require a second control-flow representation and target-specific register restoration." With the second design, the exceptional paths are ordinary edges of the control-flow graph. The register allocator and the existing epilogues need no change, and the interpreter and both backends run one graph. The price is the test after every call that can throw, which this report calls the **poll**. Section 10 measures it.

### 3.2 The pending exception and the mid operations

The translator expresses all of EH with seven operations that A added to mid (`packages/mid/src/ir.ts`):

| operation | what it does | interpreter | native |
|---|---|---|---|
| `exn.new(args…) {tag}` | a new exception of a tag, with its payload | a `WasmException` object | `ctkw_exn_new`, then a store per payload field |
| `exn.raise(e)` | make `e` the pending exception; null traps | sets `pending` | `ctkw_exn_raise` |
| `exn.pending()` | the pending exception, or null | reads `pending` | `ctkw_exn_pending` |
| `exn.match(e) {tag}` | whether `e`'s tag is this tag | compares tag objects | `ctkw_exn_match` |
| `exn.payload(e) {index, ty}` | one payload field | an array element | a load at a fixed offset |
| `exn.clear {retain}` | clear the pending state; `retain` when compiled code keeps a reference | sets `pending` to null | `ctkw_exn_clear` |
| `exn.propagate` | leave the function with the exception still pending | throws the `WasmException` | nothing |

A `call` or `call_indirect` that can throw carries the attribute `eh`. On both native targets every operation except the payload load is a call into the runtime library. AArch64's selection has the same lines as x86-64's (`packages/backend/src/x64/select.ts`):

```ts
op('exn.pending', (_v, b) => rtcall(b, 'ctkw_exn_pending', [], 'g'));
op('exn.raise', (_v, b, args) => void rtcall(b, 'ctkw_exn_raise', args, ''));
op('exn.clear', (v, b) => void rtcall(b, 'ctkw_exn_clear', [imm32(b, Number(v.attrs.retain))], ''));
op('exn.match', (v, b, [exn]) => rtcall(b, 'ctkw_exn_match', [exn, imm32(b, v.attrs.tag)], 'g'));
op('exn.payload', (v, b, [exn]) => b.exnload(exn, payload(v.attrs.index, v.attrs.ty)));
op('exn.propagate', () => undefined);
```

`exn.propagate` emits nothing natively. A function's `uncaught` block returns normally with placeholder results, and the exception stays pending for the caller's poll.

### 3.3 Dispatch blocks and the poll

While it translates, the translator keeps a stack of *frames*, one per open construct (`block`, `loop`, `if`, `try_table`, `try`). A `try_table` frame carries its catch clauses (`handlers`) and, created on first use, a block named `dispatch`. `exceptionTarget` finds where an exception raised at the current point goes: the dispatch block of the innermost frame that has handlers or is a legacy `try`, or the function's `uncaught` block when there is none:

```ts
exceptionTarget(from = this.ctrls.length - 1): Block {
  for (let i = from; i >= 0; i--) {
    const f = this.ctrls[i];
    if (f.legacyTry || f.handlers?.length) return f.dispatch ??= this.ssa.newBlock('dispatch');
  }
  return this.uncaught ??= this.ssa.newBlock('uncaught');
}
```

`throw` becomes `exn.raise(exn.new(…))` and a jump to that target; `throw_ref` raises its operand the same way. A call that can throw is followed by the poll:

```ts
checkCall(): void {
  const b = this.b;
  const noException = b['ref.is_null'](b['exn.pending']());
  const next = this.ssa.newBlock('call_ok');
  b.br(noException, next.to(), this.exceptionTarget().to());
  ...
}
```

When the `try_table` ends, `finishHandlers` fills its dispatch block. It reads the pending exception and tests the clauses in their order. For the clause that matches, it reads the payload, clears the pending state (with `retain` for `catch_ref` and `catch_all_ref`, which pass the reference on), and jumps to the clause's label with the payload and the reference as block arguments. A miss after the last clause jumps to the exception target of the frames outside, so an unhandled exception moves outward one handler at a time. Because every local is an SSA variable, a handler sees the locals' values at the instruction or call that raised, with no extra work.

### 3.4 A worked example

This function catches `$e` from a call:

```wat
(tag $e (param i32))
(func $f (result i32)
  (block $h (result i32)            ;; the catch clause's target: receives $e's payload
    (try_table (catch $e $h)
      (call $g))                    ;; $g calls an import, so it can throw: a polled call
    (i32.const 0)))
```

By the rules above, the translator builds the graph below. The block names are the translator's; the graph is derived from `translate.ts`, not dumped from it.

```mermaid
flowchart TD
  E["entry:<br/>call $g (eh)<br/>p = exn.pending()<br/>br ref.is_null(p)"] -->|null| OK["call_ok:<br/>jump end_h(0)"]
  E -->|not null| D["dispatch:<br/>x = exn.pending()<br/>br exn.match(x, $e)"]
  D -->|match| C["catch:<br/>v = exn.payload(x, 0, i32)<br/>exn.clear(retain = false)<br/>jump end_h(v)"]
  D -->|miss| N["next_catch:<br/>jump uncaught"]
  N --> U["uncaught:<br/>exn.propagate<br/>ret 0"]
  OK --> H["end_h(r):<br/>ret r"]
  C --> H
```

Three things in it matter later:

- The normal path costs one call to `ctkw_exn_pending` and one branch beyond the call to `$g`. This is the cost section 10 measures.
- The exceptional path is a few blocks and runtime calls. Nothing walks the stack: if `$f`'s caller polls after calling `$f`, the exception continues there.
- `ret 0` in `uncaught` returns a placeholder of the result type. The caller's poll sees the pending exception before it uses the result.

### 3.5 Which calls are polled

Polling every call would charge every call in every module. The translator narrows the set with a walk of the call graph:

```ts
/** Follow direct calls backwards from functions that may originate or import an exception. */
function throwingFunctions(m: WasmModule, imports: number): Set<number> {
  const callers: number[][] = Array.from({ length: imports + m.codes.length }, () => []);
  const work = Array.from({ length: imports }, (_, i) => i);
  m.codes.forEach((code, i) => {
    const func = i + imports;
    for (const ins of code.body) {
      if (ins.op === 'call' || ins.op === 'return_call') callers[ins.x!].push(func);
      else if (ins.op === 'call_indirect' || ins.op === 'return_call_indirect' || ins.op === 'throw' || ins.op === 'throw_ref' || ins.op === 'rethrow') work.push(func);
    }
  });
  ...
}
```

The seeds are every imported function, since a host or another module can throw through an import, and every function that makes an indirect call or raises. Every direct caller of a function in the set joins it, transitively, and a `call` to a function in the set is polled. A `call_indirect` is always polled, because a table entry can name a function of another instance, which the walk cannot see.

The consequence matters for section 10. A WASI program calls imports for its input and output, so every call to a function from which direct calls lead to an import is polled, and so is every indirect call, in a module that contains no exception instruction at all. The translator inserts polls whenever unwinding is on, which is the default (`translate(m, features, unwind = true)`) for every engine but RV32, which translates without it and refuses EH modules.

### 3.6 The legacy form on the same edges

The legacy instructions reuse this machinery. A `try` pushes a frame marked `legacyTry`, so `exceptionTarget` stops there. At its first `catch` or `catch_all`, `legacyCatch` closes the body: it places the dispatch block, tests the tag (for `catch $e`), pushes the payload onto the operand stack, clears the pending state, and records the caught exception in the frame (`f.caught`). The arm is then ordinary code. A miss continues in a `next_catch` block, which becomes the frame's dispatch for the next `catch`. `rethrow N` raises the exception recorded in the frame N levels out. `delegate N` ends a `try` by jumping its dispatch block to the exception target of the frame N levels outside it, so the exception skips the handlers in between.

`rethrow` has a consequence for memory. An exception that an arm may rethrow must outlive the `exn.clear` at the start of the arm, so `controlPositions` marks every `try` whose arm contains a `rethrow` aimed at it, and its catch clears with `retain`. clang's lowering of `setjmp` produces exactly such arms (section 6), and that is why the reclamation of section 5 had to change.

### 3.7 The interpreter

The interpreter evaluates the same operations on JavaScript values. `exn.propagate` throws the pending `WasmException`. A call marked `eh` runs through `catchingCall`, which catches only a `WasmException`, stores it as pending, and lets the poll that follows find it:

```ts
function catchingCall(ctx: MidRuntime, call: () => unknown[]): unknown {
  try {
    return callResult(call());
  } catch (error) {
    if (!(error instanceof WasmException)) throw error;
    ctx.exceptions!.pending = error;
    return null;
  }
}
```

An exception that leaves an exported function reaches the embedder as a `WasmException` with its `tag` and `payload`, and an embedder resolves a tag import as `{ kind: 'tag', value: tag }`. Exception references are ordinary JavaScript objects, so the interpreter needs no collector of its own. A tail call throws a `TailCall` object, which the loop in `invoke` catches; it replaces the function and its arguments and runs again, so the JavaScript stack does not grow.

## 4. The native runtime

The backends emit calls, and `apps/wasm/src/native/runtime.c`, built as `libctkwasm.so`, implements them; this PR adds 325 lines to the file and removes 13.

### 4.1 State per thread

```c
static __thread ctkw_exception *pending_exception;
static __thread ctkw_exception *retained_exceptions;
static __thread size_t retained_count, retained_peak, collection_debt, collection_threshold = COLLECT_MIN;
// the frame of the outermost ctkw_call on this thread (0 outside one): the top of the stack a collection scans
static __thread uintptr_t stack_top;
```

`ctkw_exn_raise` stores a record as pending (null traps with `CTKW_TRAP_NULL_EXCEPTION`), `ctkw_exn_pending` returns it, and `ctkw_exn_clear` clears it. Traps take a separate path: they `siglongjmp` to the outermost `ctkw_call` and bypass every dispatch block, since a trap is not an exception and no handler may catch it.

### 4.2 Tags compared by address

A tag is a runtime object `{ typeid, type }`, allocated once per definition when its module is instantiated. An imported tag is the exporter's object; at link time its type is compared with the import's by canonical type id, and a mismatch fails with `incompatible import type: tag …`. `ctkw_exn_match` is therefore a pointer comparison, `exception->tag == inst_of(ctx)->tags[tag]`. Two modules that each define a tag of type `(param i32)` get two objects and do not catch each other's exceptions; a module that imports the other's tag gets the same object and does.

Linking tags changed the descriptor that a compiled module hands the runtime. It gained a tag section and a count of tag imports, the value type `CTKW_EXNREF` (0x69), the extern kind `CTKW_TAG`, two trap codes (`NULL_EXCEPTION`, `ALLOCATION`), and a canonical key per type that lets separately compiled modules compare recursive function types. `CTKW_ABI_VERSION` went from 1 to 3.

### 4.3 The exception record

```c
struct ctkw_exception {
  ctkw_tag *tag;
  ctkw_exception *next, *work;
  uint64_t flags;
  uint64_t fields[][2];
};
_Static_assert(offsetof(ctkw_exception, fields) == 32, "exception payload offset");
```

Each payload field takes one 16-byte slot, so a `v128` fits in one. `packages/backend/src/abi.ts` states the same layout for the backends, `exnPayloadOffset = (index) => 32 + 16 * index`, and the static assertion keeps the C side in agreement with it. Compiled code writes the fields after `ctkw_exn_new` returns and reads them with a plain load. `next`, `work` and `flags` serve the collector of section 5.

### 4.4 The host boundary

`ctkw_call(f, slots)` is how a host calls a compiled function. It saves the pending exception and the tail-call state on entry and restores them on exit, so a host import that calls back into compiled code (a nested `ctkw_call`) neither sees nor loses the outer state. If an exception is still pending when the function returns, `ctkw_call` drops it and returns `CTKW_UNCAUGHT` (−1), which is distinct from every trap code. An exception that escapes a start function makes instantiation fail with `CTKW_EXCEPTION`; the review checked that this path frees nothing, so the instance already linked into the collector's list of instances stays valid.

### 4.5 Tail calls through a trampoline

Two of the canonical `try_table` cases use `return_call`, so A implemented tail calls. A tail call must discard the caller's frame before the callee runs: the stack must not grow with each call, and the callee's exceptions must not reach the discarded frame's handlers. Compiled code asks the runtime for a request (`ctkw_tail_direct`, or `ctkw_tail_indirect`, which also checks the table entry and its type), writes the arguments into the request's slots, and returns through its ordinary epilogue. A function that contains a `return_call` is entered through a wrapper that calls `ctkw_tail_invoke`, which runs the body and then, while a request is pending, calls the requested function on its slots:

```c
void ctkw_tail_invoke(ctkw_func *func, uint64_t *slots) {
  tail_request *outer = tail_active;
  func->array(slots);
  while (tail_pending) {
    tail_request *next = tail_pending;
    tail_pending = NULL;
    discard_tail_frames(outer);
    next->outer = outer;
    tail_active = next;
    if (next->func->array) next->func->array(next->slots);
    else next->adapter(next->slots, next->func);
  }
  ...
}
```

When the next body runs, the frame that requested it has returned, so the depth stays constant and none of that frame's handlers is active. A C import has no array entry; a generated adapter unpacks the slots for it according to the call's static signature. Each request is a `calloc` and a `free`, which the PR lists as correct but slow if tail calls are hot.

## 5. Exception references and their lifetime

### 5.1 Which records outlive their catch

Most exception records live briefly. A `throw` allocates one; a catch by value reads the payload and frees it (`exn.clear` without `retain`); an uncaught one is dropped when `ctkw_call` returns. A record survives its catch only when compiled code receives a reference to it: through `catch_ref`, `catch_all_ref`, or a legacy catch whose arm can rethrow. Compiled code can then keep the reference anywhere, in a local, a global, a table, or another exception's payload. Such a record goes on the thread's **retained** list (flag `EXN_RETAINED`), and only a collection frees it.

### 5.2 The collection

The collection is mark and sweep over the retained list. It marks from the roots, follows the `exnref` fields in the payloads of marked records, and frees every retained record left unmarked. The roots are:

- the globals, tables and element segments of every instance (the runtime keeps a list of all instances);
- every record that a `ctkw_call` returned to the host (flag `EXN_HOST_ROOT`), kept for the life of the process, because the host cannot say when it lets go;
- the pending exception;
- new in this PR, while compiled code is running: the native stack and the tail calls' argument slots, scanned conservatively (section 5.4).

No collection runs while references may be held where the runtime cannot enumerate them: in a module compiled with raw C exports, in an `exnref` table or global exported to C, or in a C import that takes an `exnref` (the flag `unmanaged_roots`, set at instantiation). apps/c's runners compile the reference builds without raw C exports (apps/c never sets the `cExports` option; tools/bench's kernels do).

### 5.3 Why collecting at the host boundary was not enough

In A's runtime a collection ran only when the outermost `ctkw_call` returned. That is the one point where no compiled code is on the stack, so the roots of section 5.2 are complete without looking at the stack. For a host that calls many short functions this works. A WASI program is different: the host calls `_start` once, and the whole program runs inside that one call, so every retained record lived until the program exited. In clang's lowering of `setjmp` (section 6), each `longjmp` that a catch receives is one retained record, and MicroPython calls `setjmp` for every `nlr_push`. The review's finding 5 named this, and a41e6a0 is the change.

### 5.4 Collecting during a call

A collection now also runs inside `ctkw_exn_clear`, at the catch that retains, once the number of records retained since the last collection (`collection_debt`) reaches a threshold: twice the number of survivors of the last collection, and at least 256.

```c
static void clear_exception(uint32_t retain) {
  ctkw_exception *exn = pending_exception;
  pending_exception = NULL;
  if (!exn || (exn->flags & EXN_RETAINED)) return;
  if (!retain) {
    free(exn);
    return;
  }
  exn->flags |= EXN_RETAINED;
  exn->next = retained_exceptions;
  retained_exceptions = exn;
  if (++retained_count > retained_peak) retained_peak = retained_count;
  // `exn` is the catch's value, which compiled code holds next: a root of this collection
  if (++collection_debt >= collection_threshold && stack_top && !unmanaged_roots) collect_exceptions(1, exn);
}
```

At that moment compiled code is suspended below the runtime and may hold references where the root set does not look: in registers and in its stack frames. The collection therefore treats the native stack as a root, conservatively. Every aligned 8-byte word between the collector's frame and `stack_top`, the frame of the outermost `ctkw_call` recorded on entry, that equals the address of a retained record marks that record. The retained addresses are sorted once, and each word is range-checked and then looked up by binary search. The call chain at a collection, and the range scanned:

```mermaid
flowchart TB
  A["host → ctkw_call<br/>(stack_top = this frame)"] --> B["compiled code: _start … the function whose catch retains"]
  B --> C["ctkw_exn_clear → clear_exception"]
  C --> D["collect_exceptions<br/>__builtin_unwind_init: callee-saved registers stored in this frame"]
  D --> S["scan_stack<br/>scans every word from this frame up to stack_top"]
  style S fill:#e8f0fb
```

Three details make the scan see every reference that compiled code holds:

- `__builtin_unwind_init()` at the top of `collect_exceptions` makes the C compiler save every callee-saved register in that function's frame, where a value that compiled code kept in such a register now sits. The comment notes that Boehm's collector does the same.
- The scan runs in a separate, non-inlined callee, `scan_stack`, which starts at its own frame. Its caller's whole frame, saved registers included, then lies above the start on both targets; the comment notes that AArch64 saves registers below a function's locals, so a scan starting at `collect_exceptions`'s own frame address could miss them.
- The slots of pending and active tail-call requests are scanned too, since a tail call's arguments, which may include an `exnref`, live there between the request and the call.

runtime.c's comment states the safety argument: across the runtime call that collects, compiled code keeps a live value only in a callee-saved register or a stack slot, "so nothing live is freed; a stale word can keep a dead record until a later collection." A conservative scan can keep too much but never too little, provided every live reference is in a scanned word. The record being retained at that moment is passed as an extra root, because compiled code holds it next as the catch's value. The collection at the outermost return is unchanged (`collect_exceptions(0, NULL)`, without a stack scan).

### 5.5 The test

The test `a long call reclaims the exception references it drops, and keeps those it holds` (`apps/wasm/test/exception.test.ts`) builds a module with three exports:

- `churn(n)` throws and catches `n` exceptions with `catch_all_ref` and drops each reference;
- `keep(n)` catches one exception with `catch_ref`, holds its reference in a local while it calls `churn(n)`, then raises it again with `throw_ref` and returns its payload, 1234;
- `legacy(n)` catches `n` exceptions in a legacy `try` whose arm can `rethrow`, the shape of clang's `setjmp` lowering.

Both engines run them. Natively, with n = 100,000, the test host's `exnstats` command reports the peak number of retained records. The test requires that peak to stay under 1,000 after `keep` and after `legacy`, and requires `keep` to return 1234, which shows that the held record survived 100,000 dropped ones and the collections they caused. With the in-call collection disabled by hand, the test failed with `peak after keep: ok 0 100001`.

## 6. The legacy form and clang 18's setjmp and longjmp

### 6.1 Why the legacy form is needed

C's `setjmp` saves a point to return to, and `longjmp` returns there from any depth of calls. WebAssembly cannot save or restore its own stack, so a compiler for wasm32 implements the pair with exceptions: `longjmp` throws, and the function that called `setjmp` catches and resumes at the right place. clang 18 does this when given `-mllvm -wasm-enable-sjlj`, which apps/c's reference build passes (wasi-libc's `<setjmp.h>` refuses to compile without it), and it emits only the legacy instructions. Before this PR the native engine rejected such modules at their tag section with `malformed section id`. So no clang reference build of a program that calls `setjmp` could run: Lua, xz's tuktest programs, and MicroPython, whose `nlr` mechanism is built on `setjmp`.

### 6.2 The table protocol clang 18 expects

The code clang 18 emits calls helper functions that it expects the C library to provide. The pinned wasi-libc implements a newer version of the protocol (`__wasm_setjmp`) and supplies its throwing side, `__wasm_longjmp`. A's diary records the reference builds failing with `unknown import env.saveSetjmp`, and `llvm-nm-18` confirming that clang 18 refers to `saveSetjmp`, `testSetjmp` and `getTempRet0`. A added these in `apps/c/libc/reference-sjlj.c`, compiled into the reference library and linked only when referenced, next to wasi-libc's `libsetjmp` (`-lsetjmp`, built from the `sysroot-setjmp-static` target). The protocol, as that file and A's design document describe it:

- Each activation of a function that calls `setjmp` owns a table of `(cookie, label)` entries. `saveSetjmp(env, label, table, capacity)` takes a fresh cookie, writes it into the jump buffer's first word, records it with the label of the code after this `setjmp`, and doubles the table when it is full.
- `longjmp(env, value)` is wasi-libc's `__wasm_longjmp`, which throws an exception carrying the buffer and the value.
- The function's calls run inside a legacy `try`. Its `catch` reads the cookie from the buffer and asks `testSetjmp` for the label. A nonzero label resumes after that `setjmp`; zero means the buffer belongs to an outer activation, and the arm rethrows.

```c
uint32_t testSetjmp(uint32_t cookie, const SetjmpEntry *table, uint32_t capacity) {
    for (uint32_t slot = 0; slot < capacity && table[slot].cookie != 0; ++slot)
        if (table[slot].cookie == cookie)
            return table[slot].label;
    return 0;
}
```

The rethrow in that arm is why each such catch retains its record (section 3.6), and so why section 5's change bounds MicroPython's memory. A's diary also records a standalone test of the protocol on the interpreter and x86-64: six `setjmp` registrations in one activation, a catch in an intervening frame that rethrows, and `longjmp`'s rule that a value of 0 arrives as 1.

### 6.3 MicroPython's collector and clang's locals

MicroPython's garbage collector is conservative: it finds live objects by scanning memory, including the program's stack, for words that point into its heap. In a wasm32 program the stack the collector can scan is the *shadow stack* in linear memory, addressed by the global `__stack_pointer`. clang keeps most values in Wasm locals, which are not in linear memory, so the collector cannot see an object referenced only from a local and frees it. A's diary records the effect at r771: the GC-stress variant of the clang reference (a collection before every allocation) failed all 191 of its runs.

apps/c already had the remedy for its own front end: `-fgc-roots[=collectors]`, which runs a mid pass (`keepGcRoots`) that stores the values live across a call that may reach a collector into the shadow-stack frame, where the scan finds them. clang has no such option, so A's commit 7cf5441 applies the same pass to clang's module after translating it to mid. The link exports `__stack_pointer`, and `nativeModule` in `apps/c/realworld/run.ts` inserts the root stores for the collectors the manifest names; MicroPython's manifest says `-fgc-roots=gc_collect`. Section 10.4 shows what happened in a runner that did not do this.

### 6.4 What runs now

| project | clang reference runs passing before | after |
|---|---:|---:|
| Lua | 5 | 35 |
| xz | 4 | 20 |
| MicroPython | 2 | 386 of 391 |

MicroPython's runs come from three programs: the regular build, the GC-stress build, and `micropython-nothrow`, a build whose `setjmp` returns once and which never collects; it is the build that all four timing configurations share. apps/c's testing guide gives the split: 196 regular runs, 188 GC-stress runs and both no-throw runs pass. Section 8.1 covers the five failures.

## 7. The conformance suite

### 7.1 The scripts and their conversion

The proposal's own tests are eight WebAssembly script files (`.wast`) in the WebAssembly/spec repository: the final form's `tag`, `throw`, `throw_ref` and `try_table` (`test/core/exceptions`), and the legacy form's `rethrow`, `throw`, `try_catch` and `try_delegate` (`test/legacy/exceptions/core`), named `legacy_*` here. `apps/wasm/src/spec/ehdata.ts` pins revision `4be0857b2e017869ed4c1e7e834a08bdada5caf8` and each file's sha256. A script interleaves modules in the text format with assertions (`assert_return`, `assert_exception`, `assert_trap`, `assert_invalid`, `assert_malformed`), and the repository's runner reads the JSON-and-binary form that a converter produces from it, as it does for the v1 and v2 suites.

No single converter handles both forms. The final form needs wasm-tools, because wabt's parser has no `rec` or typed references; the diary's attempt with wabt failed with `tag.wast:31:4: error: unexpected token "rec", expected a module field.` The legacy form needs wabt's `wast2json`, because wasm-tools no longer parses its folded `(do …)` syntax. Both converters are pinned, wasm-tools 1.264.0 and wabt 1.0.38, each by its release archive's sha256. The data's pin in `.gate.d/02-data.ts` is all ten sha256s joined.

### 7.2 Converters as WASI modules under node:wasi

The repository treats downloaded third-party files as untrusted: they are pinned and never executed from their own directories. A's version downloaded wasm-tools' native Linux binary and ran it on every gate host. The landing uses each project's WASI build instead and runs it in Node's WebAssembly engine, with the conversion's temporary directory as its only file system:

```ts
/** run a WASI command (`tool`, a .wasm in `dir`) with `dir` as its only directory; returns its exit status */
function wasi(dir: string, tool: string, args: string[]): number {
  // loaded here, not at the top: node:wasi warns when it loads, and the gate's configuration imports this module
  const { WASI } = createRequire(import.meta.url)('node:wasi') as typeof import('node:wasi');
  const w = new WASI({ version: 'preview1', args: [tool, ...args], preopens: { '.': dir }, returnOnExit: true });
  ...
}
```

A WASI module can act only through the imports it is given; here those are the preview-1 system calls, confined to `dir`. `fetchEhData` downloads into `<target>.tmp-<pid>`, checks every sha256, converts, writes a `complete` marker and renames the directory into place. If two jobs fetch at once, the second rename fails and the first result is used. The legacy conversion passes `--no-check`, so the scripts' invalid modules reach the validator under test instead of stopping the conversion.

One check was not made: comparing the WASI converter's output with the native build's on the laptop. The diary records two attempts refused by the session's permission checks, not retried. The evidence that the conversion is right is the counts. Hand runs with A's natively converted data gave `eh: 205 passed, 0 failed, 9 skipped` on the interpreter and natively, plain and checked, on x86-64; the first gate request with WASI-converted data, r1383, reported `eh 205 (9 skipped)` for `spec/native` on uu and bling.

### 7.3 What counts as a pass

The eight scripts hold 214 assertions. Nine are `assert_malformed` on text-format modules: they check that a text parser rejects malformed text, and apps/wasm has no text parser. A's runner counted each of the nine as a pass by running the converter on the text, which tests the converter. The landing counts them as skipped, as the v1 and v2 runners do. The runner gained the `eh` suite (`SpecSuite = 'v1' | 'v2' | 'eh'`), decoded with the `WASM3` features while v1 and v2 keep their own (in Wasm 2.0 the bytes EH uses were malformed), and the `assert_exception` command, which passes when the action ends in a `WasmException`. The list of `eh` scripts is fixed in `ehdata.ts`, so the gate can list the suite's items before its fetch has run. `npm run spec -- eh` runs the suite by hand.

### 7.4 In the gate

`.gate.d/20-suites-wasm.ts` gives three of the existing spec suites the `eh` scripts and the `eh-spec` fetch, with a minimum of 205:

```ts
/** eh: 205 of its 214 assertions; the other 9 are text-format modules, which test a text parser we do not have */
const SPEC = { v1: at(18830), v2: at(52811), eh: at(205) };
...
g.suite(spec('interp', 'interp', [], ['x64'], 1, true));
g.suite(spec('native', 'native', ['--native', '--jobs', '{jobs}'], ['x64', 'arm64'], 2, true));
g.suite(spec('native-checked', 'native', ['--native', '--checked', '--jobs', '{jobs}'], ['x64', 'arm64'], 2, true));
```

`spec/native` and `spec/native-checked` run on both architectures whenever the compiler changes, so every such `test` request runs the EH scripts natively on uu and bling. The RV32 suites are unchanged. A had declared a separate engine, `eh-interp`, whose suite ran only when asked for by that name. Here the interpreter's suite stays `spec/interp`, which by the repository's rule runs only on request ("native only by default"). The interpreter's EH coverage comes from three places:

- `apps/wasm/test/exception.test.ts`, whose seven tests run every case on both engines in every `test` request;
- the `eh` scripts inside `spec/interp`;
- the final tree's checkpoint r1407, which asked for `spec/interp` with `--also` and reported `eh 205 (9 skipped)`.

The gate's own tests needed three changes, all outside the gate's code. `tools/gate/docs/config-api.md` §11 used this very suite, with a fetch named `eh-spec`, as its worked example, so its test failed with `45-eh-spec.local.ts: fetch eh-spec: declared already (in 02-data.ts)`; the example became a hypothetical memory64 suite. A simulation scenario had hard-coded a run count that xz's raised minimum changed (e830454). The planner's snapshot test needed CTK-032's redefinitions named as a deliberate difference (a476f7f). The gate's code hash skips `docs/`, `test/` and `sim/`, so the hash was unchanged and the server's code check did not refuse the PR's `pr` request.

## 8. Decisions on A's two open items

### 8.1 MicroPython's five reference failures: declared

Four of the five are two tests in each of the two collecting programs, `extmod/vfs_posix_enoent.py` and `vfs_posix_paths.py`. They fail in ctk-c's own builds too, because wasi-libc keeps the working directory as a string: `chdir` does not resolve `..`, and `getcwd` does not fail when the directory is gone. The gcc build passes both.

The fifth is `micropython-gcstress/extmod_vfs_fat_finaliser`, and it fails only in the clang reference under GC stress. The test expects `x0` and gets nothing: the first unclosed file's finaliser has not flushed it at the test's forced collection. Upstream's test itself warns that a conservative collector may keep a file alive through a stale stack value, which fits. Neither A nor the review found the value that keeps the file alive. The manifest's note says exactly that, the testing guide repeats it, and the suite, which already allows failures and gates its pass counts, now requires `ref >= 386`.

### 8.2 Exception-reference reclamation: changed

Section 5 describes the change. What remains, as the PR states it: references returned to the host stay for the life of the process, and no collection runs while a raw C export, an `exnref` table or global handed to C, or a C import taking an `exnref` could hold one.

## 9. The gates

The landing's gate requests, from the diary and the PR:

| request | event | tree | result |
|---|---|---|---|
| r1383 | `test --base 9f3b7f5` | — | FAIL in `test/tools/gate` only: the slow-not-hung scenario, `the retry runs the 4 runs the first attempt had not reached, not all 40`; everything else passed, `spec/native` with `eh 205 (9 skipped)` on uu and bling |
| r1403 | `test` | — | FAIL in `test/tools/gate`: `AssertionError [ERR_ASSERTION]: spec/interp` in `same-plans.test.ts` |
| r1405 | `test` | — | PASS: 811 items, 810 already proven |
| r1407 | `checkpoint --base 9f3b7f5 --also spec/interp` | 416725587ea7676e | PASS after 41:40: 3,579 items |
| r1421 | `pr --base 9f3b7f5` | 416725587ea7676e | PASS after 14:07: 5,989 items, 5,844 passed, 145 known failures |
| r1457 | `test` | c8b5366508b8a798 | PASS after 3:59: 811 items |
| r1465 | `pr` | c8b5366508b8a798 | PASS after 21:25: 5,989 items, 4,232 run, 1,757 already proven |

The two failures were in the gate's own tests, and section 7.4 describes their fixes. r1421 is the full PR gate on the reviewed tree. The diary lists what it showed: Lua ref 35, xz ref 20, MicroPython ref 386 (5 known failures), and `eh 205` in every native configuration; its 145 known failures are items of suites that allow failures. Its submission also printed `csmith: no runner in the configuration (g.campaign's argv), not submitted`, which comes from main's configuration and is unchanged here. r1407's torture corpus waited about 17 minutes, because memory-heavy jobs do not run beside a timed run and the main-branch timing baseline (r1379) held uu at the time. r1457 and r1465 repeat the `test` and the `pr` on the tree that includes the fix of section 10.4.

CI on the PR, `test` and `gb-firmware`, passed. The automated Codex review completed on a55621e with no findings; the last commit, b9110ee, had no automated review when the PR merged.

## 10. Speed

### 10.1 The measurement

By AGENTS.md, speed is reported rather than gated, and timed runs go through `tools/bench/uu.sh` on uu's reserved CPU. Two runs compared the branch with main, each over 40 workloads (13 kernels, CoreMark, 19 Embench programs, zlib, chibicc, two MicroPython builds, xz, zstd and Doom) in the three builds clang, ours and ctkc, for five rounds on CPU 15. A kernel's sample is the median of nine timed calls after one untimed call. The other reserved CPUs were at most 0.1 % busy in both runs.

| | main | branch |
|---|---|---|
| commit | 9f3b7f5 | 9fb10f8 (before the fix of section 10.4) |
| gate request | r1379 | r1454 |
| rounds, UTC | 19:37:07 to 20:01:42 | 20:50:12 to 21:14:58 |

The numbers below are ratios of medians, branch over main, on x86-64; AArch64 was not timed. The clang build is the control: its binaries are the same in both runs, so its movement measures the machine between the runs.

### 10.2 Results

| build | geometric mean (cells) | largest ratios |
|---|---|---|
| clang (control) | 1.009 (40) | embench/nbody 1.10 (spread 13 % on main), kernel/jacobi2d 1.04 |
| ctkc | 1.006 (40) | embench/nbody 1.06, kernel/jacobi2d 1.05, embench/minver 1.04 |
| ours | **1.038** (39) | the table below |

The control moves by up to about 4 % outside its one noisy cell, so only the `ours` changes beyond that are findings. The `ours` cells above 1.035, with the same workload's control:

| workload | main, ms | branch, ms | ratio | spread main / branch | clang ratio |
|---|---:|---:|---:|---|---:|
| micropython/micropython-nothrow | 880.1 | 1,350.3 | **1.534** | 1.4 % / 1.3 % | 1.012 |
| embench/wikisort | 69.0 | 92.6 | **1.343** | 5.0 % / 2.9 % | 1.033 |
| chibicc/chibicc | 458.9 | 545.9 | **1.190** | 1.2 % / 2.6 % | 1.003 |
| embench/picojpeg | 702.1 | 783.2 | **1.116** | 0.7 % / 4.8 % | 1.004 |
| embench/nbody | 13.1 | 14.1 | 1.078 | 10.9 % / 11.1 % | 1.098 |
| embench/huffbench | 467.2 | 496.2 | 1.062 | 1.2 % / 5.0 % | 1.003 |
| kernel/fib | 808.2 | 850.8 | 1.053 | 11.9 % / 12.8 % | 1.032 |
| doom/doom | 1,084.3 | 1,131.1 | 1.043 | 0.4 % / 0.2 % | 1.001 |
| embench/sglib-combined | 714.9 | 744.3 | 1.041 | 1.3 % / 1.1 % | 1.008 |
| kernel/matmul | 492.7 | 512.5 | 1.040 | 1.2 % / 3.7 % | 1.003 |
| embench/slre | 567.1 | 589.1 | 1.039 | 0.9 % / 1.6 % | 0.984 |
| embench/st | 31.6 | 32.7 | 1.036 | 3.5 % / 0.8 % | 1.036 |

embench/nbody and kernel/fib spread over 10 % between rounds, and embench/nbody's control moved as much as its `ours` cell, so neither is a finding. Two `ours` cells got faster: CoreMark (0.973) and qrduino (0.985). The `ours` cell of micropython/micropython failed in both runs, for different reasons (section 10.4), which is why `ours` has 39 cells.

### 10.3 The likely cause, and the open question

The four large slowdowns are in programs that, as the PR puts it, make many indirect calls, and none of them throws; micropython-nothrow is the build whose `setjmp` returns once. Every `call_indirect`, and every direct call that the walk of section 3.5 marks, is now followed by a call to `ctkw_exn_pending` and a branch (section 3.4). The PR names this as the likely cause. Two facts from the measurement fit it. ctkc's programs reach the same backends through ctk-c's own lowering to mid rather than through `translate.ts`, so they carry no polls, and ctkc moved by 1.006. The control moved by 1.009. No profile isolated the poll's share, so the attribution is supported by the evidence but not measured directly.

The PR proposes a remedy in two parts: make the test a load of the thread-local flag, inlined, instead of a call; and skip it where no exception can be pending. Neither is in this PR. The PR description left the choice between making this change before merging and merging with the slowdown documented as the open question for landing. The PR merged at 22:05 UTC with the poll unchanged, so the change remains to be made.

### 10.4 The failed cell, and the bug it found

Each run had one failed cell, `micropython/micropython` in `ours`. On main it failed with `malformed section id`: the EH gap this PR closes. On the branch it failed with `trap: wasm trap: unreachable`, and that was a real bug. tools/bench compiled clang's MicroPython without the manifest's `-fgc-roots=gc_collect`, which the ladder had applied since 7cf5441. Without the root stores of section 6.3, MicroPython's collector freed live objects; `gc_free` then failed its assertion `ATB_GET_KIND(area, block) == AT_HEAD …` at `py/gc.c:1083`, and the program trapped within 40 ms.

The cause was structural. Two runners compiled the same reference module, the ladder (`apps/c/realworld`) and tools/bench, and only the ladder read the manifest's flags. b9110ee gives both one function:

```ts
/** the native engine's shared object for a program's reference build (clang's .wasm), compiled as the program's
   manifest says: with -fgc-roots, the values live across a call that may collect are stored where its collector scans.
   Every runner of the reference (the ladder, tools/bench) compiles it through here, so none can leave the roots out */
export function referenceModule(p: Project, prog: ProgramSpec, wasm: string, so: string): string | null {
  return nativeModule(wasm, so, sharedOptions(flags(p, prog).shared).gcRoots);
}
```

`tools/bench/programs.ts` now compiles `ours` through `referenceModule`, and only ctkc through `nativeModule`. The new test in `apps/c/test/gcroots.test.ts` builds a small program whose collector reports missed roots, compiles its Wasm through `referenceModule` with and without `-fgc-roots=gc_collect` in its manifest flags, and expects the roots kept with the flag and `roots missed` without it. `bench.ts check --workloads micropython --builds ours` then gave 4 of 4 cells equal to clang's. The sources hold no timing of that cell on the branch.

### 10.5 What the timing cost

The two timed runs took 56:30 (r1379) and 56:46 (r1454) as gate requests, while their five rounds took 24:35 and 24:46 and the timed script 1,829 s and 1,850 s (its state files). A third request, r1381, which timed A's original tree, was cancelled after 30:10 with no item run, because it held up further work. The gap between a timed request and its timed rounds is the subject of CTK-036 (timed runs that build in parallel outside the timed core) and CTK-037 (a job database for the gate), on their own branches.

## 11. What is left

- **The poll.** An inline load of the thread-local flag, skipped where nothing can be pending (section 10.3). Open after the merge.
- **Tail calls** allocate a request per call and route every function that contains a `return_call` through the trampoline. No workload uses them yet.
- **Typed function references** are implemented only as far as the EH scripts use them; `call_indirect` matches types exactly rather than by declared subtyping.
- **RV32 and the round trip through mid** (Wasm → mid → Wasm) refuse EH modules with `UnsupportedError`.
- **References returned to the host** stay for the life of the process, and a module with unmanaged roots never collects.
- **`extmod_vfs_fat_finaliser` under GC stress** is declared, not explained.
- **b9110ee** had no automated review before the merge.
- **AArch64 speed** was not measured. Its poll is the same runtime call as on x86-64.

## Sources

- PR #35: https://github.com/go-go-golems/compiler-toolkit/pull/35 (merged as 7f56903 at 2026-12-08T22:05:37Z; its description is the source for the gate lines r1407, r1421 and r1465, what works, the decisions, the limits and the speed summary)
- The handoff: [[HANDOFF - compiler-toolkit - Land Wasm Exception Handling (CTK-032) From Implementation A]] (the brief's criteria, the eight implementations, A's open items)
- CTK-032 on `ctk-032/eh` (`ttmp/2026/12/07/CTK-032--wasm-exception-handling-…/`): `log/01-diary-landing-implementation-a.md` (sections 1-5: the setup, the review and its six findings, the suite's move, the decisions, the gate requests)
- CTK-032-A (`ttmp/2026/12/08/CTK-032-A--wasm-exception-handling-implementation-a/`): `design-doc/01-exception-handling.md` (polling against unwind tables, the clang 18 table protocol) and `log/01-diary.md` (the `saveSetjmp` failure, the standalone setjmp test, r771's GC-stress failures)
- Code, in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/eh-land` at b9110ee (range 9f3b7f5..b9110ee):
  - `apps/wasm/src/translate.ts` (`throwingFunctions`, `exceptionTarget`, `checkCall`, `finishHandlers`, `legacyCatch`), `packages/mid/src/ir.ts` (the `exn.*` operations, `catchingCall`), `apps/wasm/src/runtime.ts`
  - `apps/wasm/src/native/runtime.c` (the exceptions section, `collect_exceptions`, `scan_stack`, `clear_exception`, `ctkw_tail_invoke`, `ctkw_call`), `runtime.h`, `packages/backend/src/x64/select.ts`, `a64/select.ts`, `abi.ts`
  - `apps/wasm/src/spec/ehdata.ts`, `runner.ts`, `main.ts`; `apps/wasm/test/exception.test.ts`; `apps/wasm/README.md`
  - `apps/c/libc/reference-sjlj.c`, `reference.ts`; `apps/c/realworld/run.ts` (`nativeModule`, `referenceModule`), `build.ts`; `apps/c/test/gcroots.test.ts`; `apps/c/realworld/micropython/manifest.json`; `apps/c/docs/testing.md`
  - `.gate.d/02-data.ts`, `20-suites-wasm.ts`, `36-suites-realworld.ts`; `tools/bench/programs.ts`, `README.md`
- Timing results: `eh-base-9f3b7f5.json` (r1379) and `eh-final-9fb10f8.json` (r1454), their `.state.txt` files and the request logs `base.log`, `final.log` and `a.log` (r1381), from the landing session's scratchpad; the ratios, spreads and geometric means above were computed from the JSON cells
