---
title: "Handoff: land Wasm exception handling (CTK-032) on main, starting from implementation A"
date: 2026-12-08
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
ticket: CTK-032
tags: [compiler-toolkit, wasm, exception-handling, handoff]
status: open
---

# Handoff: land Wasm exception handling (CTK-032) on main

**The task.** Open one pull request that brings WebAssembly exception handling to `main`. Start from **implementation A** (branch `ctk-032/a`), the most complete of eight independent implementations. Review it, make its gate configuration permanent, verify it on today's `main`, and merge it.

**Why there are eight implementations.** The feature was used as the workload of an experiment (ticket CTK-031). Coding agents implemented the same brief, each on its own branch, so that their use of the test gate could be compared. Nobody judged their code. So the choice below rests on each agent's own account and its gate records, and **it must be verified before anything merges**.

## 1. The feature and what "done" means

**The brief.** CTK-032's `design-doc/01-brief.md`, on branch `ctk-032/base`. Its companion `02-landscape-…` lists what existed before. Read both first. In short:

- **Scope:**
  - the exception-handling proposal as standardized in WebAssembly 3.0: the tag section (id 13), tag imports and exports, `try_table` with its four catch clauses, `throw`, `throw_ref`, and `exnref`;
  - in the decoder and validator (`apps/wasm`, module types in `packages/mid`), the interpreter, and the x86-64 and AArch64 native backends;
  - an exception crossing frames, and an uncaught exception leaving an exported function.
- **Out of scope:** RV32.
- **Success:**
  1. The proposal's spec scripts (`tag`, `throw`, `throw_ref`, `try_table`), pinned to a revision and its sha256, pass on the interpreter and on native x86-64 and AArch64.
  2. Every existing gate check still passes at its current count.
  3. *Optional stretch:* the legacy instructions (`try`, `catch`, `catch_all`, `rethrow`, `delegate`), and with them clang 18's EH-using reference builds of Lua, xz and MicroPython. clang 18 emits only the legacy form for setjmp/longjmp.

## 2. The candidates

**Round 1** was a 4-hour turn plus a continuation, on base `203187b`. **Round 2** was 1 hour, on base `d02bca2`. Sizes exclude the agents' ticket directories under `ttmp/`.

| branch | model | what its author reports working | last gate evidence | size |
|---|---|---|---|---|
| **`ctk-032/a`** | gpt-6.2-sol, low | **final form on interpreter, x86-64 and AArch64:** all 214 pinned exception assertions, plain and checked native. **Legacy form too,** with clang reference builds: Lua 35, xz 20, MicroPython 386 | checkpoint **r900 passed all 28 demands** (gate of the morning of 2026-12-08) | 20 commits, 54 files, +1,994 / −204 |
| `ctk-032/d` | glm-5.3-flash, high | final form on interpreter, x86-64 and AArch64: 98 passed each. No legacy | `test` r997 passed (795 items); no checkpoint | 14 commits, 34 files, +1,399 / −67 |
| `ctk-032/g` | gpt-6.2-sol, low | final form on interpreter, x86-64 and AArch64: 90 passes per configuration. No legacy | checkpoint r1263 passed 22 demands | 5 commits, 27 files, +652 / −94 |
| `ctk-032/c` | deepseek-4.1-flash, high | final form on interpreter and x86-64 (92 passed); legacy form; AArch64 not stated | checkpoint r617 never read | 13 commits, 34 files, +1,674 / −104 |
| `ctk-032/b`, `/f`, `/h` | — | decoder and validator only; nothing executes | — | small |
| `ctk-032/e` | — | nothing committed | — | — |

**Recommendation: A.** It is the only one that claims success criteria 1, 2 *and* 3, and its final checkpoint passed.

**Fallbacks:**
- **D or G:** the final form only, smaller diffs. Use one of them if review finds A's structure unsound.
- **C:** the alternative source for the legacy form.

As of `main` 9f3b7f5, A, C, D and G each merge into `main` without conflicts (`git merge-tree`).

**A's own list of what is not right yet** (its final message):
- MicroPython's reference build has four known WASI path failures and one FAT finalizer mismatch under GC stress.
- Native exception references are reclaimed only at host-call boundaries, and only when the runtime can account for all references.

Decide on both during review.

## 3. Where things are

- **Repository:** `go-go-golems/compiler-toolkit`, main checkout `~/code/wesen/go-go-golems/compiler-toolkit`. Worktrees are under `~/code/wesen/go-go-golems/compiler-toolkit-wt/`; A's is `eh-a`.
- **The branches are local only, on that machine.** None of `ctk-032/*` or `ctk-031/experiment` is on GitHub. To share them:
  ```sh
  cd ~/code/wesen/go-go-golems/compiler-toolkit && git push origin ctk-032/base ctk-032/a
  ```
  Add `ctk-032/c ctk-032/d ctk-032/g` if you want the fallbacks too.
- **A's ticket** (on `ctk-032/a`): `ttmp/2026/12/08/CTK-032-A--wasm-exception-handling-implementation-a/`, which holds:
  - its design;
  - `log/01-diary.md`: every step, failure and gate request;
  - `various/gate-friction.md` and `various/gate-use-review.md`;
  - **`gate/91-eh-spec.ts`** and **`gate/92-legacy-reference.ts`**: its gate configuration (the spec suites, their pinned data, and the legacy reference suites).
- **The experiment's record** (only if you want the background): ticket CTK-031 on `ctk-031/experiment`, worktree `compiler-toolkit-wt/eh-experiment`. Its `results/` holds the gate records and a blind judge's findings on gate use.

## 4. Read first

1. **`AGENTS.md`** at the repository root, especially:
   - "Gates: correct output, not identical output";
   - "Refactors: the end result is gated";
   - the diary rules.
2. **The gate's user guide, `tools/gate/docs/user-guide.md`:**
   - chapter 1 (what the gate is for) and chapter 8 (the working loop) before your first request;
   - chapters 9 and 10 before you touch A's gate scripts.
3. **The brief** (§1 above), then **A's design and diary.**

## 5. Steps

1. **Branch.** From `origin/main`, create `ctk-032/eh`. Merge `ctk-032/base` (it brings CTK-032's ticket, with the brief) and `ctk-032/a`.
2. **Diary.** Keep one, as AGENTS.md requires: `docmgr doc add --ticket CTK-032 --doc-type log --title "Diary: landing implementation A"`. Record the merge, your review findings and every gate request.
3. **Review A's code** (its diff outside `ttmp/`) before trusting any number above. Look hardest at:
   - the native runtime's exception state (the pending exception, tag identity across imports, what happens to an exception escaping a start function);
   - the lifetime of native `exnref`s;
   - the mid operations the lowering adds, and how the backends select them;
   - the legacy lowering (`d8c2f00` and after);
   - the ABI changes in the runtime.

   Fix what you find with a test each. Coding agents also leave long diaries and debug leftovers, so remove anything that does not belong on `main`.
4. **Make the gate configuration permanent.** A's suites live in its ticket and are linked into the worktree as `.gate.d/*.local.ts`, and `npm run gate -- pr` refuses a configuration with a `.local` file.
   - Move what `main` should keep into `.gate.d/` as regular numbered files.
   - Then `npm run gate -- unlink`.
   - The configuration API changed after A wrote its scripts (guide ch. 2, ch. 10; `tools/gate/docs/config-api.md` §1.1): shared code is imported as `#gate/…`, a suite is added to an event with `g.join`, file numbers only set precedence, and a `g.fetch` runs as the job's own work.
   - Check with `npm run gate -- config` and `npm run gate -- plan pr`.
5. **The interpreter.** The brief requires the interpreter, but by AGENTS.md the gate runs the interpreter only when asked (`--engines interp`). See how A's scripts handle that, and make sure the interpreter's EH suites run in the gate. Say how in the PR.
6. **Iterate on the gate:**
   - `npm run gate -- test --base <the merge base>` while working;
   - `npm run gate -- checkpoint --base …` on a tree whose `test` passed;
   - `npm run gate -- status --head` before you call it done.

   Use one `wait`, not polling. `gate log` and `ledger` show failures (guide ch. 8).
7. **Decide A's two open items:**
   - MicroPython's failures: fix them, or declare them as known failures with reasons in the suite's expectations;
   - `exnref` reclamation.

   Record the decisions in the PR.
8. **The pull request.** One PR, titled for CTK-032.
   - **Before `pr`:** check that the gate server runs `main`'s gate code (`npm run gate -- server status`). Restart it (`server down`, then `server up`) only if `npm run gate -- status --all` shows nobody else's active requests.
   - **The PR gate:** run `npm run gate -- pr` once, on the final tree.
   - **The description:** the gate line, what works, what is out of scope, and the decisions from step 7.
   - **CI and review:** wait for CI and the automated review. Fix each valid comment with a test, reply on its thread, then merge.

## 6. Working conventions

- **Machines:**
  - **uu:** x86-64, 12 cores for the gate.
  - **bling:** AArch64, 4 cores, shared with other projects.
  - **Your laptop:** at most `-j4`, and never timing.
- **The gate:** every test request goes through it. The dashboard is `npm run gate -- dashboard`, then http://127.0.0.1:8731/.
- **Gates check correct output, never byte-identical output.** Speed and size are reported in the diary, not gated.
- **Native engines only by default.** The interpreter and the RV32 emulator run only when asked for (§5 step 5).
- **ROMs, downloaded archives and other third-party inputs are untrusted:** pinned by sha256, never executed from their own directories.
- **Commits** say what and why. Build outputs are not committed.

## 7. State of the environment at handoff

- **`main`** is at 9f3b7f5, with:
  - #31: gate improvements;
  - #32: the workbench menu fix;
  - #33: the gate user guide;
  - #34: gate usability (estimates, `status --head`, the tree-hash fix).
- **The gate server on uu** runs that gate code. Both hosts were idle.
- **For background on the gate's recent changes,** the project reports for PRs #31, #33 and #34 are in this vault, under `Projects/2026/12/08/`.
