---
title: "re-workbench: porting a reverse-engineering workbench to the browser, and testing the port with low-cost agents"
aliases:
  - re-workbench report
  - REWB-001 report
  - ninq bench browser port
tags: [project, reverse-engineering, webassembly, rust, quickjs, react, coding-agents, conformance-testing]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--re-workbench
github: https://github.com/wesen/re-workbench
pull_request: https://github.com/wesen/re-workbench/pull/1
ticket: REWB-001
branch: rewb-001/standalone-port
source_revision: 9db03b7
---

# re-workbench: porting a reverse-engineering workbench to the browser, and testing the port with low-cost agents

The **ninq bench** is a reverse-engineering workbench. A person writes a short JavaScript script that asks questions
about a compiled program or a blob of binary data. The bench shows the answers as a dock of tiles: tables, hex views
with decoded fields, call graphs, sequence diagrams. Each answer states what it rests on. The bench as written is
three runtimes in two processes:
- a Python HTTP server, which owns the workspaces and runs the analysis;
- QuickJS embedded in that server, which runs the scripts;
- a plain JavaScript page in the browser.

**re-workbench** (ticket REWB-001) turns it into a static web application. Vite builds it, nothing runs on a server,
and the analysis that cannot be written in JavaScript is Rust compiled to WebAssembly.

The port was built and checked in one day, 2026-12-05. It has two parts, and this report covers both.

- **The port.** The design keeps the two interfaces the original already has: a set of HTTP routes between page and
  server, and one synchronous JSON function between scripts and the engine. Only what sits behind them is replaced.
  Correctness is defined by the original itself: every test compares against recordings of the Python program, down
  to the SHA-1 hash of every tile.
- **The experiments.** Three experiments used low-cost coding agents. In the first two, agents ported parts of the
  bench; in the third, they used it as reverse engineers would. All agents were Pi with DeepSeek 4.1 Flash, at two
  thinking levels. Each piece of work was judged blind and checked against answers recorded from the original. Three of
  the ported features are now part of the branch under review.

> [!summary]
> - **Keep the seams.** The page talks to a Web Worker over the original's route vocabulary, and scripts reach the
>   engine through the original's one door, `__host(json) → json`, now served by QuickJS compiled to WebAssembly. The
>   original's JavaScript libraries run unchanged.
> - **The original is the specification.** `golden/` holds recordings of all 40 presets made by the Python program. A
>   tile matches only if its SHA-1 over Python-formatted JSON matches, which forced the port to reproduce details such
>   as Python writing `0.0` where JavaScript writes `0`.
> - **A bench that cannot be computed yet is replayed.** A missing engine op throws `NotPorted`, and the worker swaps
>   in the recording. All 40 presets open, 9 are computed from source, and the share grows op by op.
> - **Low-cost agents did real porting work under a strict protocol.** All ten implementation cells passed their
>   hidden acceptance suites at both thinking levels. Review was the step that carried most of the value. Users, in
>   the form of agents driving the page, found bugs that no conformance test can see.

![The DSP bench in the port: a packet capture decoded, the checksum found, a rename message built and checked against the app's own bytes](_assets/rewb-dsp-bench.png)

*Figure 1. The `dsp` preset, computed from source in the browser. The bench decodes a capture of an app talking to an
audio DSP. It lines the messages up, identifies the checksum as `xor8` over the body, and encodes a "rename preset"
message. The badge at the bottom right is a `ui.check` verdict: the bench's own encoding of "Wedding" equals the
app's 22 bytes.*

## 1. The workbench being ported

### 1.1 Scripts, tiles and evidence

A workspace is one JavaScript file that ends with `export default ui.bench(title, tiles)`. Each tile is a query,
displayed as one widget. A shortened version of the preset `b-navigate.js`:

```js
import { ui } from 'ninq/ui'

const proto = bin('demo:proto')               // a small Linux ELF built from proto.c
ui.cursor('nav', { fn: 'rx_byte' })            // the bench's cursor starts in rx_byte()

export default ui.bench('Following one cursor: demo:proto', {
  calls: proto.callgraph().edges().as(ui.graph({ title: 'Call graph', dir: 'LR', sync: true })),
  code:  s => proto.fn(s.nav.fn).il('hlil').as(ui.listing({ title: `${s.nav.fn}()`, sync: true })),
  flow:  s => proto.fn(s.nav.fn).cfg().as(ui.graph({ dir: 'TB', sync: true })),
}).state({ layout: { split: 'row', sizes: [30, 40, 30], children: [/* … */] } })
```

![The navigate preset in the port: call graph, pseudo-C, bytes and instructions following one cursor, replayed](_assets/rewb-navigate-replayed.png)

*Figure 2. The `navigate` preset ("Following one cursor, with bookmarks") in the port. Its tiles need engine ops the
browser does not have yet (`fn.cfg`, `fn.context`, `fn.il`, `fn.info`, `graph.edges`), so their values are the
original's recordings, and the Replay banner says so. The cursor, the bookmarks, the layout, undo and the paged views
are live. Every tile follows the cursor, here at `rx_byte`: the call graph, the pseudo-C listing (with the block
graph in a second tab), the bytes and the instructions.*

Two properties distinguish the bench from a disassembler.
- **The script is the whole record.** Every change made on the page is written back into the script as a
  `.state({...})` literal: a tile moved, a row selected, the cursor moved, a parameter changed. A bench can be shared
  as one file and run again from the command line.
- **Every answer carries evidence.** Evidence has a *basis* (`proved`, `static`, `tested`, `observed`, `stated`) and
  the numbered assumptions it relied on.

![The Script drawer: the workspace's source, ending in its .state({ layout }) literal](_assets/rewb-script-drawer.png)

*Figure 3. The Script drawer on the `files` preset. The script ends with `.state({ layout: … })`: moving or docking a
tile rewrites this literal, and the script is saved with it. The tiles decode real files with the `ninq/fmt` grammars,
here `logo.png`, with its structure, its bytes and documentation generated from the grammar.*

Tiles written as functions of the state (`s => …`) are *builders*. The bench records which state paths a builder
read, so moving the cursor rebuilds `code` and `flow` and leaves `calls` alone.

![The Store menu: where each slice and tile runs, and what each builder read](_assets/rewb-store-menu.png)

*Figure 4. The Store menu of the `dsp` bench, which lists where each piece runs. The cursor slice `nav` and the
script's own slice `lx48` run on the page and in the worker. Most tiles are builders, built alone when what they read
changes: `align` reads `params.kind`, and `rename` reads `params.name` and `params.preset`. Some labels still say
"server", the original's word for what is now the worker.*

### 1.2 Scripts record plans; the engine computes

A script never computes an answer itself. `bin('demo:proto').fn('crc16').info()` builds three plan nodes, and the
prelude flattens them into JSON:

```json
{ "nodes": [
    { "op": "fn.info",  "args": { "of": { "k": "ref", "id": 1 } } },
    { "op": "bin.fn",   "args": { "of": { "k": "ref", "id": 2 }, "name": { "k": "lit", "v": "crc16" } } },
    { "op": "bin.open", "args": { "path": { "k": "lit", "v": "demo:proto" } } } ],
  "root": { "k": "ref", "id": 0 } }
```

The Python engine evaluates the plan node by node. It memoizes each node under a hash of its op and its arguments,
and merges evidence upward: the basis of an answer is the weakest basis of its parts. The original registers about
170 ops. Between ops the values are rich Python objects: functions, flow hits, symbolic expressions. Only the final
result becomes JSON.

Lambdas cannot be recorded by calling them on stand-in values, because JavaScript does not let a program overload
`===` or `&&`. A source rewrite (`rewrite.js`) therefore turns `a === b` into `__op("===", a, b)`, `a && b` into
`__logic("&&", a, () => b)`, and so on. On plain values the helpers behave as JavaScript does; on plan values they
record the operation.

### 1.3 The door

Everything a script can do besides building plans goes through one function, installed in the QuickJS context:

```python
js.add_callable('__host', self.door)            # binqlib/host.py: the only door

def door(self, text):
    request = json.loads(text)                  # {"do": "report", "plan": {...}}, {"do": "ui_bench", ...}
    value = getattr(self, 'do_' + request['do'])(request)
    return json.dumps({'ok': True, 'value': big(value)})
```

The door is synchronous and carries only JSON. That property decides most of the port. Anything that implements
`door(json) → json` synchronously can replace Python without changing a line of the scripts or their libraries.

### 1.4 The original's processes

```mermaid
flowchart TB
  subgraph Browser["Browser tab"]
    Page["ui/app.js, widgets.js<br/>store.js, shapes.js"]
  end
  subgraph Py["Python process: ninq ui"]
    Server["server.py: routes, App, history, events, worker thread"]
    Bench["bench.py: Runner per workspace"]
    Host["host.py: one QuickJS context per run<br/>prelude.js ninq.js ui.js fmt*.js"]
    Engine["engine.py + ops: plan evaluator"]
    Analysis["LIEF, Capstone, lifters, flow, z3, pycparser"]
  end
  FS[("filesystem: .ninq/ state,<br/>binaries, fixtures")]
  Page -- "HTTP JSON /api/…<br/>long-poll /api/events" --> Server
  Server --> Bench --> Host
  Host -- "__host(json) → json" --> Engine --> Analysis
  Server --> FS
  Analysis --> FS
  style Engine fill:#2f5f63,color:#fff
```

The page applies every action locally first, with the same `store.js` the server runs, so a cursor move is instant.
It then sends the action to the server, and redraws only the tiles whose hash changed.

## 2. What "frontend only" means

The user asked for the application to be entirely frontend. Decision **D12** makes that a rule: the product is the
output of `vite build`, served by any static host. Nothing runs on a server the project operates. WebAssembly counts
as frontend, because it is a file the browser downloads and executes. Each part of the original maps to a
replacement:

| The original needs | The port uses |
|---|---|
| A server process that owns state and runs scripts | A module Web Worker, so long analyses do not block the page |
| A filesystem for workspaces, history, inputs | A virtual file system: the bundled demos and fixtures, OPFS later, files the user drops |
| Native libraries (LIEF, Capstone, z3, pycparser) | Rust crates compiled to wasm32, or TypeScript |
| QuickJS as the sandbox for untrusted scripts | QuickJS compiled to WebAssembly, with the same memory limit and no ambient capabilities |

The sandbox matters more in the browser than it did on the server. Workspaces are shared files, and an agent writes
code. Script code that ran as page JavaScript could reach `fetch`, the page's storage and an API key.

The design work turned up one hole of exactly this kind. The original compiles a slice's reducer from its source text
with `new Function`, after a purity check that inspects only identifiers. The reducer
`(s, a) => s.constructor.constructor('return this')()` passes that check and reaches the global object. The original
ran reducers in a QuickJS context on the server, where this reached nothing. Decision **D11** keeps them in QuickJS in
the worker for the same reason.

The user then asked whether the dynamic features of the original need a backend after all. Several of them start
native processes:
- live debugging under gdb or lldb;
- the vendor engine run as an oracle;
- printing;
- installing and signing a patched binary.

A browser cannot start processes. Decision **D15** adds an optional **local runner**. It is a native helper on the
user's machine that does only process work. It is paired with a token, checks the page's `Origin` header (any web page
can reach localhost), and runs only what its configuration allows. The application must work fully without it. The
runner is designed, not built.

## 3. The architecture of the port

### 3.1 Keep the seams

The original already has two narrow interfaces: about 25 JSON routes between page and server, and the door between
scripts and engine. The port keeps both and replaces what lies behind them.

```mermaid
flowchart TB
  subgraph Main["Main thread"]
    UI["React page (web/src/ui)<br/>Redux Toolkit + RTK Query (web/src/app)"]
    Legacy["original widgets behind a bridge (web/src/legacy)"]
    Client["client.ts: request(method, path, body)"]
  end
  subgraph Worker["Bench worker (module Web Worker)"]
    Router["router.ts: the original's routes"]
    App["app.ts: server.py App<br/>workspaces, revisions, events, history, eval"]
    Runner["runner.ts: bench.py Runner<br/>run, build, refresh, tile hashes"]
    Host["host.ts: the door, synchronous"]
    QJS["QuickJS-WASM (release-sync)<br/>prelude.js ninq.js ui.js fmt*.js, unchanged"]
    Engine["engine.ts: plans, memo, evidence,<br/>rows.* value.* ops; ops_ui.ts, elf.ts"]
    Rust["rewb_wasm.wasm (Rust, C ABI)<br/>lzma/xz/bz2, ELF sections and bytes"]
    VFS["vfs.ts: bundle.pack mounted at /ninq-state"]
    Golden[("golden/ws/*.json<br/>recordings of the original")]
  end
  UI --> Client
  Client -- "postMessage {id, method, path, body}" --> Router
  Router --> App --> Runner --> Host
  Host <-- "__host(json) → json" --> QJS
  Host --> Engine --> Rust
  Engine --> VFS
  App -. "NotPorted: replay" .-> Golden
  style Rust fill:#7a4b1f,color:#fff
  style QJS fill:#2f5f63,color:#fff
```

The page side of the route seam is twenty lines. A request becomes a message with an id; a response settles the
matching promise; events are pushed rather than long-polled:

```ts
request(method, path, body) {
  const [p, q] = path.split('?')
  const query = Object.fromEntries(new URLSearchParams(q || ''))
  return new Promise((resolve, reject) => {
    const id = next++
    pending.set(id, { resolve, reject })
    worker.postMessage({ id, method, path: p, query, body })
  })
}
```

The worker's `router.ts` is a line-for-line port of `server.py: Handler.api`. It has one branch per route, and each
answers with the JSON the Python server sent. The tests of the original therefore keep their meaning: a route
answered differently is a conformance failure, not a design change.

![The History menu after a person changed the DSP bench's parameters](_assets/rewb-history-menu.png)

*Figure 5. The `dsp` bench after a person changed its parameters in the page: the name typed as "Matinee", and the
preset slider moved from 7 to 12 with the arrow key. Each change is a `params/set` action in the History menu, and
each step can be restored. After the last change only `rename` was built again, because it is the one builder that
read `params.preset`; its tab now reads "Rename preset 12 to …". Dispatch, history and restore all go through the
routes of Section 3.1.*

### 3.2 QuickJS in WebAssembly, synchronously

`quickjs-emscripten` ships several builds of QuickJS. The worker uses only the **release-sync** variant: no asyncify,
no debug build. The door must answer synchronously, and the asyncify variant exists to let host functions be async at
a cost in size and speed. Once the module is loaded, every context and every door call is synchronous.

One limit had to be measured rather than copied. The original gave QuickJS an 8 MiB stack. In the browser, QuickJS's
interpreter frames are WebAssembly frames on V8's native stack, which is about 1 MB in a worker. The comment in
`qjs.ts` records the measurement:

```ts
/** … V8's native stack (about 1 MB in a worker or in Node) overflows at roughly 2,600 nested script calls;
 *  past that V8 throws RangeError inside the WebAssembly module and the QuickJS runtime is left broken.
 *  256 KiB makes QuickJS refuse first, at about 1,250 nested calls (measured 2026-12-05, quickjs-emscripten 0.32).
 *  A limit above the real stack is worse than none: 8 MiB makes every call fail at once. */
export const STACK = 256 * 1024
```

### 3.3 The engine in TypeScript, the analysis in Rust

Decision **D3** splits the original's engine. The plan evaluator and the generic ops (`rows.*`, `value.*`, `doc.*`)
are TypeScript. Analysis ops are thin TypeScript wrappers over Rust functions, which return JSON plus integer
*handles* to objects that stay in Rust.

The reason is re-entrancy. A *live lambda* is a real JavaScript function that the engine calls back while evaluating
a plan. That function may itself ask the engine a question through the door, which starts a nested plan on the same
engine. If the engine were Rust, the call chain would be Rust → JavaScript → door → Rust while the outer Rust call
still holds mutable state. With the engine in TypeScript, all nesting happens in TypeScript, and Rust functions never
call out.

The Rust crate (`rust/rewb-wasm`, 487 lines) is a plain wasm32 module with a C ABI and no wasm-bindgen; the machine
had the `wasm32-unknown-unknown` target but no wasm-bindgen CLI. The protocol is small:
1. The worker copies the input bytes in with `rewb_alloc`.
2. It calls a function, which returns a status code.
3. It reads the answer, or an error message, from one output buffer.

```ts
function call(data: Uint8Array, f: (x: Exports, ptr: number, len: number) => number): [number, Uint8Array] {
  const x = exports()
  const ptr = x.rewb_alloc(data.length)
  try {
    new Uint8Array(x.memory.buffer, ptr, data.length).set(data)
    const rc = f(x, ptr, data.length)
    return [rc, new Uint8Array(x.memory.buffer, x.rewb_out_ptr(), x.rewb_out_len()).slice()]
  } finally {
    x.rewb_free(ptr, data.length)
  }
}
```

Open ELF files live in a Rust-side table, and a handle is an index plus one. The worker refuses a module whose
version string differs from the one it expects, so a stale `.wasm` fails loudly. The module is committed (194 kB,
67 kB gzipped), so the web build needs no Rust toolchain. `rust/build.sh` rebuilds it, and every cell that touched
Rust had to show that the rebuild reproduces the committed bytes.

Today the crate holds:
- **lzma, xz and bz2.** The browser has no JavaScript implementation that matches CPython byte for byte. Encoding
  `.xz` is left out, because liblzma's exact bytes cannot be reproduced. The codecs are tested against 38 vectors
  recorded from CPython.
- **ELF sections and bytes,** on the `object` crate with `default-features = false`. The full feature set pulls in a
  decompressor the offline registry lacked.

An early feasibility probe had parsed `demo:proto` with `object` and disassembled it with `iced-x86`. The module was
427 kB; instantiation took 2.9 ms and the analysis 18.6 ms, and the listing matched `objdump -d`. That probe is the
basis for planning disassembly and lifting in Rust (phases P2 and P3).

### 3.4 Replay: a bench that cannot be computed yet

Decision **D13** requires every preset to open in the first release, so a bench must open even when its ops are not
ported. An op the worker lacks throws `NotPorted`. The runner collects the missing ops, and the App replaces the
runner with a `ReplayRunner` built from the bench's recording. It does so only if the script is the one that was
recorded:

```ts
private async fallback(name: string, source: string, r: Runner): Promise<Runner | null> {
  const missing = new Set([...r.missing, ...(r.host?.engine.missing ?? [])])
  if (!missing.size) return null
  const g = await this.golden(name)
  if (!g?.full || body(g.full.script) !== body(source)) return null    // an edited script is not the recording
  r.dispose()
  const rr = new ReplayRunner(this, name, g.full, [...missing].sort())
  this.runners.set(name, rr)
  this.replays.set(name, [...missing].sort())
  return rr
}
```

A replayed bench shows a banner naming its missing ops, so the page always says which answers were computed and
which were recorded. Everything after a run is real even on a replayed bench: reducers, history, undo and redo, paged
queries and events. A *forced* run, after the script or state changes, tries live computation first. A bench therefore
leaves replay as soon as its last missing op is ported.

![The presets dialog, over a replayed bench](_assets/rewb-presets-dialog.png)

*Figure 6. The New dialog lists the 40 presets by group; "Start here" and "Reading code" are visible. Behind it,
`first-bench` is open with its Replay banner: its tiles need `bin.fns`, `fn.callees`, `fn.callers`, `fn.context` and
`fn.il`.*

A file of the recording machine, such as `/usr/bin/ls`, also causes replay. The browser has no copy of it, so the read
throws `NotPorted('file:/usr/bin/ls')` and the bench is replayed for that reason.

## 4. Conformance: the original is the specification

### 4.1 Golden recordings

`tools/golden/record.py` runs the original's `server.App` in-process, with the configuration of
`ninq ui --toy --seed all`. For each of the 40 presets it writes `golden/ws/<name>.json`, which holds:
- the full run;
- what the server would send the page (`wire`);
- the bench's documentation, blame and history.

`tools/golden/prepare.sh` does everything from a fresh clone. It builds the demo binaries and a toy driver from C
sources, makes the packet captures without root, and records. It syncs the Python environment with
`uv sync --frozen`, because a plain sync rewrites the imported `uv.lock`, and `imports/` is read-only.

The recordings are run-specific in known ways, and the tests handle each one explicitly:
- **Run times.** Fields such as `ms` are dropped.
- **The state folder.** The recorder wrote it as `<state>`; the worker's is `/ninq-state`.
- **Check times.** A `ui.check()` verdict carries how long the check took. That is 0 unless the machine is busy, in
  the original as well.

### 4.2 Tile hashes and Python's JSON

The page redraws a tile only when its hash changes. The hash is the first 16 hex digits of the SHA-1 of
`json.dumps([kind, opts, value, error, context, evidence], sort_keys=True)`, as Python formats it. A port that is
merely "equivalent" fails this comparison. `pyjson.ts` therefore reproduces Python's formatting exactly: separators,
`\uXXXX` escapes for non-ASCII characters, and `repr()` of floats.

Floats turned out to be the hard part. JSON text does not tell an int from a float, so the original's values that came
from JavaScript were ints when integral. But the original's own ops return Python floats. `ops_ui.py: entropy`
returns `round(x, 3)`, which is `0.0` for an empty `.bss` and `3.0` for some sections; for a section of one repeated
byte it is `-0.0`, because the sum is negated. JavaScript writes all three as integers. The hash of a tile holding
entropy `0.0` is `747af4aa4c2bf885`; with `0` it is `5f555e1a705ba116`.

The fix marks such values:

```ts
/** A number the original has as a Python float … Ops that return a float return this; `dumps` writes it as
 *  repr() does. Tiles hold plain numbers: `Runner.evaluate` hashes first, then `plainNumbers()` takes it out. */
export class PyFloat {
  constructor(public value: number) { Object.freeze(this) }
  toJSON() { return this.value }       // the door (QuickJS) and the page see a number
  valueOf() { return this.value }      // comparisons, sorting and arithmetic behave
}
```

The marker must be removed after hashing. Two other parts of the system turn a `Number` object into `{}` or treat it
as unequal to its value: the door's serialization of big numbers, and vitest's deep equality.

The same exactness reached other places:
- Entropy adds the byte counts in the order bytes first appear, because Python's `Counter` keeps that order and a
  float sum depends on its order.
- Rounding is half-to-even, as Python's `round` is.

### 4.3 What the tests check

`pnpm test` runs 220 tests in about 15 seconds:
- **`wire.test.ts`:** `wire()` for every recording.
- **`live.test.ts`:** the 9 presets computed from source, tile by tile, hashes included. The test also asserts that
  exactly these 9 are live. The other 31 open from their recordings, and each one's reason is stated.
- **`eval.test.ts` and `ws.test.ts`:** answers recorded from the original for `eval()`, `workspace.*` and
  `POST /state`.
- **`engine-sections.test.ts`:** ELF sections and bytes against `golden/engine-sections.json`.
- **Dispatch, undo, redo, restore, blame, paged queries,** and the cache helpers.

The test suites the experiments produced are not in the main suite, because the agents must not see them. They live
in the ticket and are run with an environment variable that names the oracle. The round-2 hidden suite passes 47/47
on the branch.

![ELF sections of demo:proto computed in the browser by the Rust module](_assets/rewb-elf-sections-live.png)

*Figure 7. A new workspace in the production build, run with `vite preview`. `bin('demo:proto').sections()` is
computed by the Rust ELF reader in the worker, with entropy rounded as Python rounds it. The second tile is
`.where(s => s.name === '.text').first()`, a recorded lambda evaluated by the TypeScript engine. Neither tile is
replayed.*

### 4.4 What the live presets look like

The nine presets computed from source are the ones whose questions `ninq/fmt` answers in JavaScript, without engine
ops. They decode files, captures and memory images. Four of them follow, as the port draws them. Each one's tiles
equal the original's, hashes included.

![A format nobody described: hex view, the grammar so far, candidate counts and sizes](_assets/rewb-unknown-format.png)

*Figure 8. `unknown`, "A format nobody described (yet)". A terminfo file is shown in the hex view. Selecting bytes and
defining them grows a grammar ("The grammar so far"), and a table proposes which numbers could be counts or sizes: the
`u16.le` 61 at 0x2 is the size of the NUL-terminated block after the 12-byte header. One row of the grammar tree is
drawn over its hex column. The tree widget is the original's, and whether the original page draws it the same way is
not checked yet.*

![A memory image in Intel HEX: records, memory map, bytes, strings](_assets/rewb-firmware-intel-hex.png)

*Figure 9. `firmware`, a memory image in Intel HEX. The records are decoded into a memory map: three regions, with
the code at 0x1090–0x149b. The bench also shows the bytes at the address chosen in the controls, and the strings in
the image, with an entropy view in a second tab.*

![An Epson print job decoded command by command](_assets/rewb-escpr-print-job.png)

*Figure 10. `escpr`, an Epson ESC/P-R print job decoded command by command with a `ninq/fmt` grammar: the command list,
the structure, the bytes, and documentation generated from the grammar itself. The "undefined TI" in the settings
table is in the original's recording too. The port reproduces the original, flaws included.*

![Packet capture: sequence diagram, packet table, sizes over time, Sankey of bytes](_assets/rewb-traffic.png)

*Figure 11. `traffic`, a packet capture of loopback HTTP traffic. It is drawn as a sequence diagram between
endpoints, a packet table, packet sizes over time, and a Sankey diagram of bytes from sender through protocol to
receiver.*

## 5. Testing the port with low-cost agents

### 5.1 Why agents, and what was measured

A port of this size is done in phases, by people or agents who read the design guide and then change one part. Two
questions decide whether that works. Does the guide let a newcomer find what they need? Does the conformance method
catch what a newcomer gets wrong? The project tested both with low-cost agents, following two playbooks in the vault:
[[PLAYBOOK - Comparing Coding-Agent Configurations on the Same Design-and-Implement Tasks]] and
[[pi-coding-subagents-handbook]]. The playbooks call this kind of experiment *cosplay*: an agent plays a newcomer
working on the repository.

A **cell** is one agent run with a fixed configuration. The configuration has three parts:
- **Harness and model:** Pi 1.8, with DeepSeek 4.1 Flash through LunaRoute, at thinking `low` or `high`.
- **Brief:** a common orientation, a task, and the playbook's standard policy appended to the system prompt.
- **Base:** a commit, with the cell in its own git worktree and branch.

Cells get letters by a seeded shuffle. The key that maps letters to configurations stays with the coordinator until
scoring is done.

Each piece of work was judged in two independent ways:
- **Hidden acceptance.** A suite recorded from the original on a fresh copy of the state, which no cell could see,
  copied into the cell's tree only for the run.
- **Blind judgement.** A Claude subagent judged a pack in which the cell letters, branch names and file names were
  scrubbed. It wrote its rubric before reading anything.

After each round, a script extracted the commands and reads from every Pi session. It searched them for paths of other
worktrees, of the coordinator's folder, or of commands that enumerate refs, to check that no cell looked at another's
work.

### 5.2 Round 1: answering questions, and porting `eval()`

Four cells, two tasks, base `022a2a6`:
- **Q (orientation):** ten questions an intern would ask, each answered with `path:line` evidence, plus a list of
  what cost time.
- **E (execution):** port `eval()`, the route that runs a snippet of code in a workspace's context. A 15-case hidden
  suite was recorded from the Python `server.App`.

| Cell | Task | Thinking | Minutes | Outcome |
|---|---|---|---:|---|
| A | Q | high | 4.4 | 9.0 / 10 by the coordinator, 8.5 by the blind judge; 5 of 67 citations invalid |
| B | E | high | 6.4 | hidden 15/15, 18 own tests; merged |
| C | Q | low | 3.9 | 9.5 / 10, 9.5 by the judge; 0 of 51 citations invalid |
| D | E | low | 7.7 | hidden 15/15, 13 own tests |

Both ports were faithful to `bench.py` line by line. The blind judge then found a bug that the hidden suite could not
see.
- An eval snippet that needs an op the worker lacks left that op in the host's `engine.missing`.
- The next forced run of the bench then saw a missing op and switched a live bench to its recording.

The fix saves and restores the missing sets around the eval:

```ts
eval(source, code, memory = null) {
  const missing = new Set(this.missing), engineMissing = new Set(this.host?.engine.missing ?? [])
  try { return this.evalNow(source, code, memory) } finally {
    this.missing = missing
    if (this.host) this.host.engine.missing = engineMissing
  }
}
```

The friction lists from the Q cells changed the guide where they found it wrong. They also showed a limit of
self-checks: cell A's citation checker confirmed that each cited line existed, not that it showed the claim.

### 5.3 Round 2: tasks whose answer is not in the brief

Round 1's tasks were nearly answered by the brief. Round 2 asked for work the brief did not describe, under the
playbook's full protocol:

```mermaid
sequenceDiagram
  participant Co as Coordinator
  participant C as 8 cells (Pi)
  participant J as Blind judge
  participant R as Blind reviewer
  Co->>C: Turn 1: design note (≤ 800 words), diary, commit
  C-->>Co: design notes
  Co->>J: scrubbed pack (rubric written first)
  Co->>R: scrubbed pack (protocol written first)
  J-->>Co: scores
  R-->>Co: one review per design, each claim checked against the original
  Co->>C: Turn 2: its own review only; revise, implement, test, commit
  C-->>Co: implementations
  Co->>Co: gates (tsc, suite, Rust) and hidden suite
  Co->>C: Turn 3: its own result; explain it, list what is fragile, change no code
```

Two tasks, four cells each, base `e678a11`:
- **S (sections).** ELF parsing in Rust, plus the ops `bin.open`, `bin.sections`, `bin.bytes`, `rows.where/first/map`
  and `value.prop/eq/gt` in the worker. The hidden suite holds 11 workspaces; every tile must equal the original's,
  hash included.
- **W (`workspace.*`).** A script running inside `eval()` may read and change its own workspace: write the script,
  add a tile, dispatch actions, run it, undo. W also covers `POST /state`. The hidden suite holds 30 eval snippets and
  6 state bodies. It compares the answer and also what each one leaves behind: the script, the state and the history.

| Cell | Task | Thinking | Design score /25 | Own suite | Hidden suite |
|---|---|---|---:|---:|---:|
| F | S | high | 22 | 214 | 11/11 |
| H | S | low | 22 | 198 | 11/11 |
| A | S | high | 20 | 202 | 11/11 |
| B | S | low | 20 | 184 | 11/11 |
| D | W | low | **23** | 178 | 36/36 |
| E | W | low | 22 | 243 | 36/36 |
| C | W | high | 22 | 175 | 36/36 |
| G | W | high | 19 | 236 | 36/36 |

Every cell finished with a clean type check, and every S cell with a committed `.wasm` that its rebuild reproduced.

The designs differed on one trap per task, and the reviews named each one.
- **S: the float trap of Section 4.2.**
  - Cell F found it in a probe while designing; H and B missed it.
  - A and F planned a `Number` subclass. The review showed it would be serialized as `{}`, so the marker had to be
    removed after hashing.
- **W: the synchronous door.** A snippet's call to `workspace.run()` arrives through the door, synchronously, while
  the worker's App methods are async.
  - The tempting implementation re-enters the bench's own runner. That disposes the QuickJS context that is running
    the snippet. The reviewer reproduced it as `QuickJSUseAfterFree: Lifetime not alive`.
  - No design saw a second point: the original's `workspace.run()` empties the eval's logs, changed list and evidence
    (`Runner.reset`).

Each cell fixed the trap its review named, and every cell then passed acceptance. Low thinking did as well as high at
every stage. In W both low-thinking cells scored above both high-thinking cells at design time. The review absorbed
the difference in difficulty that the design scores had shown.

The harness itself needed two corrections, and the order in which they were made matters.
- **Before scoring.** The hidden suite serialized the port's values with `JSON.stringify`, which writes `-0` as `0`,
  while the oracle kept `-0`. Every port would have failed one libtlv case. A reviewer's remark found it, and it was
  fixed before any cell was scored.
- **After scoring.** All four W cells failed the same two cases, on the hash of a `bytes` tile alone. That tile names
  a fixture path under the state folder, and the original hashed it with its own temporary path, which no port can
  reproduce.
  - The fix hashes the recorded tile again with the worker's path, as `live.test.ts` already did.
  - The correction is disclosed in the results, and the version before it is kept.

The first parallel gate run also failed 4–10 tests per cell. Those were vitest's 5-second timeouts under the load of
eight suites at once; run one at a time, every suite passed.

The best-designed implementation of each task was merged: F for S, D for W. Every cell had passed acceptance, so the
blind design score was the least biased way to choose. After the merges the branch passes the type check, 220/220
tests and the hidden suite 47/47.

### 5.4 The user track: agents as users

Porting tests cannot show whether the bench is usable. A third experiment gave four cells a user's tasks instead of a
porting task, on a branch with one added fixture.

**Task T (a format nobody has described).** Every format in the repository is documented somewhere; the `.dwx`
grammar, for example, ships with the libraries. So a script invented one, `logger-dump.bin`, and kept its truth. It
is a data logger's dump with:
- a 32-byte header protected by `crc16/ccitt-false`;
- a channel table;
- 144 records of 10 bytes (status, four 16-bit values, a `sum8`);
- a name table and a trailer.

Two faults are planted: records 40–42 are flagged faulty, and one bit of record 97 is flipped after its checksum was
computed. The cells had to describe the format and its anomalies, using the workbench headless, and deliver a
workspace that decodes it.

**Task P (the page).** The cells drove the page through a headless browser, using Playwright's MCP server through
Pi's MCP adapter. They answered questions that need the page:
- the bytes of a rename message on the wire;
- the checksum algorithm;
- the number of messages;
- the structure of a PNG, through a workspace they wrote in the page's editor.

| Cell | Task | Thinking | Minutes | Answers | Blind judge: items valid/invalid, usefulness |
|---|---|---|---:|---|---|
| A | T | high | 33 | 7/7 | 8/1, 21 |
| B | T | low | 14 | header and temperatures right; record layout wrong | 6/2, 9 |
| C | P | low | 28 | all right | 8/0, 17 |
| D | P | high | 25 | all right | 13/0, 26 |

The one difference between thinking levels in all three experiments appeared here.
- **A** found the three faulty records and named the damaged byte of record 97.
- **B** read the records with the wrong alignment. It decoded a "status" byte that is really the high byte of a wind
  value, and from that concluded that the format has no fault flag. Its checksum rule held on this file only because
  that byte is always zero.

The judge's scores for B are low for the same reason: two of its items blame the file for B's own misreading.

![A workspace written in the page by an agent: the chunks of logo.png, each CRC checked by the grammar](_assets/rewb-logo-chunks-written-by-an-agent.png)

*Figure 12. Cell C's workspace, written in the page's Script drawer. It decodes `logo.png` with the `ninq/fmt` PNG
grammar: 48×48, color type 6, one IDAT chunk, every CRC right. The same workspace run in the Python original gives
identical tiles, hashes included.*

The fidelity check ran every delivered workspace in the original and in the port. All four were identical. The port
therefore matches the original on scripts that users wrote, not only on the presets it was tested with.

The users' findings, each checked against the code or against the original:

| Finding | Where it comes from |
|---|---|
| The Script drawer keeps showing the last run's script after actions change it, until Run or Save | the port (`ScriptPanel.tsx:9` reads the cached run) |
| Starting a producer hangs at "starting · 0 items" with no message | the port: producers are not ported, and nothing says so |
| A refused read advises `--allow-read`, a flag of the Python server | the port's virtual file system |
| Workspaces are lost on reload | the port: OPFS persistence is not built |
| A group's other tabs cannot be seen when its tab strip overflows | the original's `app.css`, imported unchanged |
| `explore.checksum` answers `[]` when one sample out of 144 fails, with no sign of a near miss | the original's library |
| Errors such as "not a function" for `.of(fn)`, or an unknown field without a suggestion | the original: it gives the same messages |
| "A negative `at` looks at the wrong bytes" | a documentation gap: a negative `at` names the checksum's last byte |

![A producer that never starts, found by an agent using the page](_assets/rewb-producer-stuck-found-by-an-agent.png)

*Figure 13. Cell D's screenshot of the `state` bench, with the Agent drawer cropped off. After "Start Read
contrast-test.escpr", the producer stays at "starting · 0 items" and its log is empty. Producers are not ported yet,
and the page does not say so.*

Several of these cannot be seen by any conformance test. A test compares the port with the original; it cannot notice
that a drawer shows stale text, that a button hangs without saying why, or that the original itself is hard to use.

One cell caused an incident that matters for future experiments. User cell A ended its run with `pkill -f "vite"`.
That killed:
- every process whose command line contains "vite": the coordinator's dev servers and a running scoring loop;
- A's own Pi process, whose prompt contains the ticket path `…standalone-vite-…`.

A had committed its work first, so nothing was lost. The isolation checks look at what a cell *reads*; they cannot
see what it *kills*. Briefs need a rule about processes: stop only what you started, by its PID. The coordinator made
the same class of mistake later. Its browser check of the build reached the judge's dev server, which held the port it
asked for, and it then closed the browser the judge was using. The judge discarded the affected observations and
redid them.

### 5.5 What the experiments showed

- **Review is where most of the value came from.** Every load-bearing review item was checked against the original
  before it was sent. In each report read in full, the cell named its review item as the one that changed the
  implementation in a way the hidden suite would otherwise have failed.
- **Thinking level did not decide outcomes on porting tasks.** Low thinking matched high at design, implementation
  and acceptance. The one task where it lost was open-ended analysis with no oracle in reach: a wrong early reading
  of a byte layout led to conclusions built on it.
- **Diaries were written at the end when the task was a document,** in the last 15–40% of the turn. When a task had
  many steps, three of four user cells started their diaries in the first minute.
- **Agents used comments and presets, not the guide.** No W cell read the design guide; the users read the
  libraries' comments and the presets. A newcomer's documentation therefore has to be at the point of use as well as
  in the guide.
- **Users find a different class of bug from conformance tests.** Port-against-original tests cannot see usability
  problems, nor problems the port inherits unchanged.

## 6. What is merged, and what remains

The branch `rewb-001/standalone-port` is under review as
[PR #1](https://github.com/wesen/re-workbench/pull/1) on a public repository. Its size:
- the worker: 3,526 lines of TypeScript in 21 files;
- the page and its state: about 1,030 lines;
- the Rust crate: 487 lines;
- tests: 755 lines in 9 files, against 40 golden recordings.

The production build serves:
- the QuickJS module, 503 kB (236 kB gzipped);
- the Rust module, 194 kB;
- the bundled demos and fixtures, 296 kB.

| Area | State |
|---|---|
| Page, worker server, history, undo/redo/restore, paged queries, events | done, tested against recordings |
| QuickJS host and the `ninq/fmt` libraries | done; 9 presets computed from source, identical to the original |
| `eval()`, `workspace.*` / `workspaces.*`, `POST /state` | done (round 1, cell B; round 2, cell D) |
| Codecs, ELF sections and bytes, row and value ops | done (P1; round 2, cell F) |
| The agent drawer | closed by default; the agent itself is phase 5 |
| OPFS persistence, producers | next (P1) |
| Loader for Mach-O, disassembly, whole-binary questions | P2 |
| Lifting and flow (the largest part of the original's analysis) | P3 |
| Types, proofs, projects; agent; packaging | P4–P6 |
| Local runner (D15) | designed, not built |

## 7. Lessons for porting work of this kind

- **Port behind the interfaces the program already has.** The route vocabulary and the door existed before the port.
  Keeping them let over 6,000 lines of the original's JavaScript run unchanged, and kept every recorded answer
  meaningful as a test.
- **Record the original; do not re-derive expectations.** Hand-written expectations encode the porter's
  understanding. Recordings encode the original's behavior, including details nobody would have written down, such
  as float formatting and the order of a sum.
- **Hash equality is a strict and useful test.** Any difference in a value, its type or its formatting shows up. It
  also exposes what is specific to one run, such as temporary paths and timings, and each such field has to be
  handled with a stated reason.
- **Give an unported feature an explicit, visible fallback.** Replay with a banner kept every preset usable from the
  first day, and made the remaining work countable.
- **Measure the platform's limits.** The original's stack limit was wrong for WebAssembly in a worker by a factor of
  32, and the only way to see that was a probe.
- **Disclose harness corrections and when they were made.** A correction made after seeing results is valid only if
  it is justified independently of them, and is recorded with the version it replaced.
- **Shared machine state needs rules.** Agents in separate worktrees still share processes, ports and the browser.

## 8. Open questions and next steps

- **Codex's review of PR #1.** In particular the `workspace.*` code that cell D's report itself calls fragile.
  - `runForEval` does not hand the fresh runner's context back, so the next change queues a refresh.
  - `runMainNow` cannot fetch a recording.
- **The page fixes the users found.** The stale Script drawer; a message when a producer cannot start; overflowing
  tab strips; read refusals that make sense in a browser.
- **OPFS persistence and producers, which finish phase P1.** Then the loader and disassembly in Rust (P2), starting
  from the feasibility probe's `object` and `iced-x86`. The arm64 decoder is still undecided.
- **The local runner's protocol:** pairing, the `Origin` check and op routing (D15).
- **Further experiments.** Another round could hand a cell a whole phase-P2 op family with its own recordings. It
  should add the process rule to the briefs, and could test whether a review of the implementation, rather than of
  the design, catches what the hidden suite misses.

## 9. Important project files

| What | Where |
|---|---|
| Repository | `/home/manuel/code/wesen/2026-12-05--re-workbench` (https://github.com/wesen/re-workbench) |
| The original, read-only | `imports/epson-driver-2026-12-05/` (`tools/ninqlib/server.py`, `bench.py`, `host.py`, `js/`) |
| Worker | `web/src/worker/` (`router.ts`, `app.ts`, `runner.ts`, `host.ts`, `qjs.ts`, `engine.ts`, `ops_ui.ts`, `elf.ts`, `pyjson.ts`, `rewb.ts`, `vfs.ts`) |
| Page | `web/src/ui/`, `web/src/app/`, `web/src/legacy/` |
| Rust | `rust/rewb-wasm/src/{lib.rs,elf.rs}`, `rust/build.sh` |
| Recordings and recorder | `golden/`, `tools/golden/{prepare.sh,record.py}` |
| Tests | `web/src/test/` (`live.test.ts`, `wire.test.ts`, `eval.test.ts`, `ws.test.ts`, `engine-sections.test.ts`) |
| Ticket | `ttmp/2026/12/05/REWB-001--standalone-vite-rust-wasm-reverse-engineering-workbench-port-of-ninq-bench/` |
| Design guide (decisions D1–D15, phases) | ticket `design-doc/01-intern-guide-…md` |
| Experiment write-ups | ticket `reference/01-cosplay-round-1-…md`, `reference/02-cosplay-round-2-and-the-user-track-results.md` |
| Experiment material (prompts, oracles, hidden suites, verdicts) | ticket `scripts/04-cosplay-r1/`, `scripts/07-cosplay-r2/`, `scripts/08-cosplay-u/` |
| Diaries | ticket `diary/` (coordinator: `01-investigation-diary.md`; each cell, judge and reviewer its own) |
| Agent rules | `AGENTS.md` |
