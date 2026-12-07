---
title: "One gate for three machines: missing results fail, 26 of 26 counts equal to the old scripts, 14 faults caught, the real-world ladder as 28 records, and full checks in 10 to 15 minutes"
aliases:
  - CTK-017
  - tools/gate
  - compiler-toolkit PR 15
  - The gate runner
tags: [project, compilers, testing, ci, tooling, typescript, infrastructure]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-017/gate (9a2c5cb at the PR's opening, then the review fix 3b70029; PR #15 open); follow-up ctk-017/declared-inputs (c7d6541, WIP)
package: "@go-go-golems/ctk-gate (private, tools/gate)"
tickets: [CTK-017]
pull_request: https://github.com/go-go-golems/compiler-toolkit/pull/15
source_revision: 9a2c5cb
code_revisions: [b7f501e, 0fc5f53, a48a717, 92b75ad, d6517fe, 0665f97, 9ea9b93, f019689, 429c503, 51bb180, f1a0c14, b1ca179, ad60a61, 7520bb3, 436b6ba, 75419fa, 7d4fd49, 8151e48, 60a278a, 9a2c5cb, 3b70029, c7d6541]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Where the Time Goes - Three Gaps With LLVM at 1.52, 1.13 and 0.918, 73 Live Values Against Clang's 4, and One Shared SSA IR to Win Them Back - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm on AArch64 - A Third Backend on an NVIDIA GB10 - Both Spec Suites, NEON for 236 SIMD Instructions, Hoisted Displacements and 1.15 Times Clang Against wazero's 2.10 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm SIMD and a Loop Vectorizer - 236 Instructions on Three Backends, 52,811 Spec Assertions, PIE Measured and Declined, and 1.150 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit - C11 to WebAssembly, a C Library in C, WASI on Three Engines and 1,455 GCC Torture Tests Passing - A Technical Deep Dive]]"
---

# One gate for three machines: `tools/gate`

compiler-toolkit holds two compilers that are checked on three machines. ctk-c compiles C to WebAssembly; apps/wasm compiles WebAssembly to x86-64, AArch64 and RV32. Before any change lands on main, a fixed set of checks must pass: every workspace's tests, the WebAssembly spec suites on five engines, c-testsuite and GCC's torture tests on three, and the benchmark checksums, on uu (a shared x86-64 machine) and on bling (an AArch64 machine). That set of checks, with the counts each must reach, is the repository's **gate**. The user stated what progress means on 7 December: "I overall care about progress on performance and coverage (i.e., being able to build increasingly complex codebases)." Both depend on the gate. An optimization is progress only if the gate still passes after it, and a new codebase on the real-world ladder is coverage only if some check keeps it passing. The gate is the instrument that turns "faster" and "bigger" into facts.

On 6 December that instrument was a bash script on uu, a second script for bling, and per-ticket wrappers, and it had just reported "all gates passed" after five of its runners had died ([[PROJECT REPORT - compiler-toolkit - Where the Time Goes - Three Gaps With LLVM at 1.52, 1.13 and 0.918, 73 Live Values Against Clang's 4, and One Shared SSA IR to Win Them Back - A Technical Deep Dive|Where the Time Goes]], §12.5). This report covers ticket **CTK-017**, which replaced it with `tools/gate`: one TypeScript tool that answers "does this tree pass?" on the laptop, uu and bling with one command. PR #15 was opened from branch `ctk-017/gate` at 9a2c5cb (+6,708 / −244 lines over 76 files, 27 commits), and CI passed on Node 22 and 24. It deletes `tools/uu/gates.sh`, `gates.expected` and `sync.sh`. This report describes 9a2c5cb; one commit followed it while the report was written, the fix for the review's finding (3b70029, section 7.4).

> [!summary]
> - **Speed.** A full check drives uu and bling at once. On a quiet uu it took **10 min 10 s**, against **13 min 12 s** for the old script on uu plus **3 min 47 s** for bling's suite, two separate commands. Under other agents' load it took 12 min 22 s to 14 min 40 s. The design's goal of about 7 minutes is unproven: by the suites' own estimates the full tier is 97.2 width-minutes of work, 8.1 minutes on uu's 12 cores even if packed perfectly.
> - **Trust.** Every runner writes structured **records**, and a missing record fails. On main's tree the new gate reported the same **26 of 26 counts** as the old scripts. Each of **14 injected faults** fails the run with one sentence that says what happened. The merged tree passed with main's counts: 57 records, 508,556 passing tests and assertions.
> - **Coverage as data.** The real-world ladder (CoreMark, Embench, cJSON, zlib, SQLite, Lua, QuickJS) runs as seven suites with **28 records and 335 passing runs**, and those counts are now expectations. It stays opt-in: 35 min 13 s on uu.
> - **Limits.** A run dies with its driver. The quick tier takes seconds only for changes confined to one small workspace. The rules that decide what a change "affects" are heuristics; one of them was a false green in the design, and the PR's review found another, fixed in 3b70029. A follow-up replaces them with declared inputs; it is a plan, not a result.

Section 1 defines the terms and explains why the old gate was replaced. Section 2 puts the results first: wall time, parity, faults and the ladder. Sections 3 to 7 explain how the tool works: the run, records and verdicts, scheduling, the cache and selection. Section 8 covers the crash that taught the gate to report a lost host, section 9 the switch-over, and section 10 what failed along the way.

## 1. What a gate is, and why this one was rebuilt

### 1.1 Terms

The tool's vocabulary is small, and every later section uses it.

| term | what it is |
|---|---|
| **suite** | one runnable check: a command (an argv array and a directory), how it reports, the architectures it runs on, its width in cores, its expected minutes and timeout, the workspaces whose code it runs, the data it reads, and its expectations |
| **record** | one measured thing, written by the runner: `{ key, passed, failed, skipped, detail }`, e.g. `v1` of the spec runner, `interp` of the torture runner, `checks-on` of a workspace's tests |
| **expectation** | per record key, the minimum number that must pass; a key with no record fails |
| **host** | where suites run: `laptop` (in the worktree), `uu` (x86-64, over ssh) and `bling` (AArch64, over ssh), each with its cores and its slots |
| **tier** | which suites a run takes: `quick` (the laptop, what a change reaches), `affected` (the suites a change reaches, on their hosts), `full` (everything, on uu and bling; what a pull request needs) |
| **run** | one invocation: the tree's hash, the tier, the hosts, every record and verdict, saved as JSON in `tools/gate/out/runs/<id>.json` |
| **width** | the number of cores a job keeps busy; the scheduler packs widths into a host's budget |

The distinction that matters most is between a record and a log. A log is text a runner prints for people. A record is data a runner writes for the gate. The old gate read logs; the new one reads only records.

### 1.2 What went wrong on 6 December

Seven PRs (#10 to #14 and their fixes) were gated on 6 December by hand-run scripts across three machines. The design doc collects what went wrong, and each item became a requirement.

**A false green.** `gates.sh` started the five spec runners in the background, waited for them, and then scraped their logs with awk. This is the code before the fix:

```bash
# tools/uu/gates.sh before b7f501e: the spec stage and the final check
  for p in "${pids[@]}"; do wait "$p"; done
  for e in interp native native-checked rv32 rv32-emu; do
    awk -v e="$e" '/^v[12]: [0-9]+ passed, [0-9]+ failed/ { s = substr($1, 1, 2); print "spec/" e "/" s, $2, $4 }' "$out/spec-$e.log" >> "$res"
    …
  done
…
# every expected key that was measured: at or above its count, nothing failed (corpora report no failure count)
while read -r key want; do
  case $key in '#'* | '') continue ;; esac
  line=$(grep -E "^$key " "$res") || continue
  set -- $line
  [ "$2" -ge "$want" ] || fail "$key: $2 passed, expected at least $want"
  [ "$3" = - ] || [ "$3" = 0 ] || fail "$key: $3 failed"
done < "$here/gates.expected"
```

Two decisions combine into the bug. `wait "$p"` discards the runner's exit status. And `|| continue` treats a key with no result line as "not measured in this run". A runner that dies before printing its summary leaves no line, so its keys are skipped, and the script ends with "all gates passed". The automated reviewer found it on PR #13 by reading the code. The coordinator fixed it in b7f501e and checked both versions with a stub `node` that exits 1 and prints nothing: the old script printed "all gates passed", the fixed one failed every engine. The same day, a fresh copy on uu without `node_modules` made every runner die with `ERR_MODULE_NOT_FOUND`, and only the fix caught it. The design doc names the root cause: results scraped from text, and absence treated as "not measured".

**Drift.** Gating went through four layers of scripts, each of which broke when the tree moved. CTK-006's `27-pr5-review-gates-uu.sh`, run from another worktree, wrapped CTK-011's `18-uu-gates.sh` with a `sed` patch for corpus paths. CTK-012's `05-suite.sh` broke the moment CTK-016 moved the spec data and the benchmark runner. Phase 1 of CTK-015 had to write a replacement into its own ticket. And the corpus runners themselves lived in CTK-008's ticket folder, so the gate depended on a ticket's scripts.

**Copies that were not hermetic.** Stale `node_modules` on bling, a missing `npm ci` on uu, and collisions between copy names.

**Shell fragility.** ssh re-quoting, `| tail` hiding exit codes, `PIPESTATUS` lost in subshells, zsh not splitting variables, and `pgrep -f` wait loops that match their own command line.

**What to run was decided by hand.** The coordinator's choices were right (an AArch64-only fix needs the bling suite only, a docs-only merge needs nothing, #11 merged at a tree identical to the gated one), but nothing recorded them.

**Time.** A full uu run took about 13 minutes with its stages one after another (phase 1's measurement: npm test 3 min 46 s, of which apps/c's tests with checks on were about 116 s; spec 26 s; corpora 7 min 22 s; bench 1 min 34 s). bling's suite came on top, run separately. Several agents gating on uu at once had no queue.

The design doc also states what a gate cannot fix. Every one of those PRs passed its gates, and the automated reviewer still found seven real bugs: the vectorizer's wrong code, three in the C library, the AArch64 array entry, and two in the gate tooling itself. Those need better tests (differential, fuzzing, more real codebases). The gate's job is to run the tests reliably, quickly, and without false greens.

### 1.3 The decisions that follow

| problem | decision in the design (CTK-017 §4) |
|---|---|
| counts scraped from text; absence read as "not measured" | every runner writes records (`--json FILE`); a missing record, a non-zero exit, a count below its expectation, or any failure fails |
| the gate depended on ticket folders | the corpus runners move into `apps/c/corpus/` with `git mv` |
| one script per host, each drifting | one definition: suites and hosts as typed data in `tools/gate/suites.ts` and `hosts.ts`; the bling suite is the same suites on another host |
| copies not hermetic; shell quoting | a per-run copy of exactly the tree's files; `npm ci` keyed by the lockfile's hash; spec data by its sha256; the plan sent as JSON on stdin to an agent; no shell strings cross ssh |
| stages one after another; no queue | jobs packed within each host's budget, hosts in parallel, a per-host lock across agents |
| re-gating an identical tree | a cache keyed by the tree's hash, the suite's definition and the host's toolchain |
| "what to run" by hand | tiers: quick, affected, full; a PR is gated on full |

The language follows from the code being checked. The runners and their result schemas are TypeScript, node is on every host, and CTK-016 had just removed Go from the repository. The design says to extract the tool into its own package only if another repository needs it, and not to design for generality now. Also out of scope, deliberately: a fluent API or DSL, bisect, campaigns (Csmith and timed benchmark runs stay in their own tools), and the ESP32-P4 board.

## 2. The results first

The user measures progress in performance and coverage, so this section gives the numbers that say whether the gate makes checking faster and more trustworthy, before the mechanics.

### 2.1 Wall time: old against new

![A full check, the old scripts against tools/gate: the old gates.sh 13 min 12 s on uu then 3 min 47 s on bling; tools/gate 10 min 10 s on a quiet uu, 12 min 22 s, 13 min 44 s and 14 min 40 s under load, with bling finishing in under 3.5 minutes in each](_assets/ctk-gate-wall-times.png)

| run | tree | uu at the time | wall time | bling |
|---|---|---|---:|---:|
| old: `gates.sh` on uu (diary Step 5) | main, 618c13f | not recorded | 13 min 12 s | |
| old: CTK-012/015's bling suite (Step 4) | main, 618c13f | | | 3 min 47 s |
| `full`, run …f545 (Step 5) | f019689 + diary | load 24.20 against 24 throughput CPUs; a slot of 6 cores (CPUs 0-5, 16-21) | 12 min 22 s | 2 min 50 s |
| `full`, run …68dd (Step 7) | 5fa7ae3 | quiet (load 4.76, falling); CPUs 0-11, one thread per core | **10 min 10 s** | 2 min 52 s |
| `full`, run …be73 (Step 9) | ad60a61 | about 30; whole cores per job | 13 min 44 s (one failing verdict) | 3 min 19 s |
| `full`, run …df98 (Step 11) | 60a278a + diary and PR body | 20 to 27; whole cores per job | 14 min 40 s | 2 min 51 s |

Three things are in this table.

**bling left the critical path.** The old scripts were two commands. Run one after the other they take 16 min 59 s; started together by hand, at best 13 min 12 s. The gate starts both hosts at once, and bling's four jobs finish in under 3.5 minutes in every run, so a full run's wall time is uu's.

**The one quiet run took 23 % less time than uu alone used to**: 610 s against 792 s, and 40 % less than both hosts in sequence (610 against 1,019 s). The other three runs shared uu with phase 3's `gates.sh`, phase 2's gates and timed benchmark runs. Their times grow with the load, and they used two different core layouts (section 5.2), so they do not isolate the gate's own speed.

**The 7-minute goal is unproven, and packing cannot reach it.** Section 5.4 shows why: every run ends within 0.9 minutes of its total work divided by 12, and by the suites' own estimates that work is 8.1 minutes. A full run in 7 minutes needs less work per job or more cores, not a better schedule. The task "a clean full timing with whole cores per job on a quiet uu" is still open in tasks.md, because uu was rarely quiet.

### 2.2 Parity: 26 counts equal

Before the switch-over, the design required proof that the new gate is at least as strict as the old one, on the same tree. In Step 5 the old scripts ran on main itself (618c13f, by `git archive` into a scratch directory, through the ticket's `scripts/02-old-gates-on-main.sh`), and `npm run gate -- full` ran on the branch, whose compilers were main's. `scripts/03-parity.ts` compared the old logs with the new run's records: "26 counts, 0 differ".

| host | count | old scripts | tools/gate |
|---|---|--:|--:|
| uu | npm test, every workspace, both checks modes (tools/gate left out) | 1,249 passed, 0 failed | 1,249 passed, 0 failed |
| uu | spec v1 / v2 on interp, native, native-checked, rv32 and rv32-emu (10 counts) | 18,830 / 52,811 each | 18,830 / 52,811 each |
| uu | c-testsuite on interp / native / rv32emu | 216 / 217 / 217 | 216 / 217 / 217 |
| uu | GCC torture on interp / native / rv32emu | 1,455 / 1,455 / 1,455 | 1,455 / 1,455 / 1,455 |
| uu | bench check, cells equal to clang's | 130 of 130 | 130 |
| bling | apps/wasm npm test, checks off / on | 257 / 257 | 257 / 257 |
| bling | spec a64 v1 / v2, native and native-checked (4 counts) | 18,830 / 52,811 each | 18,830 / 52,811 each |
| bling | bench check, cells equal to clang's | 130 of 130 | 130 |

The new gate's 1,249 came from the reporter's records, per workspace and checks mode, without reading a log. Its own total that day was 1,277 because it counts tools/gate's 28 tests as a workspace of their own; the parity row leaves them out.

The merged tree was gated again before the PR (section 9): "gate full: PASS: 26 jobs on uu, bling, 57 records, 508556 passed, 10970 skipped; 14 min 40 s", every count main's. The totals differ from Step 5's 508,553 passed and 10,969 skipped only by tools/gate's own tests, 31 passing and 1 skipped where there were 28.

### 2.3 Faults: what a broken check looks like now

The second half of "at least as strict" is that every way a check can break fails the run, with one message that says what happened. `tools/gate/test/faults.test.ts` builds a small git repository holding the gate, its agent and a fake runner (`test/fixtures/fake-runner.ts`), and runs real gate runs against made-up suites and hosts. Fourteen faults are covered:

1. a runner that dies;
2. a runner that exits 0 without writing records;
3. a runner that writes garbage records;
4. a failing test, counted by the `node:test` reporter;
5. a count below its expectation;
6. a timeout, whose grandchild process must die too;
7. spec data missing inside the runner;
8. corpus data missing before the job starts;
9. the spec-data step failing;
10. `node_modules` missing;
11. an unreachable host;
12. the driver going away (the agent stops its jobs and removes its copy);
13. an agent killed outright (the host is reported lost; its orphans and copy are reaped);
14. a plan the agent cannot use (refused at once).

The ticket's `scripts/04-fault-demo.ts` prints them as the gate reports them. From the diary (Step 4, paths shortened):

```
pass   fake  ok       a 5, b 5 (1 skipped)
FAIL   fake  dead     … dead on fake: exited 1, and no records (the runner wrote no records to …/dead.json); expected dead/a
FAIL   fake  silent   … silent on fake: exited 0, and no records (…); expected silent/a
FAIL   fake  garbage  … garbage on fake: exited 0, and no records (…garbage.json: record a: passed is not a count ("many"))
FAIL   fake  failing  … failing on fake: exited 1 / failing/b on fake: 1 failed (4 passed)
FAIL   fake  below    … below/a on fake: 4 passed, expected at least 5
FAIL   fake  hang     … hang on fake: timed out after 3 s (its process group was killed), and no records
FAIL   fake  nodata   … nodata on fake: exited 1, and no records; tail: Error: no spec test data in /nowhere/v1 …
FAIL   fake  corpus   … corpus on fake: not run: missing data: …/third-party/no-such-corpus/tests
FAIL   fake  spec     … spec on fake: not run: the spec data could not be fetched or checked (exit 1): Error: Cannot find module …
FAIL   fake  tests    … tests on fake: exited 1 / tests/checks-off on fake: 1 failed (1 passed, 1 skipped)
FAIL   fake  ok       … ok on fake: not run: node_modules is missing in …/repo: run `npm ci` there
FAIL   far   ok       … ok on far: not run: far unreachable, or the copy failed (rsync exit 255): ssh: Could not resolve hostname gate-test.invalid
```

The second line is the case that defeated the old gate: a runner that dies before reporting. The third is stricter still: a runner that exits 0 and measures nothing fails too, because the absence of a record is itself a failure, whatever the exit status. The later faults print as `fake lost: the agent was killed (SIGKILL) before the run ended; it left 2 stray process(es) killed, its copy removed now` and `the plan's host.cores is not a list of CPU lists: …`.

The tool's own tests number 32 in a git checkout, in seven files: verdicts and records, the reporter's counting, packing, slots and cores, selection, the tree hash and cache key, the faults, and one end-to-end quick run on the repository itself. In a gate's copy, which has no `.git`, one test that reads git skips, which is why the merged-tree run counts 31 and 1 skipped.

### 2.4 Coverage as data: the real-world ladder

CTK-011 built the real-world ladder: pinned releases of real C projects, built by ctk-c and run on the interpreter, natively and on the RV32 emulator, judged against a clang reference build ([[PROJECT REPORT - compiler-toolkit - A C Compiler on the Toolkit, Part 3 - Seven Projects on Three Engines, setjmp by Returning, No Wrong Code in 1,003 Csmith Programs and 1.22 to 2.96 Times gcc - A Technical Deep Dive|part 3]]). Until CTK-017 its results lived in diaries and reports. The gate now runs it as one suite per project, each writing one record per engine and the reference build, and the counts are expectations: a ladder count that drops fails `--with realworld`.

![The real-world ladder as data: passing runs per project by engine (CoreMark 20, Embench 74, cJSON 88, zlib 26, SQLite 16, Lua 79, QuickJS 32; 335 in all) and each project's job time on uu (Lua 33.9 minutes, SQLite 31.0, QuickJS 24.9)](_assets/ctk-gate-realworld-ladder.png)

Run …bf23 (Step 8, b1ca179, `--hosts uu --suites realworld`, uu's load about 20 from other agents' gates and a timed run): "gate full: PASS: 7 jobs on uu, 28 records, 335 passed, 0 skipped; 35 min 13 s".

| project | version | programs | interp | native | rv32emu | ref | job minutes (4 cores) |
|---|---|--:|--:|--:|--:|--:|--:|
| CoreMark | 1.01 | 5 | 5 | 5 | 5 | 5 | 1.3 |
| Embench-IoT | 1.0 | 19 | 19 | 19 | 19 | 17 | 1.3 |
| cJSON | 1.7.18 | 22 | 22 | 22 | 22 | 22 | 3.2 |
| zlib | 1.3.1 | 5 | 6 | 7 | 6 | 7 | 5.7 |
| SQLite + speedtest1 | 3.54.1 | 2 | 3 | 4 | 4 | 5 | 31.0 |
| Lua 5.4 and its test suite | 5.4.9 | 3 | 33 | 8 | 33 | 5 | 33.9 |
| QuickJS | 2026-06-04 | 1 | 8 | 8 | 8 | 8 | 24.9 |

Counts are passing *runs*, not programs: a manifest decides which runs go to which engine, so Lua's interpreter and rv32emu columns run the 27 test-suite files one by one (33 runs with the other programs') while its native column runs the whole suite in one process. Every count equals CTK-011's last runs (SQLite 3, 4, 4, 5; Lua 33, 8, 33, 5; QuickJS 8 on each). The reference column's gaps are known: Lua and `lua-T` have no reference build (clang: `__builtin_setjmp is not supported for the current target`), and two Embench programs' reference builds fail. The records carry what a coverage report needs beyond the counts: the number of programs, how many ctk-c built, and the lines of the project's own sources and headers ctk-c read, summed over its programs (575,286 for SQLite's two).

The ladder stays opt-in. The seven jobs total about 405 core-minutes (my sum of the record's job times × 4 cores; the diary says "about 400"), 35 minutes on uu's 12 cores, and Lua alone takes 34 minutes on its 4. Splitting further by engine would not shorten it much, because each engine's job would rebuild the project with ctk-c, and the harness keeps its cap of 4 parallel runs because SQLite's runs take up to 4.7 GB each (CTK-011).

## 3. How a run works

A run has one **driver** and one **agent** per host. The driver, `gate.ts`, runs where the user typed the command: it selects suites, computes the tree's hash, copies the tree to each remote host, starts an agent there, reads its events and judges the results. The agent, `agent.ts`, runs on the host inside the copy: it takes a slot, prepares dependencies, runs the jobs and reports. The two speak JSON lines: one plan from the driver on the agent's stdin, events from the agent on its stdout.

```mermaid
sequenceDiagram
  participant D as driver (gate.ts, laptop)
  participant H as host (uu or bling)
  participant A as agent (agent.ts, in the copy)
  participant J as jobs (one process group each)
  D->>D: select suites, tree hash (git add -A into a temporary index)
  D->>H: rsync exactly the tree's files to ROOT/gate-RUN/tree
  D->>A: ssh, one constant command: . ENV && cd TREE && exec node tools/gate/agent.ts
  D->>A: stdin: the plan, one JSON line (stdin stays open)
  A-->>D: hello (the toolchain: node, npm, cc, clang, gcc)
  A->>A: reap what killed agents left, answer cached suites
  A->>A: flock a slot, pin itself to the host's cores
  A->>A: node_modules (cached per lockfile hash), spec data (sha256), data directories
  loop packed within the host's budget, longest first
    A->>J: taskset -c CPUS argv, with a timeout
    J-->>A: exit status, records file
    A-->>D: end (the job's result)
  end
  A->>A: remove the copy, work/ and tmp/
  A-->>D: done
  D->>H: rsync logs/ and records/ back
  D->>D: judge every job, write the run record, exit 0 only on a pass
```

The hosts run in parallel: `runGate` starts `driveHost` for each and awaits them together. The verdict of the run is a pass only when every verdict passed, no host reported an error, every suite the tier selected had a host, and the run was not interrupted.

### 3.1 Suites and hosts are data

A suite is an object, not a script. This is the spec suites' definition, one function and five uses:

```ts
// tools/gate/suites.ts
const SPEC = { v1: at(18830), v2: at(52811) };

/** apps/wasm's spec runner on one engine: v1 (the 1.0 spec) and v2 (the 2.0 draft) */
function spec(engine: string, flags: string[], arch: Arch[], jobs = 1): Suite {
  return {
    name: `spec/${engine}`,
    what: `the WebAssembly spec suites v1 and v2 on ${engine}`,
    cwd: 'apps/wasm',
    argv: [...NODE, 'src/spec/main.ts', ...flags, '--work', '{work}', '--json', '{records}'],
    report: 'records',
    arch,
    jobs,
    minutes: 0.6,
    timeout: 20,
    workspaces: ['apps/wasm'],
    specData: true,
    expect: SPEC,
    tiers: ALL,
  };
}

const specSuites: Suite[] = [
  spec('interp', [], ['x64']),
  // --native is the machine's own backend: x86-64 on uu, AArch64 on bling
  spec('native', ['--native', '--jobs', '{jobs}'], ['x64', 'arm64'], 2),
  spec('native-checked', ['--native', '--checked', '--jobs', '{jobs}'], ['x64', 'arm64'], 2),
  spec('rv32', ['--rv32'], ['x64']),
  spec('rv32-emu', ['--rv32-emu'], ['x64']),
];
```

The `arch` list is what makes the bling suite disappear as a separate script. `spec/native` lists `x64` and `arm64`, so the same definition runs on uu and on bling, and the `--native` flag means each machine's own backend. The expectations that used to live in `gates.expected` are now the `expect` field, and they can differ by architecture: apps/wasm's tests expect 255 per mode on x86-64 and 257 on AArch64, where two backend tests need an AArch64 assembler. The placeholders `{records}`, `{work}`, `{thirdParty}` and `{jobs}` are filled in by the agent, so a suite never names a host's paths.

A host is data too. uu's entry encodes the machine's timing protocol:

```ts
// tools/gate/hosts.ts
  uu: {
    name: 'uu',
    arch: 'x64',
    ssh: 'manuel@uu.local',
    root: '~/ctk-uu',
    envFile: '~/ctk-uu/env',
    env: { CTK_THIRD_PARTY: '~/ctk-uu/_third_party', CTK_NO_TIMING_WAIT: '1' },
    cores: Array.from({ length: 12 }, (_, c) => `${c},${c + 16}`),
    slots: 2,
    copy: true,
    thirdParty: '~/ctk-uu/_third_party',
  },
```

uu is a Ryzen 9 3950X with 16 cores and 32 hardware threads. Cores 12 to 15 (CPUs 12-15 and their siblings 28-31) are reserved for timed runs (Where the Time Goes, §12.3), so the gate's budget is the other 12 cores, each listed as the CPU pair of its two hardware threads. bling's budget is 4 cores and one slot; the laptop's is 4 cores and one slot, and it runs in the worktree itself.

### 3.2 One constant ssh command, and the plan on stdin

ssh re-quoting, one of the shell failures of section 1.2, happens when a command is built as a shell string that crosses ssh: `sync.sh` ended with `ssh -o BatchMode=yes "$UU" ". ~/ctk-uu/env; export JOBS=${JOBS:-8}; cd ~/ctk-uu/$name && $(printf '%q ' "$@")"`, a command quoted once by `printf` on the laptop and parsed again by the shell on uu. The agent's command line is now a constant apart from two paths, and both are checked against a conservative character set before they are used:

```ts
// tools/gate/gate.ts
/** a path or a command word that may go into the one constant shell line of an ssh call */
const SAFE = /^[\w~./@:-]+$/;
const safe = (s: string, what: string): string => {
  if (!SAFE.test(s)) throw new Error(`${what} ${JSON.stringify(s)} has characters the gate will not put on an ssh command line`);
  return s;
};
…
    const argv = ssh
      ? [...ssh, host.ssh!, `${host.envFile ? `. ${safe(host.envFile, 'env file')} && ` : ''}cd ${safe(remote(treeDir), 'path')} && exec node tools/gate/agent.ts`]
      : [process.execPath, join(expand(treeDir), 'tools/gate/agent.ts')];
```

Everything else, the suites with their argv arrays, the host's cores and environment, the tree hash, travels as one JSON line on the agent's stdin. The agent spawns each argv directly, never through a shell. The stdin pipe has a second purpose: it stays open for the whole run, and its end tells the agent that the driver is gone (section 8).

### 3.3 The copy and its dependencies

A remote run works in a directory of its own, `<root>/gate-<run>/tree`. The driver copies exactly the files of the tree with `git ls-files -c -o --exclude-standard` (tracked and untracked, not ignored) through `rsync --files-from`. The same file list defines the tree hash (section 6), so the hash names exactly what ran. The old `sync.sh` copied the worktree, minus an exclude list, into `~/ctk-uu/NAME`, a copy named by the caller and reused from run to run, with `node_modules` excluded and left to whatever `npm ci` last ran there. The design's list of copy failures (stale `node_modules` on bling, a missing `npm ci` on uu, collisions between copy names) came from copies managed by hand: reused from run to run, or made without their dependencies. A directory per run, whose dependencies the agent prepares and which it removes at the end, rules all three out.

Dependencies are prepared per run but not rebuilt per run. `node_modules` is installed with `npm ci` the first time a lockfile is seen on a host, then cached under `<root>/gate-cache/node_modules/<lockfile sha256 prefix>-<platform>-<arch>-node<major>` and copied into later runs: 81 ms on uu and 33 ms on bling in the merged-tree run. The spec suites' data is checked by the pinned archive's sha256 and, since this PR, an extraction already in place is checked against its file counts (3,103 for v1, 6,052 for v2), so a partial extraction now fails with the path to remove. Each suite's `data` directories under `$CTK_THIRD_PARTY` are checked before the jobs start; a missing corpus fails its suites as "not run", naming the path, rather than letting the runner crash.

### 3.4 Process groups

Every job is spawned detached, which makes it the leader of a new process group, and is always killed as a group:

```ts
// tools/gate/proc.ts (abridged)
  const child = spawn(argv[0]!, argv.slice(1), { cwd: o.cwd, env: o.env, detached: true, stdio: [o.stdin ?? 'ignore', fd, fd] });
  if (child.pid) spawned?.(child.pid);
  …
      const finish = (e: Exit) => {
        …
        // whatever the leader left behind in its group goes too
        killGroup(child.pid, 'SIGKILL');
        res(e);
      };
      child.on('exit', (code, signal) => finish({ code, signal, timedOut, ms: Date.now() - t0 }));
  …
    stop(graceMs = 10000) {
      killGroup(child.pid, 'SIGTERM');
      killTimer ??= setTimeout(() => killGroup(child.pid, 'SIGKILL'), graceMs);
    },
```

`killGroup` is `process.kill(-pid, sig)`: a negative pid addresses the whole group. A spec runner starts compilers and linkers, and the corpus runners start one child per program run; killing only the leader would leave those running on a shared machine. The fault test for timeouts checks that a `sleep` grandchild is dead afterwards. Exit statuses come back from node's `exit` event, never through a pipe, so `| tail` and `PIPESTATUS` cannot lose them.

## 4. Records and verdicts

### 4.1 The record schema

A runner writes one JSON document of schema `ctk-records/1` to the file the gate names with `--json`:

```ts
// tools/gate/records.ts
/** one measured thing, as a runner reports it: its key is the runner's own (`v1`, `interp`, `checks-on`) */
export interface RunnerRecord {
  key: string;
  passed: number;
  failed: number;
  /** reported, never counted as passes */
  skipped: number;
  /** runner-specific: failing scripts, outcomes by kind, per-file counts … */
  detail?: Record<string, unknown>;
}
```

The parser rejects anything that is not that shape, naming the field (`record a: passed is not a count ("many")`), so a runner that writes garbage fails like one that writes nothing. Each runner gained a few lines to write its records. The spec runner, after counting each suite:

```ts
// apps/wasm/src/spec/main.ts
  records.push({
    key: suite,
    passed: total.passed,
    failed: total.failed,
    skipped: total.skipped + total.unsupported,
    detail: { skipped: total.skipped, unsupported: total.unsupported, mismatches: total.mismatches, failing, outOfScope: outside.length },
  });
}
port?.close();
if (json) writeFileSync(json, JSON.stringify({ schema: 'ctk-records/1', runner: 'spec', records }, null, 1));
```

The spec runner writes its file only after every suite has run, so a run that crashes halfway leaves no file, and the gate fails the job for that. The corpus runners (moved from CTK-008's ticket to `apps/c/corpus/` by a commit of renames only, 0fc5f53, so history and merges follow the files) write one record per engine with the outcomes by kind; `tools/bench check` one per build; the real-world harness one per project and engine. The spec runner also gained `--work DIR`, because apps/wasm's native tests and the spec runner built into the same `out/native/` paths, which `gates.sh` never ran at the same time and the gate does.

### 4.2 npm test through a reporter

A workspace's tests are its own `npm test` script, and the scripts differ: rv32, typed and bench run with checks off only, tensor with checks on only, query runs one file with checks on. The gate therefore runs each workspace's own script and records what it ran, rather than re-deriving the commands. To count without reading logs, it adds a custom `node:test` reporter through `NODE_OPTIONS`, beside the usual spec reporter:

```ts
// tools/gate/agent.ts, runOne
    if (s.report === 'node-test') {
      const inherited = (env['NODE_OPTIONS'] ?? '').split(/\s+/).filter(o => o && !o.startsWith('--test-reporter'));
      jenv['NODE_OPTIONS'] = [...inherited, '--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${REPORTER}`, '--test-reporter-destination=stderr'].join(' ');
      jenv['CTK_GATE_TEST_RECORDS'] = records;
    }
```

Every `node --test` process the script starts inherits the variable, and at its end the reporter appends one record keyed by the checks mode it ran in:

```ts
// tools/gate/reporter.ts
export default async function* gateReporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const record = await recordOf(source);
  const out = process.env['CTK_GATE_TEST_RECORDS'];
  if (out) appendFileSync(out, `${JSON.stringify({ schema: 'ctk-records/1', runner: 'node:test', records: [record] })}\n`);
  yield* [];
}
```

`recordOf` prefers node's own last `test:summary` event, whose counts equal the `ℹ pass` and `ℹ fail` lines people read, and falls back to counting `test:pass` and `test:fail` events. Cancelled tests count as failures and todo tests as skips. The reporter yields nothing: its destination is stderr only because `--test-reporter-destination=/dev/null` failed at exit with `Error: EINVAL: invalid argument, fsync`. A test process that dies before its end writes no line, and the missing record fails.

Two node details shaped this. `--test-concurrency` is refused in `NODE_OPTIONS` (`node: --test-concurrency= is not allowed in NODE_OPTIONS`, exit 9), so the gate cannot cap node:test's parallelism by flag; it pins the job's CPUs instead, and node's default concurrency, `availableParallelism() - 1`, follows the affinity mask. And a process started from inside a `node --test` file inherits `NODE_TEST_CONTEXT=child-v8`, which makes a nested `node --test` run nothing (`Warning: node:test run() is being called recursively within a test file. skipping running files.`). The gate's own tests start gates, and those gates' jobs ran no tests until the agent learned to delete the variable from its jobs' environment.

### 4.3 The verdict rules

`verdict.ts` turns one job's result and records into verdicts. The rules are few, and each one closes a hole of the old gate:

```mermaid
flowchart TD
  J["a job of suite S on host H"] --> ST{"did it start?"}
  ST -->|"no: data, node_modules or spec data missing,<br/>host unreachable"| F1["FAIL: S on H: not run: why"]
  ST -->|yes| RC{"records written and well-formed?"}
  RC -->|no| F2["FAIL: how it ended, and no records,<br/>the expected keys, the log's tail"]
  RC -->|yes| EX{"exit 0, no signal, no timeout?"}
  EX -->|no| F3["FAIL on the job: exited N, killed, timed out"]
  EX -->|yes| K
  F3 --> K
  K["each expected key of S on H's architecture"] --> P{"a record for it?"}
  P -->|no| F4["FAIL: no record (expected at least M)"]
  P -->|yes| M{"passed at least M?"}
  M -->|no| F5["FAIL: N passed, expected at least M"]
  M -->|yes| X{"failed 0, or failures allowed?"}
  X -->|no| F6["FAIL: N failed"]
  X -->|yes| OK["pass, skips reported, never counted as passes"]
  style F1 fill:#fee
  style F2 fill:#fee
  style F3 fill:#fee
  style F4 fill:#fee
  style F5 fill:#fee
  style F6 fill:#fee
  style OK fill:#efe
```

The branch for a job without records is the one that matters most, and it comes first in the code:

```ts
// tools/gate/verdict.ts, judge (abridged)
  if (!raw) {
    // one verdict says it all: how the job ended (or why it never started), that it left no records, what was expected
    const started = j.exit !== null || j.timedOut || !!j.signal;
    const why = started ? `${end ?? 'exited 0'}, and no records (${j.error ?? 'the runner wrote none'})` : `not run: ${j.error ?? 'no reason given'}`;
    v(suite.name, false, `${suite.name} on ${host}: ${why}${expected.length ? `; expected ${expected.map(k => `${prefix}/${k}`).join(', ')}` : ''}; log ${j.log}${started ? tail(j) : ''}`);
    return { records: [], verdicts };
  }
  …
  for (const [key, e] of Object.entries(suite.expect)) {
    const min = minimum(e, arch);
    if (min === null) continue;
    const full = `${prefix}/${key}`;
    const r = byKey.get(key);
    if (!r) {
      v(full, false, `${full} on ${host}: no record (expected at least ${min} passed)`);
      continue;
    }
    …
    if (r.passed < min) v(full, false, `${full} on ${host}: ${r.passed} passed, expected at least ${min}…`);
    else if (r.failed && !suite.failuresAllowed) v(full, false, `${full} on ${host}: ${r.failed} failed (${r.passed} passed${skipped})`);
```

There is no path from "no records" to a pass, whatever the exit status. That is the old false green made impossible by construction rather than by a check that someone must remember to add for each new stage.

**Failures allowed** is the one exception, and it is declared with its reason. A corpus has programs ctk-c refuses or that time out on an engine, so the corpora's pass counts are the gate: in the merged-tree run, torture passed 1,455 on each engine with 189 known failures and 57 skipped (the tests not for this target), and c-testsuite passed 216 of 220 on the interpreter and 217 of 220 elsewhere. A count above its minimum passes with a hint, "(expected 1455: raise it in suites.ts)". The suites' header states the rule for the other direction: a lower count is a regression to explain in the commit that lowers it. Step 10 applied it. Phase 3's tree showed torture 1,454 / 1,454 / 1,449, and the agent first wrote that the expectations would "follow whatever phase 3 lands"; the coordinator corrected that, and the expectations stay at main's counts until phase 3's own report accounts for the drop.

## 5. Scheduling within a budget

### 5.1 Longest first, then EASY backfilling

Each suite declares its width (the cores it keeps busy) and its expected minutes on uu. The agent orders jobs longest first, widest first among equals, and starts the first waiting job as soon as enough cores are free. A later job may start before it only if that cannot delay it:

```ts
// tools/gate/schedule.ts
/** the index in `queue` (in order) of the job to start now with `free` cores, or -1 to wait for one to end */
export function pick(queue: readonly Packable[], free: number, budget: number, running: readonly Running[], now: number): number {
  if (!queue.length) return -1;
  const need = width(queue[0]!, budget);
  if (need <= free) return 0;
  // the first job's reservation: the time enough running jobs will have ended, and what is left beside it then
  let f = free;
  let shadow = Infinity;
  let extra = 0;
  for (const r of [...running].sort((a, b) => a.end - b.end)) {
    f += r.w;
    if (f >= need) {
      shadow = Math.max(now, r.end);
      extra = f - need;
      break;
    }
  }
  for (let i = 1; i < queue.length; i++) {
    const w = width(queue[i]!, budget);
    if (w <= free && (now + queue[i]!.minutes <= shadow || w <= extra)) return i;
  }
  return -1;
}
```

This is EASY backfilling, from batch schedulers. The first waiting job gets a reservation: the time at which, by the running jobs' estimates, enough cores will be free for it (the "shadow" time). A later job may jump ahead only if it will end before that time, or if it fits in the cores left over beside the reserved job. The first version packed first fit. While rewriting a scheduler test whose expectation turned out to be wrong, the agent replaced first fit with EASY backfilling, because with first fit a stream of short narrow jobs can keep a wide job waiting, and the wide jobs here are the long ones (the torture corpora, apps/c's tests). The same `pick` drives the real runs (`runPacked`) and the estimates (`simulate`), so a test of one is a test of the other.

### 5.2 Whole cores, not threads

The budget's unit changed twice during the ticket, and the changes explain why the wall times of section 2.1 are hard to compare.

- **Step 5: half the machine per slot.** uu had two slots, each a fixed half of the cores (6 cores, 12 hardware threads). A lone run got only 6 cores, and apps/c's tests took 4 min 47 s.
- **Step 7: one thread per core.** The run was pinned to CPUs 0-11, the first hardware thread of each of the 12 cores, as one mask shared by all jobs. This is the 10 min 10 s run. The job times showed the cost: every job's helper threads (garbage collection, clang, node:test's workers) competed inside one 12-thread mask, so each ran well below its speed alone. Against the split measurement of Step 3 (4 jobs per engine, three at once on 24 threads), c-testsuite on rv32emu took 3 min 21 s against 80 s, and torture on rv32emu 7 min 54 s against 6 min 18 s.
- **Since f1a0c14: whole cores per job.** A host lists its cores, each as the CPU list of its hardware threads; the budget is their number; and each job runs under `taskset` on as many whole cores as it is wide, both threads, its own while it runs.

```ts
// tools/gate/lock.ts, Cores
  /** the CPU list of `n` cores, the least loaded first (free ones while the budget holds), counted until `release` */
  take(n: number): { cpus: string; ids: number[] } {
    const k = this.cores.length;
    const order = Array.from({ length: k }, (_, i) => (this.offset + i) % k);
    const ids = order
      .map((c, rank) => ({ c, rank }))
      .sort((x, y) => this.load[x.c]! - this.load[y.c]! || x.rank - y.rank)
      .slice(0, Math.max(1, Math.min(n, k)))
      .map(x => x.c)
      .sort((x, y) => x - y);
    for (const c of ids) this.load[c]!++;
    return { cpus: ids.map(c => this.cores[c]).join(','), ids };
  }

// tools/gate/agent.ts, runOne
    const e = await spawnGroup(mine ? ['taskset', '-c', mine.cpus, ...argv] : argv, { cwd, env: jenv, log, timeoutMs: s.timeout * 60000 }).done;
```

`taskset` execs the command, so the job is still the leader of its process group. A job's helper threads stay on its own cores, and node:test's concurrency, which follows the affinity mask, keeps a test job to its width. The scheduler guarantees enough free cores while the budget holds; "least loaded first" matters only for a gate run inside another's job (the gate's own tests), which shares that job's cores. The second slot's search starts at core 6, so two runs sharing uu overlap least. Every job's log names its CPUs, and the run record keeps them.

### 5.3 Reading the merged-tree run

![PR #15's full run on the merged tree, job by job: on uu, torture on rv32emu and on the interpreter and apps/c's tests start at once on 4 cores each, filling all 12; the corpora and bench follow; the spec suites and the small test jobs backfill the last two minutes; c-testsuite on rv32emu ends last at 14.7 minutes. On bling, four jobs end by 2.9 minutes](_assets/ctk-gate-merged-run.png)

The figure is drawn from run …df98's record and each job's log header, which gives its start time and CPUs. Three things are visible.

- **The budget holds.** The strip at the top is the sum of the running jobs' widths; it reaches 12 when the first jobs start, 1.8 seconds in, stays there until minute 13.4 (801 s), and never exceeds it. The schedule follows the declared order: the three longest jobs (torture on rv32emu and on the interpreter, apps/c's tests) start together on 4 cores each, torture on native takes apps/c's cores when they free, and the short spec and test jobs backfill the end.
- **The last job is a corpus that was estimated short.** c-testsuite on rv32emu starts at 11.1 minutes and ends the run at 14.7. Its declared estimate is 1.4 minutes; here it took 3 min 34 s. The estimate comes from the split measurement, which ran each corpus with 4 jobs, while the suite runs 2 wide with `--jobs 2`; uu's load did the rest. The order is only as good as the minutes.
- **bling is never the constraint.** Its four jobs end by 2.9 minutes, the benchmark check on 2 cores beside the two spec suites, then apps/wasm's tests on all 4.

### 5.4 Why the 7-minute goal is unproven

A schedule cannot finish before its work is done. If each job's wall time is multiplied by its width and summed, the result divided by the budget is a lower bound on any schedule's makespan. The figure applies this to every full run, and to the suites' declared estimates through the gate's own `simulate`:

![uu's wall time follows its work, not the packing: the declared estimates give 8.10 minutes of work on 12 cores and a simulated 8.40; the four measured runs have bounds of 9.73, 11.82, 12.85 and 14.08 minutes and wall times of 10.16, 12.37, 13.74 and 14.67](_assets/ctk-gate-bound-vs-wall.png)

| run | work: Σ wall time × width (width-minutes) | ÷ 12 | uu wall time | gap |
|---|--:|--:|--:|--:|
| declared estimates (`suites.ts`, `simulate`) | 97.2 | 8.10 | 8.40 simulated | 0.30 |
| …68dd, quiet, one thread per core | 116.7 | 9.73 | 10.16 | 0.43 |
| …f545, load 24, a 6-core slot | 141.9 | 11.82 | 12.37 | 0.55 |
| …be73, load about 30, whole cores | 154.2 | 12.85 | 13.74 | 0.89 |
| …df98, load 20 to 27, whole cores | 169.0 | 14.08 | 14.67 | 0.59 |

(My computation, from the run records with the suites' declared widths, which are the same at every commit involved apart from the ladder's split; the diary's own estimate for …68dd was "about 115 job-minutes: on 12 threads, 9.6 min at best".)

Every run ends within 0.9 minutes of its bound. The packing is not where the time goes; the work is, and the work grows with uu's load, from 116.7 to 169.0 width-minutes for the same suites. Two conclusions follow, and both are analysis of these records rather than measurements made for this purpose.

- **Even the declared estimates do not reach 7 minutes.** They sum to 97.2 width-minutes, 8.1 minutes on 12 cores. A 7-minute full run on uu's budget needs the work to fall to 84 width-minutes or below, through faster jobs (the corpora dominate: torture on three engines is more than half of the quiet run's work) or a larger budget.
- **The whole-core layout has never been timed on a quiet uu.** Its two runs (…be73 and …df98) both ran beside other agents' gates and timed runs. Whether whole cores beat one thread per core on a quiet machine is the open task in tasks.md.

### 5.5 Two agents on one host

Several agents gate at once, and before CTK-017 nothing queued them. A host now has slots, each a file locked with `flock(2)`. The lock belongs to the open file, which the agent keeps open, so it is released when the agent exits, however it exits, and nothing stale is left behind. An agent that finds every slot held waits, polling, and says who holds them: each holder writes a line naming its run, its agent pid and its start time. uu has two slots and bling one. A third run on uu waits instead of overloading the machine. The diary notes what this does not cover: until the switch-over, other agents' `gates.sh` runs did not take the gate's slots, which is why the measured runs shared uu with them.

## 6. The cache

A suite that passed on the same tree, with the same definition and the same toolchain, does not need to run again. The tree is identified by a git tree hash that includes uncommitted and untracked files, computed without touching the worktree's own index:

```ts
// tools/gate/cache.ts
/** the hash of the worktree's tree, as `git add -A` would stage it */
export function treeInfo(repo: string): TreeInfo {
  const dir = mkdtempSync(join(tmpdir(), 'ctk-gate-index-'));
  try {
    const index = join(dir, 'index');
    const real = resolve(repo, git(repo, ['rev-parse', '--git-path', 'index']).trim());
    // start from the real index: its stat information makes `add -A` fast
    if (existsSync(real)) copyFileSync(real, index);
    const env = { ...process.env, GIT_INDEX_FILE: index };
    git(repo, ['add', '-A'], env);
    const hash = git(repo, ['write-tree'], env).trim();
    const headTree = git(repo, ['rev-parse', 'HEAD^{tree}']).trim();
    return { hash, head: git(repo, ['rev-parse', '--short', 'HEAD']).trim(), dirty: hash !== headTree };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
```

The key of a suite on a host is the sha256 of `{ tree, suite, toolchain }`: the tree hash, the suite's whole definition (so a changed expectation or argv misses), and the versions of node, npm, cc, clang and gcc on that host. The agent writes the entry itself after its own `judge()` passes the job, under a temporary name of its own and then a rename: before 7520bb3, two agents passing the same key at once would have shared one temporary name.

What a hit is worth, from the run records:

| run | suites | first run | cached |
|---|---|--:|--:|
| …a382 / …1c8a (Step 3), uu | test/packages/mid, spec/rv32 | 11.6 s | 2.1 s |
| …870e / …2fcf (Step 9), uu | test/tools/gate | 14.2 s | 2.6 s |

The key is the whole tree, so any edit misses, a diary entry included. That is the design's choice, and the false green of section 7.2 confirmed it: narrowing the key with the same rules that select suites would turn a wrong rule into a false green twice, once in selection and once in the cache. The key also leaves something out: the corpora under `$CTK_THIRD_PARTY` are not part of it, which the diary flags for review. The design's motivating case, #11 merging at a tree identical to the gated one, is exactly a whole-tree hit.

## 7. Selection: tiers, the workspace graph, and the heuristics

### 7.1 Tiers

| tier | where | runs |
|---|---|---|
| `full` | uu and bling | every suite but the opt-in ones (the ladder); what a pull request is gated on |
| `affected` | uu and bling | the suites whose workspaces a change reaches |
| `quick` (default) | the laptop | the type-checks of every workspace a change reaches, and the tests of the workspaces changed themselves |

`full` uses no rules at all. The other two compare the tree with `origin/main` from its merge base, untracked files included, and decide what each changed file reaches. The design asked for this to be conservative, and named the danger: "A wrong impact graph is a new source of false greens." The one fact it trusts is the workspace dependency graph from the package.json files: a change inside a workspace reaches that workspace and, transitively, every workspace that depends on it. A dry run on the laptop shows the effect for a change in apps/typed:

```
$ node tools/gate/gate.ts quick --changed apps/typed/src/index.ts --dry-run
changed: 1 files; workspaces apps/typed, reaching apps/typed
gate quick: tree 6497f9ef6f9e (HEAD 9a2c5cb); laptop: 1 suites; run gate-20261207-041843-768a
  laptop test/apps/typed  (2 cores, ~0.3 min)
```

Beyond the graph, the implemented rules are:

```mermaid
flowchart TD
  F["a changed file"] --> T{"under ttmp/YYYY/MM/DD/ID--?"}
  T -->|yes| N{"does a non-Markdown file outside ttmp/ name that folder?<br/>(git grep at selection time)"}
  N -->|"yes, in a workspace"| W1["that workspace"]
  N -->|"yes, outside the workspaces"| ALL["everything"]
  N -->|no| NONE["nothing"]
  T -->|no| MD{"a Markdown file?"}
  MD -->|"yes, in a workspace"| OWN["that workspace's own tests only"]
  MD -->|"yes, outside"| NONE
  MD -->|no| WS{"inside a workspace?"}
  WS -->|yes| DEP["that workspace and every workspace<br/>that depends on it"]
  WS -->|"no: root files, tools/uu, …"| ALL
  style ALL fill:#ffd
  style NONE fill:#eef
```

Every box except the workspace graph is a heuristic: a rule about what code might read, not a fact the repository declares.

### 7.2 A false green in the design: the README checker

The design's rule was simple: "`ttmp/` and `*.md` select nothing". While collecting examples for the cache, the agent ran `git grep -n "ttmp" -- apps packages tools ':!*.md'` to see whether ticket folders could be left out of the key. It found `apps/query/test/readme.test.ts`, which runs a CTK-003 ticket script that checks `apps/query/README.md` against the code. Under the design's rule, a stale README, or a changed checker in the ticket folder, would pass `quick` and `affected` without the test that checks it ever running. The agent deviated from the design on purpose (51bb180): a Markdown file in a workspace reaches that workspace's own tests, and a ticket file reaches the workspaces whose code names its folder.

```ts
// tools/gate/select.ts, affected (abridged)
  for (const f of files) {
    if (f.startsWith('ttmp/')) {
      if (!readers && ticketOf(f)) {
        outside.push(`${f} (no git checkout: which code reads ticket folders is unknown)`);
        continue;
      }
      const named = readers?.get(ticketOf(f) ?? '') ?? [];
      if (named.length) tickets.push(`${f} (named in ${named.join(', ')})`);
      for (const r of named) {
        const w = wsOf(r);
        if (w) direct.add(w.dir);
        else outside.push(`${f} (named in ${r})`);
      }
      continue;
    }
```

The fix is correct for the case found, and it shows what such rules cost. The grep sees only paths written out in the code; a path built at run time is invisible to it, which the diary flags. CTK-007's folder is named by packages/rv32's generated cycle tables and apps/wasm's benchmark results, so an edit there reaches most suites. And outside a git checkout the readers cannot be computed at all, so in a gate's copy a ticket file reaches everything (436b6ba). That last case was found by a failure: the whole-core timing run …be73 failed one verdict, `fatal: not a git repository (or any of the parent directories): .git`, because the gate's own test of the CTK-003 rule ran `git grep` inside uu's copy.

### 7.3 What the quick tier costs

The quick tier is quick only for a change confined to one small workspace. From the laptop's run records:

| run | change | jobs | wall time |
|---|---|--:|--:|
| …5ffa (Step 3) | `apps/typed/src/index.ts`, `packages/rv32/src/x.ts` | 5 | 8.3 s |
| …d54f (Step 7) | the same, after the whole-core change | 5 | 16.4 s |
| …8f44 (Step 10) | this branch against main: root files changed | 10 | 5 min 45 s |

The 16 seconds after the whole-core change are the cost of pinning: a width-2 test job now runs node:test one file at a time. The 5 min 45 s is the common case for a branch like this one. It changes `.gitignore`, `package.json` and `package-lock.json`, root files outside every workspace, which reach everything, and apps/c's tests alone take about 4 minutes on the laptop (220.6 s in that run). The README says so: "seconds for a change in one app, minutes when it reaches apps/c".

### 7.4 A second selection false green, found by review

PR #15's automated review raised one finding (P2, `tools/gate/select.ts:190`). In the quick tier, `select` drops a type-check when the same workspace's tests are already chosen, and only afterwards applies the `--suites` filter. If the user asks for the type-check alone, the tests that justified dropping it are then filtered out too, and nothing runs. A dry run on the laptop reproduces it:

```
$ node tools/gate/gate.ts quick --changed apps/typed/src/index.ts --suites typecheck/apps/typed --dry-run
changed: 1 files; workspaces apps/typed, reaching apps/typed
gate quick: tree 6497f9ef6f9e (HEAD 9a2c5cb); nothing to run; run gate-20261207-041843-c511
```

A run with nothing to run passes, because the run's verdict is "every verdict passed" over an empty set. After the PR opened, the coordinator fixed it (3b70029, CTK-016 coordinator diary Step 3): `--suites` now applies before the redundant type-checks are dropped, and a pattern that names no suite at all is refused with one line and exit status 2, like an unknown host. At 3b70029 the same commands give:

```
$ node tools/gate/gate.ts quick --changed apps/typed/src/index.ts --suites typecheck/apps/typed --dry-run
changed: 1 files; workspaces apps/typed, reaching apps/typed
gate quick: tree 281c76a37383 (HEAD 3b70029); laptop: 1 suites; run gate-20261207-043321-31dd
  laptop typecheck/apps/typed  (1 cores, ~0.2 min)
$ node tools/gate/gate.ts quick --suites no-such-suite --dry-run; echo "exit $?"
gate: --suites no-such-suite: no such suite
exit 2
```

A change that reaches no suite still passes with "nothing to run", on purpose: a diary edit should not need a gate. The deeper point of both findings is the one the user raised.

### 7.5 The plan: declared inputs

After reading how selection worked, the user asked: "so the gate runner has a whole set of heuristics on how to find if something changed or not". The coordinator's brief that followed: "The user wants fewer heuristics: keep only declared facts, and make declarations checked." The direction chosen:

- **Keep one declared fact, the workspace graph.** It comes from the package.json files, which npm itself enforces.
- **Remove the `ttmp/` grep by making ticket folders inert.** apps/query's README checker moves into apps/query, and a checked rule says that no workspace's code names a path under `ttmp/`. Once that rule is enforced, a change in a ticket folder selects nothing, by construction rather than by search.
- **Simple rules for the root files.** `package.json`: a change to `scripts` only, or added workspaces, reaches those workspaces; anything else reaches everything. `package-lock.json`: changes to workspace entries and their links only reach those workspaces; anything else reaches everything. `.gitignore`: the untracked files whose ignore status changed.
- **Per-suite declared inputs, enforced.** Each suite declares the files it reads. Its cache key is computed from those inputs, and on uu and bling each suite runs in a hardlinked directory that holds only its declared inputs, so an undeclared read fails instead of passing silently.

The last point is what turns a heuristic into a checked declaration: a suite that reads a file it did not declare cannot find it. This is a plan, not a result. The user decided to PR the gate in its proven state first, so the rework went onto its own branch, `ctk-017/declared-inputs`, where c7d6541 (WIP) holds the first part: the README checker moved into `apps/query/scripts/readme-blocks.mjs`, `tools/gate/refs.ts` with the suite `check/ticket-references` (a planted reference fails it; the repository passes it), and `tools/gate/roots.ts` with its tests. By its commit message, 35 of its tests pass and 2 fail, two expected lists that lack the new suite. Declared inputs per suite, per-suite cache keys and their enforcement are not started.

## 8. Lost hosts: the crash and the reaper

### 8.1 What the crash showed

At about 22:05 by uu's clock, the coordinator's session crashed and took the gate agent's session with it. A small run, `--hosts uu --suites test/tools/gate`, had just been started. When the agent resumed, it checked what the crash had left. On uu the run had finished: its records written at 22:05:11, its cache entry written, its copy removed. On the laptop there was only an empty run directory: the driver had died before writing the run record. Neither host held a stray process or a copy. The design's choices held: the dropped connection ended the agent's stdin, and process groups let it stop every job.

The crash also showed the gap. An agent whose input ended stopped its jobs but left its copy to the 3-day prune, and an agent killed outright (SIGKILL, the OOM killer) could do nothing at all: its jobs, each in its own process group, would run on. And the driver reported a dropped connection as failing jobs, not as a lost host. The coordinator asked for exactly that: report the host as lost, and say whether it leaves an orphan copy or orphan processes behind.

### 8.2 Cleanup, registration and reaping (75419fa)

```mermaid
flowchart TD
  S["agent starts on the host"] --> REG["registers ROOT/gate-agents/RUN.json:<br/>pid, run directory, copy, tmp,<br/>the process group of every child"]
  REG --> REAP0["reaps the entries of agents that are gone"]
  REAP0 --> RUN["runs its jobs"]
  RUN --> E1{"how does it end?"}
  E1 -->|"normal end"| CL["exit handler: SIGKILL every live group,<br/>remove copy, work/, tmp/, the entry"]
  E1 -->|"stdin ends: driver stopped, crashed,<br/>or the connection dropped"| STOP["stop every job (SIGTERM, then SIGKILL)"] --> CL
  E1 -->|"SIGKILL, OOM killer"| LEFT["entry, copy and job groups remain"]
  LEFT --> NEXT["the next agent on the host:<br/>kills the recorded groups' processes<br/>still inside the run's directories,<br/>removes the copy and the entry"]
  D["the driver, its agent gone before 'done'"] --> MSG["reports: HOST lost: how, before the run ended"]
  MSG --> ASK["asks the host, with the same agent command<br/>and a ctk-gate-reap/1 request, what was left"]
  style LEFT fill:#fee
  style CL fill:#efe
```

An agent now removes its copy, its work and temporary directories and its registry entry from an `exit` handler, so every exit short of SIGKILL cleans up. For SIGKILL there is the registry: every agent that starts reaps the entries of agents that are gone.

```ts
// tools/gate/reap.ts (abridged)
/** this user's processes in one of `groups` whose working directory is inside one of `dirs` */
export function strays(groups: number[], dirs: string[]): number[] {
  …
  for (const p of readdirSync('/proc')) {
    …
      const pgrp = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]);
      if (!groups.includes(pgrp)) continue;
      const cwd = readlinkSync(`/proc/${p}/cwd`);
      if (dirs.some(d => cwd === d || cwd.startsWith(`${d}/`))) out.push(Number(p));
  …
}
…
    if (agentAlive(e.pid)) {
      out.running.push(`${e.run} (agent ${e.pid})`);
      continue;
    }
    const killed = strays(e.groups, [e.dir, e.tree, ...(e.tmp ? [e.tmp] : [])]);
```

A process is reaped only if it is in one of the dead agent's recorded process groups *and* its working directory lies inside that run's directories, because a process group number alone could have been reused by an unrelated program. `agentAlive` applies the same caution to the agent's pid: it checks that `/proc/<pid>/cmdline` still names `agent.ts`. The diary records the limit of this rule: a job that changes directory out of its tree and leaves its group would escape it.

The driver's side completes the picture. When an agent's stream ends before its `done` event, the driver says how (`uu lost: the connection dropped (ssh exit 255) | the agent was killed (SIGNAL) | the agent exited N, before the run ended`), then runs the same constant agent command with a `ctk-gate-reap/1` request and reports one of: "it left nothing behind", "it left N stray process(es) killed, its copy removed now", "its agent still runs there", or that it could not be checked, and why. The fault test plants a runner that SIGKILLs its own agent and leaves a grandchild: `fake lost: the agent was killed (SIGKILL) before the run ended; it left 2 stray process(es) killed, its copy removed now`, with the grandchild dead and the copy and entry gone.

### 8.3 What remains: a run lives as long as its driver

The PR body states the known gap. When the driver dies, the agents see their input end and stop their jobs. That is the right behaviour for a gate, whose answer is useless if nobody receives it, but it means a gate run cannot outlive the laptop session that started it. Long campaigns (Csmith, timed benchmark runs) therefore stay in their own scripts. The same crash also showed a smaller loss: the scratch directory holding the old gates' raw outputs from Step 5 was wiped with the session, so those outputs now exist only as the counts in the diary and the logs on the hosts.

## 9. The switch-over, and parity on the merged tree

The plan was to build the gate alongside the old scripts and switch only after CTK-015's phases 2 and 3 merged. The user changed the order: "PR the gate in its proven state now, and do the switch-over before phases 2 and 3 merge." The agent was partway through the declared-inputs rework, so it committed that as c7d6541 on a branch of its own, checked with `git branch --contains c7d6541` that the branch held it, and reset `ctk-017/gate` to 7d4fd49, the proven tool. Then:

- `git merge origin/main`: "Already up to date" (main was still 618c13f, the branch's base); `git merge --no-ff ctk-docs/coordinator` (the coordinator's diaries and figure scripts), clean, 8151e48;
- 60a278a deletes `tools/uu/gates.sh` (116 lines), `gates.expected` (19) and `sync.sh` (27); `tools/bench/uu.sh` gets its own rsync, since it used `sync.sh` (only its quoting was checked; a timed run would take uu's timing lock);
- AGENTS.md's "Where" line, the root README, `tools/uu/README.md`, apps/c's README and `timed.sh`'s usage line point to `npm run gate`; CTK-012's `05-suite.sh` and CTK-015's `06-a64-suite.sh` start with a pointer to `npm run gate -- full --hosts bling`;
- the expectations stay main's counts.

Parity on the merged tree had an obstacle worth recording. The agent started the old scripts on 8151e48's tree. The bling suite passed (246 s), and uu's stages passed except the corpora, which ended "uu gates.sh: exit 1, 443 s" with every corpus key "no result": `Error: Cannot find module '/home/manuel/ctk-uu/gate-parity-switch/ttmp/2026/12/05/CTK-008--…/scripts/12-c-testsuite.ts'`. Main's `gates.sh` calls the corpus runners at their old paths under the ticket folder, and this branch had moved them. Two observations follow. The old script could not run on the new tree at all, which is the drift of section 1.2 in one line. And b7f501e's fix worked: before it, those missing keys would have been skipped. The agent put main's runners back at the old paths in the archived tree and started the corpora again; the coordinator stopped that rerun after 333 s, with the user's agreement, because "the application code is identical to 618c13f, where you already proved all 26 counts equal". A `git diff --stat 618c13f 8151e48 -- apps packages tools/bench` lists ten files and none under `packages/`: the moved corpus runners, the spec runner's records and data check, the real-world harness's records, bench's records, and apps/c's README and tsconfig.

The new gate's full run on 60a278a plus the diary and PR body (run …df98) is the PR's evidence: "gate full: PASS: 26 jobs on uu, bling, 57 records, 508556 passed, 10970 skipped; 14 min 40 s", every count main's, and afterwards both hosts held only the run's logs and records, with no registered agent.

## 10. What failed along the way

The diary records each failure with its command and error. The ones that teach something about gates:

- **The gate's own tests were a false negative on the laptop** (Step 10). The coordinator's `npm run gate` failed 7 of the gate's tests with `ERR_FS_CP_EINVAL`: "Cannot copy …/tools/gate/ to a subdirectory of self …/tools/gate/out/runs/…/tmp/…". On the laptop the gate runs in place, so a job's `TMPDIR`, the run directory's `tmp/`, lay inside `tools/gate/out/`, and the fault tests' `fakeRepo` copied `tools/gate` into a directory inside itself. `cpSync` refuses that before any filter applies. On uu and bling every run has its own copy, so it never showed there. Fix (7d4fd49): a run in place keeps its temporary files under the host's root (`~/.cache/ctk-gate/tmp/<run>`), and `fakeRepo` copies `tools/gate` entry by entry without `out/` and `node_modules/`. The rerun passed: "gate quick: PASS: 10 jobs on laptop, 15 records, 1285 passed, 0 skipped; 5 min 45 s".
- **Nested `node --test` ran nothing** (Step 3): 6 of the first 25 tests failed because the gate's jobs inherited `NODE_TEST_CONTEXT=child-v8` from the test that started the gate. The gate failed those jobs correctly, for writing no records, which is how the cause was found.
- **A restriction reported as a failure** (Step 4). The first full run on bling passed every suite with the old suite's counts and still failed: with `--hosts bling`, 22 x86-64 suites were reported "not run". A restriction the user asks for is not a failure (d6517fe); without `--hosts`, a suite with no host still fails.
- **A plan that waited forever** (Step 9). The fault demo hung for minutes: the ticket script still built a host in the old shape (`jobs: 4, slots: [cpus]`), and the agent's slot loop over a non-number never ran, so it polled forever for slots nobody held. Ticket scripts are not type-checked. The agent now refuses a plan whose cores or slots it cannot use.
- **The scheduler test that was wrong** (Step 3). A test expected a wide job to start at minute 3 while two 4-wide jobs held 8 of 12 CPUs until minute 6. The expectation was wrong, and rewriting it led to replacing first-fit packing with EASY backfilling.
- **Clean-up on every path** (Step 3). A fully cached run returned before cleaning up and left its copy on uu; the cached path now cleans up like the rest. Messages were cleaned the same way: ssh's own line ("Could not resolve hostname") is preferred over rsync's "connection unexpectedly closed", and an unreachable host no longer says "not run: not run:".
- **Wait loops** (Step 4, Step 11). The agent waited for phase 3's corpora with `pgrep -f "[g]ates.sh ci corpora"`, the bracket keeping the pattern from matching its own command line. A later background waiter, `until grep -q "^real" …`, would never have ended: zsh's `time` prints "… total", not "real".

## Open questions

- **Is 7 minutes reachable?** By section 5.4 it needs the full tier's work at or below 84 width-minutes on 12 cores, against 97.2 declared and 116.7 measured on the quietest run. Faster corpus runs (the interpreter and rv32emu torture jobs dominate), cheaper engines for some suites, or a larger budget are the options. A clean timing of the whole-core layout on a quiet uu comes first.
- **Should the declared minutes be measured from the gate's own records?** c-testsuite's estimates were taken with 4 jobs per engine and the suites run 2 wide; the job estimated at 1.4 minutes ended the merged-tree run after 3 min 34 s. Every run record holds each job's wall time and width, so the estimates could be derived from past runs.
- **Can a declared input be enforced cheaply on the laptop?** The plan enforces declarations by running each suite in a hardlinked directory of its inputs on uu and bling. The laptop runs in place, so the quick tier would still trust the declarations there.
- **Should the corpora be part of the cache key?** Today a cached pass survives a change in `$CTK_THIRD_PARTY`.
- **What should a run with nothing to run report?** Since 3b70029 a `--suites` pattern that names no suite is an error, but a selection that ends up empty for any other reason still passes as "nothing to run". That is right for a diary edit; whether a run record should mark it as a distinct status, so a reader of the record cannot mistake it for a checked tree, is open.
- **A gate that outlives its driver.** Campaigns stay outside the gate because a run dies with its driver. A detached mode with results fetched later would let the ladder and fuzz campaigns be gated runs too; nothing in this PR attempts it.

## Near-term next steps

- PR #15: the review finding is fixed (3b70029); the PR waits for the user's merge.
- CTK-015 phases 2 and 3 merge against the gate: phase 2 adds its round-trip spec engines as `spec(...)` entries with expectations in `suites.ts`; phase 3 keeps its corpus runner changes in `apps/c/corpus/` and raises its counts, or explains any count below main's (torture 1,455 on each engine, c-testsuite 216 / 217 / 217).
- `ctk-017/declared-inputs`: fix the two expected lists, then declared inputs per suite, per-suite cache keys, and enforcement on uu and bling.
- A clean full-tier timing with whole cores per job on a quiet uu; run `tools/bench/uu.sh` end to end once.

## Key points

- A gate that scrapes counts from text and treats absence as "not measured" will eventually pass on nothing. Making runners write records, and making a missing record a failure, removes that class of false green by construction.
- One definition of suites and hosts replaces one script per host: the bling suite is the same suites on another architecture, and the expectations that lived in `gates.expected` are fields of the suites.
- Hermetic copies of exactly the tree's files, dependencies keyed by the lockfile, data checked by hash, one constant ssh command and process groups remove the shell and copy failures of the old scripts.
- Driving both hosts at once removed bling from the critical path; a full check took 10 min 10 s on a quiet uu against 13 min 12 s plus 3 min 47 s. Every run ends within 0.9 minutes of its work divided by 12, so further speed must come from less work per job, not better packing.
- The real-world ladder is now 28 records with expectations, so coverage is data a run can fail on, at a cost of 35 minutes that keeps it opt-in.
- Selection beyond the workspace graph is heuristic, and both selection bugs found so far were false greens. The plan is to replace heuristics with declared inputs that the gate enforces.

## Inconsistencies in the sources

- **"Deleted, not wrapped."** The design doc's §1 says the per-ticket suite scripts are "deleted, not wrapped"; its §5 and the implementation keep CTK-012's `05-suite.sh` and CTK-015's `06-a64-suite.sh` as history with a one-line pointer to the gate.
- **What `ttmp/` and Markdown select.** The design doc (§4.8) says "`ttmp/` and `*.md` select nothing". The implementation deviates on purpose since 51bb180 (diary Step 6), and the README and PR body describe the implemented rule. The design doc was not updated.
- **The unit of the budget.** The design doc and tasks.md give uu's budget as "12" jobs; until f1a0c14 that meant 12 CPUs (in …f545, 6 cores with both threads; in …68dd, one thread of each of 12 cores), and since then 12 whole cores, 24 hardware threads. The wall times of section 2.1 therefore come from three layouts.
- **The quiet run's work.** The diary (Step 7) says the jobs' declared widths sum to "about 115 job-minutes: on 12 threads, 9.6 min at best". My sum from run …68dd's record with the suites' declared widths is 116.7 width-minutes, 9.73 minutes.
- **The PR body's wall-time table** omits the 13 min 44 s whole-core run (…be73, diary Step 9), which failed one verdict for an unrelated reason (the `git grep` in a copy). It is the only whole-core run besides the merged-tree one.
- **Two old-script corpus times.** The design doc gives the old corpora stage as 7 min 22 s (phase 1's run, `mid1`); diary Step 5 gives 7 min 23 s (the run on main's tree for parity). They are two different runs.
- **The PR's head moved while this report was written.** The brief and the PR body describe 9a2c5cb; GitHub's API then gave +6,708 / −244 lines, 27 commits. At the last check the head was 3b70029, the review fix, with +6,764 / −244 lines over the same 76 files and 28 commits, and the review comment's line was null (outdated). The fix added assertions to an existing test in `select.test.ts`, so the tool's test count stays 32.
- **Why x86-64 runs 255 of apps/wasm's tests.** `suites.ts` says AArch64 runs two more "which need an AArch64 machine". The skip condition in `apps/wasm/test/a64.test.ts` is "no AArch64 assembler": uu skips the two (255 passed, 2 skipped), while the laptop, also x86-64, passed 257 with none skipped in runs …a486 and …8f44.

## Project files

- `tools/gate/` (2,373 lines in 15 modules; 791 lines of tests and a fake runner): `gate.ts` (the driver), `agent.ts` (the agent), `types.ts`, `records.ts`, `reporter.ts`, `verdict.ts`, `suites.ts`, `hosts.ts`, `select.ts`, `cache.ts`, `schedule.ts`, `lock.ts`, `proc.ts`, `reap.ts`, `report.ts`; `README.md` is the manual; `test/{verdict,schedule,select,cache,lock,faults,e2e}.test.ts`, `test/fixtures/fake-runner.ts`.
- Runners with records: `apps/wasm/src/spec/main.ts` (`--json`, `--work`), `apps/wasm/src/spec/data.ts` (extraction check), `apps/c/corpus/{corpus,c-testsuite,gcc-torture}.ts` (moved from CTK-008), `tools/bench/bench.ts` (`check --json`), `apps/c/realworld/{realworld,report}.ts` (`records`).
- Deleted: `tools/uu/gates.sh`, `gates.expected`, `sync.sh` (read with `git show origin/main:tools/uu/gates.sh`; the false-green fix is b7f501e).
- CTK-017, `ttmp/2026/12/06/CTK-017--tools-gate-one-typescript-gate-runner-structured-results-hosts-as-data-hermetic-runs-concurrency-a-tree-hash-cache/`: `design-doc/01-tools-gate-what-it-is-what-it-replaces-and-why.md`, `tasks.md`, `log/01-diary-gate.md` (Steps 1–11), `various/pr-body.md`, scripts `01-measure-corpus-split.sh`, `02-old-gates-on-main.sh`, `03-parity.ts`, `04-fault-demo.ts`. This report's diary is `log/02-diary-vault-report.md` and its figure script `scripts/05-vault-report-figures.py`, on `ctk-docs/coordinator`.
- Run records (local, ignored): `tools/gate/out/runs/gate-20261207-*.json` in the gate worktree; the ones cited are …014249-f545, …015731-68dd, …021449-bf23, …025053-be73, …031948-a486, …032701-8f44 and …035922-df98.
- The follow-up: branch `ctk-017/declared-inputs` (c7d6541, WIP): `tools/gate/refs.ts`, `tools/gate/roots.ts`, `apps/query/scripts/readme-blocks.mjs`.
- PR: go-go-golems/compiler-toolkit #15 (open; one automated review finding, P2, on `tools/gate/select.ts`, fixed in 3b70029; the fix is recorded in CTK-016's `log/02-diary-coordinator.md`, Step 3, on `ctk-017/gate`).
