---
title: "Building and executing Mid programs across compiler frontends"
aliases: ["CTK-MID-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-MID-001]
tags: [project, compiler-toolkit, mid, compiler, runtime]
status: complete
---

# Building and executing Mid programs across compiler frontends

The function `entry(x)` calls `inc(x)`. A second function named `identity` is referenced only by a function table. The module imports a function called `tick` and includes an unused body named `dead`. After the optimizer removes `dead`, what must the compiler change to keep `entry(41)` equal to 42?

This question involves the frontend, a compiler intermediate representation, the program's linking information and the execution engine. It is possible to preserve all instructions in the live functions and still break the call. A direct call encodes an index into the program. The function at that index can change when an unrelated definition disappears.

This chapter examines how compiler-toolkit constructs and executes such a program. CTK-MID-001 moves the shared representation into `packages/mid` and the execution code into `packages/run`. C and JavaScript use both. The WebAssembly frontend accepts binary input, applies the language's validation and translation rules and delivers the same representation. The resulting dependency graph allows a compiler built directly on Mid to execute its programs without loading a second frontend.

## The program and its representations

A Mid function is a graph of blocks with typed arguments, instructions, control transfers and metadata. Its operations can be evaluated by the toolkit interpreter. An arithmetic instruction needs the values of its operands. A call, a global load or a table operation also needs information outside the function. The application must describe those external relationships before an instance can execute the code.

The shared interface in `packages/mid/src/program.ts` is small.

```ts
interface MidProgram {
  module: WasmModule;
  ir: ModuleOf<MidIR>;
  features: Features;
  profile?: ProfileLayout;
}
```

The module description records function types, imports, function signatures, tables, memories, globals, exports, data segments and initializers. The IR contains the bodies the compiler analyzes and lowers. The feature set supplies the language features the program expects. The optional profile layout describes instrumentation counters in the program's memory.

The name `WasmModule` is deliberate. Mid already uses a Wasm-shaped description. Replacing it would require changing readers, writers, interpreters and several code generators at once. The specific duplication in this project concerned construction and execution. Both operations can be shared while retaining the description used by existing targets.

A JavaScript frontend still needs a description of tagged values, a heap image, compiled functions and feedback from training runs. Those fields extend the program in `apps/js/src/whole/program.ts`. The JS builder is `runtime`, the concrete linking description is `module` and the training match is `feedback`. An optimizer may consult feedback before native generation. A host may read a profile after execution. Their keys, lifetimes and meanings differ.

## One declaration order and two index spaces

A frontend assembling a program directly can use ordinary toolkit instruction builders. The declaration operation establishes the position of the function, including any imports. Definitions can follow later, so the frontend can express mutually recursive calls without calculating indices by hand.

```ts
import { mid } from '@go-go-golems/ctk-mid';

const m = mid.program();
m.importFunction('host', 'tick', [], []);
const dead = m.declare('dead', [], []);
const inc = m.declare('inc', ['i32'], ['i32']);
const identity = m.declare('identity', ['i32'], ['i32']);
const entry = m.declare('entry', ['i32'], ['i32']);

m.define(dead, b => b.ret());
m.define(inc, (b, x) => b.ret(b['i32.add'](x, b['i32.const'](1))));
m.define(identity, (b, x) => b.ret(x));
m.define(entry, (b, x) => b.ret(b.call(x, { func: inc, ty: 'i32' })));
m.tableIndex('identity');
m.exportFunction('run', entry);
const p = m.finish();
```

The builder supports a distinct local name per function. It places imports ahead of all local declarations. Only locally defined functions have bodies in the module's code section. With one import, the local body at slot zero has function index one.

| Name | Combined index before | Local slot before | Combined index after | Local slot after |
|---|---:|---:|---:|---:|
| tick | 0 | — | 0 | — |
| dead | 1 | 0 | removed | removed |
| inc | 2 | 1 | 1 | 0 |
| identity | 3 | 2 | 2 | 1 |
| entry | 4 | 3 | 3 | 2 |

The export `run` is a root of the reachability analysis. Its call reaches `inc`. The element segment for the table is another root, which retains `identity` even though no direct call names it. The imported `tick` stays in the linking interface. Removing the unreferenced body shifts the three live definitions.

The transformation in `packages/mid/src/opt/dead.ts` first discovers the live set and constructs a map of old indices to new ones. It rewrites function metadata and instructions that carry indices. It also updates module sections, including the export index, active element initializer and names. The table slot remains zero. The function index stored in that slot changes from three to two.

If the export were updated but the direct call still referred to index two, `entry` would call `identity` and return 41. Both targets of the call have the same signature. A successful type check alone would miss the error. The test in `packages/mid/test/opt.test.ts` checks the result and verifies that the serialized program also retains the correct names, signatures, export and table entry. It adds a typed label to the caller so that the call result crosses an edge before the return.

The compiler interns function types separately from function indices. In this example there are two signatures, `() → ()` and `(i32) → i32`. Removing `dead` leaves three local signatures with the same type index. The ABI represents a Mid pointer as an i32. Interning uses this external representation while the function metadata retains its original Mid types. The test checks that the two external forms resolve to the same index.

## Construction policies in C and JavaScript

The simplest complete solution for JavaScript was to extract its existing construction operations. The C compiler supplied the second use but already had a linker with symbol canonicalization and a lowering order. Requiring it to declare everything a second time through a name registry would duplicate its symbol work.

The shared layer therefore exposes two useful operations beneath `mid.program()`. `FunctionTypes` interns signatures. `describeModule` takes resolved indices and constructs the module description and matching IR metadata. C provides the resolved order, source names, internal names, relocations and data offsets. Its ABI reserves function pointer zero. The table starts at one whenever it needs a table for addresses or indirect calls. Separate source names matter when translation units both define a static function called `helper`.

JS uses the complete builder. It attaches language-specific globals, memory and image segments to the ordered declarations. `RuntimeModule.builtin` supplies an `Rt` object that knows the representation of tagged values and runtime operations. Its base class `MidControl` supplies typed labels and branch operations. A frontend can construct branches that use block parameters without acquiring the JS heap model.

The streaming compiler introduces a timing constraint. It can emit and discard a function before all other bodies exist. `describe()` returns the interface based on the declarations available at that point. `finish()` checks the set of retained bodies together with names already emitted by the streaming schedule. The application still owns collector initialization and memory planning.

## Translation ends at the artifact

```mermaid
flowchart TD
    bytes[Wasm binary] --> wasm[Decode, validate and translate]
    wasm --> p[MidProgram]
    c[C linker and lowering] --> p
    js[JavaScript whole-program lowering] --> p
    p --> eval[Interpreter instance]
    p --> wc[Private functions for Wasm]
    p --> nc[Private functions for native]
    wc --> mod[Encoded Wasm]
    mod --> web[WebAssembly host]
    nc --> asm[Target assembly]
    asm --> link[System linker and native host]
```

The Wasm frontend's `compile` creates the program from bytes. The interpreter's `instantiate` accepts the artifact. This distinction is particularly important for native linking. The native WASI host supplies its own C functions. These imports cannot throw Wasm exceptions. When compiling a reference binary specifically for that host, the caller can pass `{ importsThrow: false }` to translation. A general Wasm module may link to a compiled function that throws. Its default translation preserves that possibility.

That decision must be made when producing Mid. A linker operating on previously translated instructions cannot infer and retroactively apply all of the frontend's exception decisions. The C real-world driver and benchmark kernels now pass the assumption when translating eligible binaries. The native compiler takes an already translated input. The exception tests exercise the translation modes at the call site.

## Prepare once and give each target a private graph

The optimizer operates on mutable IR. So do the target pipelines. Native legalization can replace operations with target-specific sequences. The Wasm pipeline may restructure a graph, split edges, assign locals and lower arguments out of SSA. A second target needs the graph as it existed before the first target transformed it.

A compiler that owns an artifact has three relevant choices.

1. The frontend can run its optimizer at a defined point in compilation. This is what C already does.
2. A frontend retaining inspection state can prepare an optimized copy lazily. JS does this through `prepareWhole`. A weak map keyed by a completed whole program retains the slim artifact while the key remains reachable.
3. A benchmark can keep only the required program fields, optimize that copy directly and account for the work in its own timing record. This avoids retaining the frontend image, the intermediate graphs and all feedback metadata solely for the next build.

In each case the execution package accepts a prepared input. `compileNative` copies the IR before calling the backend. `wasmBinary` does the same in the backend's Wasm entry. `compileToSo` is the lower-level native operation for a caller that already has a disposable working copy. It produces assembly, invokes the system linker and returns native build statistics. It accepts no raw bytes. The compiler that originally produced the artifact chooses which target-independent optimizations to run.

A direct experiment can request both targets without rerunning the frontend.

```ts
import { prepareWhole } from '@go-go-golems/ctk-js';
import { wasmBinary } from '@go-go-golems/ctk-backend/wasm';
import { buildWasiHost, compileNative, runNative } from '@go-go-golems/ctk-run/native';
import { runWebAssembly } from '@go-go-golems/ctk-run/web';

const ready = prepareWhole(whole);
const host = buildWasiHost(dir);
const web = runWebAssembly(wasmBinary(ready));
compileNative(ready, so, dir);
const native = runNative(host, so, ['program']);
```

A completed frontend program used as a cache key must be treated as immutable. This cache does not track mutations inside arbitrary graph objects. When compiler settings change, create a new frontend result or use the graph invalidation rules described in [[CTK-API-001 report]]. Retaining a prepared program also has an observable memory cost.

## The lifetime of an instance

The interpreter creates runtime state by resolving imports, initializing memories, tables, globals and active segments and running the start function if present. An invocation looks up an exported callable on that instance. Two invocations may communicate through the same global. Another instance of the same artifact begins with its own initialized globals.

In the first execution test, a global begins at zero and an exported function adds one to it. Calling the first instance twice and the second instance once returns the sequence 1, 2, 1. This verifies both persistence within a session and separation between sessions. A caller that supplies a shared imported memory explicitly can still share it.

A WASI command has a shorter lifetime. Each call constructs a fresh instance and invokes `_start`, or launches the native host in a child process. A profiled run uses the counter layout computed by `profileMid`. The time mode imports a clock and stores counters in the program's memory. The test executes a profiled command twice with the interpreter and twice through the host's WebAssembly implementation. It expects the entry function to report one call on each invocation. A count of two on the second invocation would indicate unintended reuse of counter memory.

## Byte output and explicit decoding

WASI writes a sequence of bytes, and its vector interface allows a single character to span multiple buffers. A test program supplies two vectors. Its first vector contains `c3`. The second contains `a9 00 80`. The first two bytes together encode the character é. The third is a zero byte. The last byte cannot start a UTF-8 character.

| Consumer | Observed result |
|---|---|
| Byte collector | `[195, 169, 0, 128]` |
| UTF-8 text | é, U+0000, U+FFFD |
| Byte-preserving Latin-1 text | U+00C3, U+00A9, U+0000, U+0080 |
| Streaming write callback | The four original bytes in order, with empty collected output |

Decoding each vector independently would corrupt the first character. Using a browser decoder labeled Latin-1 would turn byte 128 into the euro sign through the web encoding standard's Windows-1252 mapping. The explicit Latin-1 conversion is useful for existing C corpus comparisons and QuickJS output. JavaScript programs that produce UTF-8 select UTF-8 explicitly.

`commandOutput` either forwards each write to the supplied callback or retains owned chunks and joins them at command exit. The C RV32 emulator uses the same collector as the interpreter. The native host returns bytes from its child process. Output collection, textual interpretation and command status are separate operations.

## What the browser actually loads

Source exports determine what a browser bundler must read. Tree shaking determines which of those inputs contribute code to the final build. Measuring both quantities matters.

The ticket's `scripts/01-hosts.mjs` builds four browser entries with esbuild, targeting ES2022 with minification enabled. It examines the input list for frontend and native runner files. The first build of the WebAssembly runner followed an import of the profile reader from the main Mid entry. The existing `@go-go-golems/ctk-mid/profile` entry exports the same reader without pulling in the optimizer definitions.

| Entry | Inputs before | Inputs after | Minified bytes before | Minified bytes after |
|---|---:|---:|---:|---:|
| WASI host | 1 | 1 | 13,918 | 13,918 |
| Host WebAssembly command | 67 | 4 | 14,283 | 14,282 |
| Interpreter command | 68 | 68 | 30,021 | 30,021 |
| Workbench execution worker | 4 | 4 | 18,201 | 18,201 |

The direct import removed 63 inputs from the WebAssembly command graph. Its output fell by one byte. A claim of meaningful transfer savings would be unsupported. The benefit is that profiling no longer requires the bundler to resolve unrelated compiler facilities. The interpreter still loads Mid semantics. All four input audits excluded the Wasm frontend and the native execution implementation. The Doom server resolves the host source through `@go-go-golems/ctk-run/wasi` before stripping its types, so the standalone file also has to work without runtime imports.

## Measuring the cost of repeated builds

The same script compiled a JS program whose `twice(21)` prints 42. It prepared one result and checked identity on repeated calls to `prepareWhole`. It generated Wasm, native code, native code again and finally Wasm. Both target transitions and a consecutive repeat of the same native target occur in that sequence. Each result executed and printed 42. The script requested garbage collection before reading V8's live heap. The operating system's maximum resident set size records the highest process memory observed up to that point.

| Stage | Live JS heap in bytes | Peak RSS in KiB |
|---|---:|---:|
| Prepared | 408,296,880 | 666,820 |
| First Wasm | 409,654,584 | 785,628 |
| First native | 413,861,504 | 892,716 |
| Second native | 413,939,392 | 894,796 |
| Second Wasm | 414,045,760 | 902,704 |

The final live heap exceeded the initial measurement by 5,748,880 bytes. The second native operation increased the observed live heap by 77,888 bytes. These are observations for a short sequence in one process. They do not establish a bound on retention over many compilations. Peak RSS includes temporary work and cannot decrease. The small source still brings in the JavaScript runtime and a complete compiler. Caching the optimized functions removes duplicate preparation work while retaining a substantial graph. Further work on persistent compiler sessions should measure retained state across many independent programs as well as changes to one program.

## Verification and further work

Commit `32d68ef` introduced the common construction API. Commit `4bb1148` moved execution to the new workspace. The first review question for each frontend is where it stops supplying language semantics. For Wasm, follow a decoded import into the program description. For JavaScript, follow a function from `prepareWhole` through each target. In each case identify who assigns its number, who owns its body and who supplies the host implementation for any external call. These questions also locate the source of a failure if an import unexpectedly changes position after linking.

The focused gate passed all 11 items, including 33 C cases, 35 JavaScript cases and three execution package tests in each checks mode. The expanded local gate passed all 134 items. It ran the Wasm suite with 290 cases per mode, the backend with 29 and the workbench with 44. The scheduler suite reported 279 with five skipped. Chromium separately exercised the served and standalone workbench. These tests cover different failure modes. Type checking catches a stale import path. Building an actual browser bundle reveals a Node dependency reachable through a barrel export. Executing a prepared program twice exercises accidental mutation that a single successful execution would miss.

The distributed checkpoint `r5095` is still running at publication. These results do not establish a cross-architecture verdict. The ticket diary tracks that request. The next consumer to examine is the native Elixir frontend. Its term representation and allocation rules belong with that frontend. Once those decisions produce a Mid program, it can use the same execution package.

## Native tail transfers from a directly constructed program

A [Scheme experiment](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-SCHEME-001--research-a-scheme-frontend-for-compiler-toolkit/index.md) exposed a defect in the native calling convention. An ordinary caller expected to add 100 after a nested tail transfer returned 4. Execution returned 4 to the outer host and omitted the addition. This result isolates the missing continuation, because the inner computation produced the correct value.

The selector had looked for tail operations in decoded WebAssembly bodies. A frontend constructing a Mid program directly has no such bodies. The repaired backend obtains tail-entry information from the selected Mid instructions. [The execution regression](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/packages/run/test/tail.test.ts) retains the enclosing computation while testing direct and table-mediated transfers. A result-only test at the innermost function would have missed the lost return.
