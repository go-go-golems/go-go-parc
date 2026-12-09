---
title: "V8 as a second domain of trace-repl: one query grammar for LLVM and TurboFan, graph nodes traced to their bytecode, and the feedback behind every deopt"
date: 2026-12-09
project: trace-repl
repo: /home/manuel/code/wesen/go-go-golems/trace-repl
worktree: /home/manuel/code/wesen/go-go-golems/trace-repl-v8-design
branch: trace-002/v8-design
tickets: [TRACE-002]
tags: [trace-repl, v8, turbofan, turboshaft, ignition, inline-caches, deoptimization, query-language, goja, compiler-evidence, project-report]
status: phases 1–3 committed on a local branch (not pushed); phase 4 blocked on compiler-toolkit
---

# V8 as a second domain of trace-repl

trace-repl is a Go tool that records what a compiler did to a program and lets you ask questions about it, from the shell or from a JavaScript session. Until this work it knew one compiler, LLVM: it recorded a function after every optimization pass and the remarks the passes left. TRACE-002 makes V8, the JavaScript engine inside node, a second compiler it can read. A single command runs a JavaScript program under node 22.23.5 with V8's tracing flags. A query can then ask which feedback V8 collected at each bytecode instruction, what TurboFan built from that feedback in each of its phases, which graph node came from which instruction, and why compiled code was thrown away. The same query language answers LLVM questions and V8 questions. That language was redesigned for this purpose, around four nouns every compiler can supply.

The work is on the branch `trace-002/v8-design` of `/home/manuel/code/wesen/go-go-golems/trace-repl`, checked out as the worktree `/home/manuel/code/wesen/go-go-golems/trace-repl-v8-design`. It is 11 commits on top of `main` (f51aa55): three commits of design documents, five of code (a71c6a6, 4b8e936, a9cc977, f79464b, 4c30702), and their diary and bookkeeping commits. The net change is 106 files, +13,220 −150; without the ticket's documents and the test captures it is 71 files, +7,966 −150. The branch has not been pushed at the time of writing. The ticket workspace is `ttmp/2026/12/09/TRACE-002--…/`: design doc 01 (the V8 analysis and the architecture), design doc 02 (the query grammar), and a diary whose Steps 10–12 record the three phases built so far.

This report explains:
- why V8 is worth recording and what V8 records;
- how trace-repl was split into a core and compiler domains;
- the grammar that now spans both domains, and the v8 domain itself;
- one worked query traced end to end;
- what the evidence answered, and the mistakes made and corrected on the way;
- how the work was validated, and what phase 4 will add.

**Headline facts:**

| | |
|---|---|
| engine | node v22.23.5, V8 12.4.254.21-node.57; any other version is refused, because the log, listing and Turbolizer formats are internal to V8 |
| capture | one run per variant; stdout as one verified, indexed stream; `v8.log`, the program's output and one Turbolizer JSON per TurboFan compile as verified files; the program text as the variant's module |
| size | `--keep all` about 1.2–1.3 MB per variant after gzip; `--keep program` (only the program's records) 194 KB for mandel, 309 KB for the probe |
| nouns | **sites** are bytecode instructions; **stages** are TurboFan phases in three tracks (`turbofan`, `turboshaft`, `codegen`); **nodes** are graph nodes, each placed at a site through its origin chain; **events** are of six kinds (`tier`, `compile`, `ic`, `map`, `feedback`, `deopt`) |
| join key | the site key `point#55160ecf8fad@37`: function name, first 12 hex digits of the SHA-256 of its bytecode, bytecode offset |
| grammar | one set of verbs for every domain; LLVM's existing method names keep their answers; the seven LLVM example scripts print the same values as before the work began |
| tests | `pkg/v8`: 13 tests on a committed 332 KB capture of two programs, including an end-to-end capture with the real node and a check of every example output shown in the help page |
| answered | an inlined node's bytecode position is in the inlined function; Turboshaft origins name the previous phase's operation; `run`'s int-to-tagged conversions become bit casts and never allocate |

> [!summary]
> - **The question is "which transformation did the thing that matters".** compiler-toolkit's JavaScript compiler runs mandel 42 times slower than node with TurboFan. The explanations for that gap were claims about TurboFan made without looking at TurboFan. V8 can print everything needed to check them, but nothing collected the prints in one place that could be queried.
> - **Everything V8 prints joins through the bytecode offset.** An inline-cache record's program counter is the bytecode array's start plus the offset. A TurboFan graph node's origin chain ends at an offset. A deopt resumes at an offset, and every offset names a feedback slot. The v8 domain resolves all of these to one key per instruction, the site key, when the capture is opened.
> - **One grammar, four nouns.** A stage, a node, a site and an event mean the same thing in LLVM, V8 and compiler-toolkit. The verbs (`where`, `select`, `measure`, `changes`, `join`) are written once. A compiler's own shorthands are fragments written in that grammar, so the core never grows a method for one compiler.
> - **Counting what was printed is not counting what exists.** Turbolizer prints graph nodes that are no longer reachable from the graph's end. Counting them made a call that TurboFan had inlined look as if it survived. The domain now keeps those nodes only for tracing origins, and counts and queries live nodes.

## 1. The vocabulary

The report uses terms from three places: trace-repl's capture format, its query library, and V8. They are defined here in the order the later sections need them.

- **Capture.** A directory that trace-repl writes once and then only reads. It holds `manifest.json` and gzipped data files, each with its SHA-256 in the manifest. `serve` verifies every digest before it accepts a query, so every answer is computed from bytes that are known to be the ones recorded.
- **Variant.** One run inside a capture: for LLVM, one program compiled for one target at one optimization level; for V8, one program run under one set of V8 flags. A variant names its compiler (`llvm`, `v8`).
- **Stream** and **plain file.** A stream is a text file with an index of where each record starts: LLVM's dump after each pass, or V8's stdout. A citation into a stream names the stream's digest and a byte range. A plain file (added by this work) is read whole by its compiler's code, such as a Turbolizer JSON. A citation into it names the file's digest and an entry the domain defines.
- **Domain.** The code that understands one compiler's records: `pkg/llvm` and `pkg/v8`. A domain opens a capture's variants of its compiler, and gives the query library its functions and its query files.
- **Plan.** A lazy query. `fn.stages("turbofan").where(…)` builds a plan and computes nothing. `q.run(plan)` evaluates it and returns a result object. Plans can be shared, explained and given parameters before they run.
- **Stage, node, site, event.** The four nouns of the grammar (section 5). A *stage* is a function after one step of a compiler. A *node* is an operation inside a stage. A *site* is a place in the program. An *event* is a record of something that happened at a site.
- **Fragment.** A named, versioned set of extra methods and fields that can be added to handles and rows. A domain's own shorthands are a fragment (`v8.v1`), and so are a user's extensions.

The V8 terms, all of which section 3 shows in real output:

- **Bytecode** is what V8's interpreter, Ignition, runs. Every function is compiled to bytecode when it is first called. An instruction's **bytecode offset** is its position in bytes from the start of the function's bytecode.
- A **feedback slot** is an entry in the function's **feedback vector** where the interpreter records what one instruction saw: the types of an arithmetic operation's operands, or the object layouts a property access met. An instruction that behaves differently by type has a slot; others do not.
- An **inline cache** (IC) is the mechanism behind a property access or a call. It keeps what it has seen in the instruction's feedback slot. Its **state** is how much it has seen: uninitialized, monomorphic (one layout), polymorphic, megamorphic.
- A **map** is V8's description of an object's layout. Adding a property moves an object to another map along a **transition**.
- A **tier** is one of V8's ways of running a function: Ignition (interpreted bytecode), Sparkplug (bytecode translated to machine code without speculation) and TurboFan (an optimizing compiler that speculates on the feedback). Each compiled form is a **code object**.
- An **optimization id** numbers TurboFan compilations within one process.
- TurboFan's IR is a **sea-of-nodes graph**: nodes are operations, and edges are value, effect and control dependencies. Its phases are passes over that graph. After scheduling, **Turboshaft**, a second IR of operations in basic blocks, takes over.
- A graph node's **origin** names what it was made from: a bytecode offset for a node the graph builder made, or an earlier node for one a later phase made.
- A **deoptimization** (deopt) happens when a speculation fails at run time: V8 discards the optimized frame, rebuilds the interpreter's frame, and continues in Ignition at a bytecode offset.

## 2. Why V8, and why the existing tool was not enough

trace-repl was written to answer one kind of question about LLVM: which pass did, or failed to do, the transformation that matters. It records the program after every pass and the remarks each pass left, and its commands compute per-pass differences. On its test capture, `sum_squares` compiled for x86-64 and wasm32 at `-O2`, the `passes` command shows that SROA (ordinal 6) removed the function's four stack slots and their loads and stores. A session query comparing the two targets shows that LoopVectorizePass changed the function only on x86-64, and the wasm32 vectorizer's remark says why: "the cost-model indicates that vectorization is not beneficial". The pairing of a change between two stages with the compiler's own account of a decision is what the tool exists for.

compiler-toolkit's `apps/js` is a JavaScript compiler built to V8's design. It takes the bytecode node's V8 prints, turns it into an SSA IR called ign, types it into tjs, and lowers it to the toolkit's IR mid, which compiles to WebAssembly and native code. Its benchmark ticket, CTK-JS-008, timed mandel (the Mandelbrot set in doubles) on the gates machine:

| build | run time (ms) | relative to node |
| --- | ---: | ---: |
| node (Ignition, Sparkplug, TurboFan) | 17.5 | 1 |
| node `--max-opt=1` (no TurboFan) | 220 | 12.6 |
| node `--jitless` (Ignition only) | 327 | 18.7 |
| apps/js, native | 733 | 42.0 |
| apps/js, Wasm on V8 | 2350 | 134.6 |

The CTK-JS-008 diary explains the gap: "TurboFan speculates on the types it has seen and keeps int32s and doubles unboxed in registers; ours keeps every value tagged and every `+`, `*`, `<` is a call of an rtq builtin", and "TurboFan runs mandel in 17.5 ms with no allocation in the loop at all". Those are statements about TurboFan's output that nobody had checked against TurboFan's output. The next steps of apps/js, feedback collection and a speculating optimizer with deopts, need reference answers to four questions:

1. Which feedback did V8 collect for each operation of `point`, mandel's inner function, and which did TurboFan use?
2. In which phase did each multiply become a machine floating-point multiply, and which multiplies disappeared?
3. Does anything in the hot loop allocate, or call out of compiled code?
4. Where does TurboFan's code deoptimize, and why?

V8 can print all of this, but across four outputs in three formats, keyed by memory addresses that change from run to run. The work in this report is to collect those outputs into a verified capture, join them into records keyed by things that do not change between runs, and make them answerable in the query language trace-repl already had, extended so that it fits two compilers rather than one.

## 3. What V8 records, and how its records join

V8's records are best understood on a program small enough to show all of them. The design work used two programs. The **probe** exercises inline caches, a map transition and deopts:

```js
function add(a, b) { return a + b; }
function pt(o) { return o.x + o.y; }
let s = 0;
for (let i = 0; i < 200000; i++) {
  s = add(s, i);
  s += pt({x: i, y: 1});
}
console.log(s);
console.log(add("a", "b"));
```

**mandel** is the benchmark kernel, `const N = 900;` followed by compiler-toolkit's `apps/js/bench/mandel.js`:

```js
function point(cr, ci) {
  let zr = 0;
  let zi = 0;
  let k = 0;
  while (k < 50 && zr * zr + zi * zi <= 4) {
    const t = zr * zr - zi * zi + cr;
    zi = 2 * zr * zi + ci;
    zr = t;
    k++;
  }
  return k;
}
function run(n) {
  let s = 0;
  for (let r = 0; r < n; r++) {
    const ci = -1.25 + (2.5 * ((r * 37) % 256)) / 256;
    for (let x = 0; x < 256; x++) s += point(-2 + (2.5 * x) / 256, ci);
  }
  return s;
}
console.log(run(N));
```

### 3.1 A bytecode listing, and the numbers on each line

`--print-bytecode` prints every function's bytecode when it is compiled. This is `pt`:

```text
[generated bytecode for function: pt (0x3041e6c92589 <SharedFunctionInfo pt>)]
Bytecode length: 13
Parameter count 2
Register count 1
Frame size 8
   63 S> 0x28a9a2b01610 @    0 : 2f 03 00 01       GetNamedProperty a0, [0], [1]
         0x28a9a2b01614 @    4 : c9                Star0
   69 E> 0x28a9a2b01615 @    5 : 2f 03 01 03       GetNamedProperty a0, [1], [3]
   65 E> 0x28a9a2b01619 @    9 : 3b f9 00          Add r0, [0]
   71 S> 0x28a9a2b0161c @   12 : ae                Return
```

Read the third instruction from left to right. `69 E>` is a source position: the character offset in the script of the expression this instruction starts. `0x28a9a2b01615` is the instruction's address in memory in this run. `@ 5` is the bytecode offset. `GetNamedProperty a0, [1], [3]` reads from the object in register `a0` (the parameter `o`) the property named by constant-pool entry 1 (`y`), using feedback slot 3. Three of these numbers matter for everything that follows. The bytecode offset is the same in every run of this V8 on this source. The feedback slot names where V8 recorded what the instruction saw. The address is valid in this run only.

### 3.2 Feedback vectors

`--log-feedback-vector` writes a record into `v8.log` each time a function gets compiled code while it has a feedback vector. In practice there is one right before each TurboFan compile, and it shows the feedback TurboFan read. This node is built with object printing, so the record ends with the vector printed in full. For `point` (escapes expanded, lines dropped):

```text
feedback-vector,495050,0x68503c92db8,14,0x7ba42efc4480,TieringState::kNone,0,0,664
  0x68503c92db9: [FeedbackVector] in OldSpace
 - invocation count: 664
 - slot #0 CompareOp CompareOp:SignedSmall {
 - slot #1 BinaryOp BinaryOp:Number {
 ...
 - slot #12 BinaryOp BinaryOp:SignedSmall {
 - slot #13 JumpLoop JumpLoop {
```

Slot 0 is `k < 50`, which compared small integers. Every other arithmetic slot saw doubles (`BinaryOp:Number`), except slot 12, `k++`. The fourth field, `0x7ba42efc4480`, is the start of the TurboFan code just created, which is how the record is matched to its compile. One detail matters to a parser: the invocation count (`664`) is followed directly by the printed vector's address, with no separator. In the real log the two run together as `6640x68503c92db9`, so the record must be split at the text `: [FeedbackVector]`.

### 3.3 Inline caches and the program counter

`--log-ic` logs each IC that V8 handles in its runtime. These are `pt`'s two loads:

```text
LoadIC,0x28a9a2b01610,457123,2,27,0,1,0x3041e6c92c89,x,,
LoadIC,0x28a9a2b01615,457125,2,33,0,1,0x3041e6c92c89,y,,
```

The fields are type, program counter (pc), time, line, column, old state (`0`, uninitialized), new state (`1`, monomorphic), the map seen, and the key. Both loads saw the same map. The pc is the field that joins. For a frame running in the interpreter, V8 computes it as the address of the bytecode array's first byte plus the bytecode offset (`Isolate::GetAbstractPC`). Every bytecode array is logged when created:

```text
code-creation,JS,9,457109,0x28a9a2b01610,13,pt .../probe.js:2:12,0x3041e6c92588,~
```

Kind 9 is a bytecode array. `pt`'s bytecode starts at `0x28a9a2b01610` and is 13 bytes long. The first IC is therefore at offset 0 (`GetNamedProperty a0, [0], [1]`) and the second at offset 5. One more detail: `code-creation` prints the function's SharedFunctionInfo address as `0x3041e6c92588`, and the listing prints the tagged pointer to it, `0x3041e6c92589`, one more. Matching a listing to its code-creation record needs that `+1`.

### 3.4 Maps, tiers and code objects

`--log-maps` records transitions. The probe's object literal `{x: i, y: 1}` makes two; the second is:

```text
map,Transition,456992,0x3041e6c92c41,0x3041e6c92c89,0x28a9a2b014c7,6,8,,y
```

The target map `0x3041e6c92c89` is the map both of `pt`'s loads saw. The transition's pc is computed as an IC's is, so it also resolves to a bytecode offset, here offset 31 of the top-level code.

`--log-function-events` records each step of a function's life. For `point`:

```text
function,interpreter,78,204,404,0.489,485809,point
function,first-execution,78,204,404,0,485812,point
function,baseline,78,204,404,0.063,485890,point
function,turbofan,78,204,404,8.408,495091,point
```

`point` was compiled to bytecode, run, compiled by Sparkplug, and compiled by TurboFan in 8.4 ms. `run` has no `baseline` record. It reached TurboFan by on-stack replacement (OSR): its loop was hot while `run` was still running, so TurboFan compiled it and V8 switched into the new code in the middle of the loop. `--trace-opt-verbose` shows that on stdout as `[compiling method … run … (target TURBOFAN) OSR …]`.

### 3.5 TurboFan's phases in the Turbolizer JSON

`--trace-turbo` writes one JSON file per TurboFan compile, named `turbo-<function>-<optimization id>.json`. Each holds 52 phase entries: 11 sea-of-nodes graphs (`V8.TFBytecodeGraphBuilder` to `V8.TFEarlyOptimization`), the schedule, 7 Turboshaft graphs with 28 side tables, 3 instruction sequences, code generation and the disassembly. A graph node of `point`:

```json
{"id": 38, "label": "SpeculativeNumberMultiply[Number]",
 "opcode": "SpeculativeNumberMultiply",
 "sourcePosition": {"scriptOffset": 288, "inliningId": -1},
 "origin": {"bytecodePosition": 21, "reducer": "", "phase": "V8.TFBytecodeGraphBuilder"}}
```

The field that makes TurboFan queryable is `origin`. The graph builder made node 38 from bytecode offset 21, `Mul r1, [3]`, which is `zi * zi`. A node made by a later phase names the node it was made from instead. Following origins from any node therefore ends at a bytecode offset, and through that offset at a feedback slot:

```mermaid
flowchart RL
  n77["Float64Mul #77<br/>(last graph phase)"] -->|"origin: made by TypedOptimization<br/>in V8.TFTypedLowering"| n38["SpeculativeNumberMultiply #38<br/>(V8.TFBytecodeGraphBuilder)"]
  n38 -->|"origin: bytecodePosition 21"| b21["point @21<br/>Mul r1, [3]<br/>slot 3: BinaryOp:Number"]
  style b21 fill:#e8f4e8
```

### 3.6 Deoptimization

The probe deoptimizes four times. `--trace-deopt-verbose` prints a header for each, and `--log-deopt` writes a `code-deopt` record:

```text
[bailout (kind: deopt-eager, reason: not a Smi): begin. deoptimizing
 0x0f33fa366b01 <JSFunction add (sfi = 0x3041e6c92531)>,
 0x28a9a2b01dc1 <Code TURBOFAN>, opt id 0, bytecode offset 2, …, pc 0x77265c0046f5]
code-deopt,477189,256,0x77265c004640,-1,30,deopt-eager,<…/probe.js:1:31>,not a Smi
```

The header names the optimization id (0, so the graph is in `turbo-add-0.json`) and the bytecode offset where the interpreter resumes (2, `Add a0, [0]`). The log record names the code object's start. The explanation comes from the feedback vector logged with compile 0: slot 0 of `add` said `BinaryOp:SignedSmall`, so TurboFan compiled `a + b` for small integers, and the first time `s` exceeded 2^31 and became a double, the check failed.

### 3.7 The keys, from the most local to the most global

The diagram shows how the records connect. Every arrow is a field-to-field match the v8 domain performs when a capture is opened.

```mermaid
flowchart LR
  ic["IC or map record<br/>pc"] -->|"pc − start"| bc["code-creation kind 9<br/>bytecode array [start, start+size)"]
  bc -->|"SFI + 1"| lst["bytecode listing<br/>instruction @offset, slot n"]
  fv["feedback-vector record<br/>code start, slots"] -->|"code start"| tf["code-creation kind 12<br/>TurboFan code"]
  tf -->|"first disassembly address"| tj["turbo-&lt;fn&gt;-&lt;opt id&gt;.json"]
  bo["bailout header<br/>opt id, bytecode offset"] -->|"opt id"| tj
  cd["code-deopt<br/>code start"] -->|"code start"| tf
  tj -->|"origin chain → bytecodePosition"| lst
  lst -->|"slot n"| fv
  style lst fill:#e8f4e8
```

| key | valid within | carried by |
| --- | --- | --- |
| bytecode offset | one function | listing, IC and map pc (minus start), deopt header, graph node origin |
| feedback slot | one function | listing operand, feedback-vector slot |
| optimization id | one run | Turbolizer file name, bailout header |
| code start address | one run | code-creation, feedback-vector, code-deopt |
| function id: name + bytecode digest | all runs, and compiler-toolkit | the listing |
| site key: function id + offset | all runs, and compiler-toolkit | every node and event placed at a site |

Addresses and optimization ids are meaningful inside one run only. The domain resolves them into functions and offsets when it opens the capture, and the query language refuses to join two different runs on such a field (section 5.4). The two keys at the bottom of the table are built only from the bytecode, which is identical in every run of this V8 on this program, and which compiler-toolkit sees as well. They are the keys every cross-run and cross-tool join uses.

## 4. Phase 1: a core and its domains

Before this work, trace-repl was one program with LLVM knowledge spread through it. The Go side read and verified captures, parsed LLVM's dumps and remarks, and installed a set of functions into each JavaScript session through an object called the **bridge** (named `__trace` in the session). The JavaScript side, the query library, was a set of files in `pkg/traceapi/query/`, numbered `00` to `80` and concatenated in name order into one function scope, so a file can use any name an earlier file declared.

Phase 1 (commit a71c6a6) drew a boundary between what any compiler needs and what only LLVM needs, without changing any answer. A domain is now a Go value with two methods:

```go
// pkg/tracedomain/domain.go
type Domain interface {
    Name() string
    Open(a *tracearchive.Archive) (Data, error)
}
type Data interface {
    Bridge(vm *goja.Runtime, copyJSON func(any, error) goja.Value) map[string]any
    QueryFiles() fs.FS
}
```

`traceapi.Install` gathers the core's query files and every domain's, refuses a duplicate file name, sorts all names together, and evaluates them as one script. It merges each domain's bridge functions into the bridge and refuses a name defined twice. The six LLVM-only bridge functions and the LLVM query file moved into `pkg/llvm`. Because file names are sorted across packages, a domain's file keeps its place in the sequence wherever it lives: `pkg/llvm/query/65-…` still loads after the core's `60` and before its `80`.

```mermaid
graph TD
  subgraph capture["capture directory"]
    m["manifest.json<br/>variants, digests"]
    s["streams: *.log.gz + index"]
    f["plain files: *.gz"]
  end
  capture --> open["tracearchive.Open + Verify<br/>every digest checked"]
  open --> llvm["llvm.Domain.Open"]
  open --> v8["v8.Domain.Open<br/>parse + join"]
  llvm --> d1["Data: bridge functions,<br/>query/65, 74"]
  v8 --> d2["Data: bridge functions,<br/>query/82"]
  core["core query files<br/>00 … 80"] --> inst["traceapi.Install<br/>one sorted script, one bridge"]
  d1 --> inst
  d2 --> inst
  inst --> vm["goja session<br/>q, a, results"]
  style open fill:#e8f4e8
  style vm fill:#e8eef8
```

Phase 1 also added the two pieces of the capture format V8 needs:
- **Plain files.** A variant may list `files`, each a path with the SHA-256 and length of its uncompressed bytes. `Verify` checks them like streams, and a citation `FileRef{variant, file, fileSHA, entry}` points into one.
- **`capture --into DIR`.** It adds variants to an existing capture. The new variants are captured into a staging directory beside the target, so the final move is a rename within one filesystem. `tracearchive.Merge` checks every path before moving anything, rewrites the manifest, and verifies the result again. A variant's compiler is the manifest's existing `compiler` field, so no capture written before this work needed converting.

The check that phase 1 changed no behaviour was exact. The seven example scripts in `examples/capture/` were run against a capture of `sum.c` before any change, and their combined output hashed to `fb083327e03a…`. After the change it hashed to the same value.

One deviation from the design is worth stating. The design asked for LLVM's per-pass summaries, renames and remarks to move into `pkg/llvm`. They read private records of the archive (its stream table and a summary cache), so moving them would have meant exporting those internals for one caller. They stayed in `tracearchive`. The boundary a session sees, which bridge functions and query files it gets, is the one that is enforced, because a collision fails `Install`.

## 5. Phase 2: one grammar for every domain

The design's first revision proposed a V8 API beside the LLVM one: `ics()`, `phases()`, `graph()`, `origin()`. With three compilers planned (LLVM, V8, compiler-toolkit), that approach grows the query surface with every compiler, and nothing one compiler records composes with another's. Phase 2 (commit 4b8e936) instead built the grammar of design doc 02, and made LLVM its first domain.

### 5.1 Four nouns and five rules

The grammar starts from the observation that every compiler trace-repl will read has records of two shapes. Some records are a function seen through ordered stages: LLVM's function after each pass, TurboFan's graph after each phase. Others are events at places in the program: an LLVM remark at a source line, an IC state change at a bytecode instruction. The two shapes meet at sites.

| noun | LLVM | V8 | compiler-toolkit (phase 4) |
| --- | --- | --- | --- |
| stage | a function after a pass | a function's graph after a TurboFan phase | a function after ign, tjs or a mid pass |
| node | an IR instruction | a graph node, or a Turboshaft operation | an op |
| site | a source location (`!dbg`) | a bytecode instruction | a bytecode instruction (its `loc`) |
| event | an optimization remark | a tier, compile, IC, map, feedback or deopt record | a refusal or a bailout |

Five rules govern how the nouns are used:

1. **Every domain fills the same four nouns.** A stage always has `track`, `compile`, `ordinal`, `name`, `changed`, `measures`, `delta` and `ref`. A node always has `id`, `op`, `label`, `inputs`, `site` and `attrs`, the last holding the compiler's own fields unchanged. A core field a domain cannot fill is `null`.
2. **Domain names are fragments, not core.** `ics()` is defined as `events("ic")`, and LLVM's `passes()` is defined in terms of `stages("middle")`. The core never grows a method for one compiler.
3. **Outside a run-time lambda everything is a plan; inside one, everything is a value.** A lambda given to `where` or `select` runs inside `q.run`, once per row, and receives a read-only view of the row. A lambda given to a fragment method runs when the method is called, and builds plans.
4. **Plans are pure; changes are an overlay.** The capture is read-only. The only thing a session writes is notes, which stay in the session and come back as events of kind `note`.
5. **One registry of docs.** `doc()`, `q.help`, `q.complete`, the fixes printed with errors, and the highlights a UI would draw all read the same entries.

The grammar's surface fits on one screen:

```text
handles    a · a.variant(name) · v.function(name) · fn.site(at)        eager values
sources    fn.stages(track, {compile}) · fn.events(kind, spec)          lazy rows
           fn.sites(spec) · v.events(kind) · a.events(kind)
picks      stages.at(name) · .first() · .last()                         one stage
           stage.nodes(spec) · stage.node(id) · stage.before · .text()
verbs      where(spec | row => bool) · select(fields | row => object)   rows → rows
           measure(metric) · changes() · join(rows, {on, as}) · limit(n)
terminals  count() · first() · last() · one() · list() · q.run(plan, {bindings})
values     q.nodes(spec) · q.count(selector) · q.metric(name, snapshot => value)
           q.param.int | choice | regex | text | bool · q.choose(param, cases)
           q.compare(left, right).matchOn(key)
extend     q.fragment(name).on(target, methods).fields(target, fields) · q.use(f)
docs       x.doc(spec) · x.doc((x, env) => spec) · x.doc() · q.complete(x, prefix)
direct     rows.cursor() · q.session.note(site, text, attrs)
```

### 5.2 Specs before lambdas

A **spec** is an object of field matchers: a value matches by equality, a RegExp by test, an array by membership, a parameter by its bound value. `nodes({op: "Float64Mul"})` and `where({type: "LoadIC", to: "1"})` are specs. Because a spec is data rather than code, the library can check it while the plan is built. An unknown field is an error before any row is read, `q.explain` can print it, and `params()` can find the parameters inside it. Lambdas remain for what a spec cannot express. The distinction matters most for error messages:

```js
q.run(point.stages("turbofan").last().nodes().where(n => n.opcode === "Phi"))
// QueryError [unknownField] node field "opcode" is unknown.
//   Valid: id, op, label, inputs, site, attrs
```

The lambda received a strict view of the row, a JavaScript Proxy that throws on a field the row does not have. Without it, `n.opcode` would be `undefined`, the comparison false for every row, and the answer an empty list indistinguishable from a correct "no Phi nodes".

### 5.3 One metric definition, two compilers

The verbs are written once, so the same chain of calls measures a property across LLVM's passes and across TurboFan's phases:

```js
const sum   = a.variant("x86_64-o2").function("sum_squares")   // LLVM
const point = a.variant("mandel").function("point")            // V8

const allocas = q.count(q.nodes({op: "alloca"}))
q.run(sum.stages("middle").measure(allocas).changes())
// [{stage: "SROAPass", ordinal: 6, before: 4, after: 0, delta: -4, …}]

const fmul = q.count(q.nodes({op: "Float64Mul"}))
q.run(point.stages("turbofan").measure(fmul).changes())
// [{stage: "V8.TFSimplifiedLowering", before: 0, after: 4, delta: 4, …},
//  {stage: "V8.TFEarlyOptimization", before: 4, after: 3, delta: -1, …}]
```

(Both observed; the full results also contain the rows where nothing changed.) LLVM's existing method names were not removed. `fn.timeline("middle")`, `fn.passes()`, `fn.remarks(…)` and `a.comparePasses(…)` remain methods of the LLVM classes and are registered as the fragment `llvm.v1`, which places them in docs and completion. Phase 2 tested each against its grammar equivalent on the test capture: the legacy measure and the grammar measure give 118 rows each with every field equal, and `comparePasses` and `q.compare(…).matchOn("name")` name the same three passes.

### 5.4 Joins nest

`left.join(right, {on, as})` gives every left row, once and in order, an array of the right rows that share its key; a row without matches gets `[]`. Nothing is dropped and nothing is repeated, so a second join composes with the first, and an inner join is a `where` on the array's length. The right side is evaluated once per run and indexed by key. A key may be `"site"` (the site key), a field path present on both sides, or `{left, right}` paths.

Joins carry one safety check. A domain declares which of its fields are run-local: for V8, map addresses, code addresses, program counters and optimization ids. A join on a run-local field whose two sides come from different variants raises `runLocalKey`, because two runs can reuse the same address for unrelated objects. A join on `site` is allowed across variants, because the site key contains the bytecode digest.

### 5.5 Diagnostics through one Proxy factory

Every object a session can reach, handles and plans alike, is returned through one Proxy factory (`expose` in `72-fragments-docs-diagnostics.js`). Its trap answers a member the object does not have with an error that names the closest member, the domain the member belongs to, and a corrected call:

```js
point.stage("turbofan")
// QueryError [unknownMethod] a v8 function has no member stage; did you mean
//   stages(track, options?)?   fix: a.variant("mandel").function("point").stages(…)

sum.ics()
// QueryError [notInDomain] ics() belongs to fragment v8.v1, and
//   a.variant("x86_64-o2").function("sum_squares") is a llvm function; its tracks are
//   backend, middle and its event kinds are remark, note
//   fix: the grammar form is events("ic"); here: …function("sum_squares").events("remark")
```

Phase 2 measured the factory's cost before deciding that plans, not only handles, go through it. On an i7-1165G7, 100,000 calls through a factory-like trap took 476 ms against 50 ms for plain calls, about 4 µs per call. A 10,000-row `where` took 84–112 ms either way. The factory is crossed when a plan is built, not once per row, so its cost does not grow with the data.

### 5.6 A hazard of one shared scope

Concatenating every query file into one function scope has a failure mode that phase 2 met directly. A second top-level `function` declaration of the same name silently replaces the first, with no error. The new metric code declared `function unitOf(metric, domainName)` in file `40`. File `50` already declared `function unitOf(metric)` for profile totals, and as the later declaration it won. Every measurement row then reported its unit as `"executed [metric …] (unit not described by this adapter)"`. The change was caught only because the example outputs were pinned. The function was renamed, a second collision (`matchValue`) was found by the same scan, and `TestQueryFilesHaveUniqueNames` now fails on any repeated top-level name across the core's and every domain's files.

## 6. Phase 3: the v8 domain

Phase 3 (commits a9cc977, f79464b and 4c30702) is the domain itself: about 3,100 lines of Go in `pkg/v8` (without tests) and 185 lines of JavaScript in `pkg/v8/query/82-v8-domain.js`. The core of phases 1 and 2 took it without change.

### 6.1 The capture

`trace-repl capture program.js -o DIR` chooses the v8 domain from the file extension and proceeds in six steps:

```mermaid
flowchart TD
  a["find node: --node, else ~/.cache/ctk-js/node-v22.23.5-linux-arch/bin/node,<br/>else node on PATH; refuse unless V8 is 12.4.254.21"] --> b
  b["temporary directory: program copied under its base name,<br/>embedded driver.cjs written"] --> c
  c["run node TraceFlags --trace-turbo-filter=F --v8-flags… driver.cjs<br/>stdout and stderr to files; PROGRAM, PROGRAM_OUT set"] --> d
  d["parse stdout, v8.log, turbo/*.json;<br/>--keep program: drop node's own records"] --> e
  e["write: stream stdout (indexed), files v8.log, program.out,<br/>turbo/*.json, module initial = the program; manifest"] --> f
  f["reopen, verify every digest, run v8.Domain.Open:<br/>a capture that cannot be joined fails now"]
  style f fill:#e8f4e8
```

Each step carries a decision.

**The driver.** A program's own `console.log` output and V8's bytecode listings share stdout. In the first mandel run, the program's single output line, `3854354`, was line 8029 of 573 KB. compiler-toolkit had already solved this in its capture: a small driver script redirects `process.stdout.write` to a file, compiles the program with `vm.compileFunction`, and marks it with `%DebugPrint` so the program's top-level function can be found by its address. trace-repl embeds the same driver. It has a second benefit: the program's functions then have exactly the bytecode compiler-toolkit sees, which phase 4's join depends on. A script compared the listings of apps/js's driver and a plain `node mandel-900.js` with addresses masked, and found `point`, `run` and `pt` identical. Because the driver compiles the program as a function body, the top-level code is itself a function, which the domain names `(top)`.

**Flag order.** V8 reads its flags in order and the last one wins. The variant's own flags (`--v8-flags`) therefore come after the tracing flags, so `--v8-flags=--no-log-ic` can turn a record kind off. The domain reads the effective flags back from the stream's recorded command, with the last of `--x` and `--no-x` winning. It marks the kinds the run did not record, so that a missing kind answers "unavailable" and not "zero events":

```js
q.run(a.variant("full-nolog").function("pt").events("ic"))
// {kind: "rows", unit: "events", status: "unavailable", reason: "missingLogIC",
//  why: "full-nolog was captured without --log-ic, so it has no ic events
//        (that is not zero events)", count: 0, rows: []}
```

The design's first revision put the variant's flags first. In that order this status could not have been produced from the command line.

**One stdout stream.** The design proposed splitting stdout by line shape into a `bytecode` stream and a `trace` stream. That would have lost the order between the two kinds of line, which one join needs: the k-th `[completed compiling` line for a function belongs to its k-th compile, and is the only place OSR is recorded. It would also have kept no copy of stdout as V8 wrote it. The capture stores stdout whole, as one stream in the existing `generic` dialect. Its index has one entry per listing (`{header: "[generated bytecode for function: point (0x…)]", pass: "bytecode", function: "point"}`) and one per `[marking`, `[compiling method`, `[completed compiling` and `[bailout` line. When the domain opens a capture, it rebuilds stdout by concatenating the verified text of the index entries, so it reads exactly the verified bytes.

**v8.log is a plain file.** A stream needs a dialect whose index headers the core checks, and the log is one record per line with nothing to index. It is stored in the variant's `files`, verified by its digest. A log event cites it as `{variant, file: "v8.log", fileSHA, entry}`, where `entry` is the line number.

**Keeping node's records.** v8.log is about 18 MB per run and stdout about 550 KB, nearly all of both from node's own startup: the probe logged 3966 `map-create` records, almost none of them the program's. `--keep all`, the default, stores everything, about 1.2–1.3 MB per variant after gzip, because a dropped record can no longer be cited. `--keep program` keeps only the program's code objects, the records whose pc or address falls inside them, the program's listings and trace lines, and the Turbolizer files of the program's functions: 194 KB for mandel and 309 KB for the probe. A note on the stream and on the file records which mode made them.

### 6.2 Parsing

Four parsers turn the text into Go records:

- **`log.go`** reads every log record the domain uses, with V8's escapes in text fields (`\x2C` for a comma, `\n`, `\\`, `\uNNNN`).
- **`stdout.go`** reads the listings and the trace lines in one pass, with the regular expressions of compiler-toolkit's `listing.ts`.
- **`feedback.go`** reads the printed feedback vector into slots (`{slot, kind, state, maps}`), and finds which operand of a printed instruction is its feedback slot.
- **`turbo.go`** reads each Turbolizer phase into a track, nodes, edges, Turboshaft side tables or text, and computes each phase's measures and a digest.

The feedback-slot operand needed a hand-written table. A printed instruction does not say which bracketed operand is its slot: `GetNamedProperty a0, [0], [1]` has a constant-pool index and then a slot; `JumpLoop [78], [0], [13]` has a jump offset, a loop depth and then a slot. A register list such as `r2-r4` prints as one token, and its register count is not printed at all. `slotOperand` maps each bytecode that has a slot to the position of the slot among its printed operands. A table written by hand is a claim, so a test checks it against V8. For every instruction in the capture that the table says reads slot n, the vector logged with each compile must have a slot n of a fitting kind (an `Add` reads a `BinaryOp` slot, a `GetNamedProperty` a `LoadProperty` slot). Conversely, every slot in a logged vector must be read by some instruction.

### 6.3 Joining: function ids and site keys

`Build` in `model.go` turns the parsed records into functions, sites, compiles and events. Its first job is to name every function in a way that is stable across runs. Addresses are not stable, and names are not unique. A function's **id** is its name, `#`, and the first 12 hex digits of the SHA-256 of its bytecode bytes as the listing prints them. When the same name and bytecode occur more than once in a program, `.2`, `.3` and so on are added in listing order. A **site** is one bytecode instruction:

```js
point.site(37)
// {key: "point#55160ecf8fad@37", variant: "mandel", function: "point", offset: 37,
//  position: 318, file: "mandel-900.js", line: 9, column: 18,
//  text: "Mul r0, [7]", slot: 7, feedback: "BinaryOp BinaryOp:Number"}
```

`line` and `column` come from the source position through the program's text, counted in UTF-16 code units as V8 counts them. `feedback` is the state of the instruction's slot in the vector logged with the function's last compile.

### 6.4 Joining: compiles, ICs and deopts

Three joins needed more than matching one field.

**Which compile is which.** Optimization ids appear in trace lines and in Turbolizer file names, but not in the `function,turbofan,…` log records, and feedback-vector records carry none. The rule the domain uses: the k-th TurboFan function event of a function, and its k-th `[completed compiling` line, belong to its k-th compile in order of optimization id. A feedback vector is matched to its compile by the TurboFan code start. The rule depends on compiles completing in order. Tracing makes that true, because V8 disables concurrent recompilation under these flags (its first line of stdout says so), but nothing would detect a change in that behaviour.

**Placing ICs and transitions.** The pc of an IC or map record is looked up among the program's bytecode arrays by `[start, start+size)`; the offset is `pc − start`. Records whose pc lies in no function of the program, node's own code, are not events.

**Placing deopts.** The bailout header and the `code-deopt` record name the same deopt differently. The header names the code object (`<Code TURBOFAN>`, an address the disassembly prints as `address =`), and `code-deopt` names the code start. A Turbolizer file's first disassembly instruction is at the TurboFan code start, so `ParseTurbo` records both addresses. The bailout is then joined to its `code-deopt` by code start and reason. The deopt's site is the bytecode offset the interpreter resumes at, not `code-deopt`'s script offset: in one probe deopt, offset 46 (`Add r2, [3]`) has no source position of its own, and `code-deopt` reported the position of the preceding call. Each deopt then carries `feedbackAtCompile`, the state of its instruction's slot in the vector its compile read:

```js
q.run(a.events("deopt").select("function", "compile", "site.offset", "site.text", "reason", "feedbackAtCompile"))
// (top)  2  46  Add r2, [3]                     overflow                    null
// add    0   2  Add a0, [0]                     not a Smi                   BinaryOp BinaryOp:SignedSmall
// (top)  4  66  GetNamedProperty r5, [5], [13]  Insufficient type feedback… null
// add    3   2  Add a0, [0]                     not a Number or Oddball     BinaryOp BinaryOp:Number
```

(Observed on the test capture, shown as columns.) The top-level deopts have no `feedbackAtCompile` because that capture used `--turbo-filter=-`, which kept the top-level code's graphs out (section 9).

### 6.5 Origin chains, across inlining and across Turboshaft

Every graph node is placed at a site by following its origin chain (`tfSite` in `model.go`):

```go
for cur := n; cur != nil; {
    if cur.Origin.BytecodePosition >= 0 {          // made by the graph builder
        f := c.functionAt(v, cur.Inlining)         // the compiled function, or an inlined one
        return f.siteOf(v.Name, cur.Origin.BytecodePosition), chain
    }
    chain = append(chain, hop(cur))                // made by a reducer from another node
    cur = c.tfFirst[cur.Origin.NodeID]             // that node, at its first appearance
}
```

Two facts the design left open decided how the chain works, and phase 3 established both on the test capture.

The first concerns inlining. `run`'s compile inlines `point`. A node from the inlined code has a source position with an inlining id, and the question was whether its `bytecodePosition` is an offset in `run`'s bytecode or in `point`'s. It is in `point`'s. In `run`'s `V8.TFInlining` phase, the inlined loop's `Loop` node names offset 6, and offset 6 of `point` is `LdaSmi [50]`, the `50` of `k < 50`. The chain therefore resolves an inlined node with the inlined function (`functionAt` finds it through the file's `inlinings` and `sources` tables and the function's extent). Two of `run`'s five remaining calls are consequently `point`'s, at its `JumpLoop`.

The second concerns Turboshaft. A Turboshaft operation's origin is `{phase: P, nodeId: n}`, and the question was what `n` names. It names operation `n` of P's *input* graph: the previous Turboshaft phase's output, or, for the first Turboshaft phase, the last TurboFan graph (`shaftSite`). A chain that starts at a Turboshaft `FloatBinop` therefore crosses into TurboFan's graph and continues to the bytecode. Every `FloatBinop` in `point`'s first Turboshaft phase reaches an arithmetic instruction: offsets 21, 24, 37, 46, 52, 52, 61, 67, 73 and 73. Offsets 52 and 73 appear twice, once in the loop and once in its peeled copy. The rule was checked on `point` and `run`, not proven for every phase V8 may run.

The chain is kept as data of the node, `attrs.chain`, and its end as the node's `site`. The design proposed a `trace()` verb. A field serves the same purpose and needs no new verb: `select`, lambdas and the result JSON all read it.

### 6.6 Dead nodes

Turbolizer prints every node in TurboFan's graph zone, including nodes no longer reachable from the graph's end, marked `"live": false`. After inlining, `run`'s `JSCall` of `point` (node 77) is still printed, dead, together with the old `End` and `Return`. A count over printed nodes would report that the call survives inlining.

The domain keeps dead nodes in the parsed phases, because an origin chain can pass through a node that died later. It leaves them out of everything a query sees. `measures` count live nodes and the edges into live nodes, `measures.dead` counts what was left out when there is anything, the digest that decides `changed` covers live nodes, and `nodes()` lists live nodes. Section 9 tells how this rule was found.

```js
q.run(run.stages("turbofan").measure(q.count(q.nodes({op: "JSCall"}))).select("stage", "value")).rows.slice(0, 2)
// [{stage: "V8.TFBytecodeGraphBuilder", value: 1}, {stage: "V8.TFInlining", value: 0}]
```

### 6.7 Registration with the grammar

The JavaScript side registers the domain with `core.domain` and declares what the core needs to know:

```js
const V8_DOMAIN = core.domain({
  name: 'v8',
  tracks: ['turbofan', 'turboshaft', 'codegen'],
  kinds: ['tier', 'compile', 'ic', 'map', 'feedback', 'deopt'],
  nodeUnit: 'graph nodes',
  fields: { stage: ['variant', 'function', 'type', 'osr'], site: ['slot', 'feedback'],
            event: { ic: ['from', 'to', 'fromState', 'toState', 'map', 'key', /* … */], /* … */ } },
  // addresses and optimization ids name things inside one run only
  runLocal: { stage: ['compile'], event: { ic: ['map'], map: ['from', 'to'],
              feedback: ['compile', 'maps'], deopt: ['compile', 'pc', 'code'], /* … */ } },
  variant: name => new V8Variant(name),
  stages: v8Stages, snapshot: v8Snapshot, text: v8StageText, events: v8Events, sites: v8Sites,
  docs: { 'function': h => v8Docs(h, 'function'), variant: h => v8Docs(h, 'variant') },
});
```

The three tracks are separate for a reason. TurboFan's graph and Turboshaft name operations differently (`Float64Mul` against `FloatBinop`), so a change computed across the switch between the two IRs would report false changes. The `codegen` track holds the text-only phases (schedule, instruction sequences, disassembly); `nodes()` on such a stage answers `unsupported` with the reason `textStage`, and `.text()` reads it. A query reads a function's last compile unless it names one with `{compile: id}`, and an id the function does not have is refused while the plan is built:

```js
add.stages("turbofan", {compile: 1})
// QueryError [unknownCompile] TurboFan compile of add (an optimization id) "1" is unknown.
//   Did you mean "0"? Valid: 0, 3
//   fix: a.variant("probe").function("add").stages("turbofan", { compile: 0 })
```

The domain's shorthands are the fragment `v8.v1`, each member one expression of the grammar: `ics(spec)` is `events("ic", spec)`, `deopts`, `history` (tier events), `feedback` (the last compile's slots), `compiles()` and `describe()`. The fragment had to be built after `core.domain` returned. A fragment's target names a registered domain, and the first version, written at the top of the file, failed with `QueryError: [unknownTarget] fragment target domain "v8" is unknown. Valid: llvm`.

## 7. One question, traced end to end

The design's second question was: in which phase did each of `point`'s multiplies become a machine multiply, and which disappeared? It is answered by one plan over sites, joined three times with nodes on the site key (`examples/v8/03-where-multiplies-went.js`):

```js
const point = a.variant("mandel").function("point");
const at = name => point.stages("turbofan").at(name).nodes({ op: /Multiply|Mul$/ });
q.run(point.sites().where({ text: /^Mul / })
  .join(at("V8.TFBytecodeGraphBuilder"), { on: "site", as: "built" })
  .join(at("V8.TFLoadElimination"), { on: "site", as: "loadElim" })
  .join(point.stages("turbofan").last().nodes({ op: /Mul$/ }), { on: "site", as: "last" })
  .select(s => ({ offset: s.offset, text: s.text, line: s.line, feedback: s.feedback,
    built: s.built.map(n => n.op), loadElim: s.loadElim.map(n => n.op + " #" + n.id),
    last: s.last.map(n => n.op + " #" + n.id) }))).rows
```

The evaluation proceeds as follows. `point.sites()` asks the domain's `sites` function for `point`'s 47 instructions, and `where({text: /^Mul /})` keeps the six multiplies. Each `join` evaluates its right side once: the domain's `snapshot` function returns the stage's live nodes, each already carrying its site from the chain resolved when the capture was opened, and `nodes({op: …})` filters them by spec. The join indexes the right side by `site.key` and gives each multiply the array of nodes with its key. The result (observed):

```json
[
  {"offset": 15, "text": "Mul r0, [2]",  "line": 8,  "feedback": "BinaryOp BinaryOp:Number", "built": ["SpeculativeNumberMultiply"], "loadElim": [], "last": []},
  {"offset": 21, "text": "Mul r1, [3]",  "line": 8,  "feedback": "BinaryOp BinaryOp:Number", "built": ["SpeculativeNumberMultiply"], "loadElim": ["NumberMultiply #77"], "last": ["Float64Mul #77"]},
  {"offset": 37, "text": "Mul r0, [7]",  "line": 9,  "feedback": "BinaryOp BinaryOp:Number", "built": ["SpeculativeNumberMultiply"], "loadElim": ["NumberMultiply #79"], "last": ["Float64Mul #79"]},
  {"offset": 43, "text": "Mul r1, [8]",  "line": 9,  "feedback": "BinaryOp BinaryOp:Number", "built": ["SpeculativeNumberMultiply"], "loadElim": [], "last": []},
  {"offset": 61, "text": "Mul r4, [10]", "line": 10, "feedback": "BinaryOp BinaryOp:Number", "built": ["SpeculativeNumberMultiply"], "loadElim": ["NumberMultiply #73"], "last": []},
  {"offset": 67, "text": "Mul r4, [11]", "line": 10, "feedback": "BinaryOp BinaryOp:Number", "built": ["SpeculativeNumberMultiply"], "loadElim": ["NumberMultiply #74"], "last": ["Float64Mul #74"]}
]
```

Every multiply had `Number` feedback, and the graph builder made a speculative multiply for each. Load elimination left four. The multiplies at 15 (`zr * zr` in the loop condition) and 43 (`zi * zi` in the assignment to `t`) compute the same products of the same values as those at 37 and 21, and have no node of their own any more. At the end three machine multiplies remain. Node #73, from `2 * zr` at offset 61, is no longer a multiply: it became `Float64Add`, `zr + zr`.

The same capture answers the third question, whether the hot loop allocates or calls anything (`examples/v8/06-hot-loop.js`):

```json
{
 "compiles": [{"compile": 1, "osr": true, "inlined": ["point"], "deopts": 0}],
 "allocatingPhases": 0,
 "calls": [
   {"id": 91,  "label": "Call[Code:HandleNoHeapWritesInterrupts:r1s0i4f1]", "site.function": "run",   "site.offset": 102},
   {"id": 84,  "label": "Call[Code:HandleNoHeapWritesInterrupts:r1s0i4f1]", "site.function": "run",   "site.offset": 93},
   {"id": 151, "label": "Call[Code:HandleNoHeapWritesInterrupts:r1s0i4f1]", "site.function": "point", "site.offset": 85},
   {"id": 198, "label": "Call[Code:HandleNoHeapWritesInterrupts:r1s0i4f1]", "site.function": "point", "site.offset": 85},
   {"id": 20,  "label": "Call[Code:StackGuardWithGap:r1s1i5f1]",            "site.function": "run",   "site.offset": 0}]
}
```

`run` was compiled once, by OSR, with `point` inlined. No graph phase holds an `Allocate` node. The five calls left are interrupt and stack checks, two of them at `point`'s `JumpLoop` (offset 85). The CTK-JS-008 diary's claim, that TurboFan's loop computes in unboxed doubles and calls nothing, holds in V8's own graphs, with the one qualification that the loop still polls for interrupts.

## 8. What the evidence answered

Design doc 01 left three questions open that the capture could settle.

| question | answer | evidence |
| --- | --- | --- |
| Is an inlined node's `bytecodePosition` an offset in the inlined function? | Yes. | `run`'s inlined `Loop` at `V8.TFInlining` names offset 6; `point@6` is `LdaSmi [50]`. A golden test. |
| What does a Turboshaft origin's `nodeId` name? | An operation of the named phase's input graph; for the first Turboshaft phase, a TurboFan graph node. | Every `FloatBinop` of `point`'s first Turboshaft phase reaches an arithmetic instruction. A golden test. |
| Can `run`'s two `ChangeInt32ToTagged` nodes allocate? | Not in this compile. | Turboshaft's machine lowering turns them into `TaggedBitcast` at the same sites (`run@4`, `Ldar a0`; `run@43`, `LdaSmi.Wide [256]`). No Turboshaft phase of `run` has an `Allocate` operation, and its five `Call`s are the checks above. This build has pointer compression off, so a small integer is 32 bits wide and an int32 always fits one. |

The third answer was produced with the grammar itself, by measuring `run.stages("turboshaft")` and filtering operations by opcode. The answer took one query; before phase 3 it was an open question in a design document.

## 9. Mistakes, and what each one taught

The diary records every failure of phase 3 with its exact diagnostic. Four are worth retelling, because each changed the design and not only the code.

**A count that disagreed with the design document.** The first golden test of `point`'s graph sizes found 93 nodes at `V8.TFEarlyOptimization`, where design doc 01 §2.7 said 91. A comparison of three runs counted 93 in each. I concluded that the 91 came from running node without the driver, and wrote that conclusion into the help page, the design document and the diary draft. Before committing, rereading the design work's own script, `scripts/02-turbo-phases.py`, showed that it counts `[n for n in nodes if n.get('live', True)]`. In those files there are 93 nodes in all and 91 live; the two others are dead `Word32Equal` nodes. The driver had nothing to do with it. Checking which nodes were dead elsewhere found the case that matters, `run`'s inlined `JSCall` still printed after inlining. Counting printed nodes was wrong in a way that could mislead a user, so the domain changed (section 6.6) and the three texts were corrected. The general point: when two counts of the same object disagree, the first thing to establish is whether they count the same thing.

**An unavailable test that could not fail for the right reason.** The first test of the "unavailable" status only appended `--no-log-ic` to a copied capture's recorded command, and still saw two IC events with no status. The domain reads the effective flags, but it builds events from the records present, and the records were still there. A real `--no-log-ic` run leaves no IC records. The test now removes them from `v8.log` and rewrites the file's digest, so it reproduces the state a real run produces. The end-to-end test captures a real `--no-log-ic` variant as well.

**Joins that the old commands could not read.** The offline commands (`functions`, `passes`, `remarks`, `compare`) read LLVM streams directly. On a capture holding a v8 variant they failed with "unknown stream mandel/middle". They now default to the capture's LLVM variants, and refuse a v8 variant with a message that names `serve` as the way to read it. One of the LLVM example scripts also failed on a mixed capture (`Cannot read property 'target' of undefined`), because a v8 variant's description has no LLVM target. It now lists `a.variants({domain: "llvm"})`. Captures holding two compilers were a new situation, and code written when every variant was LLVM assumed it silently.

**Late errors.** A compile id the function does not have first surfaced at run time as `[bridge] __trace.v8Stages("probe", "add", "turbofan", 1) failed: unknownCompile: add has no compile 1; its compiles: 0, 3`. The information was right but arrived from Go, after the plan had been built and run. `stages(track, {compile})` now checks the id while the plan is built and raises `unknownCompile` with the valid ids, consistent with the grammar's rule that a mistake visible in the plan is reported in the plan.

## 10. Validation

| check | result |
| --- | --- |
| `GOWORK=off go test ./... -count=1` | all packages pass; `pkg/v8` 7.958 s including an end-to-end capture with the real node 22.23.5 |
| LLVM examples (`examples/capture/run-all.sh`) | 8 ok; scripts 01–07 give values identical to the baseline taken before phase 1, compared script by script |
| V8 examples (`examples/v8/run-all.sh`) | 7 ok, on a fresh capture and on the committed one |
| `golangci-lint run --new-from-rev=c0340d9 ./...` | 0 issues |
| `make glazed-lint` | clean |

The tests in `pkg/v8` are organized around the claim each one protects:

- **Parsers** (`parse_test.go`) read record lines of every kind, in the exact shapes V8 wrote them: IC, code-creation, code-source-info, function, map, code-deopt, and the feedback vector with its invocation count joined to the printed vector.
- **The slot table** is checked against every vector the capture logged, in both directions.
- **Golden queries** (`query_test.go`) state the facts of design doc 01 §2 in the grammar, on the committed capture: `pt`'s loads at offsets 0 and 5 with slots 1 and 3; the transition that made their map; four deopts with their feedback; `point`'s node counts phase by phase; the `NumberMultiply` nodes 77, 74, 79 and 73 at sites 21, 67, 37 and 61; node 77's chain; `run`'s calls and the absence of `Allocate`.
- **Design doc 02's examples** run as tests, including parameters bound at `q.run`, computed docs on results, completion, every diagnostic code, a user fragment, a comparison of two compiles, and a cursor writing notes that come back as events.
- **Two domains in one capture.** The LLVM test capture and the V8 one are merged with `tracearchive.Merge`. On the result, `notInDomain` fires in both directions and `runLocalKey` refuses a join on map addresses across two runs.
- **The help page.** `trace-repl help trace-repl-v8` shows seven example scripts with their outputs. One test checks that the page quotes every script verbatim; another runs each script on the committed capture and compares its JSON with the output the page shows.

The committed capture, `pkg/v8/testdata/capture-v8`, is 332 KB in 16 files. It holds mandel and the probe, made with `--keep program`, the probe also with `--turbo-filter=-` (which leaves out the anonymous top-level code's two compiles, about 230 KB). Its manifest named two local paths, the node binary and the input directory, which were replaced. The manifest is not under a digest, so `Verify` still passes, and a test scans every file of the capture, decompressed, for home-directory and temporary-directory paths.

## 11. Phase 4: the join with compiler-toolkit

Phase 4 is the reason the site key was designed to be computable without V8. It puts compiler-toolkit's own compilation of the same program into the same capture, as a variant with `compiler: "ctk"`, and joins the two instruction by instruction.

compiler-toolkit already records most of what the join needs. Every value its ign IR creates records the instruction it came from, as `loc: "point@37"`, and every op V8 gives a feedback slot carries the attribute `slot`. Two things are missing. Its stages exist in memory and as printed text, not as a file trace-repl can read. And its function ids (`f0`, `point#2`) are not V8's, so each function must also record the SHA-256 of its bytecode. Design doc 01 §6.3 sketches the file, `ctk-stages/1`: per function its id, name and bytecode digest, its ops after each stage of ign, tjs and mid with `loc` and `slot`, and events such as refusals and bailouts. That is a compiler-toolkit change, for a compiler-toolkit ticket under that repository's gates, and it is what phase 4 is waiting for.

On trace-repl's side the work is small, given phases 1–3. A `pkg/ctk` domain reads the file and registers tracks `ign`, `tjs` and `mid`. Its nodes are ops, each placed at a site through its `loc` and the function id. Its events are of kinds `refused` and `bailout`. `capture --into` adds it to the V8 capture of the same program. The query that results is apps/js's work list:

```js
const point = a.variant("mandel").function("point")
const ours  = a.variant("ctk").function("point")
q.run(point.sites().where(s => s.slot >= 0)
  .join(point.stages("turbofan").last().nodes({op: /^Float64/}), {on: "site", as: "turbofan"})
  .join(ours.stages("mid").last().nodes(), {on: "site", as: "ours"})
  .select(s => ({offset: s.offset, text: s.text, feedback: s.feedback,
                 turbofan: s.turbofan.map(n => n.op), ours: s.ours.map(n => n.label)})))
// illustrative, since compiler-toolkit writes no stages yet:
// {offset: 21, text: "Mul r1, [3]", feedback: "BinaryOp BinaryOp:Number",
//  turbofan: ["Float64Mul"], ours: ["call GenericMultiply"]}, …
```

A row where V8 had `Number` feedback and made a machine float operation, while apps/js calls a generic builtin, is a candidate for a speculated double operation. A row where TurboFan kept no operation of its own is a common subexpression apps/js computes twice. Phase 3 found that the second kind depends on the compile. In `point`'s own compile, offsets 15 and 43 lose their nodes. In `run`'s compile, with `point` inlined, the multiplies that survive come from offsets 37, 43, 61 and 67, so 15 and 21 lost theirs. A work list must name the compile it was read from.

The design's acceptance check for phase 4: every apps/js op with a slot in `point` and `run` has a site key equal to the key of exactly one bytecode instruction with the same slot, and the table lists `point`'s six multiplies with V8's outcome for each.

## 12. Limits and open questions

- **One V8.** The domain reads V8 12.4.254.21's internal formats and refuses any other version. A new node means new parsers, tested on new captures.
- **Observing changes the run.** Tracing disables concurrent recompilation, and in the design work two flag sets moved the allocation of one feedback vector. A capture answers "what did V8 do in this run". Timing comes from runs without tracing flags.
- **Maglev is absent.** node 22.23.5 is built without Maglev, V8's middle optimizing tier, whose graphs would be closer to what apps/js's first speculating tier will do. Phase 5, building V8's d8 shell from source with Maglev, is planned only if apps/js's questions need it.
- **The bytecode table and the Turboshaft rule** are verified on two programs. A larger corpus, compiler-toolkit's benchmark programs, should run the slot-table test and the origin checks.
- **The k-th-compile rule** depends on compiles completing in order, which tracing guarantees today and nothing checks.
- **Notes stay in a session.** A note written by one session is not visible to another; `results.save` is the way to keep them.

## 13. Observations for a reviewer

- **The test capture is the specification.** The facts of the design document are assertions on a committed capture, and the help page's outputs are checked against it. A change that alters any answer fails a test that names the fact.
- **`slotOperand` in `pkg/v8/feedback.go` fails quietly.** A bytecode missing from it yields slot −1, which means "no slot". The consistency test catches it only for bytecodes the capture's programs use.
- **`filterLog` decides what `--keep program` keeps.** A map record whose pc lies in node's code but which describes a program object would be dropped. The golden queries agree between `--keep all` and `--keep program` captures of the two programs, and that is the extent of the evidence.
- **The fixture's manifest was edited by hand.** That is possible because the manifest is not under a digest, and safe because the domain reads the flags from the stream's command after its first word.
- **Dead nodes stay in `tfFirst`.** A chain can reach a node that died later. If V8 ever printed a node as dead and later as live, the index would still find it; that case has not been seen.

## 14. Key points

- A capture of a V8 run is a set of verified bytes: stdout as one indexed stream, the log, the program's output and one Turbolizer file per compile. Opening it joins them, and a capture that cannot be joined is rejected when it is made.
- Every V8 record reduces to a bytecode instruction: an IC through its pc, a graph node through its origin chain (across inlining and across Turboshaft), a deopt through its resume offset. The site key built from the bytecode digest and the offset is valid across runs and across tools.
- The grammar has four nouns and one set of verbs. A compiler supplies its tracks, event kinds and fields, and ships its shorthands as a fragment written in the grammar. LLVM's old names still give their old answers.
- The query library catches mistakes while a plan is built where it can: unknown fields in specs, unknown compiles, members of another domain, joins of run-local keys across runs. It names the corrected call in the error.
- Counts must be of the right thing. Turbolizer prints dead nodes, and a count over them reported an inlined call as present. The domain counts and queries live nodes and reports how many dead ones it left out.
- Phase 4, the instruction-by-instruction join with compiler-toolkit's own compiler, needs compiler-toolkit to write its stages to a file with each function's bytecode digest. Everything on trace-repl's side of that join exists.

## Sources

- Repository: `/home/manuel/code/wesen/go-go-golems/trace-repl`, branch `trace-002/v8-design` (worktree `/home/manuel/code/wesen/go-go-golems/trace-repl-v8-design`), commits a71c6a6 (phase 1), 4b8e936 (phase 2), a9cc977, f79464b and 4c30702 (phase 3).
- Ticket workspace: `ttmp/2026/12/09/TRACE-002--trace-repl-for-v8-a-domain-for-node-s-turbofan-phases-inline-caches-maps-and-deopts-and-a-generic-core-split-from-the-llvm-domain/`:
  - `design-doc/01-a-v8-domain-for-trace-repl-analysis-design-and-implementation-guide.md`: V8's pipeline (§2), the architecture (§3–4), the v8 domain (§5), the ctk join (§6), the plan (§8);
  - `design-doc/02-one-query-grammar-for-every-domain-the-unified-javascript-api.md`: the grammar;
  - `log/01-diary.md`: Steps 10–12, the three phases, with every failure's diagnostic;
  - `scripts/`: the design work's capture and join prototypes.
- Code: `pkg/tracedomain/domain.go`, `pkg/traceapi/install.go`, `pkg/traceapi/query/45-domains-and-nouns.js`, `62-joins-compare-choose.js`, `72-fragments-docs-diagnostics.js`, `76-cursors-and-notes.js`, `pkg/llvm/`, `pkg/v8/` (`capture.go`, `log.go`, `stdout.go`, `feedback.go`, `turbo.go`, `model.go`, `events.go`, `domain.go`, `query/82-v8-domain.js`), `pkg/tracearchive/files.go`, `merge.go`, `write.go`.
- Tests and examples: `pkg/v8/parse_test.go`, `pkg/v8/query_test.go`, `pkg/v8/testdata/capture-v8` (with its README), `examples/v8/`, `pkg/doc/06-trace-repl-v8.md` (`trace-repl help trace-repl-v8`).
- Related notes: [[ARTICLE - PicoCalc - Designing and Validating Compiler Optimizations with a Trace REPL]] (the tool's origin in the PicoCalc work); [[PROJECT REPORT - compiler-toolkit - Where the Time Goes - Three Gaps With LLVM at 1.52, 1.13 and 0.918, 73 Live Values Against Clang's 4, and One Shared SSA IR to Win Them Back - A Technical Deep Dive]] (trace-repl used on LLVM captures, and its gap for loop passes).
