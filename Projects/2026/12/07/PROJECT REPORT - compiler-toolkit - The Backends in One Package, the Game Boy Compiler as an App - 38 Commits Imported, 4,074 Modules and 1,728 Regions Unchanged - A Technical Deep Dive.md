---
title: "The backends in one package, the Game Boy compiler as an app: 38 commits imported, 4,074 modules and 1,728 regions unchanged"
aliases:
  - PR #19 compiler-toolkit
  - CTK-021 and CTK-022
  - packages/backend and apps/gb
  - gb-riscv32 in the monorepo
tags: [project, compilers, monorepo, git, risc-v, esp32-p4, gameboy, typescript]
type: project
status: active
created: 2026-12-07
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-022/gb-app (head 5399e8d; code at ce2e1ee), against main at 0985c71 (base 8bd378d)
pull_requests: ["#19 (CTK-021 and CTK-022; open)"]
tickets: [CTK-021, CTK-022, GBRV-012, GBRV-013]
code_revisions: [c80d52f, c3b6aad, 4fac303, 75685ad, 5986abe, ce2e1ee]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A Real C Library and Doom - wasi-libc Built by ctk-c, 120 of 120 libc-tests, Eight Freedoom Demos Equal to gcc Frame by Frame and 53.9 fps on the PicoCalc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - GBRV - Three Game Boy Games Recompiled to RV32 on the PicoCalc ESP32-P4 - One Instruction Table, an Event Horizon and Bit-Identical Frames - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - GBRV - Part 2 - Regions, a Calibrated Cycle Model, Our Own Compiler and Sound on the ESP32-P4 - Structure Before Backend, Measured on the Target - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - One Gate for Three Machines - Missing Results Fail, 26 of 26 Counts Equal, 14 Faults Caught, the Real-World Ladder as 28 Records and Full Checks in 10 to 15 Minutes - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# The backends in one package, the Game Boy compiler as an app

The [[PROJECT REPORT - compiler-toolkit - Backend and Optimizer - Aligned Loops, cmp and cmov, a Whole-Program Alias Rule, Scalar Promotion, Kernels at 1.120 and Doom at 1.30 Times gcc - A Technical Deep Dive|previous report]] (PR #18, CTK-015 phase 4b) ended its list of next steps with one structural item: "Moving the backends to `packages/backend`, still listed in phase 4". Since [[PROJECT REPORT - compiler-toolkit - One IR Under C - Gotos as Edges, a Wasm Structurizer, One Optimizer, Kernels at Main's 1.181, Programs at 1.526 Against 1.922 and luaV_execute a Third the Size - A Technical Deep Dive|One IR Under C]] (PR #16), the C compiler `ctk-c` and the WebAssembly compiler have shared one SSA IR, `mid`, and one set of backends. Those backends still lived inside the Wasm compiler's directory, `apps/wasm/src/backend/`, so the C compiler reached into another application to produce code.

This report covers **PR #19**, which makes two structural changes and no change to generated code. **CTK-021** moves the backends of mid (x86-64, AArch64, RV32 with its legalization, and the mid → Wasm structurizer) into a workspace package, `packages/backend`. **CTK-022** brings gb-riscv32 into the monorepo as `apps/gb`. gb-riscv32 is the Game Boy → RV32 compiler and its firmware for the PicoCalc's ESP32-P4, whose lab phase the two [[PROJECT REPORT - GBRV - Three Game Boy Games Recompiled to RV32 on the PicoCalc ESP32-P4 - One Instruction Table, an Event Horizon and Bit-Identical Frames - A Technical Deep Dive|GBRV]] [[PROJECT REPORT - GBRV - Part 2 - Regions, a Calibrated Cycle Model, Our Own Compiler and Sound on the ESP32-P4 - Structure Before Backend, Measured on the Target - A Technical Deep Dive|reports]] describe. It comes with its history and with its open TypeScript port.

> [!summary]
> - **A package boundary drawn by a dependency rule.** `packages/backend` depends on the toolkit, `packages/mid` and `packages/rv32`, never on an app. Everything that starts from Wasm *bytes* (decoding, validation, translation, the interpreter, `compileWasm`, `roundTrip`, `compileRv32Image`) stays in apps/wasm. The structurizer moved because it is a backend of mid like the other three and shares their register allocator. One cut needed more than a move: the legalized IR's call evaluators now ask a `LegalRunner` interface instead of importing the interpreter.
> - **Identical output was the right oracle for a move, and only for a move.** A script hashed what six targets make of 4,074 spec modules before and after; all 24,444 lines are equal. The repository's gates otherwise require correct output and never identical output. A pure move is the one change for which any difference is a bug, so identity was used as a diagnostic beside the gates.
> - **gb-riscv32's 38 commits came along under `apps/gb`.** `git filter-repo --to-subdirectory-filter` rewrote them, and a merge with unrelated histories brought them in. Because the rewrite is deterministic, the second import (the 27-commit TypeScript branch) landed on the commit the first import had made, and merged with a real base. No ROM is in any rewritten commit. The checks that need ROMs skip without them; the gate passes `--require-roms`, so on the gate a missing ROM is an error.
> - **Golden is a diagnostic, the board is the behavioural check.** All 1,728 regions of three games compile to the same machine code as before, but `npm run golden` is not gated, because the toolkit is shared and the gates never require identical output. On the PicoCalc, compiled Super Mario Land and Metroid II gave 0 differing frame hashes of 30 against the host interpreter, with 95.4 % and 97.1 % of emulated cycles in compiled code. The full gate on the PR head passed: 43 jobs, 434,196 passed, 9,316 skipped, 7 min 10 s.

Section 1 gives the results. Section 2 defines the terms the rest depends on. Sections 3 and 4 cover CTK-021: the package boundary, and how the move was checked. Sections 5 to 10 cover CTK-022: where gb-riscv32 came from, the history import, the workspace app, the ROMs, golden, and the board. Section 11 covers the gate and CI, section 12 the merge of the two branches, and section 13 the failures. The report ends with what the monorepo enables next, open questions, next steps, key points and the inconsistencies found in the sources.

## 1. The results

PR #19 has 51 commits: CTK-022's 11 on the branch's first-parent line, CTK-021's 2, and gb-riscv32's 11 and 27 as rewritten under `apps/gb`. It changes 273 files (25,242 insertions, 374 deletions); 107 of those files and 20,644 insertions are `apps/gb`. Neither ticket changes what a compiler emits. Each claim of "unchanged" below rests on a specific check:

| what | check | result |
|---|---|---|
| x64, x64-checked, a64, a64-checked, RV32 image, Wasm round trip | `scripts/01-output-hashes.ts`, 8bd378d against the moved tree, 4,074 spec modules | 24,444 lines, `cmp` identical |
| Game Boy compiler on toolkit 0.2.0 (workspace) instead of 0.1.0 (npm) | `npm run golden` (diagnostic) | sml 265, metroid2 521, sml2 942 regions; 0 differ |
| GBRV-013 merged (the TypeScript port) | `npm run golden` again, `npm run image-check` | 0 of 1,728 differ; image sizes 806,016 / 1,183,772 / 1,828,668 bytes as before |
| compiled Game Boy code on the PicoCalc | `tools/gbrv.py compare GAME 3000 compiled` | sml and metroid2: 30 hashes, 0 differ |
| every gate of the repository | `npm run gate -- full` on ce2e1ee | PASS: 43 jobs, 97 records, 434,196 passed, 9,316 skipped |

The full gate on the PR head ran 38 suites on uu (x86-64) and 5 on bling (AArch64), native engines only: the 41 suites that run on the interpreter and the RV32 emulator were not selected. Each branch had also passed its own full gate before the merge: CTK-021 with 39 jobs (434,171 passed), CTK-022 with 42 (434,216 after the TypeScript merge).

![Passed results per suite, PR #18's full gate against PR #19's](_assets/ctk-pr19-gate.png)

The figure reconciles the passed counts of the full gate on PR #18's head (cb3e97d, 434,189) and on PR #19's (ce2e1ee, 434,196). The net change is +7, and every suite that changed is accounted for. Ten tests left apps/wasm for packages/backend, so apps/wasm lost 20 results on uu (two checks modes) and 20 on bling. packages/backend gained 20, but on uu only: the gate runs it on uu, while apps/wasm runs on both machines. apps/gb added 22 test results and three Makefile suites. The +2 for packages/mid is PR #18's review fix 9b89800, which landed after the cb3e97d run and before the base.

## 2. The concepts, in dependency order

**mid** is the toolkit compilers' shared SSA IR (`packages/mid`). Front ends lower to it: apps/wasm translates Wasm binaries, apps/c lowers C. A **backend of mid** takes a mid module with its module description and produces target code: GNU assembler text for x86-64 or AArch64, an RV32 code image for the ESP32-P4, or a Wasm module.

A **workspace** is a directory with its own `package.json` inside the monorepo; npm links workspaces to each other by name, so `apps/c` imports `@go-go-golems/ctk-backend` without a registry. A package's **entry points** are the paths in its `exports` map; `@go-go-golems/ctk-backend/rv32` is a subpath entry. Every workspace exports its TypeScript sources under the **`ctk-source` condition**, so `node --conditions=ctk-source` runs the sources directly with no build step.

**The gate** (`tools/gate`) runs suites on uu and bling. A **suite** is one command with an expected minimum count per **record** (for a test suite, one record per checks mode: `TK_CHECKS` off and on). `gate full` runs every suite; `gate affected` selects the suites of the workspaces a diff reaches, following `package.json` dependencies. A change to the root lockfile reaches everything.

On the Game Boy side, the **SM83** is the Game Boy's CPU. gb-riscv32's compiler splits each game's code into **regions**, profiles them on training runs, and compiles each region to RV32. The result for one game is a **code image** (`.gbimg`), a relocatable file that the firmware loads from the SD card into executable PSRAM. Code the compiler did not cover runs on the firmware's **interpreter**. The **golden tables** (`apps/gb/tests/golden/*.json`) record, for each region of each game, the size and CRC of its machine code with and without compressed instructions, as gb-riscv32's lab compiler produced it. They hold CRCs, sizes and counts, and no ROM bytes. The **ROMs** are the three commercial games: *Super Mario Land* (sml), *Metroid II* (metroid2) and *Super Mario Land 2* (sml2). They are never committed.

Two quantities describe a run on the board. A **frame hash** is an FNV-1a hash of the emulated screen's 160 × 144 shades at the end of a frame (`gb_frame_hash` in `runtime/gb_core.c`). `compare` runs the same seeded input on the board and on the host's interpreter, and compares a hash every 100 frames and the final cycle count. **Compiled share** is the fraction of emulated SM83 cycles that ran in compiled blocks (section 10).

## 3. The package boundary (CTK-021)

### 3.1 The rule that decides the cut

A directory listing does not say where a package should end. The CTK-021 agent started from a dependency rule instead: **the package depends on the toolkit, packages/mid and packages/rv32, never on apps/**. A file belongs in the package when it turns mid into target code, or runs that code (the RV32 emulator runtime), and needs nothing of the Wasm front end. apps/wasm, apps/c and tools/bench then depend on the package.

Before moving anything, the agent listed every import that crossed the planned boundary. The map was small. Only four files in `apps/wasm/src/backend/` reached outside it. `compile.ts`, `rv32/compile.ts` and `wasm/pipeline.ts` imported the Wasm front end (`binary.ts`, `validate.ts`, `translate.ts`, `encode.ts`). `rv32/select.ts` imported the RV32 legalization in `apps/wasm/src/rv32/`, which lived outside `backend/`.

| moved to `packages/backend/src` | from | what |
|---|---|---|
| `abi.ts`, `common/`, `x64/`, `a64/` | apps/wasm/src/backend | the runtime ABI, the shared allocator, edges, layout, slots; the two native targets |
| `compile.ts` | apps/wasm/src/backend/compile.ts | `compileMid` only |
| `rv32/` | apps/wasm/src/backend/rv32 | selection, machine passes, emission, images, the emulator runtime, the helper library; `compileRv32Mid` only |
| `rv32/legal/` | apps/wasm/src/rv32 (all but `engine.ts`) | the RV32 legalization (i64 pairs, f64 helpers, v128 words) and the IR passes before it |
| `wasm/`, `wasm/encode.ts` | apps/wasm/src/backend/wasm, apps/wasm/src/encode.ts | the structurizer, wasm trees, their emitter, and a `WasmModule` to bytes |

Every file moved with `git mv`, so `git show -M` reports renames and `git log --follow` keeps each file's history. The package's sources are 65 TypeScript files and 15,080 lines at the PR head.

### 3.2 What "starts from Wasm bytes" means

Three functions used to live in the backend directory although they begin with a Wasm binary: `compileWasm`, `roundTrip` and `compileRv32Image`. Each is a composition of the front end with a backend. Decoding, validation and translation belong to the Wasm compiler, so these three stay in apps/wasm, and only their mid halves (`compileMid`, `compileRv32Mid`, `emitModule` with `encode`) move. After the move, `apps/wasm/src/compile.ts` reads:

```ts
import { compileMid, stopwatch } from '@go-go-golems/ctk-backend';
import { emitModule, encode } from '@go-go-golems/ctk-backend/wasm';

/** a Wasm binary to assembler text (`opts.target`: x64, the default, or a64) */
export function compileWasm(bytes: Uint8Array, opts: CompileOptions = {}): Compiled {
  const features = opts.features ?? WASM2;
  const times: Record<string, number> = {};
  const lap = stopwatch(times);
  const m = decode(bytes, { features });
  validate(m, features);
  lap('decode');
  const ir = translate(m, features);
  lap('translate');
  return compileMid(m, ir, opts, times);
}

/** Wasm → mid → Wasm: a binary through translation and the structurizer, as a binary again */
export function roundTrip(bytes: Uint8Array, features: Features = WASM2, opts: EmitOptions = {}) {
  const m = decode(bytes, { features });
  validate(m, features);
  const ir = translate(m, features);
  const { module, funcs } = emitModule(m, ir, opts);
  return { bytes: encode(module), funcs };
}
```

The code is the code it was; only its location and its imports changed. What stays in apps/wasm after the move is everything that needs Wasm bytes or Wasm semantics: the front end, the interpreter runtime, the spec runner and its engines, the engine that runs legalized modules on the interpreter (`rv32/engine.ts`), the node side of the native targets (`native/`: `cc`, `runtime.c`, `host.c`), the P4 firmware and its host tools, and the benchmarks. apps/wasm is now the Wasm front end and its test harness. There are no shims: `index-rv32.ts`, ctk-wasm's `./rv32` export and its re-exports of the backends are deleted, and every importer was updated directly. The repository's refactor rule says to replace directly rather than keep old paths alive.

### 3.3 Why the structurizer is a backend

The task left open whether `wasm/` (mid → Wasm) should move. It moved, for three reasons recorded in the design doc. First, it takes mid in and gives target code out, which is the definition of a backend; CTK-015's design already calls it "a target beside x64, a64 and rv32". Second, it shares `common/` with the other three: `locals.ts` allocates Wasm locals with `common/regalloc.ts`, and `pipeline.ts` splits edges with `common/edges.ts`. Left behind, it would have made apps/wasm import the package's internals, which a package boundary should prevent. Third, its main user besides apps/wasm's round trip is apps/c, whose `wasmBinary` emits ctk-c's mid as Wasm. After the move apps/c takes every backend from one package, and it takes from apps/wasm only what apps/wasm is: the interpreter (`instantiate`, `hostFunc` in `host.ts` and `wasi.ts`), the front end (`midfile.ts` reads a mid file through `decode`, `validate`, `translate`) and the native build (`ctk-wasm/native`).

### 3.4 Three entry points

The package has three entry points: `.` for the native targets (`compileMid`), `./rv32` for `compileRv32Mid`, the image ABI, the emulator runtime and the legalization, and `./wasm` for `emitModule` and `encode`. The design reason is load cost: importing one target should not load the others. The RV32 backend carries a generated helper library (`rv32/helpers-lib.ts`, the f64 soft-float helpers as RV32 code). Before the move, `index-rv32.ts` kept it out of `@go-go-golems/ctk-wasm`'s main entry for the same reason, and an apps/wasm user that only interprets Wasm never pays for it.

The package also checks its sources with no host types: `tsconfig.src.json` compiles `src/` against ES2022 alone, because the backends also run under QuickJS on the P4. The first run of that check failed, and section 13 shows how.

### 3.5 `LegalRunner`: the one cut that needed more than a move

The RV32 legalization rewrites a Wasm-shaped module into the `wasm-rv32` IR, in which an i64 is two i32 words, an f64 is a pair handled by helper calls, and a v128 is four words. That IR has an evaluator, so the spec runner can execute a legalized module on the interpreter (`spec --rv32`) and check legalization separately from code generation. The evaluators for `call` and `call_indirect` used the interpreter's runtime directly: `legal/ir.ts` imported `FuncInst` and `invoke` from `apps/wasm/src/runtime.ts`, because a call must keep word pairs inside one instance and convert at the boundary when it leaves the module. That import pointed from the package into an app, which the rule forbids.

The fix gives the IR an interface and moves the bodies to the code that owns the interpreter:

```ts
/**
 * What an instance of a legalized module has as its `ir`: the calls, which take and return legalized values (an i64 or
 * f64 as two words, a v128 as four). A function of the same instance runs directly; any other (an import, a host
 * function, a function of another instance) is called with Wasm values, converted at the boundary (boundary.ts).
 */
export interface LegalRunner {
  /** call function `func` of the module */
  call(ctx: LegalContext, func: number, args: unknown[]): unknown[];
  /** call the function at index i of table `table`, which must have the module's type `sig`; traps otherwise */
  callIndirect(ctx: LegalContext, table: number, sig: number, i: number, args: unknown[]): unknown[];
}
```

The evaluators call `ctx.ir.call(…)`, exactly as mid's own call evaluators ask `MidRuntime.call`. In apps/wasm, `rv32/engine.ts` declares `class LegalModule implements LegalRunner`. Its `callIndirect` holds the table checks and trap messages that used to be in the IR (`undefined element`, `uninitialized element`, `indirect call type mismatch`). The code is the same code in another file. Only the interpreter runs it, never the code generator, so the output hashes of section 4 cannot see this change. The tests that exercise it (rv32-legalize, rv32-simd, rv32-spec, simd in apps/wasm) passed on the laptop and in the gate.

### 3.6 The graph before and after

![Workspace dependencies before and after PR #19](_assets/ctk-pr19-packages.png)

The figure is drawn from the `package.json` files at the base (8bd378d) and the head (5399e8d). One edge disappears: apps/wasm no longer depends on packages/rv32, because only `index-rv32.ts` used it. apps/c now depends on packages/rv32 directly, for `CycleModel` and `P4_V1`, which `index-rv32.ts` used to re-export. apps/gb enters depending on the toolkit alone. It does not use mid or the backends yet; section 14 explains what would change that.

## 4. Checking a move: identical output as the oracle

### 4.1 The rule, and the exception

The root `AGENTS.md` states the repository's gating rule in its heading: "Gates: correct output, not identical output". A compiler change may change generated code in any way, provided every program still behaves correctly. Byte-identical output is never required, because the backends serve several targets, and freezing one target's output would block improvements for all of them. The gates check behaviour: spec suites, differential tests against a reference, checksums.

A move is different. It changes where code lives and what imports what; it is not supposed to change a single instruction. For a move, *any* difference in output is a bug, so identity is the precise oracle. It is precise because it is stronger than the gates: a changed register choice that still computes correct results would pass every gate but fail an identity check, and in a move that change would point to a file that moved incompletely or an import that resolved to a different copy. The CTK-021 agent therefore ran identity as a diagnostic beside the gates, not as a new gate. It runs once, on the move, and is not added to the gate.

### 4.2 The script

`ttmp/2026/12/07/CTK-021--…/scripts/01-output-hashes.ts` loads either layout of the tree and hashes six outputs per module:

```ts
const before = existsSync(resolve(tree, 'apps/wasm/src/backend/compile.ts'));
const { compileWasm } = await load(before ? 'apps/wasm/src/backend/compile.ts' : 'apps/wasm/src/compile.ts');
const { compileRv32Image } = await load(before ? 'apps/wasm/src/backend/rv32/compile.ts' : 'apps/wasm/src/rv32/compile.ts');
const { roundTrip } = await load(before ? 'apps/wasm/src/backend/wasm/pipeline.ts' : 'apps/wasm/src/compile.ts');
...
    x64: attempt(() => compileWasm(bytes).asm),
    'x64-checked': attempt(() => compileWasm(bytes, { checked: true }).asm),
    a64: attempt(() => compileWasm(bytes, { target: 'a64' }).asm),
    'a64-checked': attempt(() => compileWasm(bytes, { target: 'a64', checked: true }).asm),
    rv32: attempt(() => compileRv32Image(bytes).image),
    rt: attempt(() => roundTrip(bytes).bytes),
```

`attempt` prints the first 16 hex digits of a sha256, or `error:` and the first line of the message when a target refuses the module. Refusals are compared as well, because a move must not change which modules a backend rejects. The base tree was a detached worktree of 8bd378d with its own `npm ci`. The module list was all of the spec suite's v1 modules and every third of v2's (`ls $SPEC/v2/*.wasm | awk 'NR%3==0'`), 4,074 modules in all. The result was 24,444 lines on each side (4,074 × 6), and `cmp` found them identical. 15,648 of those lines are refusal messages, for the spec's deliberately invalid and malformed modules, so about 8,800 lines are hashes of generated code.

### 4.3 What the check does not cover

The check samples a third of v2, not all of it. It covers code generation, not the interpreter-only path of section 3.5. And it covers what `compileWasm`, `compileRv32Image` and `roundTrip` produce, not ctk-c's path from C. ctk-c calls the same `compileMid` and `compileRv32Mid`, so a move that kept these three entry points identical leaves little room for a difference there. The gate's apps/c suites and the real-world ladder, which passed, cover the rest.

## 5. gb-riscv32 before the move

gb-riscv32 has had three lives. The lab (`2026-12-04--gb-riscv32`, tickets GBRV-001 to GBRV-011) built the recompiler, the event-horizon interpreter, a calibrated cycle model and a compiler on the toolkit, as the two GBRV reports describe. GBRV-012 made a clean repository from it, `go-go-golems/gb-riscv32`. Its plan kept one compiler, the lab's toolkit compiler, run on the host only ("compiler is too slow for P4": all of Super Mario Land took 65 minutes under QuickJS), with code images on the SD card and the interpreter for the rest. GBRV-012's last step validated it on the board: all three games gave the host's frame hashes, cycle counts and sound hashes, and the loader refused a damaged image, an image for another runtime and an image from another ROM, each with its reason.

GBRV-013 then ported the compiler, tests and tools from JavaScript to TypeScript (gb-riscv32's PR #1, 27 commits, open when CTK-022 started). The port ended with 44 TypeScript files and 9,926 lines, golden-clean on all 1,728 regions. It also found two real defects. `compilerId()`, which names the compiler in each image by a hash of `compiler/`'s files, hashed only `.js` and `.json`, so every renamed file dropped out of the hash; it was fixed with a test. And `callsIn` in `hir/passes.ts` called `b.values('call')` on a block, whose `values()` takes no kind, so the pass listed every value's `f` attribute, not only calls'. That one was left as it was, under a NOTE, because fixing it may change inlining decisions; on the three games it changes nothing.

The user asked whether gb-riscv32 should move into compiler-toolkit as an app ("the other repo is an experimet") and answered "yes" to the coordinator's recommendation. The design doc gives three reasons: in the monorepo, gb can use mid's optimizer and the RV32 backend, which are not on npm; there is one P4 platform to share instead of separate firmwares; and the gate covers it.

## 6. A history-preserving import

### 6.1 filter-repo, not subtree

The requirement was that `git log -- apps/gb` show gb-riscv32's commits. `git subtree add --prefix=apps/gb` does not meet it. A subtree merge keeps the original commits with their paths at the repository root and records the prefix only in the merge, so a path-limited log shows the merge commit alone.

`git filter-repo --to-subdirectory-filter apps/gb` rewrites every commit so that its tree is the old tree under `apps/gb/`. The rewritten commits then carry the `apps/gb/` paths themselves, so both `git log -- apps/gb` and per-file `git log --follow` work. The rewrite must not touch the source checkout, so it ran on a scratch clone:

```sh
git clone --no-local -q /home/manuel/code/wesen/go-go-golems/gb-riscv32 /tmp/ctk022-scratch/gb
cd /tmp/ctk022-scratch/gb && git filter-repo --to-subdirectory-filter apps/gb --force
# in the monorepo
git fetch /tmp/ctk022-scratch/gb main:refs/ctk022/gb-history
git merge --no-ff --allow-unrelated-histories refs/ctk022/gb-history     # c3b6aad
```

Before the merge, the agent checked the rewritten history for ROMs with `git log --all --name-only --format= | sort -u | grep -E '\.(gb|gbc|sav|gbimg)$|/roms'`. It printed nothing: the `roms` link had always been ignored in gb-riscv32. The merge gives the monorepo a second root commit. The diary lists that for review, since the alternative was a squash that would have lost the history.

### 6.2 The cost: every hash changes

A rewritten commit has a new tree, so it has a new hash. GBRV-012's diary and `apps/gb/docs/provenance.md` quote the original hashes, so the design doc keeps the map from filter-repo's `commit-map`: 4d64efd → 9180018 (the skeleton and golden tables) through 1e32fdf → 506e996 (gb-riscv32's main). CTK-022's diary Step 6 lists all 27 GBRV-013 pairs, from 1a3b4b6 → b990278 to e9f6bd5 → b0459f0.

### 6.3 The second import, and why it had a merge base

The first import brought gb-riscv32's main. Its open PR #1 was found missing only after that import, and the user then decided to archive gb-riscv32, so the TypeScript branch had to come in too. A second import of the same repository could have produced a second, disconnected copy of the shared history. It did not, because filter-repo's rewrite is deterministic. Given the same commits and the same filter, it produces the same trees, the same metadata and therefore the same hashes. The branch's parent, gb-riscv32's 1e32fdf, became 506e996 again, which is the commit already in the monorepo. The TypeScript branch thus had a real merge base, and `git merge` saw 27 new commits on top of known history, not 38 unrelated ones.

![PR #19's commits as lanes](_assets/ctk-pr19-history.png)

The merge (5986abe) still conflicted, because CTK-022 had already changed files that the TypeScript branch also changed or renamed:

- **modify/delete:** `.github/workflows/ci.yml` and `package-lock.json`, deleted by CTK-022, modified by GBRV-013; `tests/image/check.mjs`, renamed to `check.ts` by GBRV-013, modified by CTK-022;
- **content:** `Makefile`, `README.md`, `compiler/image.ts`, `docs/image-format.md`, `package.json`, `tests/golden/check.ts`, `tools/gbrv.ts`, `tools/golden-from-lab.ts`.

The resolution took the TypeScript side of every content conflict (`git checkout --theirs`) and then re-applied CTK-022's changes to the TypeScript files by hand. `tools/roms.mjs` became `tools/roms.ts`, `tests/games.mjs` became `checkedGame` in `tools/inputs.ts`, and `npm run check` became a real `tsc` run. Taking one side whole and re-applying the other side's intent is easier to review than a line-by-line merge, because each re-applied change is one of a short list. Every check passed on the first run after the merge.

After both imports, `git log --oneline -- apps/gb` lists 40 commits: 11 from gb-riscv32's main, 27 from GBRV-013, and CTK-022's 4fac303 and 5986abe. The tickets GBRV-012 and GBRV-013 moved from `apps/gb/ttmp/` to the root `ttmp/2026/12/05/`, so `docmgr` sees one ticket tree and the gate's rule for ticket folders applies to them.

## 7. A workspace app on the workspace toolkit

As a separate repository, gb-riscv32 used `@go-go-golems/compiler-toolkit` 0.1.0 from npm, the JavaScript version. In the monorepo, `apps/gb/package.json` (`@go-go-golems/ctk-gb`, private) takes the toolkit through the workspace (`*`), which is 0.2.0, the TypeScript version. Every node invocation in the npm scripts and the Makefile's `NODE` runs with `--conditions=ctk-source`.

The upgrade broke nothing in the compiler's use of the toolkit. A JavaScript consumer that only calls `tk` at run time does not see the 0.1.0 → 0.2.0 change, provided it runs with the source condition or against a built `dist/`. One thing did break: a path. `compilerId()` read the toolkit's version from `apps/gb/node_modules/…/package.json`, and a workspace has no such directory. The fix resolves the package through node, `import.meta.resolve('@go-go-golems/compiler-toolkit/package.json')`. After it, `npm run golden` reported 0 differing regions of 1,728, so the toolkit version did not change the generated code.

Before GBRV-013 came in, `npm run check` was `tools/check.mjs`, which imported the 29 compiler modules and ran `node --check` on 16 scripts. One module could not be imported: `compiler/sm83/gen-interp.js` is a script that writes `runtime/gen/interp_ops.inc` when it is imported, so it was only syntax-checked. After the merge, `npm run check` is `tsc -p tsconfig.json` with `customConditions: ["ctk-source"]`, and `npm test` runs it first.

## 8. ROMs kept out of git

The ROMs are copyrighted, and the repository's first rule is that they never enter git. The root `.gitignore` now ignores `*.gb`, `*.gbc`, `*.sav` and `roms` for the whole tree. Nothing derived from ROM bytes is committed either: profiles, records and images stay under `apps/gb/build/`. Without the ROMs in the repository, every script needs to find them somewhere, and every check needs a defined behaviour when they are absent.

**The lookup** is one function, used by the TypeScript tools, `train.sh`, `fw-build.sh` (which passes the directory to the firmware build as `GBRV_ROMS`) and, re-implemented, `tools/gbrv.py`:

```ts
/** the places looked at, in order */
export function romDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.GB_ROMS) dirs.push(resolve(process.env.GB_ROMS));
  if (process.env.CTK_THIRD_PARTY) dirs.push(join(resolve(process.env.CTK_THIRD_PARTY), 'gb-roms'));
  dirs.push(resolve(app, '..', '..', '..', '_third_party', 'gb-roms'));
  return dirs;
}
```

The last default, `_third_party/gb-roms` beside the checkout, is where apps/c keeps its third-party data on the laptop, so all worktrees share one copy and no environment variable is needed there. On uu, `$CTK_THIRD_PARTY` is `~/ctk-uu/_third_party`. The copies on the laptop and uu are read-only and sha256-identical to gb-riscv32's (`3080bcc2eb9965de`, `42045a1642f77b56`, `49fbd2f61f953d5e`). bling has none, so the ROM suite runs on x86-64 only.

**The skip** belongs to the one reader of a game's inputs:

```ts
export function checkedGame(repo: string, game: string, what: string) {
  if (!romPath(game)) {
    if (process.argv.includes('--require-roms')) throw new Error(`${what} ${game}: ${noRom(game)} (--require-roms)`);
    console.log(`${what} ${game}: SKIP: ${noRom(game)}`);
    return null;
  }
  const profDir = join(repo, 'build/games', game, 'prof');
  if (!existsSync(profDir) || !readdirSync(profDir).some((f) => f.endsWith('.txt')))
    execFileSync(join(repo, 'tools', 'train.sh'), [game], { cwd: repo, stdio: ['ignore', 'inherit', 'inherit'] });
  return readGame(repo, game);
}
```

Without ROMs, a check prints why and exits 0. This is the right behaviour on a contributor's machine and in GitHub CI, where the ROMs cannot be. The gate needs the opposite: a gate run on uu that silently skipped the three games would report a pass for checks that never ran, which is the failure the gate was built to prevent (its rule is that missing results fail; see [[PROJECT REPORT - compiler-toolkit - One Gate for Three Machines - Missing Results Fail, 26 of 26 Counts Equal, 14 Faults Caught, the Real-World Ladder as 28 Records and Full Checks in 10 to 15 Minutes - A Technical Deep Dive|One Gate for Three Machines]]). The gate suite therefore runs `npm run image-check -- --require-roms`, and on the gate a missing ROM is an error. The CTK-022 agent tested both paths with an empty `GB_ROMS` directory. Without the flag, the check printed `image-check sml: SKIP: no ROM for sml ('Super Mario Land (World) (Rev 1).gb') in /tmp/ctk022-noroms` and exited 0. With it, it threw `Error: image-check sml: no ROM … (--require-roms)` and exited 1. The check also trains a game first when its profiles are missing, so a fresh gate host needs only the ROMs.

## 9. Golden: a diagnostic, not a gate

`npm run golden` compiles every region of the three games and compares each region's machine-code size and CRC, with and without RVC, to the lab's tables. In gb-riscv32 this check was the rule: its `AGENTS.md` said "the compiler's output is exact". The TypeScript port relied on it, because a port that must not change behaviour can be checked most strictly by requiring that the machine code not change either. For the same reason as in section 4, that use was legitimate: GBRV-013 was a port, and any difference would have been a bug.

In the monorepo, the same check would be a gate on byte-identical output of a compiler built on a shared toolkit, which the root rule forbids. A toolkit change made for the Wasm or C compiler may legitimately change a Game Boy region's code without breaking the game. The planned move of gb onto mid (section 14) *will* change every region's code. CTK-022 therefore demoted golden to a diagnostic: it says which regions changed, and `apps/gb/AGENTS.md` now states "Behaviour is gated, not machine code".

The gated checks of apps/gb are behavioural or self-consistent:

| suite | what it checks |
|---|---|
| `test/apps/gb` | 11 tests (the compiler on a synthetic program, liveness, inputs, images), checks off and on |
| `gb/cpu-test` | the interpreter against the SM83 specification: 1,462,272 vectors, `0 mismatching vectors` in both bus modes |
| `gb/pie-test` | the P4's PIE (SIMD) renderer emulated against the reference renderer: 2,000 random cases |
| `gb/image-check` | each game's image placed by the C loader at three bases (`4a000000`, `4a123454`, `40800000`) equals direct encoding |

`image-check` compares two paths in the same tree, the C loader's relocation and direct encoding at the same address, not the tree against frozen output, so a code change that keeps the loader correct passes it.

That leaves a gap. Nothing on the host checks that compiled Game Boy code *behaves* like the interpreter; only the board does (section 10). The design doc names the step that closes it: run each game's image on packages/rv32's emulator (`Machine`, which already executes RV32IMFC with exact binary32 arithmetic) against the host interpreter's frame hashes. With that check in the gate, golden could be retired entirely, and gb could move onto mid with a behavioural gate rather than the board alone.

## 10. The board check

One board session validated the moved app. The agent built the firmware from `apps/gb` with all three ROMs from the new directory and flashed only the app partition. It then uploaded images compiled on toolkit 0.2.0 and compared play on the board with the host:

```sh
tools/board-lock.sh acquire ctk-022
taskset -c 0-3 tools/fw-build.sh                          # build/fw/gbrv-p4.bin, 1,510,384 bytes
idf.py -C firmware -B build/fw -D SDKCONFIG=… -D GBRV_GAMES='metroid2;sml;sml2' -D GBRV_ROMS=… -p <by-id port> app-flash
npm run gbrv -- image sml                                 # and metroid2
tools/gbrv.py put build/games/sml/sml.gbimg 2c27ec70/images/sml.gbimg
tools/gbrv.py cmd game sml
tools/gbrv.py compare sml 3000 compiled                   # then metroid2; then sml interp
tools/board-lock.sh release ctk-022
```

`app-flash` must be given the build's own `-D` values. Otherwise ESP-IDF reconfigures the build directory into a different firmware before flashing. The flash wrote 1,510,384 bytes at 0x10000 only (`Hash of data verified.`), which keeps the partition table and the user's `/files` partition intact.

`compare` runs 3,000 frames of seeded input on the board and on `build/host/gbrv-host`, with a frame hash every 100 frames and the cycle count at the end:

| run | result | compiled share | µs/frame | final hash |
|---|---|--:|--:|---|
| sml compiled | 30 hashes compared, 0 differ | 0.9543 | 547.1 | 3146913e |
| metroid2 compiled | 30 hashes compared, 0 differ | 0.9713 | 678.1 | |
| sml interpreted | 30 hashes compared, 0 differ | | 996.6 | 3146913e |

The firmware computes compiled share in `app_main.c` from two counters the runtime keeps:

```c
double run = (double)s->block_cycles + (double)s->interp_cycles;
... "\"compiled_share\":%.4f" ..., run > 0 ? s->block_cycles / run : 0, ...
```

It is a fraction of emulated SM83 cycles, not of wall time. 95.4 % of Super Mario Land's cycles ran in compiled blocks, and the interpreter ran the rest, including code the games execute from RAM. The compiled and interpreted runs of sml end on the same hash (`3146913e`) and the same cycle count (210,501,780). Together with the agreement of all 30 hashes, this means two independent executors of the same ROM and input agree on every sampled frame and on the total time.

The µs/frame numbers are reported, not gated, and were taken from one run each rather than under the README's timing protocol. They match GBRV-012's validation (547.2 and 678.0) to within a microsecond. The image load printed `"regions":265,"blocks":1602,"relocs":19081,"ms":1459` for sml with the info string `toolkit 0.2.0`. The image sizes are unchanged from GBRV-012; only the info string, which names the toolkit, changes the images' CRCs.

The session has two limits. sml2 was not compared: the card still held GBRV-012's sml2 image. And the session ran before GBRV-013 was merged. The TypeScript port changed neither the firmware's C code (only comments) nor the image format, and golden and image-check passed after the merge, so no second session was run. The rebuilt firmware has the same size but a different sha256 (`41312bedd6df…` against `fd9f6fd2a113…`). The diary attributes this to the comment edits and the build metadata ESP-IDF embeds, and did not investigate further.

## 11. The gate and CI

The gate gained four apps/gb suites (`test/apps/gb` and the three in section 9) and a quick-tier `typecheck/apps/gb`, which runs `tsc`. `gb/image-check` declares `data: ['gb-roms']` and runs on uu only. The apps/wasm minimum went from 260/262 to 250/252 (x86-64/AArch64), because ten tests moved out. packages/backend's suite expects 10 per mode.

GitHub CI (`.github/workflows/test.yml`) runs apps/gb without ROMs:

- the root `npm test` now includes apps/gb's, which compile a synthetic program, not a game;
- a step regenerates the interpreter's cases from the instruction table and fails if `runtime/gen` changes;
- a step runs `make host`, `make cpu-test` and `make pie-test`;
- a new job, `gb-firmware`, builds the firmware in `espressif/idf:v5.4.2`, which embeds no games without ROMs. The build checks the compiler's layout file (`gb-layout-rv32.json`) against the firmware's `gb_t`, with one static assert per `runtime/gb_abi.h` entry, so a field the compiled code reads cannot drift from the struct the firmware defines.

When this report was written, both CI jobs on PR #19 (`test`, `gb-firmware`) were still pending; neither had run on GitHub before the PR was pushed.

## 12. One PR from two branches

The two tickets ran in parallel worktrees from the same base, 8bd378d. The user asked for one PR, so `ctk-021/backend-package` was merged into `ctk-022/gb-app` (ce2e1ee), after `origin/main` with PR #18's merge (ea7c5bb). The CTK-022 agent had test-merged the two branches in a scratch worktree earlier; that trial and the real merge conflicted on the same single line. In `tools/gate/test/select.test.ts`, a sanity test checks every suite's workspaces against a fixed allow-list of workspaces outside its fixture. CTK-021 added `packages/backend` to that list and CTK-022 added `apps/gb`; the resolution keeps both:

```ts
assert.ok(WS.some(x => x.dir === w) || ['packages/rv32', 'packages/backend', 'apps/query', 'apps/tensor', 'apps/gb'].includes(w), `${s.name}: ${w}`);
```

The full gate ran on the merge commit (ce2e1ee). The PR's last commit, 5399e8d, changes only CTK-015's `tasks.md`, which reaches no workspace.

## 13. What failed, and how each was found

The diaries record every failure with its exact output. None reached the PR; each shows something about the tools.

- **`git mv` into a directory that already exists.** The CTK-021 agent created `packages/backend/src/rv32/legal` before running `git mv apps/wasm/src/backend/rv32 packages/backend/src/rv32`. Because the target now existed, git moved the directory *into* it, as `src/rv32/rv32/`. It was fixed with a `git mv` of each file one level up.
- **The sources had never been checked without host types.** `tsc -p tsconfig.src.json` failed on APIs the backends always used: `src/common/stopwatch.ts(4,35): error TS2304: Cannot find name 'performance'.` and `Cannot find name 'TextEncoder'` in `wasm/encode.ts` and `x64/module.ts`. apps/wasm had never had such a check, so this was not a regression. Rather than change code during a move, the agent declared exactly these two names in `packages/backend/host.d.ts`, which only the src-only check includes, with a note on where they are used.
- **The gate's own sanity test, twice.** Each branch registered a suite for a new workspace, and each time `tools/gate`'s test failed with `AssertionError [ERR_ASSERTION]: test/packages/backend: packages/backend` (and `test/apps/gb: apps/gb`) at `select.test.ts:151`. The allow-list of section 12 had to learn the workspace, and the same line later produced the merge conflict.
- **Shell differences.** `tail -9 file1 file2` is rejected by this `tail` (`option used in invalid context -- 9`), twice. In zsh, `sed … $files` with a multi-line variable passed one argument, since zsh does not split unquoted parameters; the edit was redone with `xargs`.
- **A self-check that was too strict.** The CTK-022 agent edited `tools/gbrv.py` through a Python script that asserted `'ROMS' not in s`. The assertion failed on the new `GB_ROMS` text, and the script stopped before writing anything. The assertion was narrowed and the script rerun.
- **A stray byte at boot.** The first `cmd games` after flashing printed `unknown command � (try help)` before a complete answer: a byte on the line while the board booted.
- **Earlier, in GBRV-013.** Toolkit 0.2.0's publish failed twice on npm's side. The first failure was `E404` while the trusted-publisher entry did not exist. The second was `E403 … OIDC permission denied for this action` while the entry allowed only `npm stage publish`. The third run, from the same tag, published with provenance. The port agent also ran a golden check during another agent's timing run, because its wait loop ended in a gap between two engines. And a wait of the form `until … && ! pgrep -f 'tests/golden/check.ts'` never ended, because `pgrep -f` matched the shell running the loop, whose command line contains the pattern.

## 14. What the monorepo enables next

**Game Boy on mid.** gb's compiler has its own Host IR, its own O2 passes (`compiler/hir/passes.ts`) and its own RV32 backend (`compiler/rv32/`). In the monorepo it could lower SM83 regions to mid and use the shared optimizer and `@go-go-golems/ctk-backend/rv32`, which have been tuned against gcc on Doom. The SM83 semantics and region discovery would stay. The gb runtime's ABI (`gb_abi.h`: the `gb_t` fields compiled code reads, `gb_read_slow`/`gb_write_slow`, the exit protocol) would become a mid module description. Every region's code would then change, so the gate must be behaviour, which is why the host-side check of section 9 comes first. A smaller step is also open: GBRV-013 recorded the user's decision that gb-riscv32 use packages/rv32's encoder once it is published. In the workspace, no publication is needed.

**One P4 platform.** Three firmwares now drive the same PicoCalc: `apps/gb/firmware`, `apps/wasm/p4/firmware`, and Doom's builds under `apps/c/realworld/doom/p4/`. Their board code (the ST7789 LCD over SPI, the I2C keyboard, I2S sound, the SD card, the UART console protocol, the executable PSRAM mapping, the board lease) can become one ESP-IDF component, with each app a thin `main` and one partition table that keeps the user's `/files`. gb's image engine, which checks, relocates and cache-syncs an RV32 code blob, is what a Wasm or C image loader on the P4 would need too.

**The rest of the backend's runtime.** `runtime.c`, `runtime.h` and `host.c`, the C side of the native runtime ABI, stay in `apps/wasm/src/native` with the node code that runs `cc`. They can follow into packages/backend once apps/c's native path stops importing apps/wasm's `native/`.

## Open questions

- **Is a second root commit acceptable in the repository's history?** The merge with unrelated histories was the price of keeping gb-riscv32's log under `apps/gb`; the alternative was a squash.
- **Should the `./rv32` entry export the legalization's case tables?** They are exported for apps/wasm's tests. Package-local tests that build mid directly would let those tests move with the package and the export go.
- **Why did the firmware's sha256 change for comment-only C changes?** The diary attributes it to ESP-IDF's embedded build metadata without checking.
- **When should `callsIn` be fixed?** Fixing it would make the pass agree with the book's and change nothing on the three games, but it would diverge from the lab compiler that made the golden tables. Once golden is a diagnostic, that divergence has no cost.

## Near-term next steps

- **The host-side behavioural check:** gb images on packages/rv32's emulator against the interpreter's frame hashes, in the gate and, with a free test ROM, in CI.
- **sml2 on the board** with an image from the monorepo.
- **The CI jobs' first run** on GitHub (`test` with apps/gb, `gb-firmware`).
- **gb on mid,** after the host-side check, and the shared P4 component.
- **go-go-golems/gb-riscv32:** its PR #1 closed with a pointer to PR #19, and the repository archived (the user's decision).

## Key points

- A package boundary is best drawn by a dependency rule (this package may import these, never those) and an import map made before any file moves. Here the map showed four files crossing the boundary and one interpreter dependency that needed an interface.
- A function belongs with the input it starts from: everything that begins with Wasm bytes stayed in the Wasm compiler, and only the halves that begin with mid moved.
- The gates check correct output because identical output would freeze shared code. A pure move or a port is the exception, because there any difference is a bug, so identity is a precise diagnostic for that one change and should not become a gate.
- `git filter-repo --to-subdirectory-filter` keeps a repository's history visible under its new path, and its determinism lets a later branch of the same repository be imported onto the commits already rewritten.
- Data that cannot enter git needs one lookup, a skip with a reason for contributors and CI, and an explicit flag that turns the skip into an error where the check must run.
- On the board, compiled Super Mario Land and Metroid II agreed with the host interpreter on every sampled frame, with 95.4 % and 97.1 % of emulated cycles in compiled code. The board is the only behavioural check of compiled Game Boy code until the host-side emulator check exists.

## Inconsistencies in the sources

- **The size of what moved.** The PR body says the move covers "about 11,000 lines". No record supports this number. `packages/backend/src` at the PR head is 65 TypeScript files and 15,080 lines (12,215 without blank and comment lines). `apps/wasm/src/backend` alone at the base 8bd378d was 48 files and 12,426 lines, before the legalization (`rv32/legal/`, 2,300 lines now) and `encode.ts` joined it. This report uses the measured numbers.
- **`typecheck/apps/gb` "in the gate".** The PR body lists it among the gate's suites without saying that it is a quick-tier suite (`npm run gate` on the laptop); the full run's 43 jobs do not include it. The design doc says so.
- **The passed totals across the branch's runs.** CTK-022's last full gate before the merge passed 434,216 results and the PR head's 434,196, 20 fewer, although no test was removed. The difference is bling's apps/wasm (section 1): packages/backend's 10 tests run on uu only, so the move removed 10 × 2 results from bling. The PR body gives both numbers in different places without this explanation.
- **A stale file name.** CTK-022's `tasks.md` still says `tools/roms.mjs`, which became `tools/roms.ts` in the GBRV-013 merge.

## Project files

- Tickets (on `ctk-022/gb-app` and `ctk-docs/coordinator`): `ttmp/2026/12/07/CTK-021--packages-backend-…/` (design doc `design-doc/01-packages-backend-boundary-public-api-importers.md`, diary `log/01-diary-backend-package.md`, `scripts/01-output-hashes.ts`, `various/gate-full-c80d52f.md`); `ttmp/2026/12/07/CTK-022--apps-gb-…/` (design `design/01-design-gb-riscv32-as-apps-gb.md`, diary `log/01-diary-gb-app.md`); `ttmp/2026/12/05/GBRV-012--…/` and `ttmp/2026/12/05/GBRV-013--…/`.
- packages/backend: `packages/backend/src/{index.ts,rv32/index.ts,wasm/index.ts}`, `packages/backend/src/rv32/legal/ir.ts` (`LegalRunner`), `packages/backend/host.d.ts`, `packages/backend/package.json`.
- apps/wasm after the move: `apps/wasm/src/compile.ts`, `apps/wasm/src/rv32/{compile.ts,engine.ts}`.
- apps/gb: `apps/gb/AGENTS.md`, `apps/gb/package.json`, `apps/gb/tools/{roms.ts,inputs.ts}`, `apps/gb/compiler/image.ts` (`compilerId`), `apps/gb/tests/golden/`, `apps/gb/firmware/main/app_main.c` (`compiled_share`).
- Gate and CI: `tools/gate/suites.ts`, `tools/gate/test/select.test.ts`, `.github/workflows/test.yml`; the PR head's run `tools/gate/out/pr19-full.log` and its record `tools/gate/out/runs/gb-app-20261207-152238-6607.json` in the worktree `compiler-toolkit-wt/gb-app`.
- Figures: `_assets/ctk-pr19-{gate,packages,history}.png`, made by `ttmp/2026/12/07/CTK-022--…/scripts/01-vault-report-pr19-figures.py` (on `ctk-docs/coordinator`) from git and the two full-gate run records.
