---
title: "The WASI runners move to apps/wasm: what a host and an engine runner are, and why apps/js stopped reaching through apps/c"
date: 2026-12-09
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-js-009/wasi-runners
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/47
tickets: [CTK-JS-009]
tags: [compiler-toolkit, wasi, wasm, refactor, workspaces, gate, dependencies, project-report]
status: open
---

# The WASI runners move to apps/wasm

A program compiled by this repository's C compiler or by its JavaScript compiler ends up as a WebAssembly module that expects an operating system interface called WASI. Something has to supply that interface and start the program: on mid's interpreter, on V8's WebAssembly, and as native code in a child process. Until this pull request that layer lived in apps/c, the C compiler. apps/js, the JavaScript compiler, needed it to run its whole programs, so apps/js depended on apps/c, and the gate, which decides what to test from the workspace dependency graph, treated every C compiler change as a possible JavaScript compiler change. CTK-JS-009 moves the layer into apps/wasm, the workspace that already owns the engines it drives, and removes apps/js's dependency on apps/c.

The pull request is [#47](https://github.com/go-go-golems/compiler-toolkit/pull/47), branch `ctk-js-009/wasi-runners`, open against `main` at 71681a1 (the merge of PR #46). It has eight commits: two of code (4ef8d8a, the move; fb46d19, the gate's expectations), a design doc, the ticket, a merge of main, and three diary commits. Of its 62 files, five are renames (`git mv`, so blame follows them) and most of the rest change one or two import lines. The new lines are mostly the ticket's design doc and diary. The report explains what WASI preview 1 is at the depth this code implements it, how the host binds to an instance on each engine, how the gate decides what a change reaches, which two costs the old dependency had, and why the destination is apps/wasm and not a new package. It makes no timing claims.

**Headline facts:**

| | |
|---|---|
| moved | `wasi-host.ts`, `interp.ts`, `native.ts`, `profile.ts` from `apps/c/src/run/` to `apps/wasm/src/run/`; `wasi-host.c` from `apps/c/native/` to `apps/wasm/src/native/` |
| new exports | `@go-go-golems/ctk-wasm/wasi`, `/run/interp`, `/run/native`, `/run/profile`; the type `MidProgram` from `@go-go-golems/ctk-wasm` |
| removed | apps/c's three runner exports and its `native/` directory; `@go-go-golems/ctk-c` from apps/js's dependencies; no shim or re-export left behind |
| stayed in apps/c | `test-host.ts`, `rv32emu.ts`, `memdir.ts`, `midfile.ts` |
| gate reach, apps/c-only change | `test`: 8 items before, 5 after (`typecheck/apps/js` and `ladder/js` ×2 gone); `checkpoint`: `test/apps/js` and `ladder/js` gone |
| gates | `test` r2473 PASS (827 items), `checkpoint` r2497 PASS (3,366 items), both from the diary; `pr` r2518 was ACTIVE when this report was written (section 10) |

> [!summary]
> - **A WASI host is a table of functions plus a memory binding.** `wasiHost(opts)` returns the preview 1 functions by name and a `bind` that connects them to an instance's linear memory after instantiation. The same host object serves mid's interpreter, V8 (through `jsImports`), the RV32 emulator and a browser worker; a C reimplementation, `ctkc-wasi`, serves native code.
> - **An engine runner is instantiate, bind, call `_start`, map the outcome.** Every runner reports the same three things (exit code, stdout, stderr) and the same encoding of a trap (exit 134, `wasm trap: …` on stderr), so a test can compare engines line by line.
> - **The gate reaches through dependencies.** A suite's inputs are its own workspace plus every workspace it depends on. apps/js depending on apps/c meant every apps/c source change reached apps/js's type-check, tests and package ladder; and an apps/js change that added a runner export to `apps/c/package.json` reached every real-world C suite (PR #46).
> - **The runners belong where the engines are.** They call apps/wasm's `instantiate` and link its native runtime, so a new package under `packages/` would have depended on an app. apps/wasm depends only on packages, and apps/c, apps/js and apps/workbench already depend on it.

Earlier reports in this series: [[PROJECT REPORT - compiler-toolkit - ctk-js Whole Programs Compiled - Heap Strings, Closures Called Through One Table, Exceptions as a Returned Sentinel, and Output Through WASI - A Technical Deep Dive]] (PR #46, CTK-JS-003) is where apps/js first ran programs through this layer; [[PROJECT REPORT - compiler-toolkit - gated - A Planner and One Scheduler - 681 Against 1,103 Core-Minutes on the Phase 4c Day, a PR Gate With 3,052 of 5,957 Items Already Proven - A Technical Deep Dive]] describes the planner whose output this report reads; [[PROJECT REPORT - compiler-toolkit - gated's apps-js Jobs and Frozen Scenarios - Suites Sized From the Job Database, the Ladder on Every test, a Fixed Scheduler Workload - A Technical Deep Dive]] (PRs #44 and #45) added apps/js's gate jobs, including `ladder/js`.

## 1. The vocabulary

The terms below are used in the order the sections need them.

- **WebAssembly module, instance, linear memory.** A module is the compiled form of a program: functions, a declared memory, a list of **imports** (functions it expects the embedder to provide, named by a module name and a field name) and **exports** (what it offers back). Instantiating a module with a set of import values produces an **instance**, which owns a **linear memory**: a byte array that the program addresses with 32-bit offsets. The host sees the same bytes.
- **WASI preview 1** is a fixed set of imports under the module name `wasi_snapshot_preview1`, modelled on POSIX: `fd_write`, `fd_read`, `args_get`, `clock_time_get`, `proc_exit`, `path_open` and about forty others. Every argument is an integer; strings and buffers are passed as addresses into the program's linear memory, and results are written back there. Each function returns an **errno**, a small integer (0 is success).
- A **WASI command** is a module that imports WASI functions and exports a function `_start`, which runs the program from start to end. C's `main` and a compiled JavaScript top level both become `_start`.
- A **WASI host** is the code that implements those imports for one run: it holds argv, the environment, stdin, where output goes, a clock and a file system, and it reads and writes the program's memory on the program's behalf.
- An **engine** is something that executes a module: mid's interpreter (apps/wasm's `instantiate`, which runs the mid IR directly), V8's WebAssembly, native x86-64 or AArch64 code from ctk-backend, or the RV32 emulator.
- An **engine runner** combines one engine with the host: it instantiates the module with the host's functions as imports, binds the host to the instance's memory, calls `_start`, and turns the way the run ended into an exit code and two output streams.
- **`MidProgram`** is the input every runner takes: `{ module, ir, features, profile? }`, a module description, the functions in mid, the Wasm feature set and, for a program compiled with `-fprofile`, where its counters are in memory.
- A **workspace** is a directory of the npm monorepo with its own `package.json` (`apps/c`, `apps/js`, `apps/wasm`, `packages/mid`, `tools/bench`, …). Its `dependencies` name other workspaces.
- A **suite** is one thing the gate can run (`test/apps/js`, `ladder/js`, `realworld/sqlite/native`). Its **inputs** are the files whose contents determine its result. A suite is **reached** by a change when the change edits one of its inputs; its **fingerprint**, a hash of its inputs, then changes, and a previous pass no longer counts.

## 2. A WASI command, from the bytes up

The smallest useful WASI command writes a line and exits. The module below was assembled by hand for this report (the script is in the scratchpad, not the repository) so that every byte is accounted for. It imports two functions, exports its memory and `_start`, and places two things in memory with data segments: at address 0 an **iovec** (a buffer address and a length, 8 bytes) pointing at address 16, and at address 16 the six bytes `hello\n`.

```text
imports   wasi_snapshot_preview1.fd_write  : (i32 fd, i32 iovs, i32 iovs_len, i32 nwritten_ptr) -> i32 errno
          wasi_snapshot_preview1.proc_exit : (i32 code) -> ()
memory    1 page (64 KiB), exported as "memory"
data      [0, 8)   = { buf: 16, len: 6 }          the iovec
          [16, 22) = "hello\n"
_start    fd_write(1, 0, 1, 32); drop the errno; proc_exit(7)
```

`fd_write(1, 0, 1, 32)` means: on descriptor 1 (stdout), write the buffers described by one iovec found at address 0, and store the number of bytes written at address 32. The host has to read the iovec from the program's memory, then read the six bytes it points to, then write a 32-bit count back. That is the whole pattern of preview 1: the program passes addresses, and the host does all of the reading and writing in the program's memory.

Run through the three runners of `@go-go-golems/ctk-wasm` on the PR's branch (bfb712c), the module gives the same result on each:

```text
$ node --conditions=ctk-source hello-wasi.ts
interpreter: {"code":7,"stdout":"hello\n","stderr":""}
V8 + jsImports: {"code":7,"stdout":"hello\n"}
$ node --conditions=ctk-source hello-native.ts
host: <dir>/ctkc-wasi
native: {"code":7,"stdout":"hello\n","stderr":"","signal":null}
```

The first line is `runWasi` on mid's interpreter. The second is node's own `WebAssembly.Instance` with the TypeScript host's functions passed as imports. The third compiled the module to a shared object with ctk-backend's x86-64 backend and ran it under the native host built from `wasi-host.c` (into a scratch directory, not the repository's `out/`). The exit code 7 is `proc_exit`'s argument on all three.

### 2.1 fd_write in the TypeScript host

`apps/wasm/src/run/wasi-host.ts` (834 lines) implements preview 1 over any linear memory. Each function is an entry of a table keyed by its WASI name, with its Wasm signature and an implementation that takes and returns an array of values:

```ts
fd_write: {
  type: t([I, I, I, I], [I]),
  f: ([fd, iovs, len, pn]) => {
    const d = fds.get(n(fd));
    if (!d || !d.write) return [ERRNO.badf];
    let total = 0;
    if (!d.node) {
      for (const [p, l] of iovecs(n(iovs), n(len))) {
        if (l) write(n(fd), mem().u8.slice(p, p + l));
        total += l;
      }
    } else if (d.node.kind === 'dir') return [ERRNO.isdir];
    else {
      if (d.append) d.pos = d.node.size;
      total = writeFile(d.node, d.pos, n(iovs), n(len));
      d.pos += total;
    }
    view().setUint32(n(pn), total, true);
    return [ERRNO.success];
  },
},
```

Three details matter for what follows. A descriptor (`Desc`) with `node: null` is a standard stream, and writing to it calls `opts.write(fd, bytes)`, a callback the caller supplies; the host itself never touches `process.stdout`. `mem()` is not a fixed array: it calls whatever function the host was bound to, because a Wasm memory can grow during the run and replace its `ArrayBuffer`, so the host must look the memory up again on every call. And `n(x)` is `x >>> 0`, which reads a 32-bit argument as unsigned: an i32 may arrive as a negative JavaScript number, and an address must not.

### 2.2 Arguments, the clock, exit

`args_get` and `environ_get` use a two-call protocol. The program first calls `args_sizes_get(pcount, pbufsize)` to learn how many strings there are and how many bytes they occupy with their terminating zeros, allocates that much, then calls `args_get(pargv, pbuf)`, and the host fills in a pointer array and the string bytes:

```ts
const sizes = (list: Uint8Array[]) => ([pc, pb]: unknown[]) => {
  const v = view();
  v.setUint32(n(pc), list.length, true);
  v.setUint32(n(pb), list.reduce((s, a) => s + a.length, 0), true);
  return [ERRNO.success];
};
const contents = (list: Uint8Array[]) => ([pv, pb]: unknown[]) => {
  const v = view();
  let at = n(pb);
  list.forEach((a, i) => {
    v.setUint32(n(pv) + 4 * i, at, true);
    mem().u8.set(a, at);
    at += a.length;
  });
  return [ERRNO.success];
};
```

`clock_time_get` writes a 64-bit nanosecond count at the address it is given. The time comes from `opts.now` when the caller supplies one (a test can fix the clock) and otherwise from `performance.now()`, which exists in node and in browsers alike. `random_get` is deliberately deterministic (a fixed xorshift sequence), because tests compare output across engines. `proc_exit` cannot return to the program, so in TypeScript it throws:

```ts
proc_exit: {
  type: t([I], []),
  f: ([code]) => {
    throw new WasiExit(n(code));
  },
},
```

The exception unwinds through the engine back to whoever called `_start`, and the runner catches `WasiExit` and reads its code. On the native host the same function calls `_exit`.

### 2.3 The in-memory directory

The host has no access to the real file system. When the options include a `MemFS` (an in-memory tree of `MemFile` and `MemDir` nodes created by `memFS({ 'path': contents })`), it is opened as descriptor 3 and named `/`; wasi-libc asks the host for its **preopened directories** at startup and resolves every relative path against them. The file calls (`path_open`, `fd_read` and `fd_write` on files, `fd_seek`, `fd_readdir`, `path_rename`, …) then act on the tree. Paths are confined to it by the lookup:

```ts
if (path.startsWith('/')) return ERRNO.notcapable;
...
if (c === '..') {
  if (depth === 0) return ERRNO.notcapable;
  depth--;
  dir = dir.parent;
  ...
}
```

An absolute path or a `..` that would leave the starting directory returns `ENOTCAPABLE` (76), so the program can name nothing outside the `MemFS`. The C compiler's tests and corpora use this to give a program input files and to read back what it wrote, and the workbench uses it to run programs in a browser, where no file system exists.

## 3. Binding a host to an instance: the runners

A host cannot be bound before instantiation, because the memory it must read belongs to the instance and does not exist until the instance does. The import functions, on the other hand, must exist before instantiation, because instantiation needs them. The host's interface reflects that order:

```ts
export interface WasiHost {
  /** the functions, by name, for a resolver of module `wasi_snapshot_preview1` */
  funcs: Record<string, { type: FuncType; f: (a: unknown[]) => unknown[] }>;
  /** connect the host to the instance's memory (after instantiation) */
  bind(inst: Instance): void;
  /** connect the host to a memory given as its bytes, for engines other than the interpreter (rv32emu.ts) */
  bindBytes(bytes: () => Uint8Array): void;
  /** the memory it is connected to, as bytes */
  memory(): Uint8Array;
}
```

`bind` takes an interpreter `Instance` and reads its memory 0; `bindBytes` takes any function that returns the current bytes, which is how the RV32 emulator and V8 connect.

### 3.1 The interpreter runner

`apps/wasm/src/run/interp.ts` is 50 lines. Its body is the sequence just described:

```ts
export function runWasi(prog: MidProgram, opts: WasiOptions = {}): WasiResult {
  ...
  const host = wasiHost({ ...opts, write: opts.write ?? ((fd, b) => { if (fd === 1) stdout += latin1(b); else stderr += latin1(b); }) });
  const c = { module: prog.module, ir: prog.ir, features: prog.features };
  const inst = instantiate(c, (module: string, name: string): Extern | undefined => {
    const h = module === 'wasi_snapshot_preview1' ? host.funcs[name] : module === 'ctk_profile' && opts.profile ? profileFuncs[name] : undefined;
    return h ? { kind: 'func', value: hostFunc(h.type, h.f) } : undefined;
  });
  host.bind(inst);
  let code = 0;
  try {
    inst.invoke('_start', []);
  } catch (x) {
    if (x instanceof WasiExit) code = x.code;
    else if (x instanceof Trap) {
      const msg = `wasm trap: ${x.message}\n`;
      ...
      return { code: TRAP_EXIT, trap: x.message, stdout, stderr, ...profile() };
    } else throw x;
  }
  return { code, stdout, stderr, ...profile() };
}
```

The resolver passed to `instantiate` answers each import by module and name: WASI names come from the host's table, the profile clock from `profile.ts`, and anything else is left unresolved, which makes instantiation fail with a link error naming the import. A `Trap` (an out-of-bounds access, an `unreachable`, a division by zero) becomes exit code `TRAP_EXIT`, 134, with `wasm trap: …` on stderr. That number is the status a POSIX process gets for `SIGABRT`, and every engine reports a trap that way.

`instantiate`, `hostFunc`, `Instance` and `Trap` are apps/wasm's and mid's. That is the first fact behind the destination of the move: the interpreter runner is a thin layer over apps/wasm's interpreter API.

### 3.2 V8 through jsImports

V8's WebAssembly API takes imports as JavaScript functions with positional arguments, not the host's `(args[]) => results[]` form. `jsImports` adapts one to the other:

```ts
export function jsImports(host: WasiHost): Record<string, (...args: unknown[]) => unknown> {
  const out: Record<string, (...args: unknown[]) => unknown> = {};
  for (const [name, h] of Object.entries(host.funcs))
    out[name] = (...args: unknown[]) => {
      const r = h.f(args);
      return r.length ? r[0] : undefined;
    };
  return out;
}
```

apps/js's `src/engines.ts` uses it for its `wasm` engine. It emits the whole program as Wasm bytes, instantiates them with `{ wasi_snapshot_preview1: jsImports(host) }`, binds with `host.bindBytes(() => new Uint8Array(memory.buffer))` (a function, so a grown memory is seen), calls `_start`, and maps `WasiExit` and `WebAssembly.RuntimeError` the same way `runWasi` maps `WasiExit` and `Trap`. Because the host imports nothing from node, the same code runs in the workbench's browser workers, where `WebAssembly` is the browser's.

## 4. The native path: a host in C and a shared object

For native code the program is not run inside node at all. `apps/wasm/src/run/native.ts` (the only node-dependent file of the four) does three things:

- `buildWasiHost(dir)` builds apps/wasm's runtime library `libctkwasm.so` and compiles `src/native/wasi-host.c` against it into an executable, `ctkc-wasi`. It rebuilds only when a source or `runtime.h` is newer than the output, and it compiles to a temporary name and renames, because test files run in parallel processes.
- `compileNative(prog, so, dir)` compiles a `MidProgram` (or a Wasm binary) with ctk-backend's native backend into a shared object that exports a module descriptor, `ctkw_module_desc`, and links against `libctkwasm.so`.
- `runNative(host, so, args, opts)` runs `ctkc-wasi [--dir DIR] [--env N=V]… MODULE.so ARGV0 …` in a child process and returns its exit status and output.

`wasi-host.c` (1,012 lines) implements the same preview 1 functions in C. Its `main` opens the shared object, resolves every import against its function table, instantiates through the runtime and calls `_start`:

```c
void *so = dlopen(argv[a], RTLD_NOW | RTLD_LOCAL);
...
const ctkw_module *m = dlsym(so, "ctkw_module_desc");
...
for (uint64_t i = 0; i < m->nimports; i++) {
  ctkw_func *f = lookup(&m->imports[i]);
  if (!f) {
    fprintf(stderr, "ctkc-wasi: unknown import %.*s.%.*s\n", ...);
    return 2;
  }
  ...
}
int r = ctkw_instantiate(m, imports, &inst, err, sizeof err);
...
int code = ctkw_call(start.ptr, slots);
write_profile();
...
if (code) {
  fprintf(stderr, "wasm trap: %s\n", ctkw_trap_message(code));
  return 134;
}
return 0; // _start returned without proc_exit: as wasmtime does, exit 0
```

The standard streams are the process's own, so `fd_write` on descriptor 1 is `write(2)` on file descriptor 1. Every pointer the module passes is checked against the memory's size before use. With `--dir`, a real directory becomes descriptor 3, and every path is resolved with `openat2(2)` and `RESOLVE_BENEATH`, so the kernel enforces the same confinement that the TypeScript host enforces by counting `..`.

The assembler text that `compileNative` writes beside the shared object shows how the compiled `_start` of section 2 reaches the C functions. Each import is a slot in the instance's context, holding a function pointer and its environment, and an import call is an indirect call through it:

```text
__ctkw_f2:
  sub rsp, 8
.L__ctkw_f2_0:
  mov edi, 1                                    ; fd
  xor esi, esi                                  ; iovs = 0
  mov edx, 1                                    ; iovs_len
  mov ecx, 32                                   ; nwritten
  mov rax, QWORD PTR [rip + __ctkw_ctx + 64]    ; the import slot of fd_write
  mov r15, QWORD PTR [rax + 8]
  call QWORD PTR [rax + 0]
  mov r15, QWORD PTR [rip + __ctkw_ctx + 0]
  mov edi, 7
  mov rax, QWORD PTR [rip + __ctkw_ctx + 72]    ; the import slot of proc_exit
  ...
```

(The comments are added here; the instructions are the backend's output for the hand-built module.)

The C host includes `runtime.h` and links `libctkwasm.so`, both apps/wasm's. In apps/c it was a file of one app built against the headers of another, by path. That is the second fact behind the destination.

## 5. Who uses the layer

Five places in the repository run WASI commands. The table lists what each uses after the move.

| user | engines | imports from ctk-wasm |
|---|---|---|
| apps/c: CLI, tests, corpora, libc-test, real-world ladder | interpreter, V8, native, RV32 emulator | `/wasi`, `/run/interp`, `/run/native`, `/run/profile` |
| apps/c: `rv32emu.ts` (stays in apps/c) | RV32 emulator, through `bindBytes` | `/wasi`, `/run/profile` |
| apps/js: `src/engines.ts` (whole programs) | interpreter (`mid`), V8 (`wasm`), native | `/run/interp`, `/run/native`, `/wasi` |
| apps/workbench: `run-worker.ts`, `doom-worker.ts` | the browser's WebAssembly | `/wasi` |
| apps/c's Doom page (`realworld/doom/web/serve.ts`) | the browser's WebAssembly | serves `/wasi`'s source with its types stripped |
| tools/bench | native | `/run/native`, and the type `MidProgram` |

The browser users explain why the exports are split. `/wasi`, `/run/interp` and `/run/profile` are node-free: they use `TextEncoder`, `performance` and typed arrays, and import only types from other modules. `/run/native` imports `node:child_process` and `node:fs`. If the native runner were part of `/wasi`, a browser bundle importing the host would pull in node's modules and fail to build. Doom's page server shows the constraint most directly: it serves the host's TypeScript file to the browser after stripping its types, so the file has to be loadable on its own. After the move it finds the file through the package's export instead of a relative path into apps/c:

```ts
body: () => stripTypeScriptTypes(readFileSync(fileURLToPath(import.meta.resolve('@go-go-golems/ctk-wasm/wasi')), 'utf8')),
```

## 6. How the gate decides what a change reaches

The gate (`tools/gate`, configured in `.gate.d/`) runs only the suites whose inputs a change edits. What counts as a suite's inputs is defined in `tools/gate/docs/config-api.md` §4:

1. its own workspaces, restricted to `inputs.own` when that is given;
2. every workspace those depend on, by `package.json`, transitively, each by a default rule (`LIB_DEFAULT`: everything except `test/`, `tests/`, `docs/` and Markdown) adjusted by that workspace's `g.inputRule`s;
3. the root `package.json` and `package-lock.json`, and `inputs.paths`;
4. pinned data, toolchain versions, and with `inputs.npm` the workspace list.

Rule 2 is what makes a dependency between apps expensive. Every suite of apps/js (its tests, its type-check, its package ladder `ladder/js`) declared `workspaces: ['apps/js']`, and through `apps/js/package.json` it read all of apps/c's sources, apps/c's dependencies, and so on. A one-line change to apps/c's parser changed the fingerprint of `ladder/js`.

Rule 1 matters for the other direction. The real-world C suites (`.gate.d/36-suites-realworld.ts`) restrict what they read of apps/c to `C_CORE` plus the real-world directories:

```ts
inputs: { own: [...C_CORE, 'realworld/*.ts', 'realworld/wasi/**', `realworld/${name}/**`], tools: ... },
```

and `C_CORE` (`.gate.d/lib.ts`) before this PR was:

```ts
/** ctk-c as its runners read it: the compiler, its headers, its C library and native runtime */
export const C_CORE = ['package.json', 'src/**', 'include/**', 'libc/**', 'native/**'];
```

`package.json` is in it because a suite's behaviour depends on how the package resolves its imports. The consequence is that any edit to `apps/c/package.json` reaches every real-world suite.

The **events** decide which reached suites a run takes. In `.gate.d/90-events.ts`, `test` takes the changed workspaces' own tests, the type-check of every reached workspace, and `spec/native` and `bench` when reached; `checkpoint` adds the tests of reached workspaces and the four representative real-world programs natively; `pr` takes every reached suite as required and the rest as recommended within a budget.

```mermaid
flowchart BT
  subgraph before["before: apps/js → apps/c"]
    direction BT
    W1[apps/wasm<br/>engines] --> P1[packages: toolkit, mid, backend]
    C1[apps/c<br/>compiler + WASI runners] --> W1
    J1[apps/js] --> C1
    J1 --> W1
  end
  subgraph after["after: the runners are apps/wasm's"]
    direction BT
    W2[apps/wasm<br/>engines + WASI runners] --> P2[packages: toolkit, mid, backend]
    C2[apps/c<br/>compiler] --> W2
    J2[apps/js] --> W2
  end
  style C1 fill:#fde2e2
  style W2 fill:#e2f0fd
```

An arrow is a dependency, and the gate reads along it: a suite of the workspace at the tail reads the workspace at the head. Before, apps/js's suites read apps/c. After, apps/js and apps/c read apps/wasm and nothing of each other.

## 7. The two costs of the old dependency

### 7.1 apps/c changes reached apps/js

The diary records the planner's output for an apps/c-only change before the move. `plan` prints what an event would require of a tree and runs nothing. The times in its rows are the gate's configured estimates, not measurements, and the `?` after a fingerprint means the plan was made without the hosts' toolchain versions.

```text
$ npm run -s gate -- plan test --base 71681a1 --changed apps/c/src/front/parse.ts      (before; from the diary)
  changed: apps/c
  request 1: test worktree: 8 demands, 8 items, about 20 core-minutes; expected about 3 min on idle hosts (configured times)
    why: the tests of the workspaces it changed, checks off and on
    required    test/apps/c                             x64        1 item    3.0 min on 4  1a48883fab1b26d2?
    why: the type-check of every workspace the change reaches
    required    typecheck/apps/js                       x64        1 item       12 s on 1  81e9b6784ec31489?
    required    typecheck/apps/workbench                x64        1 item       12 s on 1  45a0709d099edc68?
    required    typecheck/tools/bench                   x64        1 item       12 s on 1  3826d53d99f5b12b?
    why: apps/js's package ladder (the measure of its progress): real npm packages against node, interpreted and compiled whole
    required    ladder/js                               x64        1 item       18 s on 1  7836ae2c642273c7?
    required    ladder/js                               arm64      1 item       18 s on 1  b3b27ff3147e3c86?
    why: for a compiler change: the spec suites natively and the benchmarks' checksums
    required    bench                                   x64        1 item    1.6 min on 2  3becb4f9c8a9f70f?
    required    bench                                   arm64      1 item    1.6 min on 2  323eeda0600b6852?
```

The same command on the PR's final tree, run for this report (it matches the diary's "after" table row for row, including every fingerprint, although the tree hash differs: the commits in between change only `ttmp/`, which is no suite's input):

```text
$ npm run -s gate -- plan test --base 71681a1 --changed apps/c/src/front/parse.ts      (after; run on bfb712c)
plan test on tree 9cc338a007ad against 71681a1: ...
  changed: apps/c
  request 1: test worktree: 5 demands, 5 items, about 19 core-minutes; expected about 3 min on idle hosts (configured times)
    why: the tests of the workspaces it changed, checks off and on
    required    test/apps/c                             x64        1 item    3.0 min on 4  18bde2f34ed98f16?
    why: the type-check of every workspace the change reaches
    required    typecheck/apps/workbench                x64        1 item       12 s on 1  13a4e6cbbe8074f8?
    required    typecheck/tools/bench                   x64        1 item       12 s on 1  183ce5f5af8eb809?
    why: for a compiler change: the spec suites natively and the benchmarks' checksums
    required    bench                                   x64        1 item    1.6 min on 2  78c18b096e2fd615?
    required    bench                                   arm64      1 item    1.6 min on 2  276c4dec95d68d35?
```

`typecheck/apps/js` and both `ladder/js` rows are gone. At `checkpoint`, the diary records that the before-plan also took `test/apps/js` on x64 and arm64; the after-plan run for this report has 12 demands and no apps/js suite: `test/apps/c`, `test/apps/workbench`, `test/tools/bench`, the three C corpora, `bench` ×2 and the four native real-world programs. apps/workbench and tools/bench remain because they still depend on apps/c: the workbench compiles C with ctk-c in the browser, and the benchmarks compile C programs with ctk-c.

The gate's own tests record these plans. `tools/gate/test/plan.test.ts` replays nine recorded pull requests through the planner and compares the suites it selects. Case #26, an apps/c-only PR, changed in fb46d19:

```diff
-  // apps/c alone: no spec suite (apps/wasm does not depend on it), the benchmarks (tools/bench does), and apps/js's
-  // type-check (apps/js depends on apps/c's WASI runners since CTK-JS-003)
+  // apps/c alone: no spec suite (apps/wasm does not depend on it), the benchmarks (tools/bench does), and nothing of
+  // apps/js (it took apps/c's WASI runners from CTK-JS-003 until CTK-JS-009 moved them to apps/wasm)
   '#26': {
-    test: 'bench ladder/js t:apps/c tc:apps/js tc:apps/workbench tc:tools/bench',
+    test: 'bench t:apps/c tc:apps/workbench tc:tools/bench',
```

The other eight cases did not change, because each touches apps/wasm, mid or the backend, which apps/js still depends on. That is the expected shape of the result: apps/js is still reached by everything it actually runs on, and no longer by the C compiler.

### 7.2 A runner export on apps/c reached every real-world suite

The second cost appeared in PR #46. apps/js's whole programs needed `runWasi` and the native runner, which apps/c did not export yet, so PR #46 added two entries to `apps/c/package.json`:

```diff
+    "./run/interp": {
+      "ctk-source": "./src/run/interp.ts",
+      "default": "./src/run/interp.ts"
+    },
+    "./run/native": {
+      "ctk-source": "./src/run/native.ts",
+      "default": "./src/run/native.ts"
+    },
```

The edit changes no C code, but `package.json` is in `C_CORE`, so it changed the fingerprint of every real-world suite. PR #47's description states the result: PR #46 scheduled all of `realworld/*` and `realworld-rt/*` for these two export lines. An apps/js change that does not touch apps/c's files never reached them: the diary's `test` plan for `apps/js/src/engines.ts` before the move has no `realworld*` suite, and neither do its `test` and `checkpoint` plans after it. What the move changes for apps/js is that its next runner need is an edit to apps/wasm, not to apps/c.

## 8. Why apps/wasm, and not a new package

The obvious alternative was a new workspace for the WASI layer, say `packages/wasi`, which apps/c, apps/js and apps/workbench would all depend on. The ticket's decision (index.md, accepted by the user on 2026-12-09) rejects it for a structural reason. The repository's rule is that `packages/` holds libraries and `apps/` holds compilers built on them, and a package must not depend on an app. The runners call apps/wasm's `instantiate`, `hostFunc` and `Instance` (section 3.1), and the native runner builds against apps/wasm's `runtime.h` and `libctkwasm.so` and calls its `compileToSo` (section 4). A package holding the runners would therefore depend on apps/wasm.

The remaining candidate was apps/wasm itself, and three facts favour it. Running a Wasm module on an engine is what apps/wasm already does: its spec runner instantiates modules on the interpreter and as native code, with its own C host `host.c` beside `runtime.c`. WASI is Wasm's system interface, and nothing in the moved code is specific to C; the type the runners take, `{ module, ir, features, profile? }`, mentions no C concept. And apps/wasm depends only on packages (`compiler-toolkit`, `ctk-backend`, `ctk-mid`), so adding the runners there creates no new edge from apps/wasm to another app. apps/c, apps/js and apps/workbench already depended on apps/wasm, either directly or (for the workbench) through apps/c.

The design doc lists the alternatives and why each was rejected:

| alternative | why not |
|---|---|
| a new package under `packages/` | it would depend on apps/wasm's engines: a package depending on an app |
| keep the runners in apps/c and leave re-exports for a while | AGENTS.md's refactor rule: replace directly and delete the old path in the same work; every importer is in this repository |
| keep `wasi-host.c` in apps/c and let `native.ts` take its path | every caller (apps/js, the bench) would need apps/c to name the file, the coupling the ticket removes |

## 9. What moved, and what stayed

### 9.1 The move

| from | to | export |
|---|---|---|
| `apps/c/src/run/wasi-host.ts` | `apps/wasm/src/run/wasi-host.ts` | `@go-go-golems/ctk-wasm/wasi` (node-free) |
| `apps/c/src/run/interp.ts` | `apps/wasm/src/run/interp.ts` | `@go-go-golems/ctk-wasm/run/interp` (node-free) |
| `apps/c/src/run/native.ts` | `apps/wasm/src/run/native.ts` | `@go-go-golems/ctk-wasm/run/native` (node) |
| `apps/c/src/run/profile.ts` | `apps/wasm/src/run/profile.ts` | `@go-go-golems/ctk-wasm/run/profile` (node-free) |
| `apps/c/native/wasi-host.c` | `apps/wasm/src/native/wasi-host.c` | none; built by `run/native` |
| `MidProgram` in `apps/c/src/lower/lower.ts` | `MidProgram` in `apps/wasm/src/runtime.ts` | `@go-go-golems/ctk-wasm` (type) |

The four TypeScript files have 7 to 18 changed lines each, all of them imports and comments: inside apps/wasm they import `../runtime.ts` and `../native/build.ts` by relative path, since a package does not import itself by name. `wasi-host.c` moves unchanged into `src/native/`, beside `runtime.c` and the spec host, so `-I${NATIVE_SRC}` and the rebuild check read one directory. Native builds go to `apps/wasm/out/wasi` instead of `apps/c/out/native`; the design doc keeps them out of `out/native` so that a spec run and a C run do not share a build directory. The host binary keeps its name, `ctkc-wasi`, because the bench, the real-world harness and Doom's SDL host refer to it.

`/run/profile` is a fourth export that the original proposal did not name. apps/c's `test-host.ts` and `rv32emu.ts`, which stay in apps/c, read `-fprofile` counters with `profileFuncs` and `profileOf`, so they need it as a separate entry point; folding it into `/wasi` would make the host module re-export something it does not define.

`MidProgram` becomes apps/wasm's type, built on the `Compiled` type that `instantiate` already took:

```ts
/** A program in mid as the WASI runners (src/run/) take it: a module to instantiate, and where -fprofile's counters
 * are when it was compiled with them (@go-go-golems/ctk-mid's profileMid; readProfile reads them). apps/c's lowered
 * programs are ones (its `Lowered` extends this); so are apps/js's whole programs. */
export interface MidProgram extends Compiled {
  profile?: ProfileLayout;
}
```

apps/c's `Lowered` now extends the imported type, and apps/c's index stops exporting `MidProgram`. Importers were rewritten by a small script over `git grep -l` (20 files) and then by hand where the grep's patterns missed: `memdir.ts` imported `./wasi-host.ts` relatively, and `tools/bench/programs.ts` reached into `../../apps/c/src/run/native.ts` by path. apps/js's `package.json` loses `@go-go-golems/ctk-c`; apps/workbench gains `@go-go-golems/ctk-wasm`, which it had used only through apps/c. `npm install` changed `package-lock.json` by those two lines.

The gate configuration changed in one place. `C_CORE` drops `native/**`, since apps/c no longer has a `native/` directory; apps/c's suites now read the C host as part of apps/wasm through rule 2, as they already read `runtime.c`. `tools/gate/test/same-plans.test.ts`, which checks that a recorded catalogue of suites is unchanged apart from listed differences, gains difference 8 for that glob.

### 9.2 What stayed in apps/c

| file | what it is | why it stays |
|---|---|---|
| `run/test-host.ts` | the host of apps/c's freestanding test programs (`putchar`, `print_*`) | an apps/c test convention, not WASI |
| `run/rv32emu.ts` | runs a WASI command on packages/rv32's emulator | moving it would make apps/wasm depend on `@go-go-golems/rv32`, which only apps/c uses |
| `run/memdir.ts` | loads a host directory into a `MemFS` and writes it back (node) | used only by apps/c's CLI and harnesses |
| `run/midfile.ts` | a program in mid's text format passed between processes (node) | used only by apps/c's real-world harness and the bench |

`rv32emu.ts` is the instructive case. It is a WASI engine runner, and by the argument of section 8 it could belong to apps/wasm, but moving it would add a dependency edge from apps/wasm to packages/rv32 for a single user. It now imports the host and the profile reader from apps/wasm, as every other runner user does. The design doc leaves all four files to move later if another app needs them.

## 10. How it was checked

The diary records two gate runs on the branch, both native only (the interpreter and RV32 emulator suites run only on request). Their verdicts, as the diary quotes them:

```text
PASS  test ctk-js-009/wasi-runners (r2473) on tree 059c3b04d843ea1f after 10:43: 827 items, 827 run, 0 shared, 0 already proven
pass  test/apps/c @x64                     uu        checks-off 223 (1 skipped), checks-on 223 (1 skipped)
pass  test/apps/wasm @x64                  uu        checks-off 276 (2 skipped), checks-on 276 (2 skipped)
pass  test/apps/wasm @arm64                bling     checks-off 278, checks-on 278
pass  test/apps/js @x64                    uu        checks-off 306, checks-on 306
pass  test/apps/js @arm64                  bling     checks-off 306, checks-on 306
pass  test/apps/workbench @x64             uu        checks-off 16, checks-on 16
...
```

```text
PASS  checkpoint ctk-js-009/wasi-runners (r2497) on tree be4a88edef88c7f9 after 10:40: 3366 items, 2548 run, 0 shared, 818 already proven
...
pass  corpus/c-testsuite/native 219 (1 known), corpus/torture/native 1518 (126 known), libc-test/native 120
pass  bench @x64/@arm64         13 per build
pass  realworld/doom/native 8+9 ref, lua 8+35 ref, sqlite 4+5 ref, zstd 14+14 ref
```

r2473 type-checked every workspace because the lockfile changed. r2497 ran on 8e56a8c; the later commits change only the diary. This PR itself reaches the real-world suites, because it edits apps/c's sources and apps/wasm's, and they ran once at `checkpoint`, as expected. Before submitting, the diary records local checks: `tsc` clean in apps/wasm, apps/c, apps/js, apps/workbench and tools/bench; `git grep -n "@go-go-golems/ctk-c" apps/js` empty; apps/c's runner tests (`native`, `profile`, `wasi-fs`, `rv32emu`, `link`) at `pass 58`, `fail 0`; and tools/gate's planner tests failing twice before the expectations were updated and `pass 30` after.

The `pr` run on the final tree is r2518. When this report was written, `gate status` showed it still running:

```text
ACTIVE  pr ctk-js-009/wasi-runners on 9cc338a007ade588 (r2518)
  260 items run, 1427 already proven, 4318 still owed; about 38.9 min of job time not spent
  from HEAD bfb712c on ctk-js-009/wasi-runners, worktree /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-009
  gate code 50618c08dada (the server's)
```

This report therefore records no `pr` verdict.

## 11. The coupling that remains

The move removes the edge from apps/js to apps/c; it does not remove the effect of editing a runner's `package.json`. If apps/js later needs a fifth runner export, the edit goes into `apps/wasm/package.json`, and apps/wasm is a dependency of nearly everything. The planner shows how far such an edit reaches (run for this report on the final tree):

```text
$ npm run -s gate -- plan checkpoint --base 71681a1 --changed apps/wasm/package.json
  changed: apps/wasm
  request 1: checkpoint worktree: 20 demands, 20 items, about 98 core-minutes; expected about 7 min on idle hosts (configured times)
    required    test/apps/c                             x64
    required    test/apps/wasm                          x64, arm64
    required    test/apps/js                            x64, arm64
    required    test/apps/workbench                     x64
    required    test/tools/bench                        x64
    required    test/tools/gate                         x64
    required    ladder/js                               x64, arm64
    required    spec/native                             x64, arm64
    required    spec/native-checked                     x64, arm64
    required    bench                                   x64, arm64
    required    realworld/doom engine=native            x64
    required    realworld/lua engine=native             x64
    required    realworld/sqlite engine=native          x64
    required    realworld/zstd engine=native            x64
  left out for their engine (--engines interp,rv32emu): 8 suites
```

(Rows condensed: one line per suite with its architectures; the estimates and fingerprints are omitted.)

An edit to apps/wasm's manifest reaches more than an edit to apps/c's did, because apps/wasm sits lower in the graph. The difference is in when it happens. The four exports cover everything apps/js imports from the layer today, and an apps/js change confined to its own sources reaches only its own suites: the `checkpoint` plan for `apps/js/src/engines.ts`, run for this report on the final tree, has four items, `test/apps/js` and `ladder/js` on x64 and arm64. The wide reach now applies when the runner layer itself changes, and every user of the layer does run on that code; it no longer applies whenever apps/js needs something new from apps/c.

## 12. For branches that merge this

The PR moves files that four open apps/js branches import. The diary lists what each must change:

- New code imports from `@go-go-golems/ctk-wasm/{wasi,run/interp,run/native,run/profile}` and takes `MidProgram` from `@go-go-golems/ctk-wasm`; apps/js must not re-add `@go-go-golems/ctk-c`.
- CTK-JS-008's `tools/bench/js.ts` changes one import, from `@go-go-golems/ctk-c/run/native` to `@go-go-golems/ctk-wasm/run/native`.
- CTK-JS-005 adds a `stress/js-gc` suite taken when reached at `checkpoint`. Its edits to `plan.test.ts` conflict with case #26: after the merge, #26's `checkpoint` has no `stress/js-gc`, `t:apps/js` or `ladder/js`, because an apps/c-only change no longer reaches apps/js. Every other case keeps `stress/js-gc`.

The brief for this ticket named a "collector stress suite" that an apps/c change should stop reaching; the diary records that no such suite exists on main's `.gate.d/`, and identifies it as CTK-JS-005's `stress/js-gc`.

## 13. Key points

- A WASI host is engine-independent because it touches the program only through a memory-lookup function and an output callback; `bind` and `bindBytes` supply the first after instantiation, and the caller supplies the second.
- Every runner reports exit code, stdout and stderr, and maps a trap to 134 with `wasm trap: …` on stderr, which is what lets apps/js's tests compare `mid`, `wasm` and `native` on the same program.
- The gate's reach follows `package.json` dependencies transitively, so a dependency between two apps makes every change of one a candidate change of the other, whether or not the dependent uses the changed code.
- Restricting a suite's own inputs (`C_CORE`) does not help when the restricted set includes `package.json` and another app needs to add exports to it.
- Code goes to the lowest workspace whose APIs it calls, as long as that does not create a new dependency edge; that rule put the runners in apps/wasm, kept `rv32emu.ts` in apps/c, and ruled out a new package.

## Sources

- Repository: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`, worktree `/home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-009`, branch `ctk-js-009/wasi-runners` at bfb712c; `git log origin/main..origin/ctk-js-009/wasi-runners`, `git diff origin/main...origin/ctk-js-009/wasi-runners`; commits 4ef8d8a and fb46d19 (messages quoted in substance in sections 7 and 9).
- Pull request: `gh pr view 47 --repo go-go-golems/compiler-toolkit` (the description, including the statement about PR #46's real-world scheduling).
- Ticket: `ttmp/2026/12/09/CTK-JS-009--the-wasi-host-and-runners-move-from-apps-c-to-apps-wasm-apps-js-stops-depending-on-apps-c/`: `index.md` (the decision), `design-doc/01-what-moves-to-apps-wasm-its-exports-and-what-stays-in-apps-c.md`, `log/01-diary.md`.
- Code: `apps/wasm/src/run/{wasi-host,interp,native,profile}.ts`, `apps/wasm/src/native/wasi-host.c`, `apps/wasm/src/runtime.ts`, `apps/wasm/package.json`, `apps/js/src/engines.ts`, `apps/c/realworld/doom/web/serve.ts`, `.gate.d/lib.ts`, `.gate.d/36-suites-realworld.ts`, `.gate.d/60-inputs.ts`, `.gate.d/90-events.ts`, `tools/gate/docs/config-api.md` §4, `tools/gate/test/plan.test.ts`, `tools/gate/test/same-plans.test.ts`; PR #46's change to `apps/c/package.json` (`git diff 71681a1^1 71681a1`).
- Outputs run for this report, on bfb712c: the three runs of the hand-assembled module (section 2; scripts and native builds in a scratch directory outside the repository) and its assembler text (section 4); `gate plan test` and `plan checkpoint` for `apps/c/src/front/parse.ts`, `plan checkpoint` for `apps/js/src/engines.ts` and for `apps/wasm/package.json` (sections 7 and 11); `gate status r2518` (section 10). The before-plans and the verdicts of r2473 and r2497 are quoted from the diary.
