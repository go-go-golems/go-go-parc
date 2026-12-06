---
title: "re-workbench, part 2: persistence, producers, an agent and a local runner — what a static site cannot do, and how each came back"
aliases:
  - re-workbench report part 2
  - REWB-002 to REWB-007 report
tags: [project, reverse-engineering, webassembly, quickjs, opfs, claude-api, go, gdb]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--re-workbench
github: https://github.com/wesen/re-workbench
pull_request: https://github.com/wesen/re-workbench/pull/2
tickets: [REWB-002, REWB-003, REWB-004, REWB-005, REWB-006, REWB-007]
branch: rewb-007/runner
source_revision: 264d6f7
previous: "[[PROJECT REPORT - re-workbench - Porting a Reverse-Engineering Workbench to the Browser and Testing the Port with Low-Cost Agents - A Technical Deep Dive]]"
---

# re-workbench, part 2: persistence, producers, an agent and a local runner

The first part of this report ([[PROJECT REPORT - re-workbench - Porting a Reverse-Engineering Workbench to the Browser and Testing the Port with Low-Cost Agents - A Technical Deep Dive]])
described how the ninq bench, a reverse-engineering workbench made of a Python server, embedded QuickJS and a
browser page, was ported to a static web application. In the port, a Web Worker does the server's work, QuickJS compiled to
WebAssembly runs the scripts, and Rust compiled to WebAssembly does the binary analysis. Every test compares the port
against recordings of the original. At the end of that day the port opened every preset, but several things the
original does were either replayed from recordings or missing altogether.

This part covers the work that followed, one ticket per item. Four items each remove one thing a static site could
not do: keep files across a reload, run work that lasts longer than a request, call a model over the network, and
start native programs. A fifth moves the largest piece of the original's analysis, disassembly, lifting and data
flow, into Rust. Each of them meets the same constraint, which this report names early and returns to throughout:
the script's door into the engine is synchronous.

> [!summary]
> - **One constraint shapes the whole port.** A script calls the engine through a synchronous function, so nothing
>   inside a script call can wait for a promise. Producers dispatch nested instead of awaiting. The agent's evals
>   queue on the worker's request chain. The local runner is reached with synchronous XMLHttpRequests, and it
>   computes file hashes itself because the browser's SHA-256 is asynchronous.
> - **Four features came back without a server.**
>   - Persistence uses the origin-private file system, with a Web Lock to decide which tab writes.
>   - Producers run as jobs in the worker, with a time limit from QuickJS's interrupt handler.
>   - The agent calls the Messages API from the worker through the official SDK.
>   - Debugging runs under gdb in an optional Go program on the person's machine, paired by a token.
> - **The code analysis is exact because the order is.** The original's listings depend on the order in which its
>   process first made each expression. The Rust port makes them in the same order, and all 1,731 recorded answers
>   of the twelve bundled programs match; twelve more presets compute in the browser.
> - **Each feature is tested against the original where the original can be recorded.** The producer test compares
>   with a recorded run of the Python producer. The debugger test compares with the recorded stops of the original's
>   `e-debugger` preset, in Go against real gdb, in the worker through the real runner, and in a browser.

## 1. Where the first part left the port

The port keeps the two interfaces the original already had and replaces what sits behind them.

- **The page's routes.** The original's page talked to its server over HTTP routes (`GET ws/<name>`, `POST
  ws/<name>/state`, …). The port's page sends the same requests as messages to a dedicated Web Worker. In the worker,
  `router.ts` maps them onto an `App` object that does what `server.py`'s `App` did.
- **The door.** A workspace script reaches the engine through one function installed in its QuickJS context,
  `__host(json) → json`, which the first part calls the door. In the original, QuickJS was embedded in Python and the
  door was a Python method. In the port, QuickJS is a WebAssembly build that
  calls the door synchronously, and `BenchHost` (`web/src/worker/host.ts`) answers each request with a `do_*`
  handler.

```mermaid
flowchart LR
  subgraph Page["Page (React, RTK Query)"]
    UI[tiles, menus, sidebar]
  end
  subgraph Worker["Bench worker"]
    R[router.ts] --> A[App]
    A --> RN[Runner]
    RN --> Q["QuickJS (wasm)<br/>workspace script"]
    Q -- "__host(json) → json<br/>(synchronous)" --> H[BenchHost]
    H --> E[engine ops]
    E --> W["Rust crate (wasm)<br/>ELF, codecs"]
  end
  UI -- "request / answer<br/>(postMessage)" --> R
  A -- events --> UI
  A --> D[(OPFS)]
  A -. "fetch (agent)" .-> API[Messages API]
  H -. "sync XHR (debug)" .-> LR[local runner<br/>Go + gdb]
  style D fill:#d8efe0,stroke:#2f7d4a,color:#111
  style API fill:#e4ddf5,stroke:#5b45a0,color:#111
  style LR fill:#f6e3cf,stroke:#a0602a,color:#111
```

Two decisions from the first part frame this one. Decision **D12** says the application is frontend only: no backend,
no proxy, and no Python at run time. Decision **D15** amends it for one class of work. Running native programs
(gdb, the vendor's engine, printing) goes to an optional **local runner** on the person's machine, and the
application must work fully without it. The dashed arrows in the diagram are the two new connections this part adds:
the worker calls the model over the network, and the door calls the runner.

At the end of the first part, six things remained, and each became a ticket:

| Ticket | What was missing | Section |
|---|---|---|
| REWB-002 | review findings: the page did not follow the worker's events as the original's `poll()` did; five smaller defects | §3 |
| REWB-003 | nothing survived a reload | §4 |
| REWB-005 | feeds with a producer (a "Start" button) hung at `starting` | §5 |
| REWB-004 | disassembly, lifting and data flow were replayed | §6 |
| REWB-006 | the agent sidebar said "The agent arrives in phase 5" | §7 |
| REWB-007 | debugging, the vendor engine and printing were replayed | §8 |

## 2. The constraint: a synchronous door

A workspace script is ordinary JavaScript, but the answers it asks for are computed outside the script. When a
script asks for the result of a plan, or calls `d.continue()` on a debugger, the JavaScript library turns the call
into a JSON request such as `{"do": "report", "plan": {…}}` or `{"do": "debug", "id": 1, "what": "continue"}`, and
passes it to `__host`. QuickJS then waits for `__host` to return a string. The build of QuickJS the
port uses (`quickjs-emscripten`'s release-sync variant) has no way to suspend a script while the host awaits a
promise. The door must therefore answer with a value, computed synchronously, before the script can continue.

The worker adds a second rule. It handles the page's requests one at a time, on a promise chain, because the
`App`'s code assumes one change to a workspace at a time:

```ts
// web/src/worker/bench.worker.ts (abridged)
let chain: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const p = chain.then(fn)
  chain = p.then(() => undefined, () => undefined)   // a failed request does not stop the chain
  return p
}

self.onmessage = (e: MessageEvent<Request>) => {
  const r = e.data
  void serial(async () => {
    try { post({ id: r.id, ok: true, value: await route(app, r) }) }
    catch (err) { post({ id: r.id, ok: false, status: …, error: … }) }
  })
}
```

These two rules explain most of the design decisions in the rest of this report. The table lists where each one
appears; the sections explain them.

| Feature | What needs to wait | How it is done without waiting |
|---|---|---|
| Persistence (§4) | writing a file | the `App` writes synchronously into a queue; the queue performs the writes after the answer |
| Producers (§5) | a producer emits items while it runs | `emit` dispatches nested, inside the running job, instead of as a new request |
| Producers (§5) | stopping a producer that runs too long | QuickJS calls an interrupt handler periodically while a script runs; the handler checks a deadline |
| Agent (§7) | the model's reply | the model call is outside the chain; each eval is queued on it |
| Agent (§7) | the console's eval, which is itself a request | runs directly, because queuing it would wait for itself |
| Runner (§8) | gdb running the program to the next stop | a synchronous `XMLHttpRequest`, which a dedicated worker may make |
| Runner (§8) | the SHA-256 of a file to send | the runner computes it; the browser's `crypto.subtle.digest` returns a promise |

## 3. The page follows the worker (REWB-002)

A review of the first part by a second model (Codex) found two defects in how the page used the worker's answers and
events. Both came from the same simplification. The original page kept one workspace in memory and asked the server
for events in a loop (`app.js: poll()`). The port's page keeps one RTK Query cache entry per workspace, and had
quietly dropped some of `poll()`'s cases.

1. An answer to a dispatch was thrown away if the person had opened another workspace while it was in flight
   (an early return in `sendActions`).
2. An event that meant "the script runs again" did not make the page fetch the bench again, so the page showed
   tiles from before the change.

The fix moved `poll()`'s decisions into two pure functions in `web/src/app/events.ts`. `entryReaction(e, name, rev,
client)` says what one workspace's cache entry does with an event. `pageReaction(e)` says what the page as a whole
does. A cache listener and a page-level listener then act on what those functions return:

```ts
export function entryReaction(e: BenchEvent, name: string, rev: number, client: string): EntryReaction {
  if (e.name !== name) return NONE
  if (e.type === 'tiles') return { ...NONE, tiles: true }
  if (e.type === 'state') {
    if (e.client === client) return NONE                       // this page's own answer brings it
    const newer = e.rev === undefined || (e.rev as number) > rev
    return { tiles: true, state: newer, reload: newer && e.rerun === 'script', note: … }
  }
  if (e.type === 'script' && e.by !== 'person') return { ...NONE, reload: true }   // written by the agent or eval
  if (e.type === 'eval') return { ...NONE, reload: true }
  return NONE
}
```

Pure functions are easy to test as a table. The more useful tests drive the page's real Redux store, RTK Query and
thunks against an `App` in the same process, with the worker client replaced by a direct call to `route(app,
request)`. To check that these tests test the fixes, the old code was put back in a copy: three of the four store
tests then failed.

![The page after an eval changed a parameter: the controls show 6 and the note says "n is 6"](_assets/rewb2-page-follows-eval.png)

The same ticket carried five smaller fixes that a blind judge and the author's own screenshots had found. Two of them
changed `imports/`, the read-only copy of the original. That copy may change only in a commit that says why, and each
of those two changes has a patch for the original's maintainers in the ticket.

| Fix | What was wrong | What changed |
|---|---|---|
| relative paths | a script that read `ui/fixtures/formats/logo.png` was refused with "Use --allow-read …", a flag the browser cannot take | relative paths start in the bundle; a refusal names what the browser can read |
| hidden tabs | a tab group whose tabs did not fit gave no sign that some were out of view | a "⋯ N" button counts and lists them (`ResizeObserver` on the strip) |
| Script drawer | showed the script of the last run, not the `.state({…})` that an action such as moving a slider had just rewritten (the original does the same) | a new route `GET ws/<name>/script`, fetched while the drawer is open whenever the state's revision or the run changes |
| controls | a parameter changed by another client did not redraw the controls, because the tile's draw key left the parameters out | the key includes them; a redraw gives the input being typed in back its focus and selection |
| tree rows | a long value squeezed the row's offset, name and type to 8–10 pixels each (`* { min-width: 0 }` on an `inline-flex` row) | only the value may shrink, and it wraps |
| `explore.checksum` (in `imports/`) | a checksum that failed in one damaged sample out of 25 was not reported at all | when nothing matches every sample, combinations failing in at most `max(1, ⌊n/20⌋)` samples are listed as near misses |
| `agent.md` (in `imports/`) | the agent's guide did not describe what `decode()` returns | a section on the decode handle |

![The dock at 1280 pixels: the "⋯ 2" button lists the two tabs that do not fit](_assets/rewb2-hidden-tabs-menu.png)

The diagnosis also showed something about the original. Two of the page defects, the controls that did not redraw
and the overlapping rows, are in the original too, because the port draws with the original's widget code and
stylesheet. The fixes went into the port's bridge and stylesheet, not into `imports/`.

## 4. Persistence (REWB-003)

### 4.1 What the original keeps

The original's server keeps its state in a folder on disk:

```text
build/ninq-state/
  workspaces/<name>.js             one file per workspace; the script, with its state written into .state({…})
  workspaces/.history/<name>.jsonl one line per change: who, which actions, what changed (undo, blame, history)
  workspaces/.project.json         the slices shared by every workspace (project scope)
```

The port held all three in memory, and lost them on reload. The browser offers one storage area that behaves like a
file system: the **origin-private file system** (OPFS), a directory tree per origin that the page's scripts can read
and write but the person does not see in their file manager. In a dedicated worker, OPFS also offers
`createSyncAccessHandle()`, which reads and writes a file without promises once the handle is open.

### 4.2 Writing without waiting

The `App`'s code that changes a workspace is synchronous, because it runs inside door calls and dispatches. It
cannot await a write. The design therefore separates deciding to write from writing. The `App` calls
`disk.write(path, text)` and `disk.append(path, line)` synchronously; these only queue the operation. The OPFS disk
performs the queue in order after the current answer has been sent, and merges operations on the same file while they
wait:

```ts
// web/src/worker/disk.ts (OpfsDisk)
private queue(path: string, op: Op) {
  if (this.closed) return
  const ops = this.waiting.get(path)
  if (ops) {                                             // still waiting: merge
    if (op.kind === 'write') ops.splice(0, ops.length, op)          // a write replaces what waited before it
    else if (ops[ops.length - 1].kind === 'append') ops[ops.length - 1] = { kind: 'append', text: ops[ops.length - 1].text + op.text }
    else ops.push(op)
    return
  }
  this.waiting.set(path, [op])
  this.chain = this.chain.then(async () => {
    const todo = this.waiting.get(path)!
    this.waiting.delete(path)
    try { await this.perform(path, todo) } catch (e) { this.failure = `${path}: ${(e as Error)?.message ?? e}` }
  })
}
```

A failed write does not stop the queue. Its message is kept in `failure`, but nothing reads that field yet, so a write
that fails (a full quota, for example) goes unnoticed. Reporting it in the storage banner is an open task.

The merge matters for a slider. Dragging a slider dispatches many `params/set` actions in a row, and each rewrites
the workspace's script. Only the last script needs to reach the disk, and every history line needs to be appended.
Measured in the browser over five dispatches, the file held the new value 2–4 ms after the answer reached the page.

The same `Disk` interface has a `MemoryDisk` for tests, and the tests start one `App`, change things, and start a
second `App` on the same `MemoryDisk`. This is how a reload looks from the worker's side, because a reload starts a
new worker. Six tests cover scripts with their state, history and undo after a reload, project slices, the
order of loading (an edited preset on the disk is not overwritten by the preset; a damaged history line is skipped), a
tab without the lock, and starting over.

### 4.3 Two tabs

The original had one server, so it never faced this question. The port has one worker per tab, and each worker loads
the files into memory at start. Two tabs writing the same files would each overwrite the other's changes. In
addition, a sync access handle is exclusive per file, so the second tab's writes would fail.

The worker therefore asks for a Web Lock named `rewb-state` when it starts, and holds it for its whole life. The
request gives up after two seconds (`AbortSignal.timeout(2000)`). A worker that does not get the lock loads the files
but writes nothing (`ReadOnlyDisk`). The page shows a banner that says so, and "Start over" is refused in that tab
with a message that names the reason.

![A second tab: the banner says changes in this tab are not kept, and why](_assets/rewb2-second-tab-not-kept.png)

The ticket also added what a person needs once files persist: downloading a workspace's script, opening a script file
from disk as a new workspace, and starting over with the presets.

## 5. Producers (REWB-005)

### 5.1 What a producer is

A **feed** is a slice of a workspace's state that holds a list, such as a log. A **producer** is a function that fills
a feed over time. A script declares one with `ui.producer(feed, fn)`, and a button dispatches `feeds/start`. In the
original, the server started the producer on a Python thread. The producer called `emit(items)` as it went, each emit
became a `<feed>/push` action in the workspace's history, and the button showed a status: `starting`, `running`, then
`done`, `stopped` or `error: …`.

The `j-state` preset has one: its button reads a captured print job and emits one log line per command. To have
something to test against, a small recorder (`tools/golden/record_producer.py`) runs the original's `App` on that
preset, starts the feed, and waits for the status to end. The original emits 22 items, passes through the statuses
`starting`, `running`, `done`, and writes 25 history lines.

### 5.2 The port

Most of the plumbing already existed: a `produce` job kind, a set of stop requests, `feeds/start` enqueuing the job,
and `Runner.produce`. Two functions were missing, and the synchronous door decided their shape.

A producer runs inside a door call: QuickJS executes the producer's function, which calls `emit`, which reaches the
`App` through the door. The `App` cannot start an asynchronous dispatch there, because the door must return a value.
So `emit` dispatches **nested**: the actions are applied and recorded inside the running job, with the same history
lines and events a top-level dispatch would produce, but without running the script again.

```ts
// web/src/worker/app.ts
emit(name: string, feed: string, items: unknown[]) {
  if (this.stops.has(`${name}\n${feed}`)) throw new BinqError(`The feed ${feed} was stopped`)
  this.dispatchNow(name, [{ type: `${feed}/push`, items }], 'producer', undefined, undefined, true)   // nested
  return true
}
```

The worker posts each event as it happens, so the page's log grows while the producer runs, even though the worker
answers no other request meanwhile.

```mermaid
sequenceDiagram
  participant P as Page
  participant A as App (worker)
  participant Q as QuickJS
  P->>A: POST state {feeds/start events}
  A-->>P: answer (status starting)
  A->>A: job: produce(events)
  A->>A: running/set running (nested)
  A->>Q: __ninq_produce('events')
  loop each command in the print job
    Q->>A: door: ui_emit(events, items)
    A->>A: events/push (nested, by producer)
    A-->>P: event: state (the log grows)
  end
  Q-->>A: done
  A->>A: running/set done (nested)
  A-->>P: event: state (button: done · 22 items)
```

### 5.3 A producer that does not end

The original's producer thread could run forever; the server stayed responsive because the producer ran on its own
thread. In the port, a running producer holds the worker. A producer that never returns would freeze the bench.

QuickJS can interrupt a running script: the runtime calls an interrupt handler periodically, and the script is
stopped if the handler returns true. The port installs one handler per QuickJS runtime, which compares the clock
with a deadline that is set only while a producer runs:

```ts
// web/src/worker/host.ts
js.runtime.setInterruptHandler(() => this.deadline !== null && Date.now() > this.deadline)
```

The deadline is `PRODUCER_SECONDS = 20` after the start. When it passes, the producer's status becomes `error: the
producer ran longer than 20 s, so it was stopped (the bench answers nothing while a producer runs)`. The runner is
then marked stale, so the next run builds a fresh QuickJS context.

One behaviour of the original does not carry over. A `feeds/stop` sent while a producer runs reaches the worker only
after the producer ends, because the worker reads its next message only when the current job returns. A stop that
reaches a running producer needs memory shared between the page and the worker (`SharedArrayBuffer`). Browsers allow
that only on pages served with cross-origin isolation headers (`Cross-Origin-Opener-Policy`,
`Cross-Origin-Embedder-Policy`). The local runner (§8) can serve the app with those headers (`--isolate`), so the
stop flag is a next step (§10).

### 5.4 Tests

The producer test compares three things with the recording:
- the 22 items;
- the statuses seen in state events;
- the history as `[kind, by, action types]`, line by line.

Three more tests cover the rest:
- a stop before the run ends with `stopped` and no items;
- an endless producer with a 0.3-second limit ends with the time-limit error, and the bench answers afterwards;
- the `e-stream` preset's producer, which needs `debug()`, ends with an error that names the local runner.

In the browser, the button reads "done · 22 items" 2.1 seconds after the click (2127 ms in the check script). Where
that time goes was not measured.

![The j-state bench after its producer ran: the button reads "done · 22 items" and the log shows the lines](_assets/rewb2-producer-done.png)

## 6. Disassembly, lifting and flow (REWB-004)

A subagent did this ticket in a worktree of its own, with its own diary and design doc. This section summarises
the design doc and the merged result.

### 6.1 What the original computes

The original answers questions about a function's code at four levels. `il-levels` shows them for `crc16` in the
demo program `demo:proto`. Here are the first instructions and what each level makes of them, from the recording:

```text
asm    0x1242  jle 0x1286
       0x1247  movsxd rsi, esi
       0x124a  add rdi, rsi
llil   0x1242  if (0 >= low32(arg1)) goto 0x1286
       0x1247  rsi = signed(low32(arg1))
       0x124a  rdi = arg0 + signed(low32(arg1))
mlil   0x1242  branch on 0 >= low32(arg1)
hlil   0x1242      if (0 >= low32(arg1)) goto L_1286;
```

Each level reads the one before it, and the whole chain is a pipeline of five stages in the original's Python:

| Stage | Original | What it produces |
|---|---|---|
| names and functions | `binqlib/elf.py` | function starts and ends, demangled names, PLT stubs, GOT imports, `main` in a stripped program |
| decoding | Capstone | each instruction's text and details: operands, implicit register reads and writes, groups |
| index | `ninqlib/index.py` | per function, its call sites and rip-relative addresses (callers, callees, the call graph) |
| lifting | `binqlib/lift_x86.py`, `values.py`, `state.py` | each instruction applied to a machine state whose registers hold *expressions* (`arg0`, `load32(0x4040)`, `result(memcpy(…))`) |
| flow | `binqlib/flow.py`, `callee.py` | basic blocks, a fixpoint over them that joins paths with `one of(a, b)`, and *events*: calls, stores, branches, returns |

The listings are views of the flow. llil is each instruction's effects, mlil the events, and hlil the events as
statements with labels and `goto`s. `fn.cfg` draws the blocks, and every answer that used the flow also names the
assumptions it rests on (A1–A6 and A11–A14 of `engine.py`).

### 6.2 Where it runs: all of it in Rust, behind one function

The rule of the port is that everything that reads code is Rust and everything about plan values is TypeScript. The
Rust crate exports one new function, `rewb_ask(file, request) → answer`, where both are JSON:

```text
{"op": "il", "fn": 4672, "level": "llil"}
  → {"value": [{"address": "0x1240", "insn": "test esi, esi", "effects": []}, …],
     "uses": ["A1", "A2", "A3", "A4", "A5", "A6", "A11", "A12", "A13", "A14"], "warnings": [], "unchecked": []}
```

The worker's `ops_code.ts` registers the engine ops `bin.fn`, `bin.fns`, `bin.at`, `fn.il`, `fn.info`, `fn.cfg`,
`fn.context`, `fn.callers`, `fn.callees`, `graph.edges` and `graph.paths`. Each is one `rewb_ask` call, and each
puts the answer's `uses`, `warnings` and `unchecked` into the op's evidence, as the original's op does. Three
reasons put the line there:

- The listing text depends on the order in which expressions are made (§6.4). Splitting the pipeline between two
  languages would make that order cross the boundary.
- The worker never sees an expression or a machine state, only answers, so the interface is small.
- The same `.wasm` can later be loaded by a Go program through wazero, which the first part measured. It would ask
  `rewb_ask` the same questions and get the same answers without any TypeScript.

The one exception is `graph.paths`, which walks the call graph in TypeScript over edges from Rust. Its selections can
be script functions (lambdas), which only the plan engine can apply.

### 6.3 The decoder

The original reads Capstone's description of each instruction, so the port must reproduce Capstone's text and
details exactly. The port uses iced-x86, a decoder written in Rust, with an adapter (`x86.rs`) that rewrites iced's
description into Capstone's. A probe settled the choice before any lifting was written. Over every instruction of
the bundled programs, iced's formatter with suitable options differed from Capstone's text in 8 of 3,631
instructions, in two patterns (`cmp eax, -1` against `cmp eax, 0xffffffff`, and a missing `cs:` on a long `nop`). The
details differed more: 249 of 3,982 instructions, in seven patterns. One example is `xor eax, eax`, which Capstone
reports as reading `eax` and iced, which treats it as a zeroing idiom, does not. Others are `leave` reading `rsp`,
`cmov` writing its destination without reading it, and the implicit operands of string instructions. The adapter
encodes those rules, and it matches all 3,982 recorded instructions on every field the original reads.

The alternative, Capstone compiled to WebAssembly, would have added a C toolchain to the build. The adapter is
exact for the bundled programs only. Other programs may contain instructions it has no rule for (x87, AVX, some
`movabs` forms), and the difference would show as a different listing text.

The `.wasm` grew from 195 KB to 1.41 MB, almost all of it iced-x86's tables. Link-time optimisation had removed the
decoder before, because no exported function used it.

### 6.4 Exactness depends on the order expressions are made in

The original keeps every expression in one pool for the whole process. Two equal expressions are the same object,
and each has a number, the order in which it was first made. To keep expressions canonical, `make` sorts the
operands of a commutative operation (`+`, `*`, `&`, `|`, `^`, `==`) by that number. Whether a listing prints
`arg0 + signed(low32(arg1))` or `signed(low32(arg1)) + arg0` therefore depends on which operand the process made
first. That may have happened in this function or in any analysis that ran earlier in the same process.

The port reproduces this. `values.rs` is one pool for the whole module, made with the same three constants first
that `values.py` makes on import, and every function that makes expressions keeps Python's evaluation order. For
example, `heap[k] = v` evaluates `v` before `k`. The consequence holds in the browser as in the original: the text
of a listing can depend on which benches the worker analysed before. The live test runs its presets in one worker
in alphabetical order, the order in which they were recorded.

Two of the original's orders are not deterministic at all. `flow.py: _merge` and `callee.py: merge` iterate over a
Python `set` of register names, whose order depends on the process's string-hash seed. The recorder ran each file
under three seeds. In 74 llil answers the order of a row's effects differed between seeds in the original itself,
and nothing else did. The port merges in register-name order, and the test compares those 74 rows with their effects
sorted.

### 6.5 Tests and result

A new recorder (`tools/golden/record_code.py`) runs the original on each of the twelve bundled ELF files, in a fresh
process. It records three things per file:
- the names and functions;
- every instruction as Capstone describes it;
- per function, the answers of the nine code ops with their evidence, and the file's call-graph edges.

That is 1,731 answers, 191 functions × 9 ops plus 12 `graph.edges`. The Rust tests compare the decoder with the
3,982 instructions, the names with all twelve files, and every answer with the recording, all equal.

In the browser, twelve more presets compute instead of replaying, and each equals its recording tile by tile:
`agent`, `callgraph`, `cfg`, `describe`, `first-bench`, `frames`, `il-levels`, `navigate`, `shared-cursor`,
`side-by-side`, `spreadsheet` and `stream`. The ones still replayed name their first missing op. C types
(`types.declare`) block four presets, and event patterns (`bin.calls`, the original's `match.py`) block two. The
debugger preset needs the same machinery, as `fn.calls` (§8.7). The rest need comparing binaries, row ops, patching or several binaries.
arm64 and Mach-O files answer "not ported".

One correction to the first part came with it. The port's `ASSUMPTIONS` table held texts for A2, A4 and A12 that
were not the original's. It now holds `engine.py`'s.

## 7. The agent in the browser (REWB-006)

### 7.1 The original's agent

The original's agent is one file, `ninqlib/agent.py`, and its design is deliberately small. The model has one tool,
`eval(code)`, which runs JavaScript in the open workspace after its script, so the script's variables are in scope.
With that one tool the model can query binaries, add and dock tiles, select things, and open or create workspaces;
every change it makes is written into the workspace script, as a person's change would be. A turn calls the model at
most 16 times. A tool result is the eval's JSON answer, cut at 12,000 characters with a hint to ask for less. The
system prompt is the guide `ui/agent.md` followed by a "Now" section: the workspace's tiles, selection, parameters
and script. A mock provider runs the code in a message that starts with `eval:`, which makes the loop testable
without a model.

### 7.2 Where it runs, and the deadlock

The port keeps the agent next to the `App`, in the worker, as the original kept it next to its `App`. A turn is an
asynchronous loop: call the model, run the tool calls, call the model again. The model call is a network request,
and it must not hold the worker's request chain, or the page would stop responding while the model thinks. Each eval,
however, changes a workspace, so it must take its turn on the chain like any request. The agent's host therefore
queues evals with `serial()` and calls the model outside it.

The design has a trap, found while reading the code before running it. The sidebar's console ("Run JS") sends
`POST agent` with mode `js`. That request already runs on the chain. Its handler runs an eval, and if the eval were
queued with `serial()` it would wait for the request that is waiting for it. The host therefore has two ways in:

```ts
// web/src/worker/app.ts
agent: Agent = new Agent({
  context: name => this.serial(() => this.context(name)),   // may run the script: it waits its turn too
  evalIn:  (name, code) => this.serial(() => this.agentEval(name, code)),   // the model's evals
  evalNow: (name, code) => this.agentEval(name, code),                     // the console: already on the chain
  …
})
```

The unit tests would not have caught the deadlock, because the test `App` had no chain. The test helper now builds one
like the worker's, and the console test goes through it.

```mermaid
sequenceDiagram
  participant P as Page
  participant C as Worker chain
  participant G as Agent turn
  participant M as Messages API
  P->>C: POST agent {message}
  C->>G: start turn (not awaited)
  C-->>P: {status: running}
  G->>C: serial(context)
  C-->>G: the workspace now (appended to messages as a system message)
  G->>M: messages.create (outside the chain)
  M-->>G: tool_use eval(code)
  G->>C: serial(agentEval)
  Note over C: waits for any request in progress
  C-->>G: {value, changed}
  G->>M: messages.create (with tool_result)
  M-->>G: text, end_turn
  G-->>P: events: agent (the sidebar pulls new entries)
```

### 7.3 Calling the model from a worker

The model call uses Anthropic's TypeScript SDK (`@anthropic-ai/sdk` 1.17.0), with `client.messages.create`. The SDK
refuses to run where it detects a browser unless the client is created with `dangerouslyAllowBrowser: true`; with
it, the SDK adds the header `anthropic-dangerous-direct-browser-access: true`, which the API requires for a call made
from a page. A worker counts as a browser.

The request differs from the original's in three ways the port chose, and two the SDK chose:

| | Original (`agent.py`, `urllib`) | Port (SDK in the worker) | Why |
|---|---|---|---|
| `max_tokens` | 4096 | 16000 | newer models think first, and thinking counts against `max_tokens` |
| `system` and "Now" | one string, the guide and "Now", rebuilt for every call | `system` is the guide alone, cached and never changed; each turn's "Now" is a `role: "system"` message appended after the user's question | thinking blocks are bound to the prompt they came from (§7.4) |
| stop reasons | not checked | `refusal` and `max_tokens` end the turn with a status line | the sidebar says why a turn stopped |
| key header | `x-api-key` | `Authorization: Bearer …` | the SDK's choice for API version 2026-10-21 |
| `anthropic-version` | `2023-06-01` | `2026-10-21` | the SDK's pinned version |

The last two rows were found by the tests, not planned. The first test failed with `expected null to be
'sk-ant-test'` for the `x-api-key` header. A scratch script printed the header names the SDK sends. There was an
`authorization` header and no `x-api-key`, and the authorization value's length was exactly that of `Bearer
sk-ant-test`, so nothing came from the environment. The SDK's API-version migration notes confirm both changes. The
version's other changes (sampling parameters removed, no documents in assistant turns, no citations on user text)
touch nothing the agent sends.

A browser can only make this call if the API allows it across origins. A CORS preflight (an `OPTIONS` request with
no body and no key) to `https://api.anthropic.com/v1/messages` from origin `http://127.0.0.1:5402` answered `200`
with `access-control-allow-origin: *` and every header the SDK sends in `access-control-allow-headers`.

### 7.4 A prompt that must not change

The first version of the port kept the original's prompt: one `system` made of the guide and the "Now" section,
rebuilt before every model call. Within a turn, an eval that changes the workspace makes the next call's "Now"
different, and so its `system` different. On the models the sidebar offers (Claude Sonnet 5.5, Opus 5.5 and Haiku
5.5), this is a defect. Each model thinks before it answers (adaptive thinking is on by default), and the reply's
thinking blocks go back to the API with the rest of the conversation on the next call. A thinking block is bound to
the conversation that produced it: the API checks that the `system` prompt, the `tools` and every earlier message are
unchanged since the block was produced. A request that sends a block back after `system` changed may be refused with
a 400 (`Invalid signature in thinking block. The block is bound to a different conversation.`). If it is not
refused, the model reads its earlier reasoning about a prompt it no longer has.

The defect was found while this report was being written, by checking the reason given for the larger
`max_tokens` against the API's model documentation, whose entry for Sonnet 5.5 lists the binding as a breaking change.
The canned tests could not have shown it, because their replies contain no thinking blocks.

The fix makes the conversation append-only. `system` is the guide alone and never changes. At the start of each
turn, the "Now" is appended to `messages` after the user's question, as a message with `role: "system"`, which these
models accept in the middle of a conversation. For a model that does not accept such messages, it is a text block in
the user's turn. Nothing already sent is rebuilt:

```text
request 1   system: [guide]   messages: user, system(Now)
request 2   system: [guide]   messages: user, system(Now), assistant(tool_use), user(tool_result)
next turn   system: [guide]   messages: … all of request 2 …, assistant(text), user, system(Now)
```

Within a turn the model now learns of a change from the eval's answer, which lists what changed, rather than from a
rebuilt "Now". The test checks the property directly. The second request's `system`, and every message of the first
request, must repeat byte for byte, and the next turn must repeat the whole of the second request. The same property
also keeps the prompt cache valid for the whole history, not only for the guide.

### 7.5 The key

The original reads `ANTHROPIC_API_KEY` from its environment. A page has none, so the person pastes a key into the
sidebar. The page keeps it in `sessionStorage`, which is cleared when the tab closes, or in `localStorage` if the
person ticks "Remember in this browser". It sends the key to the worker at start (`POST agent/config`, a route the
original does not have), and the worker sends it only to the API. Any script running on the page's origin could read
the key. The bench loads no scripts from elsewhere, and the form says where the key is kept.

### 7.6 Tests

The tests replace the model with a `fetch` that answers canned Messages API replies. That lets them check the request
the SDK builds, not only the loop:
- the URL and the authorization, browser and version headers;
- the model, `max_tokens`, the single tool, the cached guide as the whole `system`, and the "Now" as a system
  message after the question;
- that each request repeats the one before it byte for byte and only adds to its end;
- that the eval ran in the workspace and changed its script;
- that the result went back as a `tool_result` with the right `tool_use_id`, and that the second call's prompt saw
  the change;
- the step limit, the cut of a long result, an eval error returned with `is_error`, a refused key (a 401 that is not
  retried), Stop during a model call, the mock, and the console through the chain.

The browser check could not use a real key, because the machine has none. Instead it pointed the worker's client at
a `baseURL` on the development server and answered those requests with Playwright. This exercises the SDK inside the
real worker, and sends no request with workspace data off the machine.

![A turn through the SDK in the worker: the user's question, the model's eval, its result, and the answer rendered as markdown](_assets/rewb2-agent-sdk-turn.png)

## 8. The local runner (REWB-007)

### 8.1 What runs where

Four things the original does need native processes. Live debugging runs gdb on the program (`debug.py`). The oracle
ops ask Epson's own colour engine and settings engine (`epson.py`). Printing uses `ipptool` and the original's job
tools. Installing a patched binary signs it with `codesign`. A browser can start none of these. Decision D15 sends
them to an optional program on the person's machine. Its design was the first task of this ticket.

The guiding rule is that the runner does **process work only**. `debug.py`'s `Session` class shows where that line
falls, because it mixes two kinds of work:

| Work in `debug.py` | Kind | Where it runs in the port |
|---|---|---|
| evaluate the target plan to a binary | engine | worker |
| start `gdb --interpreter=mi2`, `starti`, read `info proc mappings` | process | runner |
| the slide: mapping base minus the binary's static base | engine | worker (the runner reports the base) |
| evaluate a breakpoint plan to addresses | engine | worker |
| `-break-insert`, `-exec-continue`, registers, memory, frames | process | runner |
| a stop's static pc, image and function | engine | worker (from the runner's raw stop) |
| which argument register holds a pattern's hole | engine | worker (asks the runner for the register) |

Keeping all engine work in the worker means there is one engine, not a second copy in Go to keep equal to the first.

The Epson work follows the same rule from the other side. Its request building is specific, tested Python. The
runner should call it through a small adapter rather than rewrite it. It also only runs where the Epson software is
installed, which is a Mac (`/Library/Printers/EPSON/…`, `/Applications/Epson Software/…`). The runner must therefore
build for macOS as well as Linux. This is one of the reasons it is written in Go.

### 8.2 Why Go

The first part had measured whether a Go program could do the original server's whole job:
- goja runs the original's script libraries unchanged: 46 of 46 recorded tile values were equal, and 40 of 40 script
  rewrites were identical to the browser's, at roughly 2 to 7 times the original's QuickJS time on the heavy presets;
- wazero runs the port's Rust WebAssembly unchanged, at about 1.8 times native time.

The runner needs neither today, because the bench stays in the browser. The measurements matter because a later
headless mode, opening a preset in CI with the same scripts and the same WebAssembly, could live in the same program.
Go also suits what the runner does now. It produces one static binary per platform, cross-compiled to macOS without a
C toolchain. Its standard library has processes, pipes, and an HTTP server with method-and-path routing (Go 1.22
`ServeMux`). The module uses the standard library only.

### 8.3 Reaching a separate program from a synchronous door

A script's `d.continue()` reaches `BenchHost.do_debug` through the door, which must return a value. A `fetch` returns
a promise and cannot be used. A dedicated worker may, however, make a **synchronous `XMLHttpRequest`**, which a page's
main thread should not: `send()` returns when the answer has arrived. The worker's `LocalRunner`
(`web/src/worker/local.ts`) uses one for every request to the runner, with a timeout, which a synchronous request
may have in a worker but not in a page.

The worker blocks while gdb runs the program to its next stop, as the original's server thread blocked. The runner
also enforces its own deadline (§8.5), so a program that never stops cannot hold the worker.

The same constraint caused one change to the protocol. Files reach the runner by content: the worker sends a binary's
bytes, the runner keeps them under their SHA-256, and later requests name them by hash. The worker cannot compute the
hash itself inside the door, because the browser's `crypto.subtle.digest` returns a promise. So the runner offers
`POST /runner/files`, hashes what it receives, and answers with the name. The worker remembers what it sent by path,
and checks with `HEAD /runner/files/<sha256>` before sending it again.

```mermaid
sequenceDiagram
  participant S as Script (QuickJS)
  participant H as BenchHost (worker)
  participant R as rewb-runner (Go)
  participant G as gdb
  S->>H: door: debug {what: continue}
  H->>R: sync XHR POST /runner/debug/1 {what: continue}
  R->>G: -exec-continue
  G-->>R: *stopped,reason="breakpoint-hit",frame={addr="0x55555555538c",…}
  R-->>H: {reason: breakpoint, addr: "0x55555555538c", func: "frame_done"}
  H->>H: static pc = addr − slide = 0x138c
  H-->>S: Stop {reason, pc: "0x138c", image: "proto", fn}
  S->>H: door: debug {what: arg, n: 0}
  H->>R: sync XHR {what: register, name: rdi}
  R->>G: -data-evaluate-expression $rdi
  G-->>R: ^done,value="1"
  R-->>H: "0x1"
  H-->>S: 1
```

### 8.4 Keeping other websites out

The runner listens on `127.0.0.1` only, but that does not make it private: any website the person visits can send
requests to `http://127.0.0.1:PORT`. Since the runner starts programs, three checks stand in front of every request.

1. **A token.** The runner makes 32 random bytes at start and requires them on every `/runner/` request as
   `Authorization: Bearer <token>`, compared in constant time.
2. **The `Host` header.** In DNS rebinding, an attacker's domain is made to resolve to 127.0.0.1. The browser then
   sends the attacker's page's requests to the runner and treats the runner's answers as coming from the attacker's
   own origin, so the same-origin policy no longer protects the runner. The request still carries the attacker's name
   in its `Host` header. The runner refuses any `Host` other than `127.0.0.1:PORT`, `localhost:PORT` or `[::1]:PORT`.
3. **The `Origin` header.** A browser sends `Origin` with cross-origin requests. The runner accepts its own origin and
   those given with `--origin`, and answers CORS preflights only for those, so another page cannot even send a
   request that carries the token.

A fourth limit is what the runner may do at all: `--allow` lists abilities (`debug`, `oracle`, `printer-status`,
`print`, `install`, `sign`), and nothing is allowed by default; `--read` lists folders whose files may be named by
path.

Pairing has two forms. In the recommended one, the runner serves the built application itself and prints
`http://127.0.0.1:PORT/#runner=<token>`. The page takes the token from the URL fragment, which browsers never send to
a server, keeps it in `sessionStorage`, and removes it from the address bar before the page reads its hash as a
workspace name. Page and runner then share an origin, which avoids CORS and the browsers' extra rules for pages that
reach the local network from elsewhere. In the other form, the page is served elsewhere, for example by the
development server. The person pastes the runner's URL and token into the page's Runner menu, and starts the runner
with `--origin` for that page.

### 8.5 The gdb session

`runner/internal/gdb` drives `gdb --interpreter=mi2` over pipes, as `debug.py` does, with three differences that each
fix something the original left open:

- **The program's standard input is never the runner's pipe to gdb.** Without a `stdin` file the program reads
  `/dev/null`. Otherwise it would inherit gdb's standard input, which carries the runner's MI commands.
- **The program's standard output goes to a file in the session's folder**, so its lines cannot mix with gdb's MI
  records.
- **`continue` has a deadline.** In MI's synchronous mode gdb reads no command while the program runs, so
  `-exec-interrupt` cannot be sent. At the deadline the runner sends `SIGINT` to the gdb process; gdb stops the
  program, reports the stop, and the runner answers it with the reason `timeout`. The test runs `sleep 30` with a
  half-second deadline and checks that gdb still answers afterwards.

### 8.6 Tests against the recording

The original's `e-debugger` preset runs `demo:proto`, a small x86-64 program that reads framed commands from standard
input and dispatches them. It breaks at `frame_done`'s call to `dispatch(cmd, payload, n)` and records each stop:

```json
[{"stop":"dispatch","at":"0x138c","cmd":"0x1","n":0,"payload":""},
 {"stop":"dispatch","at":"0x138c","cmd":"0x21","n":2,"payload":"03e8"},
 {"stop":"dispatch","at":"0x138c","cmd":"0x30","n":0,"payload":""},
 {"stop":"dispatch","at":"0x138c","cmd":"0x40","n":0,"payload":""},
 {"stop":"dispatch","at":"0x138c","cmd":"0x31","n":0,"payload":""},
 {"stop":"exited","code":0}]
```

The same list is the expected answer at three levels:

| Level | What runs | Result |
|---|---|---|
| Go (`session_test.go`) | the gdb session on a copy of `demo:proto`, break at base + `0x138c`, read `rdi`, `rdx`, memory at `rsi` | equal to the recording, first run, 0.29 s |
| worker (`runner.test.ts`) | a QuickJS script's `debug()` in the worker's `App`, the real runner built and started by the test, reached through `curl` | equal |
| browser (`01-browser-check-runner.mjs`) | the built app served by the runner, paired from the printed URL, the same script from the browser's worker over synchronous XHR | equal, 6 stops in 630 ms |

The worker test needs a synchronous transport in Node, which has no synchronous HTTP; it uses `execFileSync('curl',
…)`. This keeps the code under test the same as in the browser: the script, the door, `local.ts`, the runner and gdb.
Only the transport differs.

![The bench served by the runner and paired with it: the Runner menu says what the runner allows](_assets/rewb2-runner-paired.png)

### 8.7 What does not work yet

The script in these tests sets its breakpoint at an address, `d.breakAt(0x138c)`. Since the analysis of §6 was
merged, a function works as well: `d.breakAt(proto.fn('dispatch'))` stops at its start, and a sixth worker test checks
it. The real preset sets its breakpoint on a code pattern,
`proto.fn('frame_done').calls(code.call('dispatch', $.cmd, $.payload, $.n))`, and reads the values with
`s.value('cmd')`. That needs event patterns (`fn.calls`, the original's `match.py`), which are not ported yet, so the
plan fails at `fn.calls` before the debugger sees it, and `value(hole)` throws the port's `NotPorted`. Without a paired
runner, `debug()` throws `NotPorted` too. In both cases the bench is replayed from its recording, with a message that
names what is missing. The oracle and printing are designed but not built, because they need a Mac with the Epson
software to be tested.

## 9. Lessons

- **Name the constraint that every feature will meet, early.** Every feature in this part had to answer the same
  question: what happens when something needs to wait inside a synchronous door? Answering it once (nested
  dispatches, a request chain, synchronous XHR) made each later feature smaller.
- **Record the original before porting a behaviour, even a small one.** The producer recorder and the debugger
  recording turned "matches the original" from an opinion into a test. The debugger recording served as the expected
  answer at three levels.
- **Read the code for deadlocks before running it.** The agent's console deadlock did not exist in the tests' `App`,
  because that `App` had no request chain. It was found by reading, and the test helper was changed so the tests
  would have found it.
- **Let the tests show what a dependency really sends.** The SDK's bearer authorization and newer API version were
  not in its README's examples. They became visible because the test asserted on the request's headers rather than on
  the loop's outcome alone.
- **Put the boundary between engine and process where the original's code already splits.** `debug.py` already
  separated interpretation from gdb's conversation inside one class. Splitting along that line kept the runner small
  and the engine single.
- **Find the hidden global state that output depends on.** The analysis's listings depend on the order in which the
  process first made each expression. That order is not visible in any one function's code, and an exact port had to
  reproduce it across the whole module. The recorder made the original's own nondeterminism, the hash seed's order,
  measurable, so the test could tolerate exactly that and nothing more.
- **Check the reason given for a parameter, not only the parameter.** The larger `max_tokens` was justified by
  "newer models think". Checking that sentence against the API's model documentation found the default thinking, and
  next to it the rule the agent broke. A test of a request's shape (each request repeats the one before it) now
  guards the property, without a model.

## 10. Status and next steps

| Ticket | Status | Branch |
|---|---|---|
| REWB-002 review fixes | done | `rewb-002/follow-ups` (PR #2) |
| REWB-003 persistence | done | `rewb-003/persistence` |
| REWB-005 producers | done; a stop cannot reach a running producer | `rewb-005/producers` |
| REWB-004 disassembly, lifting, flow | x86-64 ELF done (12 more presets live); C types, event patterns, arm64 not ported | `rewb-004/analysis`, merged into `rewb-007/runner` |
| REWB-006 agent | done; the prompt made append-only afterwards (§7.4); Propose (the agent on a copy) not ported | `rewb-006/agent`, the correction on `rewb-007/runner` |
| REWB-007 local runner | debugging built; oracle, printing, install and lldb designed | `rewb-007/runner` |

The branches other than REWB-004's are stacked in that order on top of the first part's merged work, and
REWB-004's is merged into the last of them. On that tree, the 286 web tests and the Rust crate's tests pass, as do
the runner's Go tests.

Next steps, in order of what they unlock:

1. Event patterns (`bin.calls`, the original's `match.py`) over the flow that is now in Rust, then the engine half of
   `value(hole)` and `breakAt()` on matches. With a runner, `e-debugger` and `e-stream` then run live, and so do
   `copies` and `patch-diff`.
2. Cross-origin isolation headers when the runner serves the app, and a stop flag in shared memory, so `feeds/stop`
   reaches a running producer.
3. The oracle and printing adapters, on a Mac with the Epson software.
4. A real agent turn with a valid key, which is the one path checked only against canned replies, and a decision on
   `thinking.display`: Sonnet 5.5 returns longer notes between tool calls as thinking blocks, empty by default, so the
   sidebar can stay quiet while the agent works.

## 11. Important project files

- `web/src/worker/bench.worker.ts`: the request chain (`serial`), OPFS and the Web Lock at start.
- `web/src/worker/disk.ts`: `Disk`, `MemoryDisk`, `ReadOnlyDisk`, `OpfsDisk` (the merged write queue).
- `web/src/worker/app.ts`: `emit`, `runProducer`, `context`, `agentEval`, `configureRunner`.
- `web/src/worker/agent.ts`: the agent's loop, tool, prompt, SDK client and mock.
- `web/src/worker/local.ts`: `xhrTransport`, `LocalRunner`, `elfStaticBase`, `Debugger`.
- `web/src/worker/ops_code.ts`: the code ops over `rewb_ask`; `rust/rewb-wasm/src/` (`x86.rs`, `values.rs`,
  `state.rs`, `lift.rs`, `flow.rs`, `callee.rs`, `index.rs`, `listing.rs`); `tools/golden/record_code.py`,
  `golden/code.json`.
- `web/src/app/events.ts`: `entryReaction`, `pageReaction`.
- `runner/internal/gdb/session.go`, `runner/internal/server/server.go`, `runner/cmd/rewb-runner/main.go`.
- `tools/golden/record_producer.py`, `golden/producers/j-state.json`, `golden/ws/debugger.json`.
- Tickets with design docs and diaries: `ttmp/2026/12/05/REWB-002…` to `REWB-007…`.
