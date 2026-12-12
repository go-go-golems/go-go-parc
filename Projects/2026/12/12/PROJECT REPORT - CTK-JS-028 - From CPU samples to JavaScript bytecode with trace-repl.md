---
title: "From CPU samples to JavaScript bytecode with trace-repl"
aliases: [CTK-JS-028 report, Native call attribution in trace-repl]
date: 2026-12-12
created: 2026-12-12
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
related_repos: [/home/manuel/code/wesen/go-go-golems/trace-repl]
branch: [ctk-js-023/map-checks, ctk-js-028/native-cost]
tickets: [CTK-JS-023, CTK-JS-027, CTK-JS-028]
tags: [project-report, compiler-toolkit, trace-repl, javascript, profiling, v8]
status: active
---

# From CPU samples to JavaScript bytecode with trace-repl

A six-render React program executed 1,053,072 calls to a single function in the compiler-toolkit runtime. That function implements JavaScript strict equality. To decide how to improve it, we need to know which expressions caused the calls, what types reached those expressions, and what code another compiler generated for the same operations. Each of those questions requires different evidence.

This report follows the first comparison in React's HTML formatting code from its JavaScript source to an x86-64 call instruction. It explains how to repeat that investigation with the new native track in `trace-repl`, a program that records compiler activity and lets you query it from JavaScript.

> [!summary]
> - Linux `perf` attributed 13.79% of sampled user cycles to `GenericStrictEqual`. Four callers accounted for 91.22% of the instructions executed through calls to it in a separate Callgrind run.
> - The compiler emitted two copies of the comparison at bytecode offset 10. One ran 9,942 times. The other never executed.
> - A controlled experiment removed 8.60% of total instructions while preserving every outer comparison call. The cost increased in some callers. This is evidence for choosing where to specialize.

## 1. Define the comparison before measuring it

React server-side rendering produces HTML from a tree of components. The benchmark constructs 200 products, repeatedly renders a page of those products with `renderToString`, and reports the final HTML's length and a hash of its character codes. The expected output is `51078 891038458`. Comparing the output detects many behavioral changes cheaply. A matching hash does not establish correctness for other inputs.

Node 22.23.5 runs the JavaScript under V8. The compiler-toolkit JavaScript application, abbreviated CTK here, imports V8 bytecode, compiles the whole program ahead of time and links a native shared object. A small host runs that object. Profile-guided optimization, or PGO, uses a separate training execution to decide which operations deserve specialized code. That training and the native build happen before the timed process starts. V8 makes optimization decisions during execution.

The first question was whether the long running time came primarily from constructing property lists. A JavaScript `for…in` loop visits enumerable string names on the receiver and then its prototypes. A hidden property can suppress a name farther up the chain. Once the current object has a null prototype, no farther object exists. The runtime can discard its hidden keys before sorting and appending them.

That change in `apps/js/runtime/keys.rtq` gave the following three-round process medians on the same AMD Ryzen 9 3950X benchmark host, uu. Each process rendered 200 pages. The rows are separate timing requests with a Node control in each.

| Request | Native PGO | Node | Native / Node |
|---|---:|---:|---:|
| r4695, before filtering | 2,012.15 ms | 343.79 ms | 5.85 |
| r4699, after filtering | 1,639.68 ms | 343.81 ms | 4.77 |

The elapsed time fell by 18.51%. The remaining ratio motivated a different question. Do many unrelated small operations each contribute a little, or do many callers repeat the same expensive operation?

## 2. Three measurements with different denominators

A process timer measures elapsed time. It includes startup, any compilation during execution, allocation, garbage collection and output. It says little about the instruction that was executing when the processor did the work.

A hardware sampling profiler periodically records the program counter, or PC, of the running thread. For `cycles:u`, the underlying event is processor cycles spent in user mode. With frequency sampling, the period represented by each sample can vary. A symbol's estimated share is the sum of its sample periods divided by the total period. Dividing the number of samples by the number collected gives only an approximation.

Callgrind instruments the executed program. Its `Ir` event counts executed instructions. The **self** cost of a function counts its own instructions. The **inclusive** cost of a call includes work in the callee and in the functions that the callee invokes. If A calls B and B calls C, the instructions in C contribute to both inclusive costs. The distinction matters whenever a runtime helper allocates memory or invokes user code.

| Question | Instrument | Input | Evidence |
|---|---|---|---|
| How long does the program take? | Scheduled process timing | 200 renders | Median ms on uu |
| Where are CPU cycles concentrated? | Linux perf | 200 renders | Period-weighted self shares on the development host |
| Which call caused the work? | Callgrind | Six renders | Executions and inclusive instructions per PC |

The six-render program differs in its iteration count. A smaller run keeps instruction profiling practical. Startup and one-time initialization make up different fractions of the two executions. Multiplying a six-render instruction share by the 200-render elapsed time would require assumptions about instruction cost and workload scaling that these measurements do not establish.

## 3. Verify the profiler before trusting its ranking

The initial host disallowed hardware profiling. A timer-based GNU gprofng experiment appeared to complete successfully, but its header warned that the collection interval changed from 997 microseconds to zero. It represented only 17 milliseconds in a run with 1.72 seconds of user CPU. Those samples were discarded.

With user-mode performance events enabled, the ordinary cycle probe succeeded. Both DWARF stack capture and hardware branch history were denied on this host. Flat sampling worked. The following commands show collection and inspection with abbreviated paths.

```sh
perf record -e cycles:u -F 997 --all-user -N -o perf.data -- \
  native/ctkc-wasi react-ssr200.so program
perf report --stdio --no-children -g none -i perf.data
perf annotate --stdio -i perf.data -s GenericStrictEqual
```

The run yielded 1,497 samples with none lost. Two were unresolved. A symbol such as `__ctkw_f622` identifies a compiled function by index. The builder writes a parallel name table so the analysis can substitute the compiler's function name for that index. Those indices belong to a particular build.

| Function at the sampled PC | Samples | Weighted user cycles |
|---|---:|---:|
| GenericStrictEqual | 206 | 13.79% |
| retryNode | 61 | 4.10% |
| GetProperty | 54 | 3.62% |
| RegExpMatchAt | 46 | 3.05% |
| renderElement | 45 | 3.01% |

The difference between 46 and 45 samples provides very little reason to prioritize one operation over the other. The first row deserves investigation. The flat data cannot identify the caller of any particular sample inside the equality function. The next step uses the independent instruction profile to recover callers.

## 4. How one operation is distributed across React

The production runtime after the enumeration fix executed 544,265,383 instructions in the six-render baseline. The four entries below were chosen from the actual Callgrind graph. Before adding their inclusive counts, the analysis traversed the descendants of each entry. None reached itself or any other selected entry in that run.

| Entry | Dynamic calls | Inclusive instructions | Process share |
|---|---:|---:|---:|
| ForInEnumerate | 18,396 | 99,202,550 | 18.23% |
| GenericStrictEqual | 1,053,072 | 92,849,676 | 17.06% |
| ArrayPrototypePush | 46,874 | 43,213,033 | 7.94% |
| RegExpMatchAt | 84,651 | 17,068,852 | 3.14% |

Together the entries account for 46.36% of this execution. Treat the total as a bound on work inside those calls. Some of that work is essential. V8 must perform equivalent observable operations, even where it emits no call. Also, removing a call can eliminate instructions in its caller, such as register saves, which lie outside the callee's inclusive count.

For strict equality, four callers account for 84,697,122 instructions. Consider the first of them. The flat profile assigned only 0.81% of cycles directly to `pushStartInstance`. Its comparisons nevertheless caused 33,476,802 instructions in the equality helper and descendants.

| Caller | Calls to GenericStrictEqual | Inclusive Ir |
|---|---:|---:|
| pushStartInstance | 364,698 | 33,476,802 |
| renderElement | 225,924 | 19,636,536 |
| pushAttribute | 205,212 | 19,015,020 |
| getChildFormatContext | 136,668 | 12,568,764 |

The last function presents a useful case for examining a single comparison. Its source is short, the operands have a clear meaning, and the V8 capture supplied a complete optimized graph. The larger `pushStartInstance` and `pushAttribute` captures encountered V8 JSON decoding errors. Generalizing the smaller function's graph to those callers would go beyond the evidence.

## 5. A tag switch under two compilers

React needs to know how to format children inside elements such as tables and SVG containers. In the pinned program, `getChildFormatContext` starts at line 902. The following excerpt omits the code that constructs the return values.

```js
switch (type) {
  case "noscript": return createFormatContext(2, null, subtreeScope | 1, null)
  case "select":   /* select-specific context */ break
  case "svg":      return createFormatContext(4, null, subtreeScope, null)
}
```

V8 first translates this code to bytecode. Its first strict comparison is `TestEqualStrict a1, [3]` at offset 10. The operand `a1` names the argument, and 3 is the feedback slot. Feedback records what the engine observed during execution. Here the comparison feedback says `InternalizedString`.

An internalized string is a canonical representative of its text. If the runtime guarantees one representative for each sequence of code units, identity answers equality for two such strings. Ordinary JavaScript strings can have the same text at different addresses. Testing identity alone for arbitrary strings would change the language's semantics.

TurboFan is V8's optimizing compiler. In the saved graph the operation numbered 324 checks the tag string. Fourteen `Word64Equal` nodes take this checked value as an input. Each uses a different constant as its other input. Following the incoming edges proves reuse. Merely finding fourteen comparisons and one check somewhere in the same graph would leave open whether they refer to the same value.

CTK records an intermediate representation at successive stages. The first, `ign`, expresses bytecode as data dependencies. The second, `tjs`, selects specialized or general operations. The lower-level `mid` representation makes the call explicit. At this revision the comparison survives the inlining, simplification and global value numbering passes.

```mermaid
flowchart TD
  S["TestEqualStrict at offset 10"] --> V["V8 feedback for slot 3"]
  V --> G["CheckInternalizedString 324"]
  G --> A["Word64Equal with noscript"]
  G --> B["Word64Equal with select"]
  G --> C["12 other literal comparisons"]
  S --> I["CTK ign strict_eq"]
  I --> T["tjs generic_compare"]
  T --> M["mid call GenericStrictEqual"]
  M --> X["x86-64 call at 0x13117d"]
  M --> Y["Cold copy at 0x132a25"]
```

The switch diagram groups machine copies by source site. The recorded intermediate stages themselves have two copies of the operation. The query does not establish a unique correspondence between every intermediate node and every native instruction.

## 6. Resolving the address without guessing

Before CTK-JS-028, the researcher could recognize the first comparison by the tagged constant 273553, the callee and its position in the switch. Here is part of the disassembly, with unrelated operands omitted.

```text
13117a   mov   rdi,rcx
13117d   call  329e0 <GenericStrictEqual>
131182   mov   rdi,QWORD PTR [r15+rbp+0x8]
131187   mov   rcx,QWORD PTR [r15+rbp+0x18]
13118c   test  eax,eax
13118e   jne   13283b
131194   mov   esi,0x42ca9
131199   call  329e0 <GenericStrictEqual>
```

The target `0x329e0` is identical in both calls. Their **caller PCs** differ. Linking a new build can change all three addresses. The software therefore needs two distinct identifiers. A stable bytecode key locates the source operation across compiler views of the same input. A pair consisting of the binary digest and the instruction address locates a particular emitted call.

The function part of the bytecode key contains the function name and the first twelve hexadecimal digits of a digest of its bytecode. The offset follows an at sign. For this example it is `getChildFormatContext#0f67a7df40d2@10`. The full input digest is also available to check that the two variants describe the same program.

The toolkit already records the origin of values created by lowering and copying. CTK walks these links to find the first source location it can resolve. During an explicitly requested native capture, the x64 emitter inserts a local label immediately before each direct call and associates that label with the allocated machine operation. The assembler and linker determine where the label ends up. GNU `nm` reads the final addresses from the linked object.

```mermaid
flowchart LR
  O["Origin of allocated call"] --> K["Bytecode site key"]
  O --> L["Local assembly label"]
  L --> N["Linked ELF symbol address"]
  N --> J["Match caller object and PC"]
  P["Callgrind call edge"] --> J
  J --> R["Native stage row"]
  K --> R
  R --> Q["Join with V8 and CTK stages"]
```

A label adds no executable instruction. It also avoids predicting the effects of alignment, instruction size and block placement. The implementation makes labels optional because most compilations have no need to retain the machine values or the symbol map.

### Reading the Callgrind edge

The following simplified rows show the instruction-only layout the importer uses. The original manual capture also had a line-number column. The importer disables that column and requests uncompressed positions.

```text
0x13117d 9942
calls=9942 0x329e0
0x13117d 904722
```

The first row is the call instruction itself. The second line states how often it called the target. The third row gives the work inside those invocations. Dividing 904,722 by 9,942 gives exactly 91 instructions per invocation on average for this site. Adding the first row would change the question to one that includes the call instruction.

Another shared object can have an instruction at the same relative address. The importer tracks the current caller object, ignores other objects' records, and accumulates repeated edges for the same caller PC. A change of callee object does not change who owns the call. An emitted site with no matching edge remains visible with zero executions. A profile missing the measured object entirely is rejected.

## 7. Reading a measured capture

The compiler creates a native stage only on request. Capturing runs the input, so use a trusted program with deterministic output. The Linux x86-64 machine needs the C toolchain, GNU nm and Callgrind. Hardware event access is unnecessary for this step. The program runs in the native host, its stdout is compared with the reference, and the compact records go into the capture. The temporary executable and raw Callgrind profile are released afterward.

With the modified trace-repl server and a measured CTK variant named `c`, this query selects the two copies.

```js
const f = a.variant("c").function("getChildFormatContext")
q.run(f.native({site: 10}).select(
  "site.key", "attrs.pc", "attrs.target", "attrs.calls", "attrs.inclusiveIr"
)).rows
```

The `native` method expands to `stages("native").last().nodes(spec)`. The longer query in the ticket begins with V8 sites and attaches each compiler's operations as a list. This choice matters. A flat join of two mid calls and two native calls at one site would produce four combinations and count the work twice.

| Offset | Native PC | Executions | Inclusive Ir |
|---|---|---:|---:|
| 10 | 0x13117d | 9,942 | 904,722 |
| 10 | 0x132a25 | 0 | 0 |
| 20 | 0x131199 | 9,942 | 904,722 |
| 20 | 0x1336dc | 0 | 0 |

The query reproduces the two manually identified call addresses. A second check covers the rest of the function. Its 81 attributed direct-call instructions include 30 calls to `GenericStrictEqual`. Adding their execution counts and their inclusive costs reproduces the independent caller totals of 136,668 calls and 12,568,764 instructions.

A cold copy, a missing row and a missing track have different meanings. A cold copy is real code with zero executions. A missing row might mean a call was inlined, was indirect, or had no recoverable origin. An absent track means the capture does not supply these measurements. These distinctions become crucial when comparing optimized programs.

## 8. Test an intervention

A profiler establishes where the existing implementation spends resources. It takes a second implementation to measure what can be removed. A private experiment changed `GenericStrictEqual` to recognize two internalized strings before checking the rest of the JavaScript type combinations. The routine already implements canonical string identity deeper in `StringEqual`. Moving this decision earlier eliminates much of the dispatch.

The original 1,053,072 outer calls remained. Calls from that helper to `StringEqual` fell from 975,816 to 4,800. The program executed 497,478,107 instructions, down 8.60%. One caller, `retryNode`, went from 1,409,382 to 2,135,850 inclusive equality instructions. Every invocation in the modified routine pays for the new initial test, even when it cannot use the result.

The next compiler experiment follows directly. When comparing a repeated value with canonical literals, establish what the compiler knows about the literal and prove the variable's representation on the path where the fast comparison executes. Ordinary strings still require content comparison. Measuring the original calls, checking the optimized code and timing the full program answer different parts of the question.

## 9. What an optimization flamegraph would require

A conventional flamegraph groups cost by recorded execution stack. A compiler-oriented view could group the same measured work by lowering decision and source site. For instance, the cost of a fallback at offset 10 could be shown under strict equality, then the call instruction, then the originating source function.

The present implementation supports that investigation for direct-call edges. A full chart of self cycles requires a range for each emitted instruction, including work introduced during register allocation, plus the exact binary identity and mapping addresses. A sample taken inside a shared helper cannot be assigned to an arbitrary caller in a flat profile. Missing caller evidence must remain visible. When multiple passes helped create an operation, a chart must charge its weight once and keep the other origins available for inspection.

Three rules follow from the experiment.

- Keep the unit and workload visible when regrouping costs. Counts from six renders and cycles from 200 renders answer different questions.
- Use the caller's instruction address to distinguish invocations and the bytecode site key to relate compiler views.
- Record changes in program-wide work alongside local improvements. A reduction inside one helper can introduce extra work elsewhere.

## Reproduction and implementation references

The compiler checkout is `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare`. The trace-repl checkout is `/home/manuel/code/wesen/go-go-golems/trace-repl-wt/js-028`. These are local work branches. The CTK producer is `ff03ae2`, the trace-repl consumer is `25bde37`, and the measured query is in `dfee823`.

| Topic | Source |
|---|---|
| Bytecode and stage provenance | `apps/js/src/stages.ts`, especially `siteOfValue` |
| Conditional native labels | `packages/backend/src/x64/emit.ts`, direct call case |
| ELF and Callgrind import | `apps/js/src/native-costs.ts`, `nativeCalls` and `callCosts` |
| Query and capture | `trace-repl/pkg/ctk/query/84-ctk-domain.js` and `pkg/ctk/capture.go` |
| Profiling and controlled experiment | CTK-JS-027, `scripts/12-equality.sh` through `16-hotspots.py`, `sources/hotspots.tsv` |
| Joined reproduction | CTK-JS-028, `scripts/01-capture.sh` through `04-query.sh`, `sources/switch.json` |

Both tickets live under `ttmp/2026/12/12/` in compiler-toolkit. The baseline time series comes from CTK-JS-023 under `ttmp/2026/12/11/`. The earlier report [[PROJECT REPORT - trace-repl - apps-js Beside V8 - One Key per Bytecode Instruction, Sites Followed Through Origins, and Guides Whose Every Output Is Checked - A Technical Deep Dive|apps/js beside V8]] explains how the two compilers first came to share the bytecode keys.
