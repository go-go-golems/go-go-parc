---
title: "apps/js beside V8 in trace-repl: one key per bytecode instruction, sites followed through origins, and guides whose every output is checked"
date: 2026-12-09
project: trace-repl
repo: /home/manuel/code/wesen/go-go-golems/trace-repl
related_repos:
  - /home/manuel/code/wesen/go-go-golems/compiler-toolkit
pr:
  - https://github.com/go-go-golems/trace-repl/pull/1
  - https://github.com/go-go-golems/compiler-toolkit/pull/55
merge:
  trace-repl: "d0bdb9c (PR 1), then the guides pushed to main up to 68ac7e6"
  compiler-toolkit: "82502c2 (PR 55)"
tickets: [TRACE-002, CTK-JS-TRACE-REPL]
follows: "[[PROJECT REPORT - trace-repl - V8 as a Second Domain - One Query Grammar for LLVM and TurboFan, Graph Nodes Traced to Their Bytecode, and the Feedback Behind Every Deopt - A Technical Deep Dive]]"
tags: [trace-repl, compiler-toolkit, v8, turbofan, bytecode, provenance, documentation, testing, project-report]
status: merged
---

# apps/js beside V8 in trace-repl

The previous report, [[PROJECT REPORT - trace-repl - V8 as a Second Domain - One Query Grammar for LLVM and TurboFan, Graph Nodes Traced to Their Bytecode, and the Feedback Behind Every Deopt - A Technical Deep Dive]], ended with V8 recorded and queryable, and with phase 4 blocked: the join between V8's records and compiler-toolkit's JavaScript compiler needed compiler-toolkit to write down what it does to each function. This report covers what happened after that, on 2026-12-09. compiler-toolkit's `apps/js` now writes a file, `ctk-stages/1`, that holds each function of a program after every step of its whole-program compiler, with every op filed under the bytecode instruction it came from. trace-repl reads that file as a third domain, `ctk`, and joins it with V8's records of the same program by one key per instruction. One query now puts, for each instruction of a function, the type feedback V8 collected, the operation TurboFan built from it, and the ops apps/js emits.

Two pull requests carry the work. compiler-toolkit #55 (ticket CTK-JS-TRACE-REPL, branch `ctk-js-trace-repl/stages`) was merged as 82502c2 at 23:20 UTC: 11 commits, 23 files, +1,686 −12, of which 10 files and +813 −12 are code, tests and the developer guide, and the rest the ticket and fixtures. trace-repl #1 (ticket TRACE-002, branch `trace-002/v8-design`) was merged as d0bdb9c at 22:25 UTC with phases 1 to 4. Phase 4's share of it is ec524ef and b59e9b1: 15 files, +1,673 −9 without the ticket and test data. After the merge, six commits pushed straight to trace-repl's `main` (7df69bc to 68ac7e6, 15 files, +2,018 −239) replaced the single user guide with three guides whose example outputs a test checks against the repository's captures.

This report explains:
- the key that lets two tools name the same instruction without sharing any state (§3);
- the stages file and how an op finds its instruction after inlining has moved it (§4–§6);
- trace-repl's reader and the work list it produces (§7–§8);
- what the review, CI and the rebase onto compiler-toolkit's `main` changed (§9–§10);
- the documentation and the test that keeps its outputs true (§11);
- the mistakes made along the way, the validation, and what is left (§12–§14).

**Headline facts:**

| | |
|---|---|
| join key | `point#55160ecf8fad@21`: function name, the first 12 hex digits of the SHA-256 of its bytecode, the instruction's offset; computed independently by both tools from the bytes V8 prints |
| agreement | for `mandel-900.js` both tools give `#496eb512800b`, `point#55160ecf8fad`, `run#59edf467919f`; all 112 instructions have the same key and the same text, except that V8 appends a run-local address to jump texts |
| the file | `npm run js -- stages program.js -o FILE`; tracks `ign`, `tjs`, `mid`; for mandel 3 functions, 18 stages, 1,476,033 bytes, stored as 166,494 bytes in a capture |
| sites after inlining | `point` after mid's inliner: 65 of 1,122 ops had an instruction before this work, 1,036 of 1,122 after two `origin` calls in `packages/mid` |
| the work list | 13 rows for `point`: every arithmetic instruction had `Number` or `SignedSmall` feedback, TurboFan made a machine operation of it or merged it away, and apps/js calls a generic builtin at every one |
| gates | compiler-toolkit `test` r3003, r3046 and r3102 passed (819 items each); `checkpoint` r3060 passed (1,075 items, real-world programs included); `test` r3157 on the rebased tree cancelled after 691 of 964 items, with no failure outside the ladder's allowed known failures |
| documentation | trace-repl: a common guide, an LLVM guide and a V8 guide, 81 cells checked by `TestGuideCells`; compiler-toolkit: `apps/js/docs/trace-repl.md` with six recipes |

> [!summary]
> - **A key computed from content is the only key two tools can share.** V8 names functions by heap addresses that change every run; apps/js names them by its importer's walk order. Both hold the bytes of each instruction, so both hash them. A digest in the key also makes joins safe: instructions of different programs never pair.
> - **Inlining destroys provenance unless the pass that inlines records it.** After mid's inliner, 94% of `point`'s ops had no instruction. Only the inliner knows which call a copied op belongs to, so the fix is two lines in the inliner and the root-stack pass, not a heuristic in the reader.
> - **The work list is a table of decisions.** For each instruction it shows what V8's feedback promised, what TurboFan built on that promise, and what apps/js builds without it. It is the reference answer for apps/js's speculation from recorded feedback.
> - **An example output that is not executed eventually goes stale.** The guides' 81 example outputs are run by a test on every `go test`; reading each output against its paragraph found five wrong statements in the first drafts.

## 1. The vocabulary

This report uses the previous report's terms and adds a few from compiler-toolkit. They are listed in the order the later sections need them.

- **Bytecode instruction, offset.** V8's interpreter, Ignition, runs a function as a sequence of bytecode instructions. An instruction is identified within its function by its **offset**, the position of its first byte. `Mul r1, [3]` at offset 21 of `point` multiplies the accumulator by register `r1`.
- **Feedback slot.** The bracketed number in an instruction, `[3]`, names a slot in the function's feedback vector, where V8 records what the instruction has seen at run time: for a multiply, whether its operands were small integers (`SignedSmall`), any numbers (`Number`), or something else.
- **TurboFan.** V8's optimizing compiler. It builds a graph from the bytecode and the feedback, and lowers it through a sequence of phases to machine code. The previous report explained how trace-repl records each phase and traces every graph node back to the instruction it came from.
- **apps/js.** compiler-toolkit's JavaScript compiler. It does not parse JavaScript; it imports the bytecode listing V8 prints for a program and compiles that bytecode, so its input is the same instruction sequence Ignition runs. Its whole-program compiler (`compileWhole` in `apps/js/src/whole.ts`) translates every function of a program into one WebAssembly module.
- **ign, tjs, mid.** The three intermediate representations (IRs) of that compiler, in order. **ign** is the bytecode in SSA form, at most one op per instruction (`translate.ts`). **tjs** is a speculating IR in which, for example, a multiply becomes `generic_binary mul` (`speculateWhole` in `whole.ts`). **mid** is a lower-level IR of machine-sized values, loads, stores and calls, which compiler-toolkit's optimizer (`optimizeMid`, `packages/mid`) improves pass by pass.
- **loc and origin.** Values in compiler-toolkit's IRs can carry a **loc**, a source position: for an ign op, `where` is `<apps/js function id>@<offset>` and `text` the instruction's text. A value can also name its **origins**, the values it was made from or for. A pass that rewrites a value names the value it replaces.
- **Refusal.** The whole-program compiler does not compile every function. When it meets an op it cannot compile yet, it refuses the function, and the function runs in the runtime's fallback path instead.
- **Stage, track, op.** As in trace-repl's other domains: a **stage** is one function after one step of a compiler, a **track** is the sequence of stages of one IR, and an **op** is one instruction of an IR (trace-repl's query language calls it a node).
- **Capture, variant, domain.** A trace-repl **capture** is a directory of verified evidence; a **variant** is one run inside it; a **domain** is the code that knows one compiler's evidence (`llvm`, `v8`, and now `ctk`).
- **Gate.** compiler-toolkit's test scheduler. Its `test` event runs the suites a change can affect; `checkpoint` runs a wider set at a milestone; `pr` is the final verdict, which only the repository's coordinator runs.

## 2. The question phase 4 answers

apps/js compiles the same bytecode V8 runs, and on the Mandelbrot kernel `mandel-900.js` it is far slower than node with TurboFan (the previous report quotes a factor of 42). The explanations offered for that gap were statements about what TurboFan does, made without looking at TurboFan. The previous report made TurboFan's work visible. Phase 4 puts apps/js's work beside it.

The comparison has to be made per instruction, because that is where compiler decisions are made. A function-level comparison says that TurboFan's `point` is small and apps/js's is large; it does not say what to change. An instruction-level comparison says that at offset 21, V8 saw only numbers, TurboFan emitted one floating-point multiply, and apps/js emits a call to a generic multiply that checks its operands' types at run time. That row names a change: speculate a double multiply at this instruction, guarded by a type check.

apps/js already has the start of such speculation. `apps/js/src/speculate.ts` (ticket CTK-JS-003) turns ign into speculating operations under a fixed assumption that every value is a 32-bit integer, and its own comment says that a later step, step 9, will replace that assumption with the feedback each op recorded. V8's feedback, collected at the same instructions, is exactly that input, and TurboFan's result is a reference for what to build from it. Phase 4 produces both, for any program, keyed so that they meet apps/js's own ops.

## 3. One key for one instruction

Two tools can only join records about the same instruction if they name it the same way. The obvious names do not work:

| name | example | why it cannot be the key |
|---|---|---|
| V8's address | `0x1b26ce4aafd` | a heap address; it differs between runs of the same program |
| apps/js's id | `point`, `main`, `f3`, `point#2` | assigned by the importer's walk of constant pools; trace-repl does not perform that walk |
| function name | `point` | not unique (two functions may share a name), and empty for anonymous functions and the top level |

Both tools hold one thing in common: the bytes of each instruction, which V8 prints in the listing beside the instruction's text. trace-repl's v8 domain already keyed functions by a digest of those bytes (`pkg/v8/model.go`), so apps/js adopted the same rule instead of inventing a second one. `importFunction` in `apps/js/src/program.ts` computes it:

```ts
const digest = createHash('sha256').update(Uint8Array.from(bytes)).digest('hex').slice(0, 12);
const f: BytecodeFunction = { id, key: `${raw.name}#${digest}`, name: raw.name, … };
```

When the same name and the same bytecode occur twice in a program (two identical closures, say), the keys get `.1`, `.2` in the order of each function's first source position. `rankKeys` does this after the import; trace-repl's v8 domain already ordered by source start, so it needed no change. The top level has no name, so its key is `#` followed by the digest: `#496eb512800b` for `mandel-900.js`.

A **site key** adds the offset: `point#55160ecf8fad@21`. It names one instruction of one function of one program compiled by one version of V8.

The digest is what makes joins safe. If two variants in a capture come from different program texts, or from different V8 versions whose bytecode differs, their keys differ, and a join finds nothing. It cannot pair an instruction with a different instruction that happens to sit at the same offset of a function with the same name. The cost is the same property seen from the other side: a key is only useful within one program text and one V8. trace-repl therefore reports, for every ctk variant, which other variants of the capture were made from the same program text (`describe().sameProgram`, compared by the SHA-256 of the input file), so a join that finds nothing can be explained.

The keys were checked, not assumed. For `mandel-900.js`, trace-repl's fixture capture gives `["#496eb512800b", "point#55160ecf8fad", "run#59edf467919f"]`, the keys apps/js computes. `TestJoinWithV8` in `pkg/ctk/ctk_test.go` goes further: for each of the three functions (17, 47 and 48 instructions) it compares every site key and every instruction text between the two domains. They are all equal, with one exception that the test strips: V8 prints a jump's target address after the jump (`JumpIfFalse [78] (0x250faebca069 @ 89)`), and that address is run-local.

## 4. The stages file

The compiler-toolkit side of phase 4 is one command and one file format. `npm run js -- stages <program.js> [function…] -o FILE` compiles the program as `run --whole` does and records each function after every step:

```text
$ npm run js -- stages test/fixtures/trace-repl/mandel-900.js -o /tmp/mandel.stages.json
3 functions (3 compiled), stages: ign 3, tjs 3, mid 12; 0 refused; written to /tmp/mandel.stages.json
```

The format, `ctk-stages/1`, is one JSON document per program (`apps/js/src/stages.ts` documents every field, and CTK-JS-TRACE-REPL's design document explains the choices):

| field | content |
|---|---|
| `format`, `v8` | `"ctk-stages/1"`, and the V8 version whose bytecode the importer reads |
| `program`, `listing` | the program's file name, SHA-256 and size; the listing's SHA-256 and size |
| `functions` | `{key, id, name, top, compiled, instructions}`: the shared key, apps/js's id, whether it is the top level, whether it compiled, and its instructions as `{offset, text}` |
| `stages` | `{seq, track, name, fn, ops}`: one function after one step |
| `events` | `{kind: "refused", type, fn, site, reason}`: a function the compiler did not compile |

Each track is one IR, the way trace-repl's LLVM domain keeps opt's IR and llc's machine IR apart:

| track | stages | what it records |
|---|---|---|
| `ign` | `translate` | the bytecode as SSA |
| `tjs` | `speculate-whole` | the speculating IR of the whole-program compiler |
| `mid` | `lower`, then each pass that changed the function (`inline`, `simplify`, `gvn` for `point`) | the module `compileWhole` built, root stack included, then `optimizeMid` |

The mid stages come from an instrument compiler-toolkit already had. `tk.instruments.trace` records a function after every step of a pipeline, using a print function the caller supplies, and a `same` function to decide whether the step changed anything. `recordStages` gives it a print function that returns the ops in structured form, and compares steps by their printed text, so a pass that leaves a function unchanged produces no stage:

```ts
const recorder = tk.instruments.trace<{ text: string; ops: StageOp[] }>({
  fns: [...mids.keys()],
  print: fn => ({ text: String(fn), ops: opsOf(fn, siteOf) }),
  same: (a, b) => a.text === b.text,
});
const whole = tk.instrument(recorder, () => {
  const p = compileWhole(module);
  optimizeMid(p.ir);
  return p;
});
```

Only the program's own functions are recorded (`fns`), not the runtime's builtins, which mid links into the same module. That is why `point` has only four mid stages: `lower`, and the three of `optimizeMid`'s passes that change it, the inliner, the simplifier and global value numbering.

An op records its position, its printed result name, its op, block, arguments, attributes, the label the IR prints, and its site. Here is the multiply `zi * zi` at offset 21 in each IR, from the mandel fixture:

```text
ign  {"id": 13,  "ref": "%14", "op": "mul", "args": ["%13", "%13"], "attrs": {"slot": 3},
      "label": "%14 = mul %13, %13, slot=3", "site": "point#55160ecf8fad@21"}
tjs  {"id": 16,  "ref": "%18", "op": "generic_binary", "args": ["%9", "%9"], "attrs": {"operator": "mul"},
      "label": "%18 = generic_binary mul %9, %9", "site": "point#55160ecf8fad@21"}
mid  {"id": 102, "ref": "%39", "op": "call", "args": ["%93", "%93"], "attrs": {"func": 129, "ty": "i64"},
      "label": "%39 = call GenericMultiply(%93, %93)", "site": "point#55160ecf8fad@21"}
```

The `slot` attribute of the ign op is V8's feedback slot, the same number trace-repl's feedback records carry. That gives a second, independent check of the join: every ign op of `point` and `run` that has a slot (13 and 14 of them) sits at exactly one V8 instruction with the same slot.

The file is large because mid after inlining holds about a thousand ops per function, each with its label: 1,476,033 bytes for `mandel-900.js`. trace-repl stores it compressed and verified by digest, as it stores TurboFan's JSON files, which are larger; in the capture it takes 166,494 bytes.

## 5. Sites through origins

An ign op knows its instruction directly: `translate.ts` sets `loc` on every op it builds. The lowerings to tjs and mid copy `loc` onto what they build. Passes that rewrite ops name the op they replace as an origin. So an op's site can be found by walking back from the op through its origins until a `loc` names an instruction of the program. `siteOfValue` in `stages.ts` does this breadth first, so the nearest origin wins:

```ts
for (let depth = 0; depth < 64 && frontier.length && site === null; depth++) {
  const next: Value<any>[] = [];
  for (const x of frontier) {
    if (x.loc) {
      site = siteOf(x.loc.where);          // null unless `where` is an instruction of the program
      if (site !== null) break;
    }
    for (const o of x.origin()) if (o instanceof Value && !seen.has(o)) (seen.add(o), next.push(o));
  }
  frontier = next;
}
```

`siteOf` accepts a `loc` only if its function id is one of the program's functions. That condition matters, because a runtime builtin may carry a `loc` of its own, inside the runtime's source, and that is not a site.

The walk was correct, and it still failed. After mid's inliner, only 65 of `point`'s 1,122 ops had a site. Two kinds of ops had neither a `loc` nor an origin:

- **The copy of an inlined builtin.** `point`'s `zr * zr + zi * zi` lowers to a call of `GenericAdd`, a runtime builtin written in compiler-toolkit's runtime language. When the inliner copies `GenericAdd`'s body into `point`, the copies carry the builtin's own source positions, which are not sites, and nothing linking them to the call they replace.
- **The root stack.** The whole-program compiler uses a precise garbage collector. Before every call that may collect, the values still live after it are stored to a root stack in memory, and after the call they are reloaded, because the collector may have moved them. The pass that inserts these stores and reloads (`packages/mid/src/opt/gcroots.ts`) made them without an origin. In `point`'s first mid stage, 144 of 267 ops are such stores and reloads.

The information needed to fix both exists in one place only. Only the inliner knows which call a copied op was copied for; only the root-stack pass knows which call a store or reload surrounds. A reader of the finished IR could guess, for example by block position, but a guess about provenance is worse than no answer, because it looks like an answer. So the fix went into `packages/mid`, three lines in total:

```ts
// packages/mid/src/opt/inline.ts, copyCallee: each copied value and terminator has the call as its origin
bb.loc(v.loc?.where ?? null, v.loc?.text);
bb.origin(c);

// packages/mid/src/opt/gcroots.ts, keepPreciseRoots: the stores are made for the call …
const b = (fn.builder(c) as unknown as AnyBuilder).origin(c) as unknown as Record<string, any>;
// … and a reload stands for x and is made for the call: both are its origins, the call first
a.origin(c, x);
```

A builder's origin is sticky: once set, every value the builder makes has it. That is why the inliner sets it before each copied value (the copy keeps the callee's `loc` for profiles, which map inlined code to the callee's lines) and the root-stack pass sets it once per call for the stores and once per reload.

The effect on `point`, counted as ops with a site out of all ops:

| mid stage | before | `inline.ts` only | both changes |
|---|---|---|---|
| `lower` | 71 / 267 | 71 / 267 | 224 / 267 |
| `inline` | 65 / 1,122 | 883 / 1,122 | 1,036 / 1,122 |
| `gvn` | 56 / 1,064 | 842 / 1,064 | 995 / 1,064 |

The ops still without a site are mostly function arguments, constants and the root stack's entry check, which belong to no instruction.

```mermaid
flowchart BT
  A["ign: %14 = mul %13, %13<br/>loc point@21"] -->|lowered| B["tjs: generic_binary mul<br/>loc copied"]
  B -->|lowered| C["mid lower: call GenericMultiply<br/>loc copied"]
  C -->|origin, set by gcroots.ts| D["six i64.store before the call<br/>six i64.load after it"]
  E["mid lower: call GenericAdd @24"] -->|origin, set by inline.ts| F["mid inline: GenericAdd's body copied<br/>(16 ops at @24 become 143)"]
  style A fill:#e8f0fe
  style E fill:#e8f0fe
```

The arrows point from an op to the ops whose origin it is; the site walk follows them backwards, from any op down to an ign op with a `loc`.

Changing `packages/mid` widened compiler-toolkit's gates: the mid IR is shared by every frontend, so the repository's rules put the real-world programs (SQLite, Lua, zstd, Doom) in the checkpoint's scope. The changes are metadata. No optimization pass reads `origin()`: a search for `.origin()` over `packages` and `apps` found only code that sets or resets a builder's origin, and the two readers, compiler-toolkit's `trace()` printer and `stages.ts`. The checkpoint (r3060, §13) passed with the real-world programs included.

Three consequences of this rule matter when reading the numbers trace-repl reports:

- **A builtin inlined at a call is charged to the instruction of the call.** After `inline`, the ops copied from `GenericAdd`'s body count as ops of the `Add` at offset 24 that called it, which grows from 16 ops to 143.
- **The root stack is charged to the call it surrounds.** In `lower`, offset 21 has six stores, the call, six reloads, and a test of the call's result against the constant 1977 that branches to `propagate()`, the path an exception takes: the whole-program compiler signals an exception by returning a sentinel value.
- **An op inlined from another JavaScript function keeps that function's instruction.** mid does not inline one JavaScript function into another today, because calls between them are not direct; §9 returns to this case.

## 6. Refusals as events at an instruction

A function the whole-program compiler refuses has no tjs or mid stages, but the refusal itself is evidence: it says which instruction blocks compilation. Before this work the refusal kept only a message. `whole.ts` now gives it the refused op's `loc`:

```ts
class Refusal extends Error {
  declare loc: Loc | null;
  constructor(message: string, loc: Loc | null = null) { super(message); this.loc = loc; }
}
const refuse = (v: V, why: string): Refusal =>
  new Refusal(`${v.loc ? `${v.loc.where} ${v.loc.text}: ` : ''}${why}`, v.loc);
```

`speculateWhole` and `compileWhole` return `rejectedAt` beside the existing `rejected` map, and the stages file writes one `refused` event per refused function: type `speculate-whole` with the site of the refused op, or type `translate` with no site when `translate.ts` could not translate the function at all. On `test/fixtures/trace-repl/refused.js`, whose function `big` returns an object literal holding a BigInt, trace-repl shows:

```json
[{"type": "speculate-whole", "site.key": "big#f91345f2436c@0", "site.text": "CreateObjectLiteral [0], [0], #41",
  "reason": "big@0 CreateObjectLiteral [0], [0], #41: bigint is not compiled yet (a BigInt in a literal: CTK-JS-006)"}]
```

Because the event has a site key, it joins with V8's records at the same instruction. For `big`, V8 has little to add: the function ran once, in the interpreter, so there is no compile and the feedback slot is empty. For a refused function that V8 did optimize, the same join shows TurboFan's graph at the instruction apps/js could not compile.

## 7. The reader: trace-repl's ctk domain

On trace-repl's side, the file becomes a domain like LLVM and V8. A capture of a program under V8 and a capture of the same program through apps/js are made separately and combined into one capture directory:

```sh
trace-repl capture mandel-900.js --variant mandel --keep program -o /tmp/mandel
trace-repl capture mandel-900.js --domain ctk --ctk-js ~/code/compiler-toolkit/apps/js \
  --variant mandel.ctk --into /tmp/mandel
```

```mermaid
flowchart LR
  P["mandel-900.js"] --> N["node 22.23.5 with V8's tracing flags"]
  P --> J["apps/js: node src/cli.ts stages"]
  N --> V["variant mandel (v8):<br/>stdout, v8.log, TurboFan JSON"]
  J --> C["variant mandel.ctk (ctk):<br/>stages.json"]
  V --> A[("one capture")]
  C --> A
  A --> Q["one session: sites joined on<br/>name#digest@offset"]
  style A fill:#fff4e5
  style Q fill:#e8f5e9
```

`--domain ctk` is explicit because a `.js` argument already selects the v8 domain. `pkg/ctk/capture.go` runs `node --conditions=ctk-source <apps/js>/src/cli.ts stages PROGRAM -o stages.json` in a temporary directory, with node from `PATH` or `--ctk-node`. It checks that the file it got is of the program it was given, by the program's SHA-256, and records the compiler-toolkit checkout's git revision in the variant's `Tools`, so a capture says which apps/js made it. On mandel the capture takes 5.3 seconds.

The rest of the domain follows the pattern the v8 domain set:

- **`ParseFile`** (`pkg/ctk/model.go`) refuses a file that does not hold together: an unknown format, a repeated function key, a stage of an unknown function or track, an event that is not a refusal. `TestParseFileRejects` checks each case with its message.
- **`Build`** labels functions with the v8 domain's rule (`(top)` for the top level, the debug name when it is unique, the key otherwise), so `a.variant("mandel.ctk").function("point")` reads the same as on the v8 side. It makes a site for every instruction the file lists, stages per track with measures (`nodes`, `sited`, `blocks`, and `op:<op>` per op) and their deltas from the previous stage, and nodes whose inputs are resolved from their argument references.
- **The query handles** (`pkg/ctk/query/84-ctk-domain.js`) register the domain with the core grammar, so `stages`, `nodes`, `sites`, `events`, `join`, `measure` and `changes` work as they do for LLVM and V8. A fragment, `ctk.v1`, adds shorthands such as `fn.refusals()` for `fn.events("refused")`.

One rule of the archive had to change. A variant needed at least one stream, the indexed text dumps that LLVM and V8 produce. Phase 3 had added plain files (V8's log, TurboFan's JSON) beside streams, but the old rule remained, and a ctk variant's only evidence is one plain file. The first `--into` failed with `invalid capture variant "mandel.ctk": … a variant needs at least one stream`. `pkg/tracearchive/archive.go` now requires at least one stream or file. The places that iterate a variant's streams were checked to accept none.

The domain's fixture, `pkg/ctk/testdata/capture-ctk` (166 KB, local paths replaced), was made with apps/js at 0223a36, before the rebase described in §10. trace-repl's tests read the committed fixture, so a later change in apps/js does not break them; it only makes the fixture an older apps/js's view.

## 8. The work list, one query traced end to end

The query that motivated phase 4 joins three row sets on the site key: `point`'s instructions from the v8 variant, the `Float64` nodes of TurboFan's last graph, and the calls in apps/js's first mid stage. trace-repl ships it as `examples/ctk/02-worklist.js`; this is its core, as `TestJoinWithV8` runs it:

```js
q.run(point.sites().where(s => s.slot >= 0)
  .join(point.stages("turbofan").last().nodes({ op: /^Float64/ }), { on: "site", as: "turbofan" })
  .join(ours.stages("mid").at("lower").nodes({ op: "call" }), { on: "site", as: "ours" })
  .select(s => ({ offset: s.offset, text: s.text, feedback: s.feedback,
                  turbofan: s.turbofan.map(n => n.op), ours: s.ours.map(n => n.label) })))
```

The plan is evaluated once, by `q.run`. `point.sites()` comes from the v8 domain and carries each instruction's feedback; `ours` is the same function in the ctk variant. Both joins compare site keys, so the v8 rows and the ctk rows meet without either domain knowing about the other. The result, abridged to the callee's name in the last column:

| offset | instruction | V8's feedback | TurboFan's last graph | apps/js after `lower` |
|---|---|---|---|---|
| 8 | `TestLessThan r2, [0]` | SignedSmall | (integer: `Uint32LessThan #75`) | `GenericLessThan` |
| 15 | `Mul r0, [2]` | Number | none | `GenericMultiply` |
| 21 | `Mul r1, [3]` | Number | `Float64Mul #77` | `GenericMultiply` |
| 24 | `Add r4, [1]` | Number | `Float64Add #78` | `GenericAdd` |
| 30 | `TestLessThanOrEqual r4, [4]` | Number | `Float64LessThanOrEqual #41`, `Float64Constant #127` | `GenericLessThanOrEqual` |
| 37 | `Mul r0, [7]` | Number | `Float64Mul #79` | `GenericMultiply` |
| 43 | `Mul r1, [8]` | Number | none | `GenericMultiply` |
| 46 | `Sub r4, [6]` | Number | `Float64Sub #81` | `GenericSubtract` |
| 52 | `Add r4, [5]` | Number | `Float64Add #98`, `Float64Add #53`, `Float64Constant #117` | `GenericAdd` |
| 61 | `Mul r4, [10]` | Number | `Float64Add #73` | `GenericMultiply` |
| 67 | `Mul r4, [11]` | Number | `Float64Mul #74` | `GenericMultiply` |
| 73 | `Add r4, [9]` | Number | `Float64Add #97`, `Float64Add #57` | `GenericAdd` |
| 82 | `Inc [12]` | SignedSmall | (integer: `Int32Add #59`) | `GenericIncrement` |

Each kind of row says something different.

**Number feedback and a `Float64` operation.** This is most rows. V8 saw only numbers at the instruction, speculated that it would keep seeing numbers, and emitted one unboxed floating-point operation, guarded by a check that deoptimizes the function if the speculation fails. apps/js calls a generic builtin that inspects its operands' types every time. These rows are the candidates for a speculated double operation, and they are the reference answers for `speculate.ts`'s step 9 on this function.

**Number feedback and no operation (offsets 15 and 43).** The multiplies at 15 (`zr * zr` in the loop condition) and 43 (`zi * zi` in the update) compute the same values as those at 37 and 21. The previous report's tooling traces why they vanish. The graph builder makes a `SpeculativeNumberMultiply` from each; such a node has an effect and a check, so it cannot be merged with another. Typed lowering then turns it into a pure `NumberMultiply`, and the load-elimination phase, whose reducers include value numbering (`LoadEliminationPhase` registers `ValueNumberingReducer` in V8 12.4's `src/compiler/pipeline.cc`), merges each pair of equal multiplies. TurboFan computes each product once; apps/js computes it twice. These rows point at value numbering across the speculation, not at speculation itself.

**A different operation (offset 61).** `2 * zr` became `zr + zr`, a `Float64Add`, which is exact for doubles and cheaper than a multiply.

**SignedSmall feedback (offsets 8 and 82).** The loop counter's comparison and increment saw only small integers, and TurboFan made integer operations of them. The query's `/^Float64/` filter leaves those out; the row's empty TurboFan column means "not a float operation", not "nothing".

The ctk side has its own lesson. The `ours` column is apps/js's first mid stage. One stage later, after mid's inliner, the generic builtins look different instruction by instruction, which `examples/ctk/03-one-instruction.js` shows for offset 24:

| track | stage | ops at offset 24 | calls |
|---|---|---|---|
| ign | `translate` | 1 (`add`) | 0 |
| tjs | `speculate-whole` | 1 (`generic_binary`) | 0 |
| mid | `lower` | 16 | 1 |
| mid | `inline` | 143 | 11 |
| mid | `simplify` | 143 | 11 |
| mid | `gvn` | 141 | 11 |

The inliner removed the call of `GenericAdd` by copying its body, but the body's slow paths are calls still: `ToPrimitive` twice, `ToNumber`, `NumberAdd`, `ToString`, `StringAdd`, and three `WriteRaw`. Counting ops per instruction across `point` shows where mid grows the function: each generic comparison from 20 ops to 208, each add from 16 to about 143, the subtraction from 16 to 71. None of the six multiplies grows, because `GenericMultiply` is larger than mid's inliner accepts and stays a call. TurboFan made one machine operation of each of those instructions.

## 9. The review, and continuous integration

Codex reviewed compiler-toolkit #55 and found one problem, rated P2, at `apps/js/src/stages.ts:158`: with a function selection (`stages prog.js main`), `functions` and `stages` were filtered, but refusal events were not. Recording only `main` of `corpus/bits.js` still emitted the refusal of `ops`, a function the file did not list. A reader that resolves an event's function would find nothing.

The fix filters refusals by the selection, as stages are. Thinking about the same invariant from the other direction produced a second rule: an op inlined from another JavaScript function keeps that function's instruction (§5), so a selection's stages could hold sites of a function the file does not list. The file now lists every function that a recorded site names, in addition to the selection. A new test checks both rules, and it fails without the fix exactly as the review described: `AssertionError [ERR_ASSERTION]: ops is refused, main is not: no event`.

The test's first version asserted that recording `run` alone records sites of `point`, on the belief that `point` is inlined into `run`. It failed: `AssertionError [ERR_ASSERTION]: run records sites of point`. TurboFan inlines `point` into `run`; mid does not. A sweep of every corpus program found no stage holding another JavaScript function's site, because calls between JavaScript functions are not direct in mid, so its inliner never sees them. The second rule therefore has no case today. The test checks it as an invariant over every stage, and it will start to bite when direct calls arrive (compiler-toolkit's draft #54, CTK-JS-013).

trace-repl's CI found two problems with PR #1 that local runs had not:

- **`make logcopter-check`** had failed since phase 1. Each package that phases 1 to 4 added (`pkg/ctk`, `pkg/llvm`, `pkg/tracedomain`, `pkg/v8`) lacked its generated `logcopter.go`. `go generate ./...` wrote them (8cffbc0).
- **The Go vulnerability check** reported 11 vulnerabilities, all in the standard library of Go 1.26.6, the version `go.mod` named: GO-2026-6859 in `net/http` (fixed in 1.26.11), GO-2026-6809 in `crypto/x509` (1.26.10), and nine fixed in 1.26.9 in `net/http`, `crypto/tls` and `net/textproto`. Raising `go.mod` to `go 1.26.12`, the latest 1.26 release, removed all of them; `govulncheck` reports 0 affecting the code (0246f32).

Three other CI jobs fail on #1, and also on `main`'s recent runs: `lint` reports the 50 issues already in the tree (the branch adds none, by `golangci-lint --new-from-rev`), Dependency Review needs a repository setting that is off, and GoSec reports mostly pre-existing integer-conversion findings in `pkg/tracerv32`. #1's description listed each so a reviewer could tell them from new failures. The user merged #1 at 22:25 UTC.

## 10. The rebase onto compiler-toolkit's main, and the merge

While #55 waited, compiler-toolkit's `main` moved 39 commits, among them the object model (CTK-JS-004) and the per-file workspace tests (CTK-JS-010). Rebasing #55 onto `main` at c2ead36 produced conflicts in two files:

- **`apps/js/src/program.ts`.** `main` added `functionNameOf` at the place where this branch added `rankKeys`. Both were kept. A function's `name` is still the listed name, which the key reads, so keys did not change.
- **`apps/js/src/whole.ts`.** `main` had implemented array literals, keyed own-property definitions with names, and the `argv` case: three places this branch had turned into `refuse(v, …)` calls. Taking either side would have lost work. The resolution took `main`'s file and applied this branch's change to it again: the `Refusal` class with its `loc`, `rejectedAt`, and `refuse()` for the two refusals that remain.

After the rebase, the refusal test failed with `actual: []`: on `main`, `bits.js` compiles whole. A sweep of the 40 corpus programs found no refusal left anywhere, which is good news for apps/js and bad news for a test that needs one. The fix is a fixture whose purpose is to be refused: `test/fixtures/trace-repl/refused.js`, with a function `big` that builds an object literal holding a BigInt (not compiled yet, CTK-JS-006) next to a function that compiles. The refusal and selection tests use it (0e28cf3).

The rebased tree went to the gate as `test` r3157. Its plan had grown to 964 items, because CTK-JS-010 had split each workspace's tests into one item per file and checks mode. When the user asked how much the run mattered, the answer was that it was the only run on the rebased tree, and so the first place a wrong conflict resolution in `whole.ts` would show, but that the coordinator's `pr` run decides the merge and reuses whatever r3157 had proven. The user had it stopped. At cancellation, after 49.9 minutes, 691 items had run: 667 passed, and the other 24 were the ladder's known failures, 12 on each architecture, which the gate allows (16 passed where at least 16 are required). The user merged #55 at 23:20 UTC as 82502c2.

The rebase also served as a first real use of the comparison recipe the new developer guide describes. Capturing `mandel-900.js` with apps/js before the rebase (52f35f9) and after it (0e28cf3), as two ctk variants of one capture, and comparing stage sizes:

| function | before | after |
|---|---|---|
| `(top)` | lower 103, inline 251, simplify 195, gvn 184 | lower 103, inline 254, simplify 198, gvn 187 |
| `point` | lower 267, inline 1122, simplify 1092, gvn 1064 | the same |
| `run` | lower 319, inline 1166, simplify 1093, gvn 1065 | the same |

Matching the two `inline` stages of `(top)` on the site key (`q.compare(…).matchOn("site.key")`) finds the one instruction whose code changed: `#496eb512800b@21`, `LdaGlobal [3], [0]`, the load of the global `console`, which went from 51 to 54 ops after inlining: one more `i64.const`, `br` and `i64.eq`. Thirty-nine commits on `main` changed mid's code for exactly one instruction of this program, and the comparison names it. The kernel functions are identical, so every number the work list and the guides quote for `point` and `run` still holds.

## 11. Documentation whose outputs are executed

trace-repl had one user guide, written for an LLVM capture of a PicoCalc build, and two short reference pages for V8 and ctk. An apps/js developer had no document that explained what trace-repl gives them. The user asked for a common guide, a V8 guide and a separate LLVM guide, in a textbook style, and for a guide in compiler-toolkit:

| document | where | content |
|---|---|---|
| `trace-repl-user-guide` | trace-repl `pkg/doc/01-…` | what every domain shares: captures, sessions, plans, the five nouns, rows and verbs, measuring and the change statuses, joins on site keys, comparisons, bundles, parameters, fragments, notes, missing evidence, limits; 6,348 words, 39 cells |
| `trace-repl-llvm-guide` | `pkg/doc/08-…` | what opt and llc print, print scopes and loop fragments, which pass changed what, IR metrics, remarks, comparing targets, the PicoCalc workbench; 4,336 words, 14 cells |
| `trace-repl-v8-guide` | `pkg/doc/09-…` | V8's pipeline followed on `point`: bytecode, feedback, tiers, TurboFan's phases, origin chains, inline caches and maps, deopts, and the join with apps/js; 5,948 words, 28 cells |
| `trace-repl.md` | compiler-toolkit `apps/js/docs/` | for apps/js developers: the key, setup, what `stages` writes, and six recipes (the work list, one instruction through the pipeline, where mid grows a function, what changed between two revisions, a refused function beside V8, TurboFan's view of an instruction) |

A guide's example outputs are what make it credible, and outputs pasted by hand go stale when the code changes. `pkg/doc/guides_test.go` makes them executable. A code block whose first line is `// capture: NAME` is a **cell**. The cells of one page run in page order, in one JavaScript session per capture, so a later cell sees the bindings of an earlier one, as they would for a reader typing them. The captures are the repository's test fixtures:

```go
var guideCaptures = map[string][]string{
	"sum":    {"../tracearchive/testdata/capture-sum"},                     // examples/capture/sum.c, LLVM
	"v8":     {"../v8/testdata/capture-v8"},                                // examples/v8: mandel and probe
	"v8+ctk": {"../v8/testdata/capture-v8", "../ctk/testdata/capture-ctk"}, // and apps/js's mandel, as --into makes it
}
```

When a JSON block follows a cell, the cell's value, serialized as the service serializes it, must equal the block after both are parsed. Run with `TRACE_REPL_UPDATE_GUIDES=1`, the test writes the values into the pages instead, laid out the way the pages show values. The 81 cells of the three guides run on every `go test ./...`.

The test guarantees that each JSON block is what the code returns. It does not guarantee that the paragraph around the block describes it correctly, and the first drafts contained five such errors, found by reading every output against its paragraph:

- "Fourteen of opt's prints show one loop." The load measurement's statuses were `{"first": 1, "known": 97, "unavailable": 15, "unknown": 5}`: fifteen.
- A listing line quoted from the design document had source position 65; the design document and the capture say `69 E>`.
- "Load elimination removed the redundant multiply" credited the wrong mechanism. V8 12.4's `pipeline.cc` shows the load-elimination phase registering a value-numbering reducer; the guides now say that this phase merged the equal multiplies by value numbering, after typed lowering made them pure.
- A statement about the stage after each run of a pass needed its count: five runs.
- A statement about `unjoined` nodes claimed more than the evidence shows.

Writing the apps/js guide exposed a behaviour of the query service worth teaching. The "where mid grows a function" recipe first reported that only the comparison at offset 8 grew. A result returned by `q.run` holds at most 200 rows unless `q.run` is given `maxRows`; `point` has 1,122 ops after inlining, so the cell had counted over the first 200 only. The result says so:

```json
{"count": 1122, "shown": 200, "truncated": true, "note": "showing 200 of 1122; q.run(plan, { maxRows: n }) shows more"}
```

The default protects an interactive session from printing a thousand rows, but a cell that computes over `.rows` must pass `maxRows` or count inside the plan. The common guide now shows the limit on the LLVM capture's 447 events and lists it in its troubleshooting table (18dfeb0); the apps/js guide teaches it in the recipe that tripped on it. A second trap from the same session also went into the guide: `q.compare(…).matchOn("site")` matches nothing across two variants, because a site object includes its variant. Matching on `"site.key"` is correct.

The guides were pushed straight to trace-repl's `main`, at the user's request, and the latest binary was installed from 68ac7e6: `~/go/bin/trace-repl` on the laptop, and a static build at `~/ctk-uu/bin/trace-repl` on uu.

## 12. Mistakes, and what each one taught

| mistake | how it showed | what it taught |
|---|---|---|
| A test expected `GenericMultiply` to be inlined at offset 21 | `inline: 16 ops at @21, lower: 16` | mid's inliner has a size limit; the multiply stays a call while add, subtract, compare and increment are inlined |
| The fixture header named the wrong node | it said v24.18.0, the node running the script, not v22.23.5, the node the capture used | record the tool that produced the evidence, not the one that wrote the file; the script now writes `NODE_RELEASE` and `V8_VERSION` |
| A test expected mid to inline `point` into `run` | `run records sites of point` failed | TurboFan's inlining is not mid's; calls between JavaScript functions are not direct in mid |
| No pull request was opened at first | the user asked why | a coordinator's brief quoted in another ticket ("commit, push, no PR") was not the repository's rule; AGENTS.md reserves only the `pr` gate event |
| `logcopter.go` files missing since phase 1 | CI's `logcopter-check` | run the repository's CI commands locally before opening the PR, not only tests and lint |
| `capture … --output json` wrote the capture to a directory named `json` | the fixture landed in `pkg/v8/testdata/json` | the capture command's `-o/--output` collides with glazed's output-format flag; the collision is pre-existing and not changed here |
| A variant needed a stream | `--into` refused the ctk variant | a rule written before plain files existed outlived the reason for it |
| A count over `q.run(plan).rows` | the growth recipe found one growing instruction instead of six | results are capped at 200 rows; check `truncated`, pass `maxRows` |
| `matchOn("site")` across variants | an empty comparison | site objects are per variant; site keys are not |

## 13. Validation

| check | result |
|---|---|
| compiler-toolkit `test` r3003 (first commit) | PASS, 819 items, 12 min 19 s: mid's tests, apps/js on x86-64 and AArch64 (327 + 326), typechecks, the ladder, the spec tests, bench |
| `test` r3046 (instructions and `top` added) | PASS, 819 items, 17 run, 802 already proven |
| `checkpoint` r3060 | PASS, 1,075 items across 24 demands, among them doom, lua, sqlite and zstd natively, bench-js and the collector stress tests |
| `test` r3102 (the review fix) | PASS, 819 items, apps/js 328 + 327 |
| `test` r3157 (the rebased tree) | cancelled after 49.9 min: 691 of 964 run, 667 passed, 24 allowed known ladder failures |
| trace-repl `go test ./...` | all pass; `pkg/ctk` has 8 tests, among them `TestJoinWithV8` and `TestParseFileRejects` |
| `TestCaptureEndToEnd` with a real apps/js | passes in 3.4 s (needs `TRACE_REPL_CTK_JS`) |
| `TestGuideCells` | 81 cells equal their outputs |
| `golangci-lint --new-from-rev`, `logcopter-check`, `glazed-lint`, `govulncheck` | 0 new issues, clean, clean, 0 vulnerabilities |
| `examples/ctk/run-all.sh` on fresh captures | three `ok` |

A wrong expectation fails: changing the expected op counts at offset 24 from `[16, 143]` to `[16, 144]` produces `got [16,143] want [16,144]`, so the comparison is not vacuous.

## 14. Limits, and what is left

- **Only the whole-program compiler is recorded.** apps/js's tiered compiler (`f#int32`, `f#entry`) and the backends' output (WebAssembly, native code) are not. A `codegen` track, like trace-repl's for TurboFan's schedule and machine code, is a later step.
- **One program per capture, one V8.** Keys join only within one program text compiled by V8 12.4.254.21, the V8 of node 22.23.5, which is also the bytecode apps/js imports.
- **Jump texts.** V8's site texts for jumps keep a run-local target address; `pkg/v8` could strip it, which would let texts compare equal without a regular expression.
- **The trace-repl fixture is older than `main`.** `pkg/ctk/testdata/capture-ctk` was made at apps/js 0223a36. On compiler-toolkit's `main`, `(top)` has three more mid ops from `inline` on; `point` and `run` are identical.
- **compiler-toolkit's draft #54 (CTK-JS-013)** now conflicts with `main` in `program.ts` and `whole.ts`. It adds fast paths, direct calls and unboxed doubles, which is what the work list asks for. Once it is merged, the same work-list query shows which rows it closes, and direct calls will exercise the "sites name listed functions" rule for the first time.
- **The gate's expected test count for apps/js** is still "at least 365"; #55 adds tests, so the minimum is lower than the real count. Nothing fails because of it.
- **CTK-JS-012** plans a profile format keyed by function and bytecode offset. If it adopts this key, its profiles join V8's records and apps/js's stages without further work.
- **Phase 5** of TRACE-002, building V8's own shell (d8) for Maglev and for feedback at chosen moments, stays conditional on apps/js's speculation needing it.

## 15. Key points

- Two tools that share no state can still name the same instruction, if the name is computed from content both hold. `name#sha256(bytecode)[:12]@offset` is that name for V8 and apps/js, and its digest makes a join between different programs empty rather than wrong.
- Provenance has to be recorded by the transformation that destroys it. Two origin calls in mid's inliner and root-stack pass took `point`'s ops with an instruction after inlining from 6% to 92%; no reader-side heuristic could have done that honestly.
- The stages file is a capture's evidence, not a live call into compiler-toolkit: captured once, verified by digest, tagged with the checkout's revision, and queried with the same grammar as LLVM's and V8's stages.
- The work list turns "apps/js is slower" into per-instruction decisions: speculate doubles where feedback said Number, value-number across the speculation where TurboFan found equal products, and keep the generic path only where V8 itself had no stable feedback.
- A tool that compares two revisions of a compiler instruction by instruction can audit a rebase: 39 commits on compiler-toolkit's `main` changed mid's code for one instruction of mandel, and the comparison names it.
- Documentation outputs stay true only if a test runs them; the prose around them still has to be read against them.

## Sources

- trace-repl, `main` at 68ac7e6: `pkg/ctk/` (`model.go`, `domain.go`, `capture.go`, `query/84-ctk-domain.js`, `ctk_test.go`), `pkg/tracearchive/archive.go`, `pkg/doc/guides_test.go`, `pkg/doc/01-trace-repl-user-guide.md`, `08-trace-repl-llvm-guide.md`, `09-trace-repl-v8-guide.md`, `examples/ctk/`.
- trace-repl ticket TRACE-002 (`ttmp/2026/12/09/TRACE-002--…/`): design doc 01 §6 and §8.4, diary Steps 14–17, changelog.
- compiler-toolkit, `main` at 82502c2: `apps/js/src/stages.ts`, `program.ts`, `whole.ts`, `apps/js/test/stages.test.ts`, `apps/js/test/fixtures/trace-repl/`, `packages/mid/src/opt/inline.ts`, `gcroots.ts`, `apps/js/docs/trace-repl.md`.
- compiler-toolkit ticket CTK-JS-TRACE-REPL (`ttmp/2026/12/09/CTK-JS-TRACE-REPL--…/`): design doc 01 (the format, the key, sites through origins), diary Steps 1–5. The diary cites the commit hashes from before the rebase (a36b576, 85b25f0, 0223a36, a482663); on `main` they are cc66ab8, c54bf6f, b6e5862 and 4e2ed35.
- Pull requests: https://github.com/go-go-golems/trace-repl/pull/1 and https://github.com/go-go-golems/compiler-toolkit/pull/55, with its Codex review comment.
- Gate runs r3003, r3046, r3060, r3102 and r3157 (`npm run gate -- status|explain ID` in compiler-toolkit).
- V8 12.4.254.21, `src/compiler/pipeline.cc`, for the reducers of `LoadEliminationPhase`.
